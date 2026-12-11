import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Order, OrderStatus, OrderWithItems, PaymentStatus, PaymentType } from "@/types";

const ORDER_SELECT = `*, order_items ( * )`;

export const ADMIN_ORDERS_PAGE_SIZE = 50;

export type AdminOrderRow = Pick<
  Order,
  | "id"
  | "order_number"
  | "full_name"
  | "city"
  | "created_at"
  | "total"
  | "payment_status"
  | "order_status"
  // absent before 0023_cash_on_delivery.sql (all prepaid then)
  | "payment_type"
  | "cod_amount"
>;

const LIST_COLUMNS = "id, order_number, full_name, city, created_at, total, payment_status, order_status";
const COD_COLUMNS = "payment_type, cod_amount";

export const ORDER_STATUS_FILTERS: OrderStatus[] = ["new", "payment_confirmed", "shipped", "delivered", "cancelled"];

/** "failed" covers both ways a payment can fail: the online one that never happened, and a rejected UPI. */
export const PAYMENT_FILTERS = ["paid", "pending_verification", "awaiting_payment", "failed", "refunded"] as const;
export type PaymentFilter = (typeof PAYMENT_FILTERS)[number];

export const PAYMENT_TYPE_FILTERS: PaymentType[] = ["prepaid", "cod"];

/** How many comma-separated terms one search takes (e.g. a pasted list of order numbers). */
export const MAX_SEARCH_TERMS = 50;

const SEARCH_COLUMNS = ["order_number", "full_name", "mobile_number", "email"];

/** "CD-2026-0018": searched in order numbers only. */
export function isOrderNumberTerm(term: string) {
  return /^[a-z]{2,}-\d{4}-\d+$/i.test(term);
}

/**
 * The search box's terms: one, or several separated by commas (or new lines), each cut down to
 * letters, digits and the few symbols in phone numbers/emails so it's safe inside PostgREST's or().
 */
export function searchTerms(search: string): string[] {
  const terms = search
    .split(/[,;\n]+/)
    .map((part) => part.replace(/[^\p{L}\p{N}@.+\- ]/gu, "").trim())
    .filter(Boolean);
  return [...new Set(terms)].slice(0, MAX_SEARCH_TERMS);
}

export interface AdminOrderFilters {
  search: string;
  status: OrderStatus | null;
  payment: PaymentFilter | null;
  /** Prepaid or Cash on Delivery (0023). */
  type: PaymentType | null;
}

/**
 * Admin-only (RLS is_admin()): one page of orders, newest first, optionally only those with an
 * order status / payment status, or matching any of the search's comma-separated terms (in the
 * order number, name, mobile or email). Just the list columns, not the items.
 */
export async function getOrdersPageForAdmin(
  page: number,
  filters: AdminOrderFilters
): Promise<{ orders: AdminOrderRow[]; total: number }> {
  const supabase = await createServerSupabaseClient();
  const from = (page - 1) * ADMIN_ORDERS_PAGE_SIZE;
  // any of the terms: an order number is looked for in order numbers, anything else also in
  // names, mobile numbers and emails
  const matchAny = searchTerms(filters.search)
    .flatMap((term) => (isOrderNumberTerm(term) ? ["order_number"] : SEARCH_COLUMNS).map((column) => `${column}.ilike."*${term}*"`))
    .join(",");

  const run = (withCod: boolean) => {
    let query = supabase
      .from("orders")
      .select(withCod ? `${LIST_COLUMNS}, ${COD_COLUMNS}` : LIST_COLUMNS, { count: "exact" })
      .order("created_at", { ascending: false })
      .range(from, from + ADMIN_ORDERS_PAGE_SIZE - 1);

    if (filters.status) query = query.eq("order_status", filters.status);
    if (filters.payment === "failed") query = query.in("payment_status", ["failed", "rejected"]);
    else if (filters.payment) query = query.eq("payment_status", filters.payment);
    if (withCod && filters.type) query = query.eq("payment_type", filters.type);

    if (matchAny) query = query.or(matchAny);
    return query;
  };

  let { data, count, error } = await run(true);
  // 0023 not run yet: no payment types, so every order is prepaid (and none is COD)
  if (error && filters.type !== "cod") ({ data, count, error } = await run(false));
  if (error || !data) return { orders: [], total: count ?? 0 };
  return { orders: data as unknown as AdminOrderRow[], total: count ?? 0 };
}

/** How many orders have each order status (for the Orders page's filter tabs). */
export async function getOrderStatusCounts(): Promise<Record<OrderStatus | "all", number>> {
  const supabase = await createServerSupabaseClient();
  const head = () => supabase.from("orders").select("id", { count: "exact", head: true });
  const [all, ...byStatus] = await Promise.all([
    head(),
    ...ORDER_STATUS_FILTERS.map((status) => head().eq("order_status", status)),
  ]);
  const counts = { all: all.count ?? 0 } as Record<OrderStatus | "all", number>;
  ORDER_STATUS_FILTERS.forEach((status, index) => {
    counts[status] = byStatus[index].count ?? 0;
  });
  return counts;
}

/** Admin-only: relies on RLS (is_admin()) via the session-bound server client. */
export async function getOrderByIdForAdmin(id: string): Promise<OrderWithItems | null> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .eq("id", id)
    .maybeSingle();

  if (error || !data) return null;
  return data as OrderWithItems;
}

/** Admin-only (RLS): several orders with their items, e.g. to print their invoices together. */
export async function getOrdersByIdsForAdmin(ids: string[]): Promise<OrderWithItems[]> {
  if (ids.length === 0) return [];
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase.from("orders").select(ORDER_SELECT).in("id", ids);
  if (error || !data) return [];
  return data as OrderWithItems[];
}

/** A signed-in customer's own orders — relies on RLS (orders_self_select) via the session-bound client. */
export async function getOrdersForCustomer(): Promise<OrderWithItems[]> {
  const supabase = await createServerSupabaseClient();
  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .order("created_at", { ascending: false });

  if (error || !data) return [];
  return data as OrderWithItems[];
}

/**
 * Guest-facing order tracking. Orders have no public RLS SELECT policy (customer PII must
 * stay locked down), so this deliberately uses the service-role client — the caller has
 * already proven ownership by possessing the unguessable tracking_token from their order
 * confirmation, which stands in for authentication here.
 */
export async function getOrderByTrackingToken(token: string): Promise<OrderWithItems | null> {
  if (!token || token.length < 10) return null;

  const supabase = createAdminClient();
  const { data, error } = await supabase
    .from("orders")
    .select(ORDER_SELECT)
    .eq("tracking_token", token)
    .maybeSingle();

  if (error || !data) return null;
  return data as OrderWithItems;
}

export async function updateOrderStatus(
  orderId: string,
  updates: Partial<{
    order_status: OrderStatus;
    payment_status: PaymentStatus;
    courier_name: string | null;
    courier_tracking_number: string | null;
  }>
) {
  const supabase = await createServerSupabaseClient();
  const { error } = await supabase.from("orders").update(updates).eq("id", orderId);
  return { error };
}
