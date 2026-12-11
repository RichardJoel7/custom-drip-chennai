"use server";

import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { canDeleteOrder } from "@/lib/utils/orders-view";
import { queueOrderEmails, retryFailedEmails } from "@/services/email-queue";
import { syncOnlinePayment } from "@/services/payments";
import type { OrderStatus, PaymentStatus } from "@/types";

const GENERIC_ERROR = "Something went wrong. Please try again.";
/** 23514: the database doesn't allow "packed" yet. */
const PACKED_NOT_READY = "Run 0026_packed_status.sql in the Supabase SQL Editor first.";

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

  if (error) return { error: status === "packed" && error.code === "23514" ? PACKED_NOT_READY : GENERIC_ERROR };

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

export type BulkOrderStatus = "payment_confirmed" | "packed" | "shipped" | "delivered" | "cancelled";

const BULK_STATUSES: BulkOrderStatus[] = ["payment_confirmed", "packed", "shipped", "delivered", "cancelled"];
/** As many as "Show all" lists; the database is asked about them 100 at a time. */
const MAX_BULK_ORDERS = 1000;
const ID_BATCH = 100;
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

/** [a, b, c, d, e] → [[a, b], [c, d], [e]]: keeps each request's list of ids short. */
function batches<T>(list: T[], size = ID_BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Moves many orders to one status. Packed / Shipped / Delivered / Payment Confirmed apply only to paid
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
  const read = async (columns: string) => {
    const results = await Promise.all(
      batches(ids).map((batch) => supabase.from("orders").select(columns).in("id", batch))
    );
    const failed = results.find((result) => result.error);
    return failed
      ? { rows: null, error: failed.error }
      : { rows: results.flatMap((result) => (result.data ?? []) as unknown as BulkRow[]), error: null };
  };
  let rows: BulkRow[];
  let hasShipDate = true;
  const withShipDate = await read("id, payment_status, order_status, shipped_at");
  if (withShipDate.error) {
    hasShipDate = false;
    const plain = await read("id, payment_status, order_status");
    if (plain.error || !plain.rows) return { ...nothing, error: GENERIC_ERROR };
    rows = plain.rows;
  } else {
    rows = withShipDate.rows ?? [];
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
      ...batches([...needShipDateIds]).map((batch) =>
        supabase.from("orders").update({ order_status: status, shipped_at: now }).in("id", batch)
      ),
      ...batches(plainIds).map((batch) => supabase.from("orders").update({ order_status: status }).in("id", batch)),
    ]);
    const failed = results.find((result) => result.error);
    if (failed) {
      revalidatePath("/admin", "layout");
      return {
        ...nothing,
        error: status === "packed" && failed.error?.code === "23514" ? PACKED_NOT_READY : GENERIC_ERROR,
      };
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

// ----- Deleting failed orders ------------------------------------------------------------------

/** No rows deleted though some were allowed: the database has no delete rule for orders yet. */
const DELETE_NOT_READY = "Run 0027_delete_failed_orders.sql in the Supabase SQL Editor first.";

export interface DeleteOrdersResult {
  error?: string;
  /** Gone for good. */
  deleted: number;
  /** Kept: paid, refunded, still waiting for payment, or not cancelled. */
  kept: number;
}

/**
 * Permanently deletes the given orders that were cancelled with a failed or rejected payment
 * (test orders, abandoned payments), with their items and queued emails. Every other order is
 * kept, whatever was asked; the database's own rule (0027) says the same.
 */
export async function deleteFailedOrders(orderIds: string[]): Promise<DeleteOrdersResult> {
  const { supabase } = await requireAdmin();
  const ids = [...new Set(Array.isArray(orderIds) ? orderIds : [])].filter(
    (id): id is string => typeof id === "string" && UUID_PATTERN.test(id)
  );
  if (ids.length === 0) return { deleted: 0, kept: 0, error: "Select at least one order." };
  if (ids.length > MAX_BULK_ORDERS) {
    return { deleted: 0, kept: 0, error: `Delete up to ${MAX_BULK_ORDERS} orders at a time.` };
  }

  const reads = await Promise.all(
    batches(ids).map((batch) => supabase.from("orders").select("id, payment_status, order_status").in("id", batch))
  );
  if (reads.some((read) => read.error)) return { deleted: 0, kept: 0, error: GENERIC_ERROR };
  const deletable = reads
    .flatMap((read) => (read.data ?? []) as BulkRow[])
    .filter(canDeleteOrder)
    .map((row) => row.id);
  if (deletable.length === 0) return { deleted: 0, kept: ids.length };

  const results = await Promise.all(
    batches(deletable).map((batch) =>
      supabase
        .from("orders")
        .delete()
        .in("id", batch)
        // the same rule again, in the request itself
        .eq("order_status", "cancelled")
        .in("payment_status", ["failed", "rejected"])
        .select("id")
    )
  );
  const failed = results.find((result) => result.error);
  const deleted = results.reduce((sum, result) => sum + (result.data?.length ?? 0), 0);
  revalidatePath("/admin", "layout");
  if (failed && deleted === 0) {
    console.error("deleting orders failed:", failed.error);
    return { deleted: 0, kept: ids.length, error: GENERIC_ERROR };
  }
  if (deleted === 0) return { deleted: 0, kept: ids.length, error: DELETE_NOT_READY };
  return { deleted, kept: ids.length - deleted };
}

/** Puts the last two weeks' failed customer emails back in the queue. */
export async function retryFailedOrderEmails(): Promise<{ error?: string }> {
  await requireAdmin();
  await retryFailedEmails();
  revalidatePath("/admin/orders");
  revalidatePath("/admin");
  return {};
}
