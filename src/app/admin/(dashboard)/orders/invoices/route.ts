import { invoiceFileName, invoicesPdfResponse } from "@/lib/invoice/pdf";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { getInvoicesForOrders, invoicesReady } from "@/services/invoices";
import { getOrdersByIdsForAdmin } from "@/services/orders";

/** How many orders' invoices one merged PDF can hold. */
const MAX_ORDERS = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/**
 * Admin: the invoices of the orders ticked on the Orders page, merged into one PDF. The Orders
 * page POSTs { ids: [...] } (hundreds of ids don't fit in a link); ?ids=a,b,c works for a few.
 * Orders that aren't paid have no invoice and are left out.
 */
export async function POST(request: Request) {
  await requireAdmin();
  const body = (await request.json().catch(() => null)) as { ids?: unknown } | null;
  return mergedInvoices(Array.isArray(body?.ids) ? body.ids : []);
}

export async function GET(request: Request) {
  await requireAdmin();
  return mergedInvoices((new URL(request.url).searchParams.get("ids") ?? "").split(","));
}

async function mergedInvoices(raw: unknown[]) {
  const ids = [
    ...new Set(raw.filter((id): id is string => typeof id === "string").map((id) => id.trim())),
  ].filter((id) => UUID.test(id));
  if (ids.length === 0) return text("Select some orders first.", 400);
  if (ids.length > MAX_ORDERS) return text(`Select up to ${MAX_ORDERS} orders at a time.`, 400);

  const orders = await getOrdersByIdsForAdmin(ids);
  if (orders.length > 0 && !orders.every(invoicesReady)) {
    return text("Invoices aren't set up yet: run 0025_invoices.sql in Supabase.", 409);
  }
  const invoices = await getInvoicesForOrders(orders);
  if (invoices.length === 0) return text("None of the selected orders has an invoice: only paid orders do.", 404);

  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  const fileName = invoices.length === 1 ? invoiceFileName(invoices[0]) : `Invoices-${invoices.length}-orders-${today}.pdf`;
  return invoicesPdfResponse(invoices, fileName);
}
