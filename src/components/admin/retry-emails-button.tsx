"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { retryFailedOrderEmails } from "@/app/admin/(dashboard)/orders/actions";

export function RetryEmailsButton() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  return (
    <span className="inline-flex items-center gap-3">
      <button
        type="button"
        disabled={isPending}
        onClick={() =>
          startTransition(async () => {
            setError(null);
            const result = await retryFailedOrderEmails();
            if (result.error) setError(result.error);
            else router.refresh();
          })
        }
        className="h-9 rounded-full bg-foreground px-4 text-xs font-semibold uppercase tracking-wide text-background disabled:opacity-50"
      >
        {isPending ? "Retrying…" : "Retry all"}
      </button>
      {error && <span className="text-sm text-danger">{error}</span>}
    </span>
  );
}
