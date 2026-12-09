"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { markOrderRefunded } from "@/app/admin/(dashboard)/orders/actions";
import { formatDateTime, formatPrice } from "@/lib/utils/format";

/**
 * A cancelled order that was paid. Prepaid: the money is owed back, so refund it and mark it here.
 * Cash on Delivery: the advance is non-refundable and stays in revenue (it can still be marked
 * refunded if the shop chose to give it back). Refunded: done, nothing counts as revenue.
 */
export function RefundPanel({
  orderId,
  state,
  amount,
  online,
  refundedAt,
}: {
  orderId: string;
  /** due: prepaid, not refunded yet; kept: a COD advance; refunded: money returned. */
  state: "due" | "kept" | "refunded";
  /** What was paid online (all of it, or a COD order's advance). */
  amount: number;
  /** Paid through Cashfree (refund there), rather than by UPI transfer. */
  online: boolean;
  refundedAt: string | null;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const price = formatPrice(amount);

  function markRefunded() {
    if (!window.confirm(`Mark ${price} as refunded? Do this once the money has gone back to the customer.`)) return;
    setError(null);
    startTransition(async () => {
      const result = await markOrderRefunded(orderId);
      if (result.error) setError(result.error);
      else router.refresh();
    });
  }

  if (state === "refunded") {
    return (
      <div className="border border-border p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Refund</p>
        <p className="mt-1 text-sm font-semibold uppercase">
          ✓ {price} refunded{refundedAt ? ` · ${formatDateTime(refundedAt)}` : ""}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">It doesn&apos;t count as revenue.</p>
      </div>
    );
  }

  if (state === "kept") {
    return (
      <div className="border border-border p-4">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">COD advance kept</p>
        <div className="mt-1 flex items-baseline justify-between gap-3">
          <span className="font-semibold">Non-refundable</span>
          <span className="font-display text-2xl tracking-wide">{price}</span>
        </div>
        <p className="mt-2 text-sm text-muted-foreground">
          Cash on Delivery advances aren&apos;t refunded when an order is cancelled or refused, so {price} stays in
          revenue.
        </p>
        <button
          type="button"
          disabled={isPending}
          onClick={markRefunded}
          className="mt-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground underline underline-offset-4 disabled:opacity-40"
        >
          {isPending ? "Saving…" : "Gave it back anyway? Mark as refunded"}
        </button>
        {error && <p className="mt-2 text-sm text-danger">{error}</p>}
      </div>
    );
  }

  return (
    <div className="border border-foreground! p-4">
      <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Refund to make</p>
      <div className="mt-1 flex items-baseline justify-between gap-3">
        <span className="font-semibold">Owed to the customer</span>
        <span className="font-display text-2xl tracking-wide">{price}</span>
      </div>
      <p className="mt-2 text-sm">
        {online
          ? "Refund it from the Cashfree dashboard (search the Cashfree payment ID above), then mark it refunded here."
          : "Send it back to the customer by UPI, then mark it refunded here."}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">A cancelled prepaid order doesn&apos;t count as revenue.</p>
      <Button size="sm" className="mt-3" disabled={isPending} onClick={markRefunded}>
        {isPending ? "Saving…" : "Mark as Refunded"}
      </Button>
      {error && <p className="mt-2 text-sm text-danger">{error}</p>}
    </div>
  );
}
