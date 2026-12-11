import { invoicePdfResponse } from "@/lib/invoice/pdf";
import { customerCanDownloadInvoice, getInvoiceForOrder } from "@/services/invoices";
import { getOrderByTrackingToken } from "@/services/orders";

/**
 * The customer's GST tax invoice as a PDF. Like the tracking page itself, the secret tracking
 * token is the proof that this is their order. Only paid orders that haven't been cancelled.
 */
export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const order = await getOrderByTrackingToken(token);
  const invoice = order && customerCanDownloadInvoice(order) ? await getInvoiceForOrder(order) : null;

  if (!invoice) {
    return new Response("This invoice isn't available. It's ready once your payment is confirmed.", {
      status: 404,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return invoicePdfResponse(invoice);
}
