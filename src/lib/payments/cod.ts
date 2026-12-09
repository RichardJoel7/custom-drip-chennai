import type { Order, Settings } from "@/types";

/** What a Cash on Delivery order costs, split into what's paid online now and on delivery. */
export interface CodTerms {
  /** The COD charge added to the prepaid total. */
  fee: number;
  /** The whole order, COD charge included. */
  total: number;
  /** Paid online when the order is placed: the COD charge plus the advance. */
  payNow: number;
  /** Collected in cash by the courier. */
  onDelivery: number;
}

const round2 = (value: number) => Math.round(value * 100) / 100;

/**
 * The COD price of an order whose prepaid total is `prepaidTotal`, worked out exactly as
 * place_cod_order() (0023) does. Null when COD is off, or would leave nothing to pay on delivery.
 */
export function codTerms(prepaidTotal: number, settings: Settings): CodTerms | null {
  if (!settings.cod_enabled) return null;
  const fee = Math.max(0, Number(settings.cod_fee ?? 0));
  const advance = Math.max(0, Number(settings.cod_advance ?? 0));
  const total = round2(prepaidTotal + fee);
  const payNow = round2(Math.max(fee + advance, 1));
  if (payNow >= total) return null;
  return { fee, total, payNow, onDelivery: round2(total - payNow) };
}

type CodFields = Pick<Order, "total" | "payment_type" | "cod_amount">;

export function isCodOrder(order: Pick<Order, "payment_type">) {
  return order.payment_type === "cod";
}

/** What's still to be collected on delivery: 0 for a prepaid order. */
export function dueOnDelivery(order: CodFields) {
  return isCodOrder(order) ? round2(Number(order.cod_amount ?? 0)) : 0;
}

/** What's paid online: the whole total, or a COD order's advance (COD charge included). */
export function paidOnlineAmount(order: CodFields) {
  return round2(Number(order.total) - dueOnDelivery(order));
}
