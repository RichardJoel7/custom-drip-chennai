"use client";

import { useState } from "react";
import { cn } from "@/lib/utils/cn";
import { formatPrice } from "@/lib/utils/format";
import type { ChartPoint } from "@/services/admin-stats";

/** 1, 2, 2.5, 5 or 10 × a power of ten, at least `value`. */
function niceCeil(value: number) {
  if (value <= 0) return 1;
  const magnitude = 10 ** Math.floor(Math.log10(value));
  const fraction = value / magnitude;
  const nice = fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 2.5 ? 2.5 : fraction <= 5 ? 5 : 10;
  return nice * magnitude;
}

/** ₹950, ₹12k, ₹1.5L */
function compactPrice(amount: number) {
  const trim = (n: number) => String(Number(n.toFixed(1)));
  if (amount >= 100_000) return `₹${trim(amount / 100_000)}L`;
  if (amount >= 1_000) return `₹${trim(amount / 1_000)}k`;
  return `₹${Math.round(amount)}`;
}

const TICKS = [4, 3, 2, 1, 0];

/** Revenue as lime bars, orders as a white line, one bar per hour / day / week / month. */
export function OrdersRevenueChart({ points, caption }: { points: ChartPoint[]; caption: string }) {
  const [active, setActive] = useState<number | null>(null);
  const count = points.length;
  const maxRevenue = Math.max(0, ...points.map((point) => point.revenue));
  const maxOrders = Math.max(0, ...points.map((point) => point.orders));
  const revenueTop = maxRevenue > 0 ? niceCeil(maxRevenue / 4) * 4 : 4000;
  const ordersTop = Math.max(4, Math.ceil(maxOrders / 4) * 4);
  const empty = maxRevenue === 0 && maxOrders === 0;

  const x = (index: number) => ((index + 0.5) / count) * 100;
  const y = (orders: number) => 100 - (orders / ordersTop) * 100;
  // the line stops at today: days still to come have no orders yet, not zero orders
  const line = points
    .flatMap((point, index) => (point.upcoming ? [] : [`${x(index)},${y(point.orders)}`]))
    .join(" ");

  // axis labels: up to 12 on a laptop (every month of a year), 6 on a phone
  const desktopEvery = Math.max(1, Math.ceil(count / 12));
  const phoneEvery = Math.max(1, Math.ceil(count / 6));
  const current = active !== null ? points[active] : undefined;

  return (
    <figure className="mt-5">
      <figcaption className="sr-only">{caption}</figcaption>

      <div className="flex items-center gap-4 text-xs text-background/70">
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="h-2.5 w-2.5 rounded-sm bg-accent" />
          Revenue (paid)
        </span>
        <span className="flex items-center gap-1.5">
          <span aria-hidden="true" className="relative h-0.5 w-4 rounded bg-background">
            <span className="absolute left-1/2 top-1/2 h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-background" />
          </span>
          Orders
        </span>
      </div>

      <div className="mt-4 flex gap-2">
        <div className="relative h-52 w-10 flex-none text-right text-[10px] tabular-nums text-background/50 sm:h-64 sm:w-12 sm:text-xs">
          {TICKS.map((tick) => (
            <span key={tick} className="absolute right-0 -translate-y-1/2" style={{ top: `${100 - tick * 25}%` }}>
              {compactPrice((revenueTop * tick) / 4)}
            </span>
          ))}
        </div>

        <div className="relative h-52 min-w-0 flex-1 sm:h-64" onMouseLeave={() => setActive(null)}>
          {TICKS.map((tick) => (
            <div
              key={tick}
              aria-hidden="true"
              className={cn("absolute inset-x-0 h-px", tick === 0 ? "bg-background/30" : "bg-background/10")}
              style={{ top: `${100 - tick * 25}%` }}
            />
          ))}

          <div className="absolute inset-0 flex items-end gap-[2px] sm:gap-1">
            {points.map((point, index) =>
              point.upcoming ? (
                <div key={index} aria-hidden="true" className="h-full min-w-0 flex-1" />
              ) : (
                <button
                  key={index}
                  type="button"
                  onMouseEnter={() => setActive(index)}
                  onFocus={() => setActive(index)}
                  onBlur={() => setActive(null)}
                  onClick={() => setActive(index)}
                  aria-label={`${point.title}: ${formatPrice(point.revenue)} revenue, ${point.orders} ${point.orders === 1 ? "order" : "orders"}`}
                  className={cn(
                    "flex h-full min-w-0 flex-1 items-end justify-center rounded-t-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent",
                    active === index && "bg-background/5"
                  )}
                >
                  <span
                    className={cn(
                      "w-full max-w-10 rounded-t-[3px] bg-accent transition-opacity",
                      active !== null && active !== index ? "opacity-35" : "opacity-100"
                    )}
                    style={{
                      height: point.revenue > 0 ? `max(2px, ${(point.revenue / revenueTop) * 100}%)` : 0,
                    }}
                  />
                </button>
              )
            )}
          </div>

          <svg
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full overflow-visible text-background"
            viewBox="0 0 100 100"
            preserveAspectRatio="none"
          >
            <polyline
              points={line}
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
          </svg>

          {points.map((point, index) =>
            !point.upcoming && (count <= 45 || active === index) ? (
              <span
                key={index}
                aria-hidden="true"
                className={cn(
                  "pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-background",
                  active === index ? "h-3 w-3 bg-background" : "h-1.5 w-1.5 bg-foreground"
                )}
                style={{ left: `${x(index)}%`, top: `${y(point.orders)}%` }}
              />
            ) : null
          )}

          {current && active !== null && (
            <div
              className="pointer-events-none absolute top-1 z-10 w-max max-w-52 -translate-x-1/2 rounded-xl bg-background px-3 py-2 text-xs text-foreground shadow-lg"
              style={{ left: `${Math.min(85, Math.max(15, x(active)))}%` }}
            >
              <p className="font-semibold">{current.title}</p>
              <p className="mt-1 flex justify-between gap-5">
                <span className="text-muted-foreground">Revenue</span>
                <span className="font-semibold tabular-nums">{formatPrice(current.revenue)}</span>
              </p>
              <p className="flex justify-between gap-5">
                <span className="text-muted-foreground">Orders</span>
                <span className="font-semibold tabular-nums">{current.orders}</span>
              </p>
            </div>
          )}

          {empty && (
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
              <p className="rounded-full bg-background/10 px-4 py-2 text-sm text-background/70">No orders in this period</p>
            </div>
          )}
        </div>

        <div className="relative h-52 w-6 flex-none text-[10px] tabular-nums text-background/50 sm:h-64 sm:w-8 sm:text-xs">
          {TICKS.map((tick) => (
            <span key={tick} className="absolute left-0 -translate-y-1/2" style={{ top: `${100 - tick * 25}%` }}>
              {(ordersTop * tick) / 4}
            </span>
          ))}
        </div>
      </div>

      <div
        aria-hidden="true"
        className="mt-2 flex h-4 gap-[2px] pl-12 pr-8 text-[10px] text-background/50 sm:gap-1 sm:pl-14 sm:pr-10 sm:text-xs"
      >
        {points.map((point, index) => {
          const onDesktop = index % desktopEvery === 0;
          const onPhone = index % phoneEvery === 0;
          return (
            <span key={index} className="relative min-w-0 flex-1">
              <span
                className={cn(
                  "absolute left-1/2 -translate-x-1/2 whitespace-nowrap",
                  onPhone && !onDesktop && "sm:invisible",
                  !onPhone && onDesktop && "invisible sm:visible",
                  !onPhone && !onDesktop && "invisible"
                )}
              >
                {point.label}
              </span>
            </span>
          );
        })}
      </div>
    </figure>
  );
}
