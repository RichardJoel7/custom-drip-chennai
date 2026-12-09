import type { Metadata } from "next";
import { PREPAID_CANCEL_HOURS } from "@/lib/payments/refunds";
import { getSettings } from "@/services/settings";

export const metadata: Metadata = {
  title: "Returns & Exchange",
  description: "Returns, exchange, cancellation and refund policy for Custom Drip Chennai.",
  alternates: { canonical: "/returns" },
};

export default async function ReturnsPage() {
  const settings = await getSettings();

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:py-16">
      <h1 className="font-display text-4xl tracking-wide sm:text-5xl">RETURNS & EXCHANGE</h1>

      <div className="mt-8 space-y-6 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Made to Order</h2>
          <p>
            Every Custom Drip Chennai tee is printed specifically for your order, so we&apos;re
            unable to accept returns for a change of mind.
          </p>
        </section>

        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Cancellations & Refunds</h2>
          <p>
            You can cancel a prepaid order within {PREPAID_CANCEL_HOURS} hours of placing it for a full refund —
            message us on Instagram with your order number. After {PREPAID_CANCEL_HOURS} hours your tee goes into
            production, so the order can&apos;t be cancelled.
          </p>
          {settings.cod_enabled && (
            <p className="mt-2">
              For Cash on Delivery orders, the amount paid online when you order (the COD charge and the advance) is
              non-refundable, including if the order is cancelled or the parcel is refused at delivery.
            </p>
          )}
          <p className="mt-2">Refunds go back to your original payment method, usually within 5–7 business days.</p>
        </section>

        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Damaged or Wrong Item</h2>
          <p>
            If your order arrives damaged, defective, or isn&apos;t what you ordered, message us on
            Instagram within 48 hours of delivery with a photo of the item and your order number.
            We&apos;ll sort out a replacement or refund.
          </p>
        </section>

        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Size Exchange</h2>
          <p>
            Ordered the wrong size? Reach out within 48 hours of delivery and we&apos;ll try our
            best to arrange an exchange, subject to stock availability.
          </p>
        </section>

        <a
          href={settings.instagram_url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-block text-sm font-semibold uppercase tracking-wide underline underline-offset-4"
        >
          Contact us on Instagram
        </a>
      </div>
    </div>
  );
}
