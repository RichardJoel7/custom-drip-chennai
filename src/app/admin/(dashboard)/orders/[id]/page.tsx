import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { CustomItemCard } from "@/components/admin/custom-item-card";
import { OrderStatusSelect } from "@/components/admin/order-status-select";
import { customDetailsOf } from "@/lib/custom/order-item";
import { OnlinePaymentPanel } from "@/components/admin/online-payment-panel";
import { PaymentVerificationPanel } from "@/components/admin/payment-verification-panel";
import { RefundPanel } from "@/components/admin/refund-panel";
import { ShipmentForm } from "@/components/admin/shipment-form";
import { LinkButton } from "@/components/ui/button";
import { dueOnDelivery, isCodOrder, paidOnlineAmount } from "@/lib/payments/cod";
import { formatDateTime, formatPrice } from "@/lib/utils/format";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { invoiceable, invoicesReady } from "@/services/invoices";
import { getOrderByIdForAdmin } from "@/services/orders";
import type { OrderWithItems } from "@/types";

export const metadata: Metadata = { title: "Order Details" };

export default async function AdminOrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireAdmin();
  const { id } = await params;
  const order = await getOrderByIdForAdmin(id);

  if (!order) notFound();

  const cod = isCodOrder(order);
  const codFee = Number(order.cod_fee ?? 0);
  const paidOnline = formatPrice(paidOnlineAmount(order));
  const cancelled = order.order_status === "cancelled";
  const refunded = order.payment_status === "refunded";

  // What cancelling does to the money: prepaid is owed back, a COD advance is kept.
  const cancelWarning =
    order.payment_status === "paid" && !cancelled
      ? cod
        ? `Cancel ${order.order_number}? The ${paidOnline} COD advance is non-refundable, so only that stays in revenue.`
        : `Cancel ${order.order_number}? It stops counting as revenue. Refund ${paidOnline} to the customer, then click "Mark as Refunded".`
      : undefined;

  return (
    <div className="max-w-xl">
      <Link href="/admin/orders" className="text-sm text-muted-foreground underline underline-offset-4">
        ← Back to Orders
      </Link>

      <div className="mt-2 flex items-center justify-between">
        <h1 className="font-display text-3xl tracking-wide">{order.order_number}</h1>
        <span className="text-sm text-muted-foreground">{formatDateTime(order.created_at)}</span>
      </div>

      <div className="mt-6 space-y-4">
        {order.payment_method === "cashfree" ? (
          <OnlinePaymentPanel
            orderId={order.id}
            paymentStatus={order.payment_status}
            method={order.gateway_payment_method ?? null}
            paymentId={order.gateway_payment_id ?? null}
            bankReference={order.gateway_bank_reference ?? null}
            paidAt={order.paid_at ?? null}
            amount={paidOnlineAmount(order)}
            cod={cod}
          />
        ) : (
          <PaymentVerificationPanel
            orderId={order.id}
            paymentStatus={order.payment_status}
            upiTransactionId={order.upi_transaction_id ?? ""}
          />
        )}

        {cancelled && (order.payment_status === "paid" || refunded) && (
          <RefundPanel
            orderId={order.id}
            state={refunded ? "refunded" : cod ? "kept" : "due"}
            amount={paidOnlineAmount(order)}
            online={order.payment_method === "cashfree"}
            refundedAt={order.refunded_at ?? null}
          />
        )}

        {cod && !cancelled && <CodPanel order={order} />}

        <div className="border border-border p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Customer</p>
          <p className="mt-1 font-semibold">{order.full_name}</p>
          <p className="text-sm">{order.mobile_number}</p>
          {order.email && <p className="text-sm text-muted-foreground">{order.email}</p>}
          {order.instagram_username && (
            <p className="text-sm text-muted-foreground">@{order.instagram_username}</p>
          )}
        </div>

        <div className="border border-border p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Shipping</p>
          <p className="mt-1 text-sm">
            {order.address_line1}
            {order.address_line2 ? `, ${order.address_line2}` : ""}
          </p>
          {order.area && <p className="text-sm">{order.area}</p>}
          <p className="text-sm">
            {order.city}, {order.state} {order.pincode}
          </p>
          {order.order_notes && (
            <p className="mt-2 text-sm text-muted-foreground">Note: {order.order_notes}</p>
          )}
        </div>

        <div className="border border-border p-4">
          <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Products
          </p>
          <div className="space-y-2">
            {order.order_items.map((item) => {
              const details = customDetailsOf(item);
              if (details) {
                return <CustomItemCard key={item.id} item={item} details={details} orderNumber={order.order_number} />;
              }
              return (
                <div key={item.id} className="flex items-center justify-between text-sm">
                  <span>
                    {item.product_name}
                    <span className="text-muted-foreground">
                      {" "}
                      · {item.color} / {item.size} · Qty {item.quantity}
                    </span>
                  </span>
                  <span className="font-semibold">{formatPrice(item.line_total)}</span>
                </div>
              );
            })}
          </div>
          <div className="mt-3 space-y-1 border-t border-border pt-3 text-sm">
            <div className="flex justify-between">
              <span className="text-muted-foreground">Subtotal</span>
              <span>{formatPrice(order.subtotal)}</span>
            </div>
            {order.coupon_code && Number(order.discount_amount) > 0 && (
              <div className="flex justify-between text-success">
                <span>Coupon {order.coupon_code}</span>
                <span>−{formatPrice(Number(order.discount_amount))}</span>
              </div>
            )}
            <div className="flex justify-between">
              <span className="text-muted-foreground">Shipping</span>
              <span>{order.shipping_fee === 0 ? "FREE" : formatPrice(order.shipping_fee)}</span>
            </div>
            {cod && codFee > 0 && (
              <div className="flex justify-between">
                <span className="text-muted-foreground">COD charge</span>
                <span>{formatPrice(codFee)}</span>
              </div>
            )}
            <div className="flex justify-between text-base font-bold">
              <span>Total</span>
              <span>{formatPrice(order.total)}</span>
            </div>
            {cod && (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Paid online (advance)</span>
                  <span>{formatPrice(paidOnlineAmount(order))}</span>
                </div>
                {!cancelled && (
                  <div className="flex justify-between font-semibold">
                    <span>Collect on delivery</span>
                    <span>{formatPrice(dueOnDelivery(order))}</span>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {invoiceable(order) && <InvoicePanel order={order} />}

        <div className="border border-border p-4">
          <OrderStatusSelect
            orderId={order.id}
            currentStatus={order.order_status}
            cancelWarning={cancelWarning}
            lockedReason={refunded ? "This order was refunded, so it stays cancelled." : undefined}
          />
        </div>

        <ShipmentForm
          orderId={order.id}
          courierName={order.courier_name}
          courierTrackingNumber={order.courier_tracking_number}
          packageWeightG={order.package_weight_g ?? null}
          labelsReady={"label_printed_at" in order}
        />

        <div className="border border-border p-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Customer Tracking Link
          </p>
          <p className="mt-1 break-all font-mono text-xs text-muted-foreground">
            /track/{order.tracking_token}
          </p>
        </div>
      </div>
    </div>
  );
}

/** The order's GST tax invoice: its number and the PDF. */
function InvoicePanel({ order }: { order: OrderWithItems }) {
  if (!invoicesReady(order)) {
    return (
      <div className="border border-border p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tax Invoice</p>
        <p className="mt-1 text-sm">
          Run <b>0025_invoices.sql</b> in the Supabase SQL Editor to turn on GST invoices.
        </p>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border border-border p-4">
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Tax Invoice</p>
        <p className="mt-1 font-semibold">{order.invoice_number ?? "Numbered when downloaded"}</p>
        {order.invoice_date && <p className="text-sm text-muted-foreground">{formatDateTime(order.invoice_date)}</p>}
        {order.order_status === "cancelled" && (
          <p className="mt-1 text-sm text-muted-foreground">Order cancelled: the PDF is marked as cancelled.</p>
        )}
      </div>
      <LinkButton href={`/admin/orders/${order.id}/invoice`} download variant="outline" size="sm">
        Download Invoice
      </LinkButton>
    </div>
  );
}

/** Cash on Delivery: what the courier (Shiprocket) collects, and where the order stands. */
function CodPanel({ order }: { order: OrderWithItems }) {
  const due = formatPrice(dueOnDelivery(order));
  const advance = formatPrice(paidOnlineAmount(order));
  const paid = order.payment_status === "paid";
  const delivered = order.order_status === "delivered";
  return (
    <div className="border border-foreground! p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Cash on Delivery</p>
      <div className="mt-1 flex items-baseline justify-between gap-3">
        <span className="font-semibold">{delivered ? "Collected on delivery" : "Collect on delivery"}</span>
        <span className="font-display text-2xl tracking-wide">{due}</span>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        {paid ? `Advance of ${advance} paid online` : `Advance of ${advance} not paid yet`}
        {Number(order.cod_fee) > 0 && <> (includes the {formatPrice(Number(order.cod_fee))} COD charge)</>}.
      </p>
      {paid && (order.order_status === "payment_confirmed" || order.order_status === "packed") && (
        <p className="mt-2 text-sm">
          Book it on Shiprocket as <b>COD</b> with a collectable amount of <b>{due}</b>, then add the courier and AWB
          number below.
        </p>
      )}
      {order.order_status === "shipped" && (
        <p className="mt-2 text-sm">Mark it Delivered once Shiprocket shows it delivered and the cash collected.</p>
      )}
    </div>
  );
}
