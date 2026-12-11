import "server-only";
import { buildInvoice, type Invoice, type InvoiceSeller } from "@/lib/invoice/build";
import { BUSINESS_NAME, GSTIN, SITE_NAME, SITE_URL } from "@/lib/seo/site";
import { createAdminClient } from "@/lib/supabase/admin";
import { STORE_EMAIL } from "@/lib/utils/contact-links";
import { getSettings } from "@/services/settings";
import type { OrderWithItems } from "@/types";

// GST tax invoices: who's selling (from Settings) and the invoice itself for an order.
// The PDF is drawn by lib/invoice/pdf.ts; the number comes from the database (0025_invoices.sql).

/** Only paid orders have an invoice (a refunded one keeps its own, marked cancelled). */
export function invoiceable(order: Pick<OrderWithItems, "payment_status">) {
  return order.payment_status === "paid" || order.payment_status === "refunded";
}

/** False until 0025_invoices.sql has been run (the order has no invoice columns yet). */
export function invoicesReady(order: Pick<OrderWithItems, "invoice_number">) {
  return order.invoice_number !== undefined;
}

/** What a customer can download: the invoice for a paid order that hasn't been cancelled. */
export function customerCanDownloadInvoice(
  order: Pick<OrderWithItems, "payment_status" | "order_status" | "invoice_number">
) {
  return order.payment_status === "paid" && order.order_status !== "cancelled" && invoicesReady(order);
}

/** House of Yaal, trading as Custom Drip Chennai, at the address set in Admin → Settings. */
export async function getInvoiceSeller(): Promise<InvoiceSeller> {
  const settings = await getSettings();
  let address = settings.invoice_address?.trim() || "";

  // Not set yet: the ship-from address in Labels, else just the city.
  if (!address) {
    const { data } = await createAdminClient()
      .from("shipping_settings")
      .select("from_address")
      .eq("id", 1)
      .maybeSingle();
    address = (data?.from_address as string | null | undefined)?.trim() || "Chennai, Tamil Nadu, India";
  }

  return {
    legalName: BUSINESS_NAME,
    tradeName: SITE_NAME,
    gstin: GSTIN,
    address,
    email: STORE_EMAIL,
    website: new URL(SITE_URL).host,
  };
}

/**
 * The invoice for a paid order. The database numbers an order the moment it's paid; if one
 * somehow slipped through without a number, it's given one now. Null if the order isn't paid,
 * or 0025_invoices.sql hasn't been run.
 */
export async function getInvoiceForOrder(order: OrderWithItems, seller?: InvoiceSeller): Promise<Invoice | null> {
  if (!invoiceable(order) || !invoicesReady(order)) return null;

  let invoiced = order;
  if (!order.invoice_number) {
    const { data, error } = await createAdminClient().rpc("assign_invoice_number", { p_order_id: order.id });
    if (error || typeof data !== "string" || !data) return null;
    invoiced = { ...order, invoice_number: data, invoice_date: order.paid_at ?? new Date().toISOString() };
  }

  return buildInvoice(invoiced, seller ?? (await getInvoiceSeller()));
}

/** The invoices of several orders (unpaid ones have none and are left out), in invoice-number order. */
export async function getInvoicesForOrders(orders: OrderWithItems[]): Promise<Invoice[]> {
  const seller = await getInvoiceSeller();
  // one at a time, earliest payment first: an order still without a number gets the next one
  const paid = orders
    .filter(invoiceable)
    .sort((a, b) => (a.paid_at ?? a.created_at).localeCompare(b.paid_at ?? b.created_at));
  const invoices: Invoice[] = [];
  for (const order of paid) {
    const invoice = await getInvoiceForOrder(order, seller);
    if (invoice) invoices.push(invoice);
  }
  return invoices.sort((a, b) => a.number.localeCompare(b.number));
}
