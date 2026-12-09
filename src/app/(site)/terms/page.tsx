import type { Metadata } from "next";
import Link from "next/link";
import { PolicyPage, PolicySection } from "@/components/legal/policy-page";
import { PREPAID_CANCEL_HOURS } from "@/lib/payments/refunds";
import { BUSINESS_NAME, GSTIN, SITE_NAME } from "@/lib/seo/site";
import { STORE_EMAIL } from "@/lib/utils/contact-links";

export const metadata: Metadata = {
  title: "Terms & Conditions",
  description: "The terms for buying from Custom Drip Chennai and using our Custom Studio.",
  alternates: { canonical: "/terms" },
};

const link = "font-semibold text-foreground underline underline-offset-4";

export default function TermsPage() {
  return (
    <PolicyPage title="TERMS & CONDITIONS" updated="9 December 2026">
      <p>
        {SITE_NAME} is a brand of {BUSINESS_NAME} (&ldquo;we&rdquo;, &ldquo;us&rdquo;). These terms apply when you use
        this website or buy from us. By placing an order you agree to them.
      </p>

      <PolicySection title="Who you're buying from">
        <ul className="list-disc space-y-1 pl-5">
          <li>
            <span className="font-semibold text-foreground">Business:</span> {BUSINESS_NAME}, trading as {SITE_NAME}
          </li>
          <li>
            <span className="font-semibold text-foreground">GSTIN:</span> {GSTIN}
          </li>
          <li>
            <span className="font-semibold text-foreground">Based in:</span> Chennai, Tamil Nadu, India
          </li>
          <li>
            <span className="font-semibold text-foreground">Email:</span>{" "}
            <a href={`mailto:${STORE_EMAIL}`} className={link}>
              {STORE_EMAIL}
            </a>
          </li>
        </ul>
      </PolicySection>

      <PolicySection title="Orders and prices">
        <p>
          Prices are in Indian Rupees and include printing. Shipping is shown at checkout. An order is confirmed once
          your payment is received — straight away when you pay online through Cashfree Payments, or once we&apos;ve
          verified a UPI transfer. An online order that isn&apos;t paid within 30 minutes is cancelled. If we can&apos;t
          make an item, we&apos;ll contact you and refund any amount paid.
        </p>
      </PolicySection>

      <PolicySection title="Cancellations and refunds">
        <p>
          You can cancel a prepaid order within {PREPAID_CANCEL_HOURS} hours of placing it for a full refund; after
          that it goes into production and can&apos;t be cancelled. For Cash on Delivery orders, the amount paid online
          when you order (the COD charge and the advance) is non-refundable, including if the order is cancelled or the
          parcel is refused at delivery. Refunds go back to your original payment method, usually within 5–7 business
          days.
        </p>
      </PolicySection>

      <PolicySection title="Custom-printed items">
        <p>
          Custom Studio items are made to your design, size and placement. Please check your preview before ordering —
          the preview shows roughly how your print will look; small differences in colour, size and position can happen
          in printing. Because every custom item is made just for you, it can&apos;t be cancelled after the{" "}
          {PREPAID_CANCEL_HOURS}-hour cancellation window.
        </p>
      </PolicySection>

      <PolicySection title="Your designs">
        <p>
          You confirm that you own, or have permission to use, any artwork you upload, and that it doesn&apos;t break
          any law or anyone else&apos;s rights. We may refuse or cancel (with a full refund) orders with designs that
          copy trademarks or others&apos; work, or that are offensive or unlawful. Our own designs, and the{" "}
          {SITE_NAME} name and logo, belong to {BUSINESS_NAME} and can&apos;t be copied.
        </p>
      </PolicySection>

      <PolicySection title="Shipping, returns and exchanges">
        <p>
          See our{" "}
          <Link href="/shipping-policy" className={link}>
            Shipping Policy
          </Link>{" "}
          and{" "}
          <Link href="/returns" className={link}>
            Returns &amp; Exchange
          </Link>{" "}
          page. Damaged, defective or wrong items reported within 48 hours of delivery are replaced or refunded.
        </p>
      </PolicySection>

      <PolicySection title="Your account">
        <p>Keep your sign-in details private; you&apos;re responsible for orders placed from your account.</p>
      </PolicySection>

      <PolicySection title="Liability">
        <p>
          We&apos;re responsible for the items we sell, up to the amount you paid for them. We aren&apos;t responsible
          for delays caused by couriers or events outside our control.
        </p>
      </PolicySection>

      <PolicySection title="Law and contact">
        <p>
          These terms are governed by the laws of India, and the courts of Chennai have jurisdiction. Questions? Email{" "}
          <a href={`mailto:${STORE_EMAIL}`} className={link}>
            {STORE_EMAIL}
          </a>
          . How we handle your data is explained in our{" "}
          <Link href="/privacy-policy" className={link}>
            Privacy Policy
          </Link>
          .
        </p>
      </PolicySection>
    </PolicyPage>
  );
}
