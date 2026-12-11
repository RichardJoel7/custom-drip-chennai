import "server-only";
import type { Transporter } from "nodemailer";
import { getEmailFrom } from "@/lib/email/gmail";
import { dueOnDelivery, isCodOrder, paidOnlineAmount } from "@/lib/payments/cod";
import { formatPrice } from "@/lib/utils/format";
import type { Order } from "@/types";

// The emails customers get about their order. They're sent through the queue in
// src/services/email-queue.ts (one at a time, a few seconds apart), never straight from a click.

const siteUrl = process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000";

export type OrderEmailKind = "payment_confirmed" | "shipped";

export type NotifiableOrder = Pick<
  Order,
  | "id"
  | "order_number"
  | "email"
  | "full_name"
  | "total"
  | "tracking_token"
  | "courier_name"
  | "courier_tracking_number"
  // Cash on Delivery (0023): absent before it's run
  | "payment_type"
  | "cod_amount"
  // GST invoices (0025): absent before it's run
  | "invoice_number"
>;

/** Customer-typed text (names, courier details) going into an HTML email. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function emailShell(heading: string, bodyHtml: string): string {
  return `
    <div style="font-family: Arial, Helvetica, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 24px; color: #0a0a0a;">
      <p style="font-weight: 800; letter-spacing: 0.04em; font-size: 18px; margin: 0 0 28px; text-transform: uppercase;">
        Custom Drip Chennai
      </p>
      <h1 style="font-size: 20px; margin: 0 0 16px;">${heading}</h1>
      ${bodyHtml}
      <p style="margin-top: 32px; font-size: 12px; color: #6b6b6b;">
        Questions about your order? Message us on Instagram — we reply fastest there.
      </p>
    </div>
  `;
}

function trackButton(trackingToken: string, label = "Track Your Order"): string {
  const url = `${siteUrl}/track/${trackingToken}`;
  return `<p style="margin-top: 24px;">
    <a href="${url}" style="display: inline-block; background: #0a0a0a; color: #ffffff; padding: 12px 24px; text-decoration: none; font-weight: 700; letter-spacing: 0.02em; text-transform: uppercase; font-size: 13px;">
      ${label}
    </a>
  </p>`;
}

/** The tax invoice PDF, once the order has its invoice number. */
function invoiceLink(order: NotifiableOrder): { text: string[]; html: string } {
  if (!order.invoice_number) return { text: [], html: "" };
  const url = `${siteUrl}/track/${order.tracking_token}/invoice`;
  return {
    text: [`Download your tax invoice: ${url}`, ``],
    html: `<p style="font-size: 13px;"><a href="${url}" style="color: #0a0a0a;">Download your tax invoice (PDF)</a></p>`,
  };
}

function paymentConfirmedEmail(order: NotifiableOrder) {
  const trackUrl = `${siteUrl}/track/${order.tracking_token}`;
  const name = escapeHtml(order.full_name);
  if (isCodOrder(order)) return codConfirmedEmail(order, trackUrl, name);
  return {
    subject: `Payment confirmed — Order ${order.order_number}`,
    text: [
      `Hi ${order.full_name},`,
      ``,
      `We've confirmed your payment of ${formatPrice(order.total)} for order ${order.order_number}.`,
      `Your tee will be printed and shipped within 3-7 business days. We'll email you again as soon as it ships.`,
      ``,
      `Track your order: ${trackUrl}`,
      ``,
      ...invoiceLink(order).text,
      `Questions? Message us on Instagram — we reply fastest there.`,
    ].join("\n"),
    html: emailShell(
      "Payment Confirmed ✓",
      `
        <p>Hi ${name},</p>
        <p>We've confirmed your payment of <strong>${formatPrice(order.total)}</strong> for order
        <strong>${escapeHtml(order.order_number)}</strong>.</p>
        <p>Your tee will be printed and shipped within <strong>3–7 business days</strong>. We'll email you
        again as soon as it ships.</p>
        ${trackButton(order.tracking_token)}
        ${invoiceLink(order).html}
      `
    ),
  };
}

/** Cash on Delivery: the advance is paid, the rest is due when the parcel arrives. */
function codConfirmedEmail(order: NotifiableOrder, trackUrl: string, name: string) {
  const advance = formatPrice(paidOnlineAmount(order));
  const due = formatPrice(dueOnDelivery(order));
  return {
    subject: `Order confirmed — ${order.order_number} (Cash on Delivery)`,
    text: [
      `Hi ${order.full_name},`,
      ``,
      `We've received your COD advance of ${advance} for order ${order.order_number}, so your order is confirmed.`,
      `Please keep ${due} ready to pay when it's delivered.`,
      `The advance is non-refundable, even if the order is cancelled or the parcel is refused.`,
      `Your tee will be printed and shipped within 3-7 business days. We'll email you again as soon as it ships.`,
      ``,
      `Track your order: ${trackUrl}`,
      ``,
      ...invoiceLink(order).text,
      `Questions? Message us on Instagram — we reply fastest there.`,
    ].join("\n"),
    html: emailShell(
      "Order Confirmed ✓",
      `
        <p>Hi ${name},</p>
        <p>We've received your COD advance of <strong>${advance}</strong> for order
        <strong>${escapeHtml(order.order_number)}</strong>, so your order is confirmed.</p>
        <p style="background: #f4f4f4; padding: 12px 16px;">Pay on delivery: <strong>${due}</strong><br />
        <span style="font-size: 13px; color: #6b6b6b;">Please keep this ready when your parcel arrives.</span></p>
        <p style="font-size: 13px; color: #6b6b6b;">The advance of ${advance} is non-refundable, even if the order is
        cancelled or the parcel is refused.</p>
        <p>Your tee will be printed and shipped within <strong>3–7 business days</strong>. We'll email you
        again as soon as it ships.</p>
        ${trackButton(order.tracking_token)}
        ${invoiceLink(order).html}
      `
    ),
  };
}

function shippedEmail(order: NotifiableOrder) {
  const trackUrl = `${siteUrl}/track/${order.tracking_token}`;
  // Cash on Delivery: remind them what to keep ready for the courier
  const due = isCodOrder(order) ? formatPrice(dueOnDelivery(order)) : null;
  return {
    subject: `Your order has shipped — ${order.order_number}`,
    text: [
      `Hi ${order.full_name},`,
      ``,
      `Order ${order.order_number} is on its way!`,
      order.courier_name ? `Courier: ${order.courier_name}` : null,
      order.courier_tracking_number ? `Tracking Number: ${order.courier_tracking_number}` : null,
      due ? `Cash on Delivery: please keep ${due} ready to pay when it arrives.` : null,
      ``,
      `Track your shipment: ${trackUrl}`,
      ``,
      `Questions? Message us on Instagram — we reply fastest there.`,
    ]
      .filter((line) => line !== null)
      .join("\n"),
    html: emailShell(
      "Your Order Has Shipped 📦",
      `
        <p>Hi ${escapeHtml(order.full_name)},</p>
        <p>Order <strong>${escapeHtml(order.order_number)}</strong> is on its way!</p>
        ${order.courier_name ? `<p>Courier: <strong>${escapeHtml(order.courier_name)}</strong></p>` : ""}
        ${
          order.courier_tracking_number
            ? `<p>Tracking Number: <strong>${escapeHtml(order.courier_tracking_number)}</strong></p>`
            : ""
        }
        ${
          due
            ? `<p style="background: #f4f4f4; padding: 12px 16px;">Pay on delivery: <strong>${due}</strong><br />
        <span style="font-size: 13px; color: #6b6b6b;">Cash on Delivery — please keep this ready when your parcel arrives.</span></p>`
            : ""
        }
        ${trackButton(order.tracking_token, "Track Your Shipment")}
      `
    ),
  };
}

/** Sends one order email now. Throws when Gmail refuses it, so the queue can retry or give up. */
export async function deliverOrderEmail(
  transporter: Transporter,
  kind: OrderEmailKind,
  order: NotifiableOrder
): Promise<void> {
  const content = kind === "shipped" ? shippedEmail(order) : paymentConfirmedEmail(order);
  await transporter.sendMail({ from: getEmailFrom(), to: order.email, ...content });
}
