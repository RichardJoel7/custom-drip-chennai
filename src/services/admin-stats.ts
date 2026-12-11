import "server-only";
import { revenueOf } from "@/lib/payments/refunds";
import { createServerSupabaseClient } from "@/lib/supabase/server";
import type { AdminOrderRow } from "@/services/orders";
import type { Order, PaymentStatus } from "@/types";

// The admin Dashboard's numbers. Every period is in India time (the server itself may run on UTC,
// where "today" would start at 5:30 am).

export type StatsPeriod = "today" | "week" | "month" | "quarter" | "year";

export const STATS_PERIODS: { value: StatsPeriod; label: string; compare: string }[] = [
  { value: "today", label: "Today", compare: "vs same time yesterday" },
  { value: "week", label: "This Week", compare: "vs same time last week" },
  { value: "month", label: "This Month", compare: "vs same time last month" },
  { value: "quarter", label: "This Quarter", compare: "vs same time last quarter" },
  { value: "year", label: "This Year", compare: "vs same time last year" },
];

export type ChartBucket = "hour" | "day" | "week" | "month";

const IST_OFFSET_MS = 330 * 60_000;
const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
/** The longest custom range: two years of days. */
const MAX_CUSTOM_DAYS = 731;

export interface DashboardRange {
  period: StatsPeriod | "custom";
  /** "This Month", or the dates of a custom range. */
  label: string;
  /** "1 Dec – 31 Dec 2026" */
  dates: string;
  /** Inclusive start, exclusive end of the chart (the whole period, even the part still to come). */
  start: Date;
  end: Date;
  compareStart: Date;
  compareEnd: Date;
  compareLabel: string;
  bucket: ChartBucket;
  /** YYYY-MM-DD (India) for the custom range picker. */
  from: string;
  to: string;
  today: string;
}

// ----- India-time calendar helpers ----------------------------------------------------------

function istParts(date: Date) {
  const shifted = new Date(date.getTime() + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth(),
    day: shifted.getUTCDate(),
    weekday: shifted.getUTCDay(),
    hour: shifted.getUTCHours(),
  };
}

/** Midnight in India at the start of that day (day and month may overflow, as in Date.UTC). */
function istMidnight(year: number, month: number, day: number) {
  return new Date(Date.UTC(year, month, day) - IST_OFFSET_MS);
}

function isoDay(date: Date) {
  const { year, month, day } = istParts(date);
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function parseDay(value: unknown): Date | null {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = istMidnight(year, month - 1, day);
  return isoDay(date) === value ? date : null; // rejects 2026-02-31
}

function format(date: Date, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", ...options }).format(date);
}

/** "9 Dec 2026", or "1 Dec – 31 Dec 2026" (end exclusive). */
function describeDates(start: Date, end: Date) {
  const last = new Date(end.getTime() - 1);
  const withYear: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
  if (isoDay(start) === isoDay(last)) return format(start, withYear);
  const sameYear = istParts(start).year === istParts(last).year;
  return `${format(start, sameYear ? { day: "numeric", month: "short" } : withYear)} – ${format(last, withYear)}`;
}

function bucketFor(start: Date, end: Date): ChartBucket {
  const days = (end.getTime() - start.getTime()) / DAY_MS;
  if (days <= 1) return "hour";
  if (days <= 45) return "day";
  if (days <= 200) return "week";
  return "month";
}

/** The period from ?period=… or a custom ?from=…&to=… (India dates), as of `now`. */
export function resolveDashboardRange(
  params: { period?: unknown; from?: unknown; to?: unknown },
  now = new Date()
): DashboardRange {
  const today = isoDay(now);
  const fromDay = parseDay(params.from);
  const toDay = parseDay(params.to);

  if (fromDay || toDay) {
    let first = fromDay ?? toDay!;
    let last = toDay ?? fromDay!;
    if (first > last) [first, last] = [last, first];
    const earliest = new Date(last.getTime() - (MAX_CUSTOM_DAYS - 1) * DAY_MS);
    if (first < earliest) first = earliest;
    const start = first;
    const end = new Date(last.getTime() + DAY_MS);
    const length = end.getTime() - start.getTime();
    const days = Math.round(length / DAY_MS);
    const dates = describeDates(start, end);
    return {
      period: "custom",
      label: "Custom range",
      dates,
      start,
      end,
      compareStart: new Date(start.getTime() - length),
      compareEnd: start,
      compareLabel: days === 1 ? "vs the day before" : `vs the ${days} days before`,
      bucket: bucketFor(start, end),
      from: isoDay(start),
      to: isoDay(last),
      today,
    };
  }

  const period: StatsPeriod = STATS_PERIODS.some((p) => p.value === params.period)
    ? (params.period as StatsPeriod)
    : "today";
  const { year, month, day, weekday } = istParts(now);
  let start: Date;
  let end: Date;
  let compareStart: Date;
  switch (period) {
    case "today":
    default:
      start = istMidnight(year, month, day);
      end = istMidnight(year, month, day + 1);
      compareStart = istMidnight(year, month, day - 1);
      break;
    case "week": {
      const monday = day - ((weekday + 6) % 7);
      start = istMidnight(year, month, monday);
      end = istMidnight(year, month, monday + 7);
      compareStart = istMidnight(year, month, monday - 7);
      break;
    }
    case "month":
      start = istMidnight(year, month, 1);
      end = istMidnight(year, month + 1, 1);
      compareStart = istMidnight(year, month - 1, 1);
      break;
    case "quarter": {
      const first = Math.floor(month / 3) * 3;
      start = istMidnight(year, first, 1);
      end = istMidnight(year, first + 3, 1);
      compareStart = istMidnight(year, first - 3, 1);
      break;
    }
    case "year":
      start = istMidnight(year, 0, 1);
      end = istMidnight(year + 1, 0, 1);
      compareStart = istMidnight(year - 1, 0, 1);
      break;
  }

  // "So far": the same stretch of the previous period (1–9 Dec vs 1–9 Nov), never past its end.
  const elapsed = Math.min(now.getTime(), end.getTime()) - start.getTime();
  const compareEnd = new Date(Math.min(compareStart.getTime() + elapsed, start.getTime()));
  const meta = STATS_PERIODS.find((p) => p.value === period)!;

  return {
    period,
    label: meta.label,
    dates: describeDates(start, end),
    start,
    end,
    compareStart,
    compareEnd,
    compareLabel: meta.compare,
    bucket: bucketFor(start, end),
    from: isoDay(start),
    to: isoDay(new Date(Math.min(now.getTime(), end.getTime() - 1))),
    today,
  };
}

// ----- Numbers ------------------------------------------------------------------------------

export interface PeriodTotals {
  /** Real orders: everything except online checkouts that were never paid. */
  orders: number;
  /**
   * Paid orders' totals. A cancelled prepaid order adds nothing (its money goes back), a cancelled
   * Cash on Delivery order only its non-refundable advance (see revenueOf()).
   */
  revenue: number;
  /** Paid and not cancelled. */
  paidOrders: number;
  /** The paid, not cancelled orders' average total. */
  averageOrder: number;
  /** Online payments that failed and UPI payments that were rejected. */
  failedPayments: number;
}

export interface ChartPoint {
  /** Short axis label: "9am", "Mon", "8 Dec", "Dec". */
  label: string;
  /** Tooltip heading: "Mon, 8 Dec 2026". */
  title: string;
  orders: number;
  revenue: number;
  /** Not reached yet (the rest of this month): drawn empty, without the orders line. */
  upcoming: boolean;
}

export interface DashboardData {
  range: DashboardRange;
  current: PeriodTotals;
  previous: PeriodTotals;
  chart: ChartPoint[];
  allTimeOrders: number;
  /** UPI payments waiting for someone to check them. */
  pendingPayments: number;
  /** Paid, not packed yet. */
  toFulfill: number;
  /** Packed, waiting for the courier (0026). */
  packed: number;
  /** Shipped orders whose label isn't printed; null before 0017_shipping_labels.sql. */
  labelsToPrint: number | null;
  /** Cash on Delivery orders paid in advance, not delivered yet: the cash couriers still owe. Null before 0023. */
  codToCollect: { orders: number; amount: number } | null;
  /** Cancelled prepaid orders still marked paid: their money is owed back. */
  refundsDue: number;
  recentOrders: AdminOrderRow[];
}

// payment_type and cod_amount are absent before 0023 (every order prepaid then)
type OrderPoint = Pick<Order, "created_at" | "total" | "payment_status" | "order_status" | "payment_type" | "cod_amount">;

const POINT_COLUMNS = "created_at, total, payment_status, order_status";
const COD_COLUMNS = "payment_type, cod_amount";

const NOT_REAL_ORDER: PaymentStatus[] = ["awaiting_payment", "failed"];

function totalsOf(rows: OrderPoint[]): PeriodTotals {
  let orders = 0;
  let revenue = 0;
  let paidOrders = 0;
  let paidValue = 0;
  let failedPayments = 0;
  for (const row of rows) {
    if (!NOT_REAL_ORDER.includes(row.payment_status)) orders += 1;
    revenue += revenueOf(row);
    if (row.payment_status === "paid" && row.order_status !== "cancelled") {
      paidOrders += 1;
      paidValue += Number(row.total);
    }
    if (row.payment_status === "failed" || row.payment_status === "rejected") failedPayments += 1;
  }
  return { orders, revenue, paidOrders, averageOrder: paidOrders > 0 ? paidValue / paidOrders : 0, failedPayments };
}

function chartSlots(range: DashboardRange): { start: number; end: number; label: string; title: string }[] {
  const slots: { start: number; end: number; label: string; title: string }[] = [];
  const endTime = range.end.getTime();
  const spansYears = istParts(range.start).year !== istParts(new Date(endTime - 1)).year;
  let cursor = range.start;

  while (cursor.getTime() < endTime && slots.length < 400) {
    let next: Date;
    let label: string;
    let title: string;
    const parts = istParts(cursor);

    if (range.bucket === "hour") {
      next = new Date(cursor.getTime() + HOUR_MS);
      const clock = (hour: number) => `${hour % 12 || 12}${hour < 12 || hour === 24 ? "am" : "pm"}`;
      label = clock(parts.hour);
      title = `${format(cursor, { day: "numeric", month: "short" })} · ${clock(parts.hour)} – ${clock(parts.hour + 1)}`;
    } else if (range.bucket === "day") {
      next = new Date(cursor.getTime() + DAY_MS);
      label = format(cursor, (endTime - range.start.getTime()) / DAY_MS <= 7 ? { weekday: "short" } : { day: "numeric", month: "short" });
      title = `${format(cursor, { weekday: "short" })}, ${format(cursor, { day: "numeric", month: "short", year: "numeric" })}`;
    } else if (range.bucket === "week") {
      next = new Date(Math.min(cursor.getTime() + 7 * DAY_MS, endTime));
      label = format(cursor, { day: "numeric", month: "short" });
      title = describeDates(cursor, next);
    } else {
      next = new Date(Math.min(istMidnight(parts.year, parts.month + 1, 1).getTime(), endTime));
      label = format(cursor, spansYears ? { month: "short", year: "2-digit" } : { month: "short" });
      const wholeMonth = parts.day === 1 && istParts(next).day === 1;
      title = wholeMonth ? format(cursor, { month: "long", year: "numeric" }) : describeDates(cursor, next);
    }

    slots.push({ start: cursor.getTime(), end: next.getTime(), label, title });
    cursor = next;
  }
  return slots;
}

type Db = Awaited<ReturnType<typeof createServerSupabaseClient>>;

/** Every order created in [from, to), a thousand at a time (the API's page limit). */
async function ordersBetween(supabase: Db, from: Date, to: Date): Promise<OrderPoint[]> {
  const rows: OrderPoint[] = [];
  const pageSize = 1000;
  let columns = `${POINT_COLUMNS}, ${COD_COLUMNS}`;
  const page = (offset: number) =>
    supabase
      .from("orders")
      .select(columns)
      .gte("created_at", from.toISOString())
      .lt("created_at", to.toISOString())
      .order("created_at")
      .order("id")
      .range(offset, offset + pageSize - 1);

  for (let offset = 0; offset < 100_000; offset += pageSize) {
    let { data, error } = await page(offset);
    if (error && offset === 0) {
      // 0023 not run yet: no COD columns, every order is prepaid
      columns = POINT_COLUMNS;
      ({ data, error } = await page(offset));
    }
    if (error || !data) break;
    rows.push(...(data as unknown as OrderPoint[]));
    if (data.length < pageSize) break;
  }
  return rows;
}

/** Cancelled prepaid orders still marked paid. */
async function countRefundsDue(supabase: Db): Promise<number> {
  const cancelledPaid = () =>
    supabase
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("payment_status", "paid")
      .eq("order_status", "cancelled");
  const { count, error } = await cancelledPaid().neq("payment_type", "cod");
  if (!error) return count ?? 0;
  // 0023 not run yet: every order is prepaid
  const plain = await cancelledPaid();
  return plain.count ?? 0;
}

export async function getDashboardData(range: DashboardRange): Promise<DashboardData> {
  const supabase = await createServerSupabaseClient();
  const count = () => supabase.from("orders").select("id", { count: "exact", head: true });

  // The attention counts are live queues — what needs doing now — so they ignore the period.
  const [rows, allTimeRes, pendingRes, toFulfillRes, packedRes, labelsRes, recentRes, codRes, refundsDue] = await Promise.all([
    ordersBetween(supabase, range.compareStart, range.end),
    count().not("payment_status", "in", "(awaiting_payment,failed)"),
    count().eq("payment_status", "pending_verification"),
    count().eq("order_status", "payment_confirmed"),
    count().eq("order_status", "packed"),
    count().eq("order_status", "shipped").is("label_printed_at", null),
    supabase
      .from("orders")
      .select("id, order_number, full_name, city, created_at, total, payment_status, order_status")
      .not("payment_status", "in", "(awaiting_payment,failed)")
      .order("created_at", { ascending: false })
      .limit(6),
    supabase
      .from("orders")
      .select("cod_amount")
      .eq("payment_type", "cod")
      .eq("payment_status", "paid")
      .in("order_status", ["payment_confirmed", "packed", "shipped"])
      .limit(1000),
    countRefundsDue(supabase),
  ]);

  const startTime = range.start.getTime();
  const compareStartTime = range.compareStart.getTime();
  const compareEndTime = range.compareEnd.getTime();
  const currentRows: OrderPoint[] = [];
  const previousRows: OrderPoint[] = [];
  for (const row of rows) {
    const time = new Date(row.created_at).getTime();
    if (time >= startTime) currentRows.push(row);
    else if (time >= compareStartTime && time < compareEndTime) previousRows.push(row);
  }

  const slots = chartSlots(range);
  const now = Date.now();
  const chart: ChartPoint[] = slots.map((slot) => ({
    label: slot.label,
    title: slot.title,
    orders: 0,
    revenue: 0,
    upcoming: slot.start > now,
  }));
  let slotIndex = 0;
  for (const row of currentRows) {
    // rows come oldest first, so the slot only ever moves forward
    const time = new Date(row.created_at).getTime();
    while (slotIndex < slots.length - 1 && time >= slots[slotIndex].end) slotIndex += 1;
    const point = chart[slotIndex];
    if (!point) continue;
    if (!NOT_REAL_ORDER.includes(row.payment_status)) point.orders += 1;
    point.revenue += revenueOf(row);
  }

  return {
    range,
    current: totalsOf(currentRows),
    previous: totalsOf(previousRows),
    chart,
    allTimeOrders: allTimeRes.count ?? 0,
    pendingPayments: pendingRes.count ?? 0,
    toFulfill: toFulfillRes.count ?? 0,
    packed: packedRes.count ?? 0,
    labelsToPrint: labelsRes.error ? null : (labelsRes.count ?? 0),
    codToCollect: codRes.error
      ? null
      : {
          orders: codRes.data.length,
          amount: codRes.data.reduce((sum, row) => sum + Number(row.cod_amount), 0),
        },
    refundsDue,
    recentOrders: (recentRes.data ?? []) as AdminOrderRow[],
  };
}
