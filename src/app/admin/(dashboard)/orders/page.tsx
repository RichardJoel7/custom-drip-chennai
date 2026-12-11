import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { OrdersFilters } from "@/components/admin/orders-filters";
import { OrdersTable } from "@/components/admin/orders-table";
import { OrdersTabs } from "@/components/admin/orders-tabs";
import { RetryEmailsButton } from "@/components/admin/retry-emails-button";
import { cn } from "@/lib/utils/cn";
import { ORDERS_SIZE_COOKIE } from "@/lib/utils/orders-view";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { resolveDashboardRange, STATS_PERIODS, type DashboardRange } from "@/services/admin-stats";
import { getEmailQueueSummary, kickEmailQueue, type EmailQueueSummary } from "@/services/email-queue";
import {
  DEFAULT_PAGE_SIZE,
  getOrdersPageForAdmin,
  getOrderStatusCounts,
  isOrderNumberTerm,
  MAX_ALL_ORDERS,
  MAX_SEARCH_TERMS,
  ORDER_STATUS_FILTERS,
  PAGE_SIZES,
  PAYMENT_FILTERS,
  PAYMENT_TYPE_FILTERS,
  parsePageSize,
  searchTerms,
  type AdminOrderFilters,
  type PaymentFilter,
} from "@/services/orders";
import { settleStaleOnlinePayments } from "@/services/payments";
import { ORDER_STATUS_LABELS, type OrderStatus, type PaymentType } from "@/types";

export const metadata: Metadata = { title: "Orders" };

const PAYMENT_FILTER_LABELS: Record<PaymentFilter, string> = {
  paid: "Paid",
  pending_verification: "Pending verification",
  awaiting_payment: "Awaiting payment",
  failed: "Failed / rejected",
  refunded: "Refunded",
};

const PAYMENT_TYPE_LABELS: Record<PaymentType, string> = {
  prepaid: "Prepaid",
  cod: "Cash on Delivery",
};

/** The page's address parameters (empty ones are left out of links). */
type View = { status: string; q: string; payment: string; type: string; period: string; from: string; to: string; size: string };

function ordersHref(view: View, page = 1) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(view)) if (value) params.set(key, value);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/orders?${query}` : "/admin/orders";
}

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** When the orders were placed: a preset (?period=month), custom dates (?from=…&to=…), or any time (null). */
function placedRange(params: Record<string, string | string[] | undefined>): DashboardRange | null {
  if (STATS_PERIODS.some((p) => p.value === params.period)) return resolveDashboardRange({ period: params.period });
  if (!isDay(params.from) && !isDay(params.to)) return null;
  return resolveDashboardRange({
    from: isDay(params.from) ? params.from : undefined,
    to: isDay(params.to) ? params.to : undefined,
  });
}

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export default async function AdminOrdersPage({ searchParams }: PageProps<"/admin/orders">) {
  await requireAdmin();
  await settleStaleOnlinePayments();
  kickEmailQueue();

  const params = await searchParams;
  const range = placedRange(params);
  const filters: AdminOrderFilters = {
    // long enough for a pasted list of order numbers
    search: typeof params.q === "string" ? params.q.trim().slice(0, 1000) : "",
    status: pick<OrderStatus>(params.status, ORDER_STATUS_FILTERS),
    payment: pick<PaymentFilter>(params.payment, PAYMENT_FILTERS),
    type: pick<PaymentType>(params.type, PAYMENT_TYPE_FILTERS),
    placed: range ? { start: range.start, end: range.end } : null,
  };
  // orders per page: from the address, else the last choice (cookie), else 50
  const size =
    parsePageSize(params.size) ?? parsePageSize((await cookies()).get(ORDERS_SIZE_COOKIE)?.value) ?? DEFAULT_PAGE_SIZE;
  const page = size === "all" ? 1 : Math.max(1, Number.parseInt(typeof params.page === "string" ? params.page : "", 10) || 1);
  const view: View = {
    status: filters.status ?? "",
    q: filters.search,
    payment: filters.payment ?? "",
    type: filters.type ?? "",
    period: range?.period ?? "",
    from: range?.period === "custom" ? range.from : "",
    to: range?.period === "custom" ? range.to : "",
    size: size === DEFAULT_PAGE_SIZE ? "" : String(size),
  };

  const [{ orders, total }, counts, emailQueue] = await Promise.all([
    getOrdersPageForAdmin(page, filters, size),
    getOrderStatusCounts(filters),
    getEmailQueueSummary(),
  ]);
  const perPage = size === "all" ? MAX_ALL_ORDERS : size;
  const pageCount = size === "all" ? 1 : Math.max(1, Math.ceil(total / size));
  const filtered = Boolean(filters.status || filters.payment || filters.type || filters.search || range);
  // A list of order numbers: say which ones weren't found (when they'd all be on this page).
  const terms = searchTerms(filters.search);
  const notFound =
    terms.length > 1 && total <= perPage
      ? terms.filter(
          (term) =>
            isOrderNumberTerm(term) &&
            !orders.some((order) => order.order_number.toLowerCase().includes(term.toLowerCase()))
        )
      : [];

  return (
    <div>
      <h1 className="font-display text-3xl tracking-wide">ORDERS</h1>
      <div className="mt-4">
        <OrdersTabs />
      </div>

      <EmailQueueStatus summary={emailQueue} />

      <nav
        aria-label="Filter by order status"
        className="no-scrollbar -mx-4 mt-5 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0"
      >
        {([null, ...ORDER_STATUS_FILTERS] as (OrderStatus | null)[]).map((status) => {
          const active = filters.status === status;
          return (
            <Link
              key={status ?? "all"}
              href={ordersHref({ ...view, status: status ?? "" })}
              aria-current={active ? "page" : undefined}
              className={cn(
                "flex h-9 flex-none items-center gap-2 whitespace-nowrap rounded-full px-4 text-sm font-semibold uppercase tracking-wide transition-colors",
                active ? "bg-foreground text-background" : "border border-border hover:border-foreground!"
              )}
            >
              {status ? ORDER_STATUS_LABELS[status] : "All"}
              <span
                className={cn(
                  "min-w-6 rounded-full px-1.5 py-0.5 text-center text-xs tabular-nums",
                  active ? "bg-background/20" : "bg-muted text-muted-foreground"
                )}
              >
                {counts[status ?? "all"]}
              </span>
            </Link>
          );
        })}
      </nav>

      {/* keyed by the address so the boxes show its filters after Back/Forward (prefixed: the table's key is an address too) */}
      <OrdersFilters
        key={`filters ${ordersHref(view)}`}
        status={view.status}
        search={view.q}
        payment={view.payment}
        type={view.type}
        period={view.period}
        from={range?.from ?? ""}
        to={range?.to ?? ""}
        today={range?.today ?? resolveDashboardRange({}).today}
        size={String(size)}
        paymentOptions={[
          { value: "", label: "All payments" },
          ...PAYMENT_FILTERS.map((value) => ({ value, label: PAYMENT_FILTER_LABELS[value] })),
        ]}
        typeOptions={[
          { value: "", label: "Prepaid & COD" },
          ...PAYMENT_TYPE_FILTERS.map((value) => ({ value, label: PAYMENT_TYPE_LABELS[value] })),
        ]}
        periodOptions={[
          { value: "", label: "Any date" },
          ...STATS_PERIODS.map(({ value, label }) => ({ value, label })),
          { value: "custom", label: "Custom dates…" },
        ]}
        sizeOptions={[
          ...PAGE_SIZES.map((value) => ({ value: String(value), label: `Show ${value}` })),
          { value: "all", label: "Show all" },
        ]}
      />

      <p className="mt-3 text-sm text-muted-foreground">
        {total} {total === 1 ? "order" : "orders"}
        {filters.status && <> · {ORDER_STATUS_LABELS[filters.status]}</>}
        {filters.payment && <> · {PAYMENT_FILTER_LABELS[filters.payment]}</>}
        {filters.type && <> · {PAYMENT_TYPE_LABELS[filters.type]}</>}
        {range && <> · {range.period === "custom" ? range.dates : `${range.label} (${range.dates})`}</>}
        {filters.search &&
          (terms.length > 1 ? (
            <> · matching any of {terms.length} searches</>
          ) : (
            <> · matching &ldquo;{filters.search}&rdquo;</>
          ))}
        {filtered && (
          <>
            {" "}
            ·{" "}
            <Link href="/admin/orders" className="underline underline-offset-2 hover:text-foreground">
              Clear filters
            </Link>
          </>
        )}
      </p>
      {terms.length === MAX_SEARCH_TERMS && filters.search.split(/[,;\n]+/).filter((t) => t.trim()).length > MAX_SEARCH_TERMS && (
        <p className="mt-1 text-sm text-muted-foreground">
          Only the first {MAX_SEARCH_TERMS} are searched at a time.
        </p>
      )}
      {size === "all" && total > MAX_ALL_ORDERS && (
        <p className="mt-1 text-sm text-muted-foreground">
          Showing the newest {MAX_ALL_ORDERS.toLocaleString("en-IN")}. Narrow it down with the filters to see older ones.
        </p>
      )}
      {notFound.length > 0 && (
        <p className="mt-1 text-sm text-danger">
          Not found: {notFound.join(", ")}
        </p>
      )}

      {orders.length === 0 ? (
        <p className="mt-8 text-muted-foreground">
          {page > 1 ? "No orders on this page." : filtered ? "No orders match these filters." : "No orders yet."}
        </p>
      ) : (
        <OrdersTable key={`table ${ordersHref(view, page)}`} orders={orders} />
      )}

      {pageCount > 1 && (
        <nav className="mt-6 flex items-center justify-between gap-4 text-sm" aria-label="Order pages">
          {page > 1 ? (
            <Link href={ordersHref(view, page - 1)} className="font-semibold underline underline-offset-2">
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {Math.min(page, pageCount)} of {pageCount}
            {typeof size === "number" && total > 0 && (
              <>
                {" "}
                · {Math.min((page - 1) * size + 1, total)}–{Math.min(page * size, total)} of {total}
              </>
            )}
          </span>
          {page < pageCount ? (
            <Link href={ordersHref(view, page + 1)} className="font-semibold underline underline-offset-2">
              Older →
            </Link>
          ) : (
            <span />
          )}
        </nav>
      )}
    </div>
  );
}

/** What's happening with customer emails: waiting in the queue, sent, or failed. */
function EmailQueueStatus({ summary }: { summary: EmailQueueSummary }) {
  if (!summary.ready) {
    return (
      <p className="mt-4 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
        One-time setup: run <code className="font-mono">supabase/migrations/0022_email_queue.sql</code> in the
        Supabase SQL Editor so customer emails go out through the queue. Until then they&apos;re still sent, a few
        seconds apart.
      </p>
    );
  }
  if (summary.waiting === 0 && summary.failed.length === 0) return null;

  return (
    <div
      className={cn(
        "mt-4 rounded-2xl border p-4 text-sm",
        summary.failed.length > 0 ? "border-danger/30! bg-danger/5" : "border-border bg-muted"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p>
          <span className="font-semibold">Customer emails</span>
          {summary.waiting > 0 && <> · {summary.waiting} waiting to send, one every few seconds</>}
          <> · {summary.sentToday} sent in the last 24 hours</>
        </p>
        {summary.failed.length > 0 && <RetryEmailsButton />}
      </div>
      {summary.failed.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {summary.failed.map((email) => (
            <li key={email.id} className="break-words text-danger">
              <Link href={`/admin/orders/${email.orderId}`} className="font-semibold underline underline-offset-2">
                {email.orderNumber}
              </Link>{" "}
              · {email.kind === "shipped" ? "shipping" : "payment confirmed"} email failed
              {email.error && <span className="text-danger/80">: {email.error.slice(0, 180)}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
