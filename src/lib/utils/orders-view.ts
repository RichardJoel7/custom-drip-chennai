import type { OrderStatus, PaymentStatus } from "@/types";

/** Remembers the Orders page's "Show 10 / 20 / 50 / 200 / All" between visits. */
export const ORDERS_SIZE_COOKIE = "cdc_orders_size";

/**
 * Only a cancelled order whose payment failed or was rejected can be deleted: no money was taken,
 * so there's no sale, invoice or refund to keep. The database holds to the same rule (0027).
 */
export function canDeleteOrder(order: { order_status: OrderStatus; payment_status: PaymentStatus }) {
  return order.order_status === "cancelled" && (order.payment_status === "failed" || order.payment_status === "rejected");
}
