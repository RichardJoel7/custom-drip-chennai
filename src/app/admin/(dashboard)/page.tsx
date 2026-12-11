import type { Metadata } from "next";
import Link from "next/link";
import { OrderStatusBadge } from "@/components/admin/order-badges";
import { OrdersRevenueChart } from "@/components/admin/orders-revenue-chart";
import { cn } from "@/lib/utils/cn";
import { formatDateTime, formatPrice } from "@/lib/utils/format";
import { requireAdmin } from "@/lib/supabase/require-admin";
import { getDashboardData, resolveDashboardRange, STATS_PERIODS } from "@/services/admin-stats";
import { getEmailQueueSummary, kickEmailQueue } from "@/services/email-queue";
import { settleStaleOnlinePayments } from "@/services/payments";

export const metadata: Metadata = { title: "Dashboard" };

/** `good`: true = green, false = red, null = no change. */
type Change = { text: string; good: boolean | null };

function percentChange(current: number, previous: number): Change {
  if (Math.round(current) === Math.round(previous)) return { text: "No change", good: null };
  if (previous === 0) return { text: "▲ from 0", good: true };
  const percent = ((current - previous) / previous) * 100;
  const size = Math.abs(percent);
  return { text: `${percent > 0 ? "▲" : "▼"} ${size >= 10 ? Math.round(size) : Number(size.toFixed(1))}%`, good: percent > 0 };
}

/** For counts where fewer is better (failed payments). */
function countChange(current: number, previous: number): Change {
  if (current === previous) return { text: "No change", good: null };
  return { text: `${current > previous ? "▲" : "▼"} ${Math.abs(current - previous)}`, good: current < previous };
}

export default async function AdminDashboardPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdmin();
  const params = await searchParams;
  const range = resolveDashboardRange({ period: params.period, from: params.from, to: params.to });
  await settleStaleOnlinePayments();
  kickEmailQueue();

  const [data, emailQueue] = await Promise.all([getDashboardData(range), getEmailQueueSummary()]);
  const { current, previous } = data;
  const failedEmails = emailQueue.failed.length;

  return (
    <div className="max-w-6xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl tracking-wide">DASHBOARD</h1>
          <p className="mt-1 text-sm text-muted-foreground">{data.allTimeOrders} orders all-time</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/admin/orders"
            className="inline-flex h-10 items-center rounded-full border border-foreground! px-4 text-xs font-semibold uppercase tracking-wide transition-colors hover:bg-foreground hover:text-background"
          >
            View Orders
          </Link>
          <Link
            href="/admin/products/new"
            className="inline-flex h-10 items-center rounded-full bg-foreground px-4 text-xs font-semibold uppercase tracking-wide text-background hover:opacity-90"
          >
            + Add T-Shirt
          </Link>
        </div>
      </div>

      <div className="mt-6 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        <nav aria-label="Period" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4 sm:mx-0 sm:flex-wrap sm:px-0">
          {STATS_PERIODS.map((period) => {
            const active = period.value === range.period;
            return (
              <Link
                key={period.value}
                href={`/admin?period=${period.value}`}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex h-9 flex-none items-center whitespace-nowrap rounded-full px-4 text-sm font-semibold uppercase tracking-wide transition-colors",
                  active ? "bg-foreground text-background" : "border border-border hover:border-foreground!"
                )}
              >
                {period.label}
              </Link>
            );
          })}
        </nav>

        <form
          key={`${range.from}:${range.to}`}
          action="/admin"
          method="get"
          aria-label="Custom date range"
          className="flex flex-wrap items-center gap-2"
        >
          <span
            className={cn(
              "text-xs font-semibold uppercase tracking-wide",
              range.period === "custom" ? "text-foreground" : "text-muted-foreground"
            )}
          >
            Custom
          </span>
          <input
            type="date"
            name="from"
            defaultValue={range.from}
            max={range.today}
            required
            aria-label="From date"
            className={cn(
              "h-9 rounded-full border bg-background px-3 text-sm",
              range.period === "custom" ? "border-foreground!" : "border-border"
            )}
          />
          <span className="text-sm text-muted-foreground" aria-hidden="true">
            –
          </span>
          <input
            type="date"
            name="to"
            defaultValue={range.to}
            max={range.today}
            required
            aria-label="To date"
            className={cn(
              "h-9 rounded-full border bg-background px-3 text-sm",
              range.period === "custom" ? "border-foreground!" : "border-border"
            )}
          />
          <button
            type="submit"
            className="h-9 rounded-full bg-foreground px-4 text-xs font-semibold uppercase tracking-wide text-background hover:opacity-90"
          >
            Apply
          </button>
        </form>
      </div>

      <p className="mt-5 text-sm">
        <span className="font-semibold">{range.label}</span>
        <span className="text-muted-foreground"> · {range.dates}</span>
      </p>

      <div className="mt-3 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <KpiCard
          highlight
          label="Revenue (paid)"
          value={formatPrice(current.revenue)}
          change={percentChange(current.revenue, previous.revenue)}
          compareLabel={range.compareLabel}
        />
        <KpiCard
          label="Orders"
          value={String(current.orders)}
          change={percentChange(current.orders, previous.orders)}
          compareLabel={range.compareLabel}
        />
        <KpiCard
          label="Average order"
          value={formatPrice(current.averageOrder)}
          change={percentChange(current.averageOrder, previous.averageOrder)}
          compareLabel={range.compareLabel}
        />
        <KpiCard
          label="Failed payments"
          value={String(current.failedPayments)}
          change={countChange(current.failedPayments, previous.failedPayments)}
          compareLabel={range.compareLabel}
        />
      </div>

      <section className="mt-4 rounded-2xl bg-foreground p-4 text-background sm:p-6">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h2 className="font-display text-lg tracking-wide">ORDERS &amp; REVENUE</h2>
          <p className="text-xs text-background/60">
            {range.dates} · by {range.bucket}
          </p>
        </div>
        <OrdersRevenueChart points={data.chart} caption={`Orders and paid revenue by ${range.bucket}, ${range.dates}`} />
      </section>

      <div className="mt-4 grid gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section className="rounded-2xl border border-border p-4 sm:p-5">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Needs your attention</h2>
          <ul className="mt-2 divide-y divide-border">
            <AttentionRow
              href="/admin/orders?payment=pending_verification"
              label="UPI payments to verify"
              hint="Check the transaction ID, then confirm"
              value={data.pendingPayments}
              tone="attention"
            />
            <AttentionRow
              href="/admin/orders?status=payment_confirmed"
              label="Orders to pack"
              hint="Paid, not packed yet"
              value={data.toFulfill}
            />
            <AttentionRow
              href="/admin/orders?status=packed"
              label="Packed, ready to ship"
              hint="Hand over to the courier, then add the tracking number"
              value={data.packed}
            />
            {data.labelsToPrint !== null && (
              <AttentionRow
                href="/admin/shipping"
                label="Labels to print"
                hint="Shipped, label not printed yet"
                value={data.labelsToPrint}
              />
            )}
            {data.refundsDue > 0 && (
              <AttentionRow
                href="/admin/orders?status=cancelled&payment=paid&type=prepaid"
                label="Refunds to make"
                hint="Cancelled prepaid orders: refund them, then mark them Refunded"
                value={data.refundsDue}
                tone="attention"
              />
            )}
            {data.codToCollect && data.codToCollect.orders > 0 && (
              <AttentionRow
                href="/admin/orders?type=cod"
                label="COD cash to collect"
                hint={`${formatPrice(data.codToCollect.amount)} to be collected on delivery`}
                value={data.codToCollect.orders}
              />
            )}
            {emailQueue.ready && (
              <AttentionRow
                href="/admin/orders"
                label="Customer emails"
                hint={
                  failedEmails > 0
                    ? `${failedEmails} failed: retry them from Orders`
                    : emailQueue.waiting > 0
                      ? "Waiting to send, one every few seconds"
                      : `All sent · ${emailQueue.sentToday} in the last 24 hours`
                }
                value={failedEmails > 0 ? failedEmails : emailQueue.waiting}
                tone={failedEmails > 0 ? "danger" : "neutral"}
              />
            )}
          </ul>
        </section>

        <section className="rounded-2xl border border-border p-4 sm:p-5">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Recent orders</h2>
            <Link href="/admin/orders" className="text-xs font-semibold uppercase tracking-wide underline underline-offset-4">
              View all
            </Link>
          </div>
          {data.recentOrders.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">No orders yet.</p>
          ) : (
            <ul className="mt-2 divide-y divide-border">
              {data.recentOrders.map((order) => (
                <li key={order.id}>
                  <Link
                    href={`/admin/orders/${order.id}`}
                    className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-3 hover:bg-muted"
                  >
                    <span className="min-w-0">
                      <span className="block font-semibold">{order.order_number}</span>
                      <span className="block truncate text-sm text-muted-foreground">
                        {order.full_name} · {formatDateTime(order.created_at)}
                      </span>
                    </span>
                    <span className="flex flex-none flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
                      <span className="text-sm font-semibold">{formatPrice(order.total)}</span>
                      <OrderStatusBadge status={order.order_status} />
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

function KpiCard({
  label,
  value,
  change,
  compareLabel,
  highlight = false,
}: {
  label: string;
  value: string;
  change: Change;
  compareLabel: string;
  highlight?: boolean;
}) {
  const changeTone =
    change.good === null
      ? highlight
        ? "text-background/60"
        : "text-muted-foreground"
      : change.good
        ? highlight
          ? "text-accent"
          : "text-success"
        : highlight
          ? "text-background/80"
          : "text-danger";

  return (
    <div
      className={cn(
        "rounded-2xl p-4 sm:p-5",
        highlight ? "bg-foreground text-background" : "border border-border bg-background"
      )}
    >
      <p
        className={cn(
          "text-xs font-semibold uppercase tracking-wide",
          highlight ? "text-background/60" : "text-muted-foreground"
        )}
      >
        {label}
      </p>
      <p className={cn("mt-2 font-display text-2xl tracking-wide tabular-nums sm:text-3xl", highlight && "text-accent")}>
        {value}
      </p>
      <p className="mt-2 flex flex-wrap items-center gap-x-1.5 text-xs">
        <span className={cn("font-semibold", changeTone)}>{change.text}</span>
        <span className={highlight ? "text-background/50" : "text-muted-foreground"}>{compareLabel}</span>
      </p>
    </div>
  );
}

function AttentionRow({
  href,
  label,
  hint,
  value,
  tone = "neutral",
}: {
  href: string;
  label: string;
  hint: string;
  value: number;
  /** attention: lime when there's something to do; danger: red. */
  tone?: "neutral" | "attention" | "danger";
}) {
  const countClasses =
    value === 0
      ? "bg-muted text-muted-foreground"
      : tone === "attention"
        ? "bg-accent text-accent-foreground"
        : tone === "danger"
          ? "bg-danger text-white"
          : "bg-foreground text-background";

  return (
    <li>
      <Link
        href={href}
        className="group -mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-3 hover:bg-muted"
      >
        <span className="min-w-0">
          <span className="block text-sm font-semibold">{label}</span>
          <span className="block text-xs text-muted-foreground">{hint}</span>
        </span>
        <span className="flex flex-none items-center gap-2">
          <span className={cn("min-w-9 rounded-full px-2.5 py-1 text-center font-display text-base tabular-nums", countClasses)}>
            {value}
          </span>
          <span aria-hidden="true" className="text-muted-foreground transition-transform group-hover:translate-x-0.5">
            →
          </span>
        </span>
      </Link>
    </li>
  );
}
