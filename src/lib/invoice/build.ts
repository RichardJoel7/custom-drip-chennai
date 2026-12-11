import { orderItemVariantLabel } from "@/lib/custom/order-item";
import { findState } from "@/lib/data/india-locations";
import { dueOnDelivery, isCodOrder, paidOnlineAmount } from "@/lib/payments/cod";
import { paymentMethodLabel } from "@/lib/payments/labels";
import type { OrderWithItems } from "@/types";

// The numbers on a GST tax invoice, worked out from an order (no PDF here: see ./pdf.ts).
//
// Prices on the site include GST, so each amount is split back into its taxable value and tax.
// Within Tamil Nadu (the seller's state) the tax is CGST + SGST, half each; to any other state
// it's IGST. Shipping and the COD charge are part of the same supply as the tees, so they're
// taxed at the tees' rate. All sums are done in paise so the invoice adds up to the order total.

/** HSN 6109: T-shirts, singlets and other vests, knitted or crocheted. */
export const TEE_HSN = "6109";

/** GST on clothing: 5% when a piece sells for up to ₹2,500 before GST, 18% above that. */
export const GST_LOW_RATE = 5;
export const GST_HIGH_RATE = 18;
export const GST_LOW_RATE_LIMIT = 2500;

/** GST state codes (the first two digits of a GSTIN). */
const GST_STATE_CODES: Record<string, string> = {
  "Jammu and Kashmir": "01",
  "Himachal Pradesh": "02",
  Punjab: "03",
  Chandigarh: "04",
  Uttarakhand: "05",
  Haryana: "06",
  Delhi: "07",
  Rajasthan: "08",
  "Uttar Pradesh": "09",
  Bihar: "10",
  Sikkim: "11",
  "Arunachal Pradesh": "12",
  Nagaland: "13",
  Manipur: "14",
  Mizoram: "15",
  Tripura: "16",
  Meghalaya: "17",
  Assam: "18",
  "West Bengal": "19",
  Jharkhand: "20",
  Odisha: "21",
  Chhattisgarh: "22",
  "Madhya Pradesh": "23",
  Gujarat: "24",
  "Dadra and Nagar Haveli and Daman and Diu": "26",
  Maharashtra: "27",
  Karnataka: "29",
  Goa: "30",
  Lakshadweep: "31",
  Kerala: "32",
  "Tamil Nadu": "33",
  Puducherry: "34",
  "Andaman and Nicobar Islands": "35",
  Telangana: "36",
  "Andhra Pradesh": "37",
  Ladakh: "38",
};

export interface InvoiceSeller {
  /** The registered business: House of Yaal. */
  legalName: string;
  /** The brand customers know: Custom Drip Chennai. */
  tradeName: string;
  gstin: string;
  address: string;
  email: string;
  website: string;
}

/** All amounts in rupees, to the paisa. */
export interface InvoiceLine {
  kind: "item" | "charge";
  title: string;
  /** Colour / size / prints. */
  detail: string | null;
  hsn: string | null;
  quantity: number | null;
  /** Price paid before any coupon, GST included. */
  gross: number;
  discount: number;
  taxable: number;
  /** GST %, e.g. 5. */
  rate: number;
  cgst: number;
  sgst: number;
  igst: number;
  /** gross − discount: what the customer pays for this line. */
  total: number;
}

export interface InvoiceTotals {
  gross: number;
  discount: number;
  taxable: number;
  cgst: number;
  sgst: number;
  igst: number;
  tax: number;
  total: number;
}

export interface Invoice {
  number: string;
  date: string;
  orderNumber: string;
  orderDate: string;
  seller: InvoiceSeller & { stateName: string; stateCode: string };
  buyer: {
    name: string;
    phone: string;
    email: string;
    addressLines: string[];
    stateName: string;
    stateCode: string | null;
  };
  /** "Tamil Nadu (33)" */
  placeOfSupply: string;
  /** IGST instead of CGST + SGST. */
  interState: boolean;
  lines: InvoiceLine[];
  totals: InvoiceTotals;
  amountInWords: string;
  couponCode: string | null;
  payment: {
    type: "prepaid" | "cod";
    /** "Paid online (UPI)", "UPI transfer", "Cash on Delivery" */
    method: string;
    paidOnline: number;
    dueOnDelivery: number;
    /** COD, delivered: the rest has been collected. */
    collected: boolean;
    /** Cashfree payment ID or the customer's UPI transaction ID. */
    reference: string | null;
    paidAt: string | null;
  };
  status: "active" | "cancelled" | "refunded";
}

const toPaise = (value: unknown) => Math.round(Number(value ?? 0) * 100);
const toRupees = (paise: number) => paise / 100;

/** "Tamil Nadu" → { name: "Tamil Nadu", code: "33" }; unknown text is kept as typed, without a code. */
export function gstState(value: string): { name: string; code: string | null } {
  const state = findState(value);
  if (!state) return { name: value.trim(), code: null };
  return { name: state.name, code: GST_STATE_CODES[state.name] ?? null };
}

function stateNameForCode(code: string): string {
  return Object.keys(GST_STATE_CODES).find((name) => GST_STATE_CODES[name] === code) ?? "";
}

/** The GST rate for a line, from what one piece sells for (GST included). */
export function gstRateFor(netPaise: number, quantity: number): number {
  const perPiece = netPaise / Math.max(quantity, 1);
  return perPiece / (1 + GST_LOW_RATE / 100) <= GST_LOW_RATE_LIMIT * 100 ? GST_LOW_RATE : GST_HIGH_RATE;
}

/** An InvoiceLine while it's being worked out: the same fields, amounts in paise. */
type PaiseLine = InvoiceLine;

function taxLine(
  base: Pick<PaiseLine, "kind" | "title" | "detail" | "hsn" | "quantity">,
  gross: number,
  discount: number,
  rate: number,
  interState: boolean
): PaiseLine {
  const total = gross - discount;
  const taxable = rate > 0 ? Math.round((total * 100) / (100 + rate)) : total;
  const tax = total - taxable;
  const cgst = interState ? 0 : Math.floor(tax / 2);
  return {
    ...base,
    gross,
    discount,
    taxable,
    rate,
    cgst,
    sgst: interState ? 0 : tax - cgst,
    igst: interState ? tax : 0,
    total,
  };
}

/** The invoice for a paid order, or null if it hasn't been given an invoice number yet. */
export function buildInvoice(order: OrderWithItems, seller: InvoiceSeller): Invoice | null {
  if (!order.invoice_number) return null;

  const sellerCode = seller.gstin.slice(0, 2);
  const buyerState = gstState(order.state ?? "");
  const interState = buyerState.code !== sellerCode;

  // The coupon came off the tees: share it out in proportion to each line, to the paisa.
  const items = order.order_items;
  const grosses = items.map((item) => toPaise(item.line_total));
  const itemsGross = grosses.reduce((sum, value) => sum + value, 0);
  const discountTotal = Math.min(Math.max(toPaise(order.discount_amount), 0), itemsGross);
  let discountLeft = discountTotal;
  const discounts = grosses.map((gross, index) => {
    if (index === grosses.length - 1) return discountLeft;
    const share = itemsGross > 0 ? Math.floor((discountTotal * gross) / itemsGross) : 0;
    discountLeft -= share;
    return share;
  });

  const lines: PaiseLine[] = items.map((item, index) =>
    taxLine(
      {
        kind: "item",
        title: item.product_name,
        detail: orderItemVariantLabel(item),
        hsn: TEE_HSN,
        quantity: item.quantity,
      },
      grosses[index],
      discounts[index],
      gstRateFor(grosses[index] - discounts[index], item.quantity),
      interState
    )
  );

  // Charges follow the main tee's rate (the biggest line).
  const principal = lines.reduce<PaiseLine | null>((best, line) => (!best || line.total > best.total ? line : best), null);
  const chargeRate = principal?.rate ?? GST_LOW_RATE;
  const charge = (title: string, paise: number) => {
    lines.push(taxLine({ kind: "charge", title, detail: null, hsn: null, quantity: null }, paise, 0, chargeRate, interState));
  };

  const shipping = toPaise(order.shipping_fee);
  if (shipping > 0) charge("Shipping Charges", shipping);
  const codFee = isCodOrder(order) ? toPaise(order.cod_fee) : 0;
  if (codFee > 0) charge("Cash on Delivery Charges", codFee);

  // Old orders with odd totals: whatever's left is shown, untaxed, so the invoice still adds up.
  const linesTotal = lines.reduce((sum, line) => sum + line.total, 0);
  const roundOff = toPaise(order.total) - linesTotal;
  if (roundOff !== 0) {
    lines.push({
      kind: "charge",
      title: "Round Off",
      detail: null,
      hsn: null,
      quantity: null,
      gross: roundOff,
      discount: 0,
      taxable: roundOff,
      rate: 0,
      cgst: 0,
      sgst: 0,
      igst: 0,
      total: roundOff,
    });
  }

  const sum = (key: keyof Pick<PaiseLine, "gross" | "discount" | "taxable" | "cgst" | "sgst" | "igst" | "total">) =>
    lines.reduce((total, line) => total + line[key], 0);
  const totalsPaise = {
    gross: sum("gross"),
    discount: sum("discount"),
    taxable: sum("taxable"),
    cgst: sum("cgst"),
    sgst: sum("sgst"),
    igst: sum("igst"),
    total: sum("total"),
  };

  const cod = isCodOrder(order);
  const online = order.payment_method === "cashfree";
  const method = cod
    ? "Cash on Delivery"
    : online
      ? `Paid online${paymentMethodLabel(order.gateway_payment_method) ? ` (${paymentMethodLabel(order.gateway_payment_method)})` : ""}`
      : "UPI transfer";

  return {
    number: order.invoice_number,
    date: order.invoice_date ?? order.paid_at ?? order.created_at,
    orderNumber: order.order_number,
    orderDate: order.created_at,
    seller: { ...seller, stateCode: sellerCode, stateName: stateNameForCode(sellerCode) },
    buyer: {
      name: order.full_name,
      phone: order.mobile_number,
      email: order.email,
      addressLines: [
        order.address_line1,
        order.address_line2,
        order.area,
        [order.city, order.pincode].filter(Boolean).join(" - "),
      ].filter((line): line is string => Boolean(line && line.trim())),
      stateName: buyerState.name,
      stateCode: buyerState.code,
    },
    placeOfSupply: buyerState.code ? `${buyerState.name} (${buyerState.code})` : buyerState.name,
    interState,
    lines: lines.map((line) => ({
      ...line,
      gross: toRupees(line.gross),
      discount: toRupees(line.discount),
      taxable: toRupees(line.taxable),
      cgst: toRupees(line.cgst),
      sgst: toRupees(line.sgst),
      igst: toRupees(line.igst),
      total: toRupees(line.total),
    })),
    totals: {
      gross: toRupees(totalsPaise.gross),
      discount: toRupees(totalsPaise.discount),
      taxable: toRupees(totalsPaise.taxable),
      cgst: toRupees(totalsPaise.cgst),
      sgst: toRupees(totalsPaise.sgst),
      igst: toRupees(totalsPaise.igst),
      tax: toRupees(totalsPaise.cgst + totalsPaise.sgst + totalsPaise.igst),
      total: toRupees(totalsPaise.total),
    },
    amountInWords: amountInWords(totalsPaise.total),
    couponCode: order.coupon_code && discountTotal > 0 ? order.coupon_code : null,
    payment: {
      type: cod ? "cod" : "prepaid",
      method,
      paidOnline: paidOnlineAmount(order),
      dueOnDelivery: dueOnDelivery(order),
      collected: cod && order.order_status === "delivered",
      reference: (online ? order.gateway_payment_id : order.upi_transaction_id) ?? null,
      paidAt: order.paid_at ?? null,
    },
    status:
      order.payment_status === "refunded" ? "refunded" : order.order_status === "cancelled" ? "cancelled" : "active",
  };
}

// ----- Amount in words (Indian numbering: thousand, lakh, crore) -------------------------------

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
  "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function belowHundred(n: number): string {
  if (n < 20) return ONES[n];
  return TENS[Math.floor(n / 10)] + (n % 10 ? `-${ONES[n % 10]}` : "");
}

function belowThousand(n: number): string {
  const hundreds = Math.floor(n / 100);
  const rest = n % 100;
  return [hundreds ? `${ONES[hundreds]} Hundred` : "", rest ? belowHundred(rest) : ""].filter(Boolean).join(" ");
}

function indianWords(n: number): string {
  if (n === 0) return "Zero";
  const crore = Math.floor(n / 10_000_000);
  const lakh = Math.floor(n / 100_000) % 100;
  const thousand = Math.floor(n / 1000) % 100;
  const rest = n % 1000;
  return [
    crore ? `${indianWords(crore)} Crore` : "",
    lakh ? `${belowHundred(lakh)} Lakh` : "",
    thousand ? `${belowHundred(thousand)} Thousand` : "",
    rest ? belowThousand(rest) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/** 74950 paise → "Indian Rupees Seven Hundred Forty-Nine and Fifty Paise Only" */
export function amountInWords(paise: number): string {
  const rupees = Math.floor(Math.abs(paise) / 100);
  const rest = Math.abs(paise) % 100;
  return `Indian Rupees ${indianWords(rupees)}${rest ? ` and ${belowHundred(rest)} Paise` : ""} Only`;
}
