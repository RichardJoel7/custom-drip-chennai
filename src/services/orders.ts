import { createServerSupabaseClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import type { Order, OrderStatus, OrderWithItems, PaymentStatus, PaymentType } from "@/types";

const ORDER_SELECT = `*, order_items ( * )`;

/** "Show" on the Orders page: orders per page, or "all". */
export const PAGE_SIZES = [10, 20, 50, 200] as const;
export type OrdersPageSize = (typeof PAGE_SIZES)[number] | "all";
export const DEFAULT_PAGE_SIZE: OrdersPageSize = 50;
/** "All" lists at most this many (newest first), read 1000 at a time: Supabase's limit per request. */
export const MAX_ALL_ORDERS = 5000;
const ALL_BATCH = 1000;

/** "200" → 200, "all" → "all"; anything else → null. */
export function parsePageSize(value: unknown): OrdersPageSize | null {
  if (value === "all") return "all";
  const size = Number(value);
  return (PAGE_SIZES as readonly number[]).includes(size) ? (size as OrdersPageSize) : null;
}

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

export const ORDER_STATUS_FILTERS: OrderStatus[] = ["new", "payment_confirmed", "packed", "shipped", "delivered", "cancelled"];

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
  /** Orders placed from `start` up to (not including) `end`; null = any time. */
  placed: { start: Date; end: Date } | null;
}

/** What the filters need from a Supabase query (any select on orders has it). */
interface Filterable<Q> {
  eq(column: string, value: string): Q;
  in(column: string, values: readonly string[]): Q;
  gte(column: string, value: string): Q;
  lt(column: string, value: string): Q;
  or(filters: string): Q;
}

/**
 * Every filter but the order status (the status tabs count each status within the others):
 * payment, prepaid/COD, when it was placed, and any of the search's comma-separated terms. An
 * order number is looked for in order numbers; anything else also in names, mobiles and emails.
 */
function applyFilters<Q extends Filterable<Q>>(query: Q, filters: AdminOrderFilters, withCod: boolean): Q {
  let filtered = query;
  if (filters.payment === "failed") filtered = filtered.in("payment_status", ["failed", "rejected"]);
  else if (filters.payment) filtered = filtered.eq("payment_status", filters.payment);
  if (withCod && filters.type) filtered = filtered.eq("payment_type", filters.type);
  if (filters.placed) {
    filtered = filtered
      .gte("created_at", filters.placed.start.toISOString())
      .lt("created_at", filters.placed.end.toISOString());
  }
  const matchAny = searchTerms(filters.search)
    .flatMap((term) => (isOrderNumberTerm(term) ? ["order_number"] : SEARCH_COLUMNS).map((column) => `${column}.ilike."*${term}*"`))
    .join(",");
  if (matchAny) filtered = filtered.or(matchAny);
  return filtered;
}

/**
 * Admin-only (RLS is_admin()): one page of orders, newest first, with the filters above and an
 * order status. `size` orders per page, or "all" (up to MAX_ALL_ORDERS). Just the list columns.
 */
export async function getOrdersPageForAdmin(
  page: number,
  filters: AdminOrderFilters,
  size: OrdersPageSize = DEFAULT_PAGE_SIZE
): Promise<{ orders: AdminOrderRow[]; total: number }> {
  const supabase = await createServerSupabaseClient();

  const run = (withCod: boolean, from: number, to: number) => {
    let query = applyFilters(
      supabase
        .from("orders")
        .select(withCod ? `${LIST_COLUMNS}, ${COD_COLUMNS}` : LIST_COLUMNS, { count: "exact" })
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(from, to),
      filters,
      withCod
    );
    if (filters.status) query = query.eq("order_status", filters.status);
    return query;
  };

  const first = size === "all" ? 0 : (page - 1) * size;
  const last = size === "all" ? ALL_BATCH - 1 : first + size - 1;
  let withCod = true;
  let { data, count, error } = await run(true, first, last);
  // 0023 not run yet: no payment types, so every order is prepaid (and none is COD)
  if (error && filters.type !== "cod") {
    withCod = false;
    ({ data, count, error } = await run(false, first, last));
  }
  if (error || !data) return { orders: [], total: count ?? 0 };

  const orders = data as unknown as AdminOrderRow[];
  const total = count ?? orders.length;
  if (size === "all") {
    const wanted = Math.min(total, MAX_ALL_ORDERS);
    while (orders.length < wanted) {
      const more = await run(withCod, orders.length, Math.min(orders.length + ALL_BATCH, wanted) - 1);
      if (more.error || !more.data || more.data.length === 0) break;
      orders.push(...(more.data as unknown as AdminOrderRow[]));
    }
  }
  return { orders, total };
}

/** How many orders have each order status, within the other filters (the Orders page's tabs). */
export async function getOrderStatusCounts(filters: AdminOrderFilters): Promise<Record<OrderStatus | "all", number>> {
  const supabase = await createServerSupabaseClient();
  const countOne = async (status: OrderStatus | null, withCod: boolean) => {
    const head = supabase.from("orders").select("id", { count: "exact", head: true });
    // the type is given, not inferred: inferring it from Supabase's query types runs too deep
    let query = applyFilters<typeof head>(head, filters, withCod);
    if (status) query = query.eq("order_status", status);
    const { count, error } = await query;
    return { count: count ?? 0, failed: Boolean(error) };
  };
  const countAll = (withCod: boolean) =>
    Promise.all([null, ...ORDER_STATUS_FILTERS].map((status) => countOne(status, withCod)));
  let results = await countAll(true);
  if (results.some((result) => result.failed) && filters.type !== "cod") results = await countAll(false);

  const [all, ...byStatus] = results;
  const counts = { all: all.count } as Record<OrderStatus | "all", number>;
  ORDER_STATUS_FILTERS.forEach((status, index) => {
    counts[status] = byStatus[index].count;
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
  // 100 ids per request keeps each request's address short
  const results = await Promise.all(
    Array.from({ length: Math.ceil(ids.length / 100) }, (_, i) =>
      supabase.from("orders").select(ORDER_SELECT).in("id", ids.slice(i * 100, i * 100 + 100))
    )
  );
  if (results.some((result) => result.error)) return [];
  return results.flatMap((result) => (result.data ?? []) as OrderWithItems[]);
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
