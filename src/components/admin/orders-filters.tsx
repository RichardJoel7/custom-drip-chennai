"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { ORDERS_SIZE_COOKIE } from "@/lib/utils/orders-view";

type Option = { value: string; label: string };

/**
 * The Orders page's search and filters. A dropdown applies as soon as it's changed; the search
 * and custom dates apply with Apply (or Enter). Empty filters are left out of the address.
 */
export function OrdersFilters({
  status,
  search,
  payment,
  type,
  period,
  from,
  to,
  today,
  size,
  paymentOptions,
  typeOptions,
  periodOptions,
  sizeOptions,
}: {
  /** The status tab, kept when filtering. */
  status: string;
  search: string;
  payment: string;
  type: string;
  /** "" = any time, a preset ("month"), or "custom". */
  period: string;
  /** YYYY-MM-DD of the current date range, to start the custom dates from. */
  from: string;
  to: string;
  today: string;
  size: string;
  paymentOptions: Option[];
  typeOptions: Option[];
  periodOptions: Option[];
  sizeOptions: Option[];
}) {
  const router = useRouter();
  const [custom, setCustom] = useState(period === "custom");

  function submit(form: HTMLFormElement) {
    const params = new URLSearchParams();
    for (const [key, value] of new FormData(form)) {
      const text = String(value).trim();
      if (text) params.set(key, text);
    }
    // the date boxes only count with "Custom dates…" (they're still in the form for a moment after switching away)
    if (params.get("period") !== "custom") {
      params.delete("from");
      params.delete("to");
    }
    const query = params.toString();
    router.push(query ? `/admin/orders?${query}` : "/admin/orders");
  }

  const applyNow = (e: React.ChangeEvent<HTMLSelectElement>) => {
    if (e.currentTarget.form) submit(e.currentTarget.form);
  };

  return (
    <form
      action="/admin/orders"
      method="get"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        submit(e.currentTarget);
      }}
      className="mt-4 max-w-5xl space-y-2"
    >
      {status && <input type="hidden" name="status" value={status} />}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="search"
          name="q"
          defaultValue={search}
          placeholder="Order numbers (comma-separated), name, mobile or email"
          aria-label="Search orders"
        />
        <Button type="submit" variant="outline" size="md" className="flex-none rounded-none">
          Apply
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
        <div className="sm:w-56">
          <Select name="payment" defaultValue={payment} onChange={applyNow} aria-label="Filter by payment">
            {paymentOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:w-48">
          <Select name="type" defaultValue={type} onChange={applyNow} aria-label="Filter by payment type">
            {typeOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:w-48">
          <Select
            name="period"
            defaultValue={period}
            aria-label="Filter by order date"
            onChange={(e) => {
              if (e.currentTarget.value === "custom") setCustom(true);
              else {
                setCustom(false);
                applyNow(e);
              }
            }}
          >
            {periodOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:w-36">
          <Select
            name="size"
            defaultValue={size}
            aria-label="Orders per page"
            onChange={(e) => {
              document.cookie = `${ORDERS_SIZE_COOKIE}=${e.currentTarget.value}; path=/admin; max-age=31536000; samesite=lax`;
              applyNow(e);
            }}
          >
            {sizeOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </Select>
        </div>

        {custom && (
          <div className="col-span-2 flex flex-wrap items-center gap-2">
            <input
              type="date"
              name="from"
              defaultValue={from}
              max={today}
              aria-label="From date"
              className="h-12 border border-border bg-background px-3 text-sm focus:border-foreground! focus:outline-none"
            />
            <span className="text-sm text-muted-foreground" aria-hidden="true">
              –
            </span>
            <input
              type="date"
              name="to"
              defaultValue={to}
              max={today}
              aria-label="To date"
              className="h-12 border border-border bg-background px-3 text-sm focus:border-foreground! focus:outline-none"
            />
            <Button type="submit" size="md" className="rounded-none">
              Show these dates
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}
