import type { Metadata } from "next";
import { getSettings } from "@/services/settings";
import { formatPrice } from "@/lib/utils/format";

export const metadata: Metadata = {
  title: "Shipping Policy",
  description: "Shipping information for Custom Drip Chennai orders.",
  alternates: { canonical: "/shipping-policy" },
};

export default async function ShippingPolicyPage() {
  const settings = await getSettings();

  return (
    <div className="mx-auto max-w-2xl px-4 py-10 sm:py-16">
      <h1 className="font-display text-4xl tracking-wide sm:text-5xl">SHIPPING POLICY</h1>

      <div className="mt-8 space-y-6 text-sm leading-relaxed text-muted-foreground">
        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Shipping Fee</h2>
          <p>
            Standard shipping is {formatPrice(settings.standard_shipping_fee)} across India. Orders
            above {formatPrice(settings.free_shipping_threshold)} ship free.
          </p>
        </section>

        {settings.cod_enabled && (
          <section>
            <h2 className="mb-1 text-base font-semibold text-foreground">Cash on Delivery</h2>
            <p>
              Cash on Delivery (COD) is available for our shop tees, but not for Customize Yourself tees, which are
              made just for you. A COD charge of {formatPrice(Number(settings.cod_fee ?? 0))} is added to COD orders.
              To confirm a COD order, you pay{" "}
              {formatPrice(Math.max(Number(settings.cod_fee ?? 0) + Number(settings.cod_advance ?? 0), 1))} online
              when you place it (the COD charge plus an advance towards your order). This amount is non-refundable,
              including if the order is cancelled or the parcel is refused at delivery. You pay the rest to the
              delivery partner when your order arrives. Prepaid orders have no extra charges.
            </p>
          </section>
        )}

        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Processing Time</h2>
          <p>
            Every tee is printed to order. Please allow 2–4 business days for printing and quality
            checks before your order ships.
          </p>
        </section>

        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Delivery Time</h2>
          <p>Once shipped, orders typically arrive within 3–7 business days depending on your location.</p>
        </section>

        <section>
          <h2 className="mb-1 text-base font-semibold text-foreground">Order Tracking</h2>
          <p>
            You&apos;ll receive a tracking link with your order confirmation. Once your order ships,
            the courier name and tracking number will appear on that page.
          </p>
        </section>
      </div>
    </div>
  );
}
