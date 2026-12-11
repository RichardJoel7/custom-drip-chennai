import type { Metadata } from "next";
import Link from "next/link";
import { OrdersTable } from "@/components/admin/orders-table";
import { OrdersTabs } from "@/components/admin/orders-tabs";
import { RetryEmailsButton } from "@/components/admin/retry-emails-button";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/input";
import { cn } from "@/lib/utils/cn";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { getEmailQueueSummary, kickEmailQueue, type EmailQueueSummary } from "@/services/email-queue";
import {
  ADMIN_ORDERS_PAGE_SIZE,
  getOrdersPageForAdmin,
  getOrderStatusCounts,
  isOrderNumberTerm,
  MAX_SEARCH_TERMS,
  ORDER_STATUS_FILTERS,
  PAYMENT_FILTERS,
  PAYMENT_TYPE_FILTERS,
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

function ordersHref(filters: AdminOrderFilters, page = 1) {
  const params = new URLSearchParams();
  if (filters.status) params.set("status", filters.status);
  if (filters.payment) params.set("payment", filters.payment);
  if (filters.type) params.set("type", filters.type);
  if (filters.search) params.set("q", filters.search);
  if (page > 1) params.set("page", String(page));
  const query = params.toString();
  return query ? `/admin/orders?${query}` : "/admin/orders";
}

function pick<T extends string>(value: unknown, allowed: readonly T[]): T | null {
  return typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : null;
}

export default async function AdminOrdersPage({ searchParams }: PageProps<"/admin/orders">) {
  await requireAdmin();
  await settleStaleOnlinePayments();
  kickEmailQueue();

  const params = await searchParams;
  const filters: AdminOrderFilters = {
    // long enough for a pasted list of order numbers
    search: typeof params.q === "string" ? params.q.trim().slice(0, 1000) : "",
    status: pick<OrderStatus>(params.status, ORDER_STATUS_FILTERS),
    payment: pick<PaymentFilter>(params.payment, PAYMENT_FILTERS),
    type: pick<PaymentType>(params.type, PAYMENT_TYPE_FILTERS),
  };
  const page = Math.max(1, Number.parseInt(typeof params.page === "string" ? params.page : "", 10) || 1);

  const [{ orders, total }, counts, emailQueue] = await Promise.all([
    getOrdersPageForAdmin(page, filters),
    getOrderStatusCounts(),
    getEmailQueueSummary(),
  ]);
  const pageCount = Math.max(1, Math.ceil(total / ADMIN_ORDERS_PAGE_SIZE));
  const filtered = Boolean(filters.status || filters.payment || filters.type || filters.search);
  // A list of order numbers: say which ones weren't found (when they'd all be on this page).
  const terms = searchTerms(filters.search);
  const notFound =
    terms.length > 1 && total <= ADMIN_ORDERS_PAGE_SIZE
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
              href={ordersHref({ ...filters, status })}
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

      <form
        action="/admin/orders"
        method="get"
        role="search"
        className="mt-4 flex max-w-4xl flex-col gap-2 sm:flex-row"
      >
        {filters.status && <input type="hidden" name="status" value={filters.status} />}
        <Input
          type="search"
          name="q"
          defaultValue={filters.search}
          placeholder="Order numbers (comma-separated), name, mobile or email"
          aria-label="Search orders"
        />
        <div className="sm:w-60 sm:flex-none">
          <Select name="payment" defaultValue={filters.payment ?? ""} aria-label="Filter by payment">
            <option value="">All payments</option>
            {PAYMENT_FILTERS.map((payment) => (
              <option key={payment} value={payment}>
                {PAYMENT_FILTER_LABELS[payment]}
              </option>
            ))}
          </Select>
        </div>
        <div className="sm:w-48 sm:flex-none">
          <Select name="type" defaultValue={filters.type ?? ""} aria-label="Filter by payment type">
            <option value="">Prepaid &amp; COD</option>
            {PAYMENT_TYPE_FILTERS.map((type) => (
              <option key={type} value={type}>
                {PAYMENT_TYPE_LABELS[type]}
              </option>
            ))}
          </Select>
        </div>
        <Button type="submit" variant="outline" size="md" className="flex-none rounded-none">
          Apply
        </Button>
      </form>

      <p className="mt-3 text-sm text-muted-foreground">
        {total} {total === 1 ? "order" : "orders"}
        {filters.status && <> · {ORDER_STATUS_LABELS[filters.status]}</>}
        {filters.payment && <> · {PAYMENT_FILTER_LABELS[filters.payment]}</>}
        {filters.type && <> · {PAYMENT_TYPE_LABELS[filters.type]}</>}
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
        <OrdersTable key={ordersHref(filters, page)} orders={orders} />
      )}

      {pageCount > 1 && (
        <nav className="mt-6 flex items-center justify-between gap-4 text-sm" aria-label="Order pages">
          {page > 1 ? (
            <Link href={ordersHref(filters, page - 1)} className="font-semibold underline underline-offset-2">
              ← Newer
            </Link>
          ) : (
            <span />
          )}
          <span className="text-muted-foreground">
            Page {Math.min(page, pageCount)} of {pageCount}
          </span>
          {page < pageCount ? (
            <Link href={ordersHref(filters, page + 1)} className="font-semibold underline underline-offset-2">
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
