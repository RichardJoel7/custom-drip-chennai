import { invoicePdfResponse } from "@/lib/invoice/pdf";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { getInvoiceForOrder, invoiceable, invoicesReady } from "@/services/invoices";
import { getOrderByIdForAdmin } from "@/services/orders";

const text = (message: string, status: number) =>
  new Response(message, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });

/** Admin: any paid order's GST tax invoice as a PDF (a cancelled one is marked as such). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  await requireAdmin();
  const { id } = await params;
  const order = await getOrderByIdForAdmin(id);

  if (!order) return text("Order not found.", 404);
  if (!invoicesReady(order)) return text("Invoices aren't set up yet: run 0025_invoices.sql in Supabase.", 409);
  if (!invoiceable(order)) return text("No invoice yet: this order hasn't been paid.", 404);

  const invoice = await getInvoiceForOrder(order);
  if (!invoice) return text("Couldn't number this invoice. Please try again.", 500);
  return invoicePdfResponse(invoice);
}
