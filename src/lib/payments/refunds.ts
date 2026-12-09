import { isCodOrder, paidOnlineAmount } from "@/lib/payments/cod";
import { PAYMENT_STATUS_LABELS, type Order } from "@/types";

// Cancellations, refunds and what counts as revenue (client-safe).
//
// Prepaid orders can be cancelled within PREPAID_CANCEL_HOURS of being placed for a full refund.
// Cash on Delivery orders keep what was paid online (the COD charge plus the advance): it's
// non-refundable, even if the order is cancelled or the parcel is refused.

/** How long after placing a prepaid order the customer can cancel it for a full refund. */
export const PREPAID_CANCEL_HOURS = 6;

type OrderMoney = Pick<Order, "total" | "payment_status" | "order_status" | "payment_type" | "cod_amount">;

/**
 * What an order adds to revenue: a paid order's whole total (a COD order's cash-on-delivery part
 * included). Once cancelled, a prepaid order adds nothing (its money is owed back) and a COD order
 * only the advance it paid online. Unpaid and refunded orders add nothing.
 */
export function revenueOf(order: OrderMoney): number {
  if (order.payment_status !== "paid") return 0;
  if (order.order_status !== "cancelled") return Number(order.total);
  return isCodOrder(order) ? paidOnlineAmount(order) : 0;
}

/** A cancelled prepaid order still marked paid: this much is owed back to the customer. */
export function refundDue(order: OrderMoney): number {
  return order.payment_status === "paid" && order.order_status === "cancelled" && !isCodOrder(order)
    ? paidOnlineAmount(order)
    : 0;
}

/** The end of a prepaid order's free-cancellation window. */
export function cancelDeadline(order: Pick<Order, "created_at">): Date {
  return new Date(new Date(order.created_at).getTime() + PREPAID_CANCEL_HOURS * 60 * 60_000);
}

/** The payment status as the customer sees it (Track and My Orders). */
export function customerPaymentLabel(order: OrderMoney): string {
  if (order.payment_status === "paid") {
    const cancelled = order.order_status === "cancelled";
    if (isCodOrder(order)) {
      if (cancelled) return "Advance non-refundable";
      return order.order_status === "delivered" ? "Paid" : "Advance paid";
    }
    if (cancelled) return "Refund in progress";
  }
  return PAYMENT_STATUS_LABELS[order.payment_status];
}
