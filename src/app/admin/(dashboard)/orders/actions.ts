"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { queueOrderEmails, retryFailedEmails } from "@/services/email-queue";
import { syncOnlinePayment } from "@/services/payments";
import type { OrderStatus, PaymentStatus } from "@/types";

const GENERIC_ERROR = "Something went wrong. Please try again.";

export async function updateOrderStatus(
  orderId: string,
  status: OrderStatus
): Promise<{ error?: string }> {
  const { supabase } = await requireAdmin();

  // The money's gone back: a refunded order can't go ahead again.
  if (status !== "cancelled") {
    const { data: current } = await supabase.from("orders").select("payment_status").eq("id", orderId).maybeSingle();
    if (current?.payment_status === "refunded") return { error: "This order was refunded, so it stays cancelled." };
  }

  const { error } = await supabase.from("orders").update({ order_status: status }).eq("id", orderId);

  if (error) return { error: GENERIC_ERROR };

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/print-queue");
  return {};
}

export async function confirmPayment(orderId: string): Promise<{ error?: string }> {
  const { supabase } = await requireAdmin();

  const { data: existing } = await supabase
    .from("orders")
    .select("order_status")
    .eq("id", orderId)
    .maybeSingle();

  // Only advance a brand-new order to "payment confirmed" — never downgrade an order that's
  // already further along (e.g. an admin re-confirming after a correction).
  const nextOrderStatus = existing?.order_status === "new" ? "payment_confirmed" : existing?.order_status;

  const { error } = await supabase
    .from("orders")
    .update({ payment_status: "paid", order_status: nextOrderStatus })
    .eq("id", orderId);

  if (error) return { error: GENERIC_ERROR };

  await queueOrderEmails("payment_confirmed", [orderId]);

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/print-queue");
  return {};
}

/** Asks Cashfree again about an online order (in case its webhook went missing). */
export async function recheckOnlinePayment(orderId: string): Promise<{ error?: string }> {
  await requireAdmin();
  const result = await syncOnlinePayment(orderId);
  if (!result) return { error: "This order wasn't paid online." };
  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/print-queue");
  return {};
}

export async function rejectPayment(orderId: string): Promise<{ error?: string }> {
  const { supabase } = await requireAdmin();
  const { error } = await supabase
    .from("orders")
    .update({ payment_status: "rejected" })
    .eq("id", orderId);

  if (error) return { error: GENERIC_ERROR };

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  return {};
}

/**
 * A cancelled order whose money has gone back to the customer (from the Cashfree dashboard, or by
 * UPI). It stops counting as revenue. Only cancelled, paid orders can be marked refunded.
 */
export async function markOrderRefunded(orderId: string): Promise<{ error?: string }> {
  const { supabase } = await requireAdmin();

  const { data: order } = await supabase
    .from("orders")
    .select("payment_status, order_status")
    .eq("id", orderId)
    .maybeSingle();
  if (!order) return { error: GENERIC_ERROR };
  if (order.payment_status === "refunded") return {};
  if (order.order_status !== "cancelled") return { error: "Cancel the order first, then mark it refunded." };
  if (order.payment_status !== "paid") return { error: "Only a paid order can be refunded." };

  const { error } = await supabase
    .from("orders")
    .update({ payment_status: "refunded", refunded_at: new Date().toISOString() })
    .eq("id", orderId)
    .eq("payment_status", "paid")
    .eq("order_status", "cancelled");

  if (error) {
    // 23514: 'refunded' isn't allowed yet; PGRST204 / 42703: no refunded_at column yet
    if (["23514", "PGRST204", "42703"].includes(error.code)) {
      return { error: "Run 0024_refunds.sql in the Supabase SQL Editor first." };
    }
    return { error: GENERIC_ERROR };
  }

  revalidatePath("/admin", "layout");
  return {};
}

export async function updateShipment(
  orderId: string,
  courierName: string,
  trackingNumber: string,
  packageWeightG: number | null = null
): Promise<{ error?: string }> {
  const { supabase } = await requireAdmin();
  if (packageWeightG !== null && (!Number.isInteger(packageWeightG) || packageWeightG < 1 || packageWeightG > 50000)) {
    return { error: "Enter the weight in grams, e.g. 250." };
  }

  const shipment = {
    courier_name: courierName.trim() || null,
    courier_tracking_number: trackingNumber.trim() || null,
    order_status: "shipped" as const,
  };

  // The label's ship date: the first time it's marked shipped (re-saving a correction keeps it).
  const { data: existing, error: noLabelColumns } = await supabase
    .from("orders")
    .select("shipped_at")
    .eq("id", orderId)
    .maybeSingle();

  const { error } = await supabase
    .from("orders")
    .update(
      noLabelColumns
        ? shipment // 0017_shipping_labels.sql not run yet: no ship date or weight to keep
        : { ...shipment, shipped_at: existing?.shipped_at ?? new Date().toISOString(), package_weight_g: packageWeightG }
    )
    .eq("id", orderId);

  if (error) return { error: GENERIC_ERROR };

  await queueOrderEmails("shipped", [orderId]);

  revalidatePath("/admin/orders");
  revalidatePath(`/admin/orders/${orderId}`);
  revalidatePath("/admin/shipping");
  return {};
}

// ----- Bulk status change from the Orders list -----------------------------------------------

export type BulkOrderStatus = "payment_confirmed" | "shipped" | "delivered" | "cancelled";

const BULK_STATUSES: BulkOrderStatus[] = ["payment_confirmed", "shipped", "delivered", "cancelled"];
const MAX_BULK_ORDERS = 100;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface BulkUpdateResult {
  error?: string;
  /** Orders moved to the new status. */
  updated: number;
  /** Already had that status. */
  unchanged: number;
  /** Left alone: not paid yet, or cancelled (only Cancel applies to those). */
  skipped: number;
  /** Shipping emails queued for the orders that just shipped. */
  emailsQueued: number;
}

type BulkRow = { id: string; payment_status: PaymentStatus; order_status: OrderStatus; shipped_at?: string | null };

/**
 * Moves many orders to one status. Shipped / Delivered / Payment Confirmed apply only to paid
 * orders that aren't cancelled; Cancel applies to any. Orders that just shipped get their
 * shipping email through the queue (one at a time), with their tracking link.
 */
export async function bulkUpdateOrderStatus(orderIds: string[], status: BulkOrderStatus): Promise<BulkUpdateResult> {
  const { supabase } = await requireAdmin();
  const nothing = { updated: 0, unchanged: 0, skipped: 0, emailsQueued: 0 };

  if (!BULK_STATUSES.includes(status)) return { ...nothing, error: "Pick a status." };
  const ids = [...new Set(Array.isArray(orderIds) ? orderIds : [])].filter(
    (id): id is string => typeof id === "string" && UUID_PATTERN.test(id)
  );
  if (ids.length === 0) return { ...nothing, error: "Select at least one order." };
  if (ids.length > MAX_BULK_ORDERS) return { ...nothing, error: `Update up to ${MAX_BULK_ORDERS} orders at a time.` };

  // shipped_at exists once 0017_shipping_labels.sql has run
  let rows: BulkRow[];
  let hasShipDate = true;
  const withShipDate = await supabase.from("orders").select("id, payment_status, order_status, shipped_at").in("id", ids);
  if (withShipDate.error) {
    hasShipDate = false;
    const plain = await supabase.from("orders").select("id, payment_status, order_status").in("id", ids);
    if (plain.error) return { ...nothing, error: GENERIC_ERROR };
    rows = (plain.data ?? []) as BulkRow[];
  } else {
    rows = (withShipDate.data ?? []) as BulkRow[];
  }

  const allowed = (row: BulkRow) =>
    status === "cancelled" || (row.payment_status === "paid" && row.order_status !== "cancelled");

  const unchanged = rows.filter((row) => row.order_status === status);
  const toMove = rows.filter((row) => row.order_status !== status && allowed(row));
  const skipped = ids.length - unchanged.length - toMove.length;

  if (toMove.length > 0) {
    const now = new Date().toISOString();
    // A first-time shipment gets today's ship date (for its label); a re-ship keeps the old one.
    const needShipDate = status === "shipped" && hasShipDate ? toMove.filter((row) => !row.shipped_at) : [];
    const needShipDateIds = new Set(needShipDate.map((row) => row.id));
    const plainIds = toMove.filter((row) => !needShipDateIds.has(row.id)).map((row) => row.id);

    const results = await Promise.all([
      needShipDate.length > 0
        ? supabase.from("orders").update({ order_status: status, shipped_at: now }).in("id", [...needShipDateIds])
        : null,
      plainIds.length > 0 ? supabase.from("orders").update({ order_status: status }).in("id", plainIds) : null,
    ]);
    if (results.some((result) => result?.error)) {
      revalidatePath("/admin", "layout");
      return { ...nothing, error: GENERIC_ERROR };
    }
  }

  // Only orders that weren't out the door already: moving Delivered back to Shipped emails no one.
  const emailsQueued =
    status === "shipped"
      ? await queueOrderEmails(
          "shipped",
          toMove.filter((row) => row.order_status !== "delivered").map((row) => row.id)
        )
      : 0;

  revalidatePath("/admin", "layout");
  return { updated: toMove.length, unchanged: unchanged.length, skipped, emailsQueued };
}

/** Puts the last two weeks' failed customer emails back in the queue. */
export async function retryFailedOrderEmails(): Promise<{ error?: string }> {
  await requireAdmin();
  await retryFailedEmails();
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  return {};
}
