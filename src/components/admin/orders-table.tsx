"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  bulkUpdateOrderStatus,
  deleteFailedOrders,
  type BulkOrderStatus,
  type BulkUpdateResult,
} from "@/app/admin/(dashboard)/orders/actions";
import { OrderStatusBadge, PaymentBadge, PaymentTypeBadge } from "@/components/admin/order-badges";
import { dueOnDelivery, isCodOrder } from "@/lib/payments/cod";
import { cn } from "@/lib/utils/cn";
import { formatDate, formatPrice } from "@/lib/utils/format";
import { canDeleteOrder } from "@/lib/utils/orders-view";
import type { AdminOrderRow } from "@/services/orders";

const BULK_ACTIONS: { status: BulkOrderStatus; label: string }[] = [
  { status: "packed", label: "Packed" },
  { status: "shipped", label: "Shipped" },
  { status: "delivered", label: "Delivered" },
  { status: "payment_confirmed", label: "Payment Confirmed" },
  { status: "cancelled", label: "Cancelled" },
];

const COLUMNS =
  "sm:grid-cols-[minmax(0,1.1fr)_minmax(0,1.5fr)_minmax(0,0.9fr)_minmax(0,0.7fr)_minmax(0,0.8fr)_minmax(0,1.1fr)_minmax(0,1.1fr)]";

/** A COD order's cash still to be collected by the courier: paid advance, not delivered or cancelled. */
function codDue(order: AdminOrderRow) {
  const due = dueOnDelivery(order);
  return due > 0 && order.payment_status === "paid" && order.order_status !== "delivered" && order.order_status !== "cancelled"
    ? due
    : 0;
}

function plural(count: number, word: string) {
  return `${count} ${count === 1 ? word : `${word}s`}`;
}

/** Packed / Shipped / Delivered / Payment Confirmed only apply to paid orders that aren't cancelled. */
function canMove(order: AdminOrderRow, status: BulkOrderStatus) {
  return status === "cancelled" || (order.payment_status === "paid" && order.order_status !== "cancelled");
}

function confirmText(status: BulkOrderStatus, picked: AdminOrderRow[]) {
  const count = plural(picked.length, "order");
  const skipped = picked.filter((order) => !canMove(order, status)).length;
  if (skipped === picked.length) {
    return `None of these can be changed: ${picked.length === 1 ? "it isn't" : "they aren't"} paid yet, or ${picked.length === 1 ? "it's" : "they're"} cancelled. Confirm the payment on an order first.`;
  }
  const skipNote = skipped > 0 ? ` ${plural(skipped, "order")} not paid yet or cancelled will be skipped.` : "";
  switch (status) {
    case "packed":
      return `Mark ${count} as Packed? Customers see "Packed" on their tracking page; they aren't emailed.${skipNote}`;
    case "shipped":
      return `Mark ${count} as Shipped? Each customer gets a shipping email with their tracking link, sent one by one. Add courier and tracking numbers on an order first if you want them in its email.${skipNote}`;
    case "delivered":
      return `Mark ${count} as Delivered? Customers aren't emailed.${skipNote}`;
    case "payment_confirmed":
      return `Move ${count} back to Payment Confirmed (not packed yet)? Customers aren't emailed.${skipNote}`;
    case "cancelled": {
      // What happens to money already paid: prepaid is owed back, a COD advance is kept.
      const paid = picked.filter((order) => order.payment_status === "paid" && order.order_status !== "cancelled");
      const owed = paid.filter((order) => !isCodOrder(order)).length;
      const kept = paid.length - owed;
      const refunds =
        owed > 0
          ? ` ${plural(owed, "paid prepaid order")} will need refunding: refund, then mark each Refunded on its page.`
          : "";
      const advances =
        kept > 0
          ? ` ${plural(kept, "COD order")} ${kept === 1 ? "keeps" : "keep"} only the non-refundable advance as revenue.`
          : "";
      return `Cancel ${count}? Customers aren't emailed, so let them know yourself.${refunds}${advances}`;
    }
  }
}

function deleteText(deletable: number, picked: number) {
  const kept = picked - deletable;
  const keptNote =
    kept > 0
      ? ` The other ${plural(kept, "selected order")} ${kept === 1 ? "stays" : "stay"}: only cancelled orders whose payment failed or was rejected can be deleted.`
      : "";
  return `Permanently delete ${plural(deletable, "order")} whose payment failed? ${deletable === 1 ? "It disappears" : "They disappear"} from the orders list, the dashboard and the database, with ${deletable === 1 ? "its" : "their"} items. This can't be undone.${keptNote}`;
}

/** Only paid orders have a tax invoice (a refunded one keeps its own). */
function hasInvoice(order: AdminOrderRow) {
  return order.payment_status === "paid" || order.payment_status === "refunded";
}

/** "attachment; filename="Invoices-3-orders-2026-12-11.pdf"" → the file name. */
function downloadName(disposition: string | null) {
  return /filename="([^"]+)"/.exec(disposition ?? "")?.[1] ?? "Invoices.pdf";
}

function resultText(result: BulkUpdateResult, label: string) {
  const parts = [`${plural(result.updated, "order")} marked ${label}.`];
  if (result.unchanged > 0) parts.push(`${result.unchanged} already ${result.unchanged === 1 ? "was" : "were"}.`);
  if (result.skipped > 0) parts.push(`${result.skipped} skipped (not paid yet or cancelled).`);
  if (result.emailsQueued > 0) {
    parts.push(`${plural(result.emailsQueued, "shipping email")} queued; they go out one every few seconds.`);
  }
  return parts.join(" ");
}

/** The Orders list: tick orders, then change their status together. */
export function OrdersTable({ orders }: { orders: AdminOrderRow[] }) {
  const router = useRouter();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState<BulkOrderStatus | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);
  const [isPending, startTransition] = useTransition();
  const [downloading, setDownloading] = useState(false);

  // Orders that left this page (refresh, filter) drop out of the selection on their own.
  const picked = orders.filter((order) => selected.has(order.id));
  const allPicked = orders.length > 0 && picked.length === orders.length;
  const confirmingAction = BULK_ACTIONS.find((action) => action.status === confirming);
  const withInvoice = picked.filter(hasInvoice);
  const deletable = picked.filter(canDeleteOrder);

  function toggle(id: string) {
    setConfirming(null);
    setConfirmingDelete(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setConfirming(null);
    setConfirmingDelete(false);
    setSelected(allPicked ? new Set() : new Set(orders.map((order) => order.id)));
  }

  function clear() {
    setConfirming(null);
    setConfirmingDelete(false);
    setSelected(new Set());
  }

  /** The ticked orders' invoices, merged into one PDF and saved. */
  async function downloadInvoices() {
    setMessage(null);
    setDownloading(true);
    try {
      const res = await fetch("/admin/orders/invoices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: withInvoice.map((order) => order.id) }),
        cache: "no-store",
      });
      if (!res.ok) {
        setMessage({ tone: "error", text: (await res.text()).slice(0, 200) || "Couldn't make the invoices." });
        return;
      }
      if (!res.headers.get("content-type")?.includes("application/pdf")) {
        // signed out meanwhile: the admin check sent the login page instead
        setMessage({ tone: "error", text: "Your session has expired. Please sign in again." });
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = downloadName(res.headers.get("content-disposition"));
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 60_000);

      const count = Number(res.headers.get("x-invoice-count")) || withInvoice.length;
      const skipped = picked.length - count;
      setMessage({
        tone: "ok",
        text: `Downloaded ${plural(count, "invoice")} in one PDF.${
          skipped > 0 ? ` ${plural(skipped, "selected order")} ${skipped === 1 ? "has" : "have"} no invoice (not paid yet).` : ""
        }`,
      });
    } catch {
      setMessage({ tone: "error", text: "Couldn't download the invoices. Check your connection and try again." });
    } finally {
      setDownloading(false);
    }
  }

  function apply(status: BulkOrderStatus, label: string) {
    const ids = picked.map((order) => order.id);
    setMessage(null);
    startTransition(async () => {
      const result = await bulkUpdateOrderStatus(ids, status);
      if (result.error) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      setMessage({ tone: "ok", text: resultText(result, label) });
      setSelected(new Set());
      setConfirming(null);
      router.refresh();
    });
  }

  /** Deletes the ticked orders that may be deleted (the server checks each one again). */
  function remove() {
    const ids = deletable.map((order) => order.id);
    const asked = picked.length;
    setMessage(null);
    startTransition(async () => {
      const result = await deleteFailedOrders(ids);
      if (result.error) {
        setMessage({ tone: "error", text: result.error });
        return;
      }
      const kept = asked - result.deleted;
      setMessage({
        tone: "ok",
        text: `${plural(result.deleted, "order")} deleted.${kept > 0 ? ` ${kept} kept (not a failed, cancelled order).` : ""}`,
      });
      setSelected(new Set());
      setConfirmingDelete(false);
      router.refresh();
    });
  }

  return (
    <div className={cn(picked.length > 0 && "pb-44 lg:pb-32")}>
      {message && (
        <p
          role="status"
          className={cn(
            "mt-4 rounded-xl px-4 py-3 text-sm",
            message.tone === "ok" ? "bg-success/10 text-success" : "bg-danger/10 text-danger"
          )}
        >
          {message.text}
        </p>
      )}

      <div className="mt-4 overflow-hidden rounded-2xl border border-border">
        <div className="flex items-center gap-3 border-b border-border bg-muted px-3 py-2 sm:px-4">
          <label className="-m-2 flex flex-none cursor-pointer items-center p-2">
            <input
              type="checkbox"
              checked={allPicked}
              ref={(box) => {
                if (box) box.indeterminate = picked.length > 0 && !allPicked;
              }}
              onChange={toggleAll}
              aria-label="Select all orders on this page"
              className="h-5 w-5 cursor-pointer accent-foreground"
            />
          </label>
          <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:hidden">
            {picked.length > 0 ? `${picked.length} selected` : "Select all"}
          </span>
          <div
            className={cn(
              "hidden flex-1 gap-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground sm:grid",
              COLUMNS
            )}
          >
            <span>Order</span>
            <span>Customer</span>
            <span>Date</span>
            <span>Total</span>
            <span>Type</span>
            <span>Payment</span>
            <span>Status</span>
          </div>
        </div>

        <ul className="divide-y divide-border">
          {orders.map((order) => {
            const isPicked = selected.has(order.id);
            const due = codDue(order);
            return (
              <li
                key={order.id}
                className={cn(
                  "flex items-center gap-3 px-3 transition-colors sm:px-4",
                  isPicked ? "bg-accent/20" : "hover:bg-muted/70"
                )}
              >
                <label className="-m-2 flex flex-none cursor-pointer items-center p-2">
                  <input
                    type="checkbox"
                    checked={isPicked}
                    onChange={() => toggle(order.id)}
                    aria-label={`Select order ${order.order_number}`}
                    className="h-5 w-5 cursor-pointer accent-foreground"
                  />
                </label>

                <Link href={`/admin/orders/${order.id}`} className="min-w-0 flex-1 py-3.5">
                  {/* phone */}
                  <div className="sm:hidden">
                    <div className="flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="font-semibold">{order.order_number}</p>
                        <p className="truncate text-sm text-muted-foreground">
                          {order.full_name} · {formatDate(order.created_at)}
                        </p>
                      </div>
                      <p className="flex-none font-semibold">{formatPrice(order.total)}</p>
                    </div>
                    <div className="mt-2 flex flex-wrap items-center gap-1.5">
                      <PaymentTypeBadge type={order.payment_type} />
                      <PaymentBadge status={order.payment_status} />
                      <OrderStatusBadge status={order.order_status} />
                      {due > 0 && <span className="text-xs font-semibold">{formatPrice(due)} to collect</span>}
                    </div>
                  </div>

                  {/* tablet and up */}
                  <div className={cn("hidden items-center gap-3 text-sm sm:grid", COLUMNS)}>
                    <span className="truncate font-semibold">{order.order_number}</span>
                    <span className="min-w-0">
                      <span className="block truncate">{order.full_name}</span>
                      {order.city && <span className="block truncate text-xs text-muted-foreground">{order.city}</span>}
                    </span>
                    <span className="text-muted-foreground">{formatDate(order.created_at)}</span>
                    <span className="font-semibold">{formatPrice(order.total)}</span>
                    <span className="min-w-0">
                      <PaymentTypeBadge type={order.payment_type} />
                      {due > 0 && (
                        <span className="mt-1 block truncate text-xs text-muted-foreground" title="Cash to collect on delivery">
                          {formatPrice(due)} due
                        </span>
                      )}
                    </span>
                    <span>
                      <PaymentBadge status={order.payment_status} />
                    </span>
                    <span>
                      <OrderStatusBadge status={order.order_status} />
                    </span>
                  </div>
                </Link>
              </li>
            );
          })}
        </ul>
      </div>

      {picked.length > 0 && (
        <div className="pointer-events-none fixed inset-x-0 bottom-[4.75rem] z-50 px-3 lg:bottom-6 lg:left-56 lg:px-6">
          <div
            role="region"
            aria-label="Change selected orders"
            className="glass-menu pointer-events-auto mx-auto max-w-4xl rounded-2xl p-3 text-white sm:p-4"
          >
            {confirmingDelete ? (
              <div>
                <p className="text-sm leading-relaxed text-white/90">{deleteText(deletable.length, picked.length)}</p>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirmingDelete(false)}
                    disabled={isPending}
                    className="h-10 rounded-full px-4 text-xs font-semibold uppercase tracking-wide text-white/80 hover:bg-white/10 disabled:opacity-40"
                  >
                    Back
                  </button>
                  <button
                    type="button"
                    onClick={remove}
                    disabled={isPending}
                    className="h-10 rounded-full bg-danger px-5 text-xs font-semibold uppercase tracking-wide text-white disabled:opacity-60"
                  >
                    {isPending ? "Deleting…" : `Yes, delete ${plural(deletable.length, "order")}`}
                  </button>
                </div>
              </div>
            ) : confirmingAction ? (
              <div>
                <p className="text-sm leading-relaxed text-white/90">{confirmText(confirmingAction.status, picked)}</p>
                <div className="mt-3 flex flex-wrap justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setConfirming(null)}
                    disabled={isPending}
                    className="h-10 rounded-full px-4 text-xs font-semibold uppercase tracking-wide text-white/80 hover:bg-white/10 disabled:opacity-40"
                  >
                    Back
                  </button>
                  {picked.some((order) => canMove(order, confirmingAction.status)) && (
                    <button
                      type="button"
                      onClick={() => apply(confirmingAction.status, confirmingAction.label)}
                      disabled={isPending}
                      className={cn(
                        "h-10 rounded-full px-5 text-xs font-semibold uppercase tracking-wide disabled:opacity-60",
                        confirmingAction.status === "cancelled"
                          ? "bg-danger text-white"
                          : "bg-accent text-accent-foreground"
                      )}
                    >
                      {isPending
                        ? "Updating…"
                        : confirmingAction.status === "cancelled"
                          ? `Yes, cancel ${plural(picked.length, "order")}`
                          : `Yes, mark ${confirmingAction.label}`}
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <p className="mr-auto flex items-center gap-3 text-sm font-semibold">
                  {picked.length} selected
                  <button
                    type="button"
                    onClick={clear}
                    className="text-xs font-semibold uppercase tracking-wide text-white/60 underline underline-offset-4 hover:text-white"
                  >
                    Clear
                  </button>
                </p>
                <button
                  type="button"
                  onClick={downloadInvoices}
                  disabled={downloading || withInvoice.length === 0}
                  title={withInvoice.length === 0 ? "Only paid orders have invoices" : "One PDF with all their invoices"}
                  className="h-9 rounded-full bg-white/10 px-3.5 text-xs font-semibold uppercase tracking-wide text-white transition-colors hover:bg-white/20 disabled:opacity-40"
                >
                  {downloading
                    ? "Preparing…"
                    : `⬇ ${withInvoice.length === picked.length ? "Invoices" : `${withInvoice.length} ${withInvoice.length === 1 ? "Invoice" : "Invoices"}`}`}
                </button>
                <span aria-hidden className="mx-1 hidden h-5 w-px bg-white/20 sm:inline-block" />
                <span className="hidden text-xs font-semibold uppercase tracking-wide text-white/50 sm:inline">
                  Mark as
                </span>
                {BULK_ACTIONS.map((action) => (
                  <button
                    key={action.status}
                    type="button"
                    onClick={() => setConfirming(action.status)}
                    className={cn(
                      "h-9 rounded-full px-3.5 text-xs font-semibold uppercase tracking-wide transition-colors",
                      action.status === "shipped"
                        ? "bg-accent text-accent-foreground hover:opacity-90"
                        : "bg-white/10 text-white hover:bg-white/20"
                    )}
                  >
                    {action.label}
                  </button>
                ))}
                {deletable.length > 0 && (
                  <>
                    <span aria-hidden className="mx-1 hidden h-5 w-px bg-white/20 sm:inline-block" />
                    <button
                      type="button"
                      onClick={() => {
                        setConfirming(null);
                        setConfirmingDelete(true);
                      }}
                      title="Only cancelled orders whose payment failed or was rejected"
                      className="h-9 rounded-full bg-danger px-3.5 text-xs font-semibold uppercase tracking-wide text-white transition-opacity hover:opacity-90"
                    >
                      {deletable.length === picked.length ? "Delete" : `Delete ${deletable.length}`}
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
