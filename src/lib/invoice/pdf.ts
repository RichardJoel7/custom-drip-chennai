import "server-only";
import fontkit from "@pdf-lib/fontkit";
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import { INVOICE_FONT_BOLD, INVOICE_FONT_REGULAR, INVOICE_LOGO_PNG } from "@/lib/invoice/assets";
import type { Invoice, InvoiceLine } from "@/lib/invoice/build";

// Draws a GST tax invoice as an A4 PDF, laid out like the big marketplaces' invoices: seller and
// invoice details, billing/shipping addresses, the items with their taxable value and GST, the
// totals in figures and words, and a "computer-generated, no signature needed" footer.

const PAGE: [number, number] = [595.28, 841.89];
const MARGIN = 36;
const WIDTH = PAGE[0] - MARGIN * 2;
/** Content stays above the footer. */
const FOOTER_TOP = MARGIN + 44;

const INK = rgb(0.04, 0.04, 0.04);
const MUTED = rgb(0.42, 0.42, 0.42);
const RULE = rgb(0.82, 0.82, 0.82);
const FILL = rgb(0.955, 0.955, 0.955);
const LIME = rgb(0.851, 1, 0.247); // #d9ff3f
const DANGER = rgb(0.72, 0.09, 0.09);

const IST = "Asia/Kolkata";

function formatDay(iso: string) {
  return new Date(iso).toLocaleDateString("en-IN", { timeZone: IST, day: "2-digit", month: "short", year: "numeric" });
}

function formatMoment(iso: string) {
  return new Date(iso).toLocaleString("en-IN", {
    timeZone: IST,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function money(amount: number) {
  return amount.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const rupees = (amount: number) => `₹${money(amount)}`;

interface TextOptions {
  size?: number;
  bold?: boolean;
  color?: RGB;
  align?: "left" | "right" | "center";
  /** The box to align within (right / center). */
  width?: number;
}

/** Holds the PDF, its fonts and the current page. */
class Writer {
  readonly pages: PDFPage[] = [];
  page: PDFPage;

  constructor(
    private readonly doc: PDFDocument,
    readonly regular: PDFFont,
    readonly bold: PDFFont,
    private readonly glyphs: Set<number>
  ) {
    this.page = this.addPage();
  }

  addPage() {
    this.page = this.doc.addPage(PAGE);
    this.pages.push(this.page);
    return this.page;
  }

  /** One line of text the font can draw: other characters (emoji, other scripts) become "?". */
  clean(text: string) {
    return Array.from(text.replace(/\s+/g, " ").trim())
      .map((char) => (this.glyphs.has(char.codePointAt(0) ?? 0) ? char : "?"))
      .join("");
  }

  font(bold?: boolean) {
    return bold ? this.bold : this.regular;
  }

  measure(text: string, size: number, bold?: boolean) {
    return this.font(bold).widthOfTextAtSize(this.clean(text), size);
  }

  text(value: string, x: number, y: number, options: TextOptions = {}) {
    const size = options.size ?? 8.5;
    const font = this.font(options.bold);
    const text = this.clean(value);
    if (!text) return;
    const width = font.widthOfTextAtSize(text, size);
    const left =
      options.align === "right"
        ? x + (options.width ?? 0) - width
        : options.align === "center"
          ? x + ((options.width ?? 0) - width) / 2
          : x;
    this.page.drawText(text, { x: left, y, size, font, color: options.color ?? INK });
  }

  /** Splits text into lines no wider than `maxWidth` (breaking long words if it must). */
  wrap(value: string, size: number, maxWidth: number, bold?: boolean): string[] {
    const font = this.font(bold);
    const fits = (text: string) => font.widthOfTextAtSize(text, size) <= maxWidth;
    const lines: string[] = [];
    let current = "";
    for (const word of this.clean(value).split(" ")) {
      const candidate = current ? `${current} ${word}` : word;
      if (fits(candidate)) {
        current = candidate;
        continue;
      }
      if (current) lines.push(current);
      current = "";
      for (const char of word) {
        if (current && !fits(current + char)) {
          lines.push(current);
          current = char;
        } else {
          current += char;
        }
      }
    }
    if (current) lines.push(current);
    return lines.length > 0 ? lines : [""];
  }

  rule(x1: number, y1: number, x2: number, y2: number, color: RGB = RULE, thickness = 0.6) {
    this.page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, color, thickness });
  }

  box(x: number, y: number, width: number, height: number, options: { fill?: RGB; border?: RGB } = {}) {
    this.page.drawRectangle({
      x,
      y,
      width,
      height,
      color: options.fill,
      borderColor: options.border,
      borderWidth: options.border ? 0.6 : 0,
    });
  }
}

// ----- table --------------------------------------------------------------------------------

interface Column {
  head: [string, string];
  width: number;
  align: "left" | "right" | "center";
}

interface CellLine {
  text: string;
  bold?: boolean;
  size?: number;
  muted?: boolean;
}

const CELL_X = 4;
const CELL_Y = 5;
const BODY_SIZE = 8;
const lineHeight = (size: number) => size * 1.3;

function columnsFor(interState: boolean): Column[] {
  const fixed: Column[] = [
    { head: ["Gross", "Amount ₹"], width: 54, align: "right" },
    { head: ["Discount", "₹"], width: 46, align: "right" },
    { head: ["Taxable", "Value ₹"], width: 54, align: "right" },
    ...(interState
      ? [{ head: ["IGST", "₹"], width: 56, align: "right" } as Column]
      : [
          { head: ["CGST", "₹"], width: 46, align: "right" } as Column,
          { head: ["SGST", "₹"], width: 46, align: "right" } as Column,
        ]),
    { head: ["Total", "₹"], width: 58, align: "right" },
  ];
  const lead: Column[] = [
    { head: ["#", ""], width: 18, align: "center" },
    { head: ["Description", ""], width: 0, align: "left" },
    { head: ["HSN", ""], width: 32, align: "center" },
    { head: ["Qty", ""], width: 24, align: "center" },
  ];
  const used = [...lead, ...fixed].reduce((sum, column) => sum + column.width, 0);
  lead[1].width = WIDTH - used;
  return [...lead, ...fixed];
}

function cellsFor(line: InvoiceLine, index: number | null, interState: boolean, descriptionWidth: number, w: Writer) {
  const description: CellLine[] = [
    ...w.wrap(line.title, 8.5, descriptionWidth - CELL_X * 2, line.kind === "item").map((text) => ({
      text,
      bold: line.kind === "item",
      size: 8.5,
    })),
    ...(line.detail
      ? w.wrap(line.detail, 7, descriptionWidth - CELL_X * 2).map((text) => ({ text, size: 7, muted: true }))
      : []),
  ];
  const tax = (amount: number, rate: number): CellLine[] => [
    { text: money(amount) },
    { text: `@${rate % 1 === 0 ? rate : rate.toFixed(1)}%`, size: 7, muted: true },
  ];
  return [
    [{ text: index === null ? "" : String(index) }],
    description,
    [{ text: line.hsn ?? "" }],
    [{ text: line.quantity === null ? "" : String(line.quantity) }],
    [{ text: money(line.gross) }],
    [{ text: line.discount > 0 ? `-${money(line.discount)}` : money(0) }],
    [{ text: money(line.taxable) }],
    ...(interState ? [tax(line.igst, line.rate)] : [tax(line.cgst, line.rate / 2), tax(line.sgst, line.rate / 2)]),
    [{ text: money(line.total), bold: true }],
  ] as CellLine[][];
}

function rowHeight(cells: CellLine[][]) {
  const heights = cells.map((lines) => lines.reduce((sum, line) => sum + lineHeight(line.size ?? BODY_SIZE), 0));
  return Math.max(...heights) + CELL_Y * 2;
}

function drawRow(w: Writer, columns: Column[], cells: CellLine[][], top: number, height: number, fill?: RGB) {
  if (fill) w.box(MARGIN, top - height, WIDTH, height, { fill });
  let x = MARGIN;
  columns.forEach((column, index) => {
    let y = top - CELL_Y;
    for (const line of cells[index] ?? []) {
      const size = line.size ?? BODY_SIZE;
      y -= size;
      w.text(line.text, x + CELL_X, y, {
        size,
        bold: line.bold,
        color: line.muted ? MUTED : INK,
        align: column.align,
        width: column.width - CELL_X * 2,
      });
      y -= lineHeight(size) - size;
    }
    if (index > 0) w.rule(x, top, x, top - height);
    x += column.width;
  });
  w.rule(MARGIN, top - height, MARGIN + WIDTH, top - height);
  w.rule(MARGIN, top, MARGIN, top - height);
  w.rule(MARGIN + WIDTH, top, MARGIN + WIDTH, top - height);
}

function drawHeaderRow(w: Writer, columns: Column[], top: number) {
  const cells = columns.map((column) => [
    { text: column.head[0], bold: true, size: 7 },
    ...(column.head[1] ? [{ text: column.head[1], bold: true, size: 7 }] : []),
  ]);
  const height = rowHeight(cells);
  w.rule(MARGIN, top, MARGIN + WIDTH, top);
  drawRow(w, columns, cells, top, height, FILL);
  return height;
}

// ----- the invoice -----------------------------------------------------------------------------

function drawTopOfFirstPage(w: Writer, invoice: Invoice, logo: Logo) {
  const top = PAGE[1] - MARGIN;
  w.box(0, PAGE[1] - 6, PAGE[0], 6, { fill: LIME });

  w.page.drawImage(logo, { x: MARGIN, y: top - 44, width: 44, height: 44 });
  w.text(invoice.seller.tradeName.toUpperCase(), MARGIN + 54, top - 17, { size: 14, bold: true });
  w.text(`A brand of ${invoice.seller.legalName}`, MARGIN + 54, top - 31, { size: 8.5, color: MUTED });

  w.text("TAX INVOICE", MARGIN, top - 17, { size: 16, bold: true, align: "right", width: WIDTH });
  w.text("Original for Recipient", MARGIN, top - 31, { size: 8, color: MUTED, align: "right", width: WIDTH });
  if (invoice.status !== "active") {
    w.text(invoice.status === "refunded" ? "ORDER CANCELLED · REFUNDED" : "ORDER CANCELLED", MARGIN, top - 44, {
      size: 8.5,
      bold: true,
      color: DANGER,
      align: "right",
      width: WIDTH,
    });
  }

  let y = top - 58;
  w.rule(MARGIN, y, MARGIN + WIDTH, y, INK, 0.8);
  y -= 16;

  // Sold by (left) and the invoice's numbers (right)
  const leftWidth = 270;
  let left = y;
  w.text("SOLD BY", MARGIN, left, { size: 7, bold: true, color: MUTED });
  left -= 13;
  w.text(invoice.seller.legalName, MARGIN, left, { size: 10, bold: true });
  left -= 12;
  w.text(`Trading as ${invoice.seller.tradeName}`, MARGIN, left, { size: 8.5 });
  // the address keeps the line breaks it was typed with in Settings
  for (const line of invoice.seller.address.split(/\r?\n/).flatMap((part) => w.wrap(part, 8.5, leftWidth))) {
    left -= 11.5;
    w.text(line, MARGIN, left, { size: 8.5 });
  }
  left -= 11.5;
  w.text(`State: ${invoice.seller.stateName} (${invoice.seller.stateCode})`, MARGIN, left, { size: 8.5 });
  left -= 13;
  w.text(`GSTIN: ${invoice.seller.gstin}`, MARGIN, left, { size: 9, bold: true });
  left -= 11.5;
  w.text(`${invoice.seller.email} · ${invoice.seller.website}`, MARGIN, left, { size: 8, color: MUTED });

  const metaX = MARGIN + 300;
  const metaWidth = WIDTH - 300;
  const labelWidth = 84;
  const rows: [string, string][] = [
    ["Invoice No.", invoice.number],
    ["Invoice Date", formatDay(invoice.date)],
    ["Order No.", invoice.orderNumber],
    ["Order Date", formatDay(invoice.orderDate)],
    ["Place of Supply", invoice.placeOfSupply],
    ["Payment", invoice.payment.type === "cod" ? "Cash on Delivery" : "Prepaid"],
  ];
  let right = y;
  rows.forEach(([label, value], index) => {
    const lines = w.wrap(value, 8.5, metaWidth - labelWidth, true);
    w.text(label, metaX, right, { size: 8, color: MUTED });
    lines.forEach((line, i) => w.text(line, metaX + labelWidth, right - i * 11, { size: index < 1 ? 9 : 8.5, bold: true }));
    right -= Math.max(lines.length, 1) * 11 + 3.5;
  });

  y = Math.min(left, right) - 16;

  // Billing and shipping (one address for both)
  const half = WIDTH / 2;
  const addressBlock: { text: string; size: number; bold?: boolean }[] = [
    { text: invoice.buyer.name, bold: true, size: 9.5 },
    ...invoice.buyer.addressLines.flatMap((line) => w.wrap(line, 8.5, half - 20).map((text) => ({ text, size: 8.5 }))),
    {
      text: `State: ${invoice.buyer.stateName}${invoice.buyer.stateCode ? ` (${invoice.buyer.stateCode})` : ""}`,
      size: 8.5,
    },
    { text: `Phone: ${invoice.buyer.phone}`, size: 8.5 },
  ];
  const blockHeight = 14 + addressBlock.reduce((sum, line) => sum + lineHeight(line.size), 0) + 10;
  w.box(MARGIN, y - blockHeight, WIDTH, blockHeight, { border: RULE });
  w.rule(MARGIN + half, y, MARGIN + half, y - blockHeight);
  for (const [index, title] of ["BILLING ADDRESS", "SHIPPING ADDRESS"].entries()) {
    const x = MARGIN + index * half + 10;
    let lineY = y - 13;
    w.text(title, x, lineY, { size: 7, bold: true, color: MUTED });
    lineY -= 3;
    for (const line of addressBlock) {
      lineY -= lineHeight(line.size);
      w.text(line.text, x, lineY + 2, { size: line.size, bold: line.bold });
    }
  }
  return y - blockHeight - 14;
}

function drawFooters(w: Writer, invoice: Invoice) {
  const total = w.pages.length;
  w.pages.forEach((page, index) => {
    w.page = page;
    const y = MARGIN + 30;
    w.rule(MARGIN, y, MARGIN + WIDTH, y);
    w.text("This is a computer-generated invoice and does not require a signature.", MARGIN, y - 12, {
      size: 8,
      bold: true,
      align: "center",
      width: WIDTH,
    });
    w.text(
      `${invoice.seller.tradeName} · ${invoice.seller.website} · ${invoice.seller.email} · Prices include GST.`,
      MARGIN,
      y - 23,
      { size: 7.5, color: MUTED, align: "center", width: WIDTH }
    );
    if (total > 1) {
      w.text(`${invoice.number} · Page ${index + 1} of ${total}`, MARGIN, y - 12, {
        size: 7.5,
        color: MUTED,
        align: "right",
        width: WIDTH,
      });
    }
  });
}

type Logo = Awaited<ReturnType<PDFDocument["embedPng"]>>;

/** Tax invoices as one PDF, each starting on a new page (the fonts and logo are stored once). */
export async function renderInvoicesPdf(invoices: Invoice[]): Promise<Uint8Array> {
  if (invoices.length === 0) throw new Error("No invoices to render");
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const [regular, bold, logo] = await Promise.all([
    doc.embedFont(Buffer.from(INVOICE_FONT_REGULAR, "base64"), { subset: false }),
    doc.embedFont(Buffer.from(INVOICE_FONT_BOLD, "base64"), { subset: false }),
    doc.embedPng(Buffer.from(INVOICE_LOGO_PNG, "base64")),
  ]);
  const first = invoices[0];
  const last = invoices[invoices.length - 1];
  if (invoices.length === 1) {
    doc.setTitle(`Tax Invoice ${first.number}`);
    doc.setSubject(`Tax invoice for order ${first.orderNumber}`);
  } else {
    doc.setTitle(`Tax Invoices (${invoices.length})`);
    doc.setSubject(`Tax invoices ${first.number} to ${last.number}`);
  }
  doc.setAuthor(first.seller.legalName);
  doc.setCreator(first.seller.tradeName);
  doc.setProducer(first.seller.tradeName);
  doc.setCreationDate(new Date());

  const glyphs = new Set(regular.getCharacterSet());
  for (const invoice of invoices) drawInvoice(new Writer(doc, regular, bold, glyphs), invoice, logo);
  return doc.save();
}

/** One tax invoice as PDF bytes. */
export function renderInvoicePdf(invoice: Invoice): Promise<Uint8Array> {
  return renderInvoicesPdf([invoice]);
}

/** Draws one invoice from a fresh page onwards (its page numbers count only its own pages). */
function drawInvoice(w: Writer, invoice: Invoice, logo: Logo) {
  let y = drawTopOfFirstPage(w, invoice, logo);

  // ----- items --------------------------------------------------------------------------------
  const columns = columnsFor(invoice.interState);
  const descriptionWidth = columns[1].width;
  y -= drawHeaderRow(w, columns, y);

  let itemNumber = 0;
  for (const line of invoice.lines) {
    const cells = cellsFor(line, line.kind === "item" ? ++itemNumber : null, invoice.interState, descriptionWidth, w);
    const height = rowHeight(cells);
    if (y - height < FOOTER_TOP + 10) {
      w.addPage();
      y = PAGE[1] - MARGIN;
      y -= drawHeaderRow(w, columns, y);
    }
    drawRow(w, columns, cells, y, height);
    y -= height;
  }

  const t = invoice.totals;
  const quantity = invoice.lines.reduce((sum, line) => sum + (line.quantity ?? 0), 0);
  const totalCells: CellLine[][] = [
    [{ text: "" }],
    [{ text: "TOTAL", bold: true }],
    [{ text: "" }],
    [{ text: String(quantity), bold: true }],
    [{ text: money(t.gross), bold: true }],
    [{ text: t.discount > 0 ? `-${money(t.discount)}` : money(0), bold: true }],
    [{ text: money(t.taxable), bold: true }],
    ...(invoice.interState
      ? [[{ text: money(t.igst), bold: true }]]
      : [[{ text: money(t.cgst), bold: true }], [{ text: money(t.sgst), bold: true }]]),
    [{ text: money(t.total), bold: true }],
  ];
  const totalHeight = rowHeight(totalCells);
  if (y - totalHeight < FOOTER_TOP + 10) {
    w.addPage();
    y = PAGE[1] - MARGIN;
  }
  drawRow(w, columns, totalCells, y, totalHeight, FILL);
  y -= totalHeight + 16;

  // ----- words, payment and the summary ------------------------------------------------------
  const leftWidth = 300;
  const words = w.wrap(invoice.amountInWords, 9, leftWidth, true);
  // (a COD order's advance and balance are in the summary on the right)
  const cod = invoice.payment.type === "cod";
  const payment: { text: string; bold?: boolean }[] = [{ text: invoice.payment.method, bold: true }];
  if (invoice.payment.paidAt) {
    payment.push({ text: `${cod ? "Advance paid" : "Paid"} on ${formatMoment(invoice.payment.paidAt)}` });
  }
  if (invoice.payment.reference) payment.push({ text: `Reference: ${invoice.payment.reference}` });
  if (invoice.couponCode) payment.push({ text: `Coupon applied: ${invoice.couponCode}` });

  const summary: [string, string, boolean][] = [
    ["Total taxable value", rupees(t.taxable), false],
    ...(invoice.interState
      ? ([["IGST", rupees(t.igst), false]] as [string, string, boolean][])
      : ([
          ["CGST", rupees(t.cgst), false],
          ["SGST", rupees(t.sgst), false],
        ] as [string, string, boolean][])),
  ];
  const leftHeight = 12 + words.length * 12 + 20 + 12 + payment.length * 11.5 + 18;
  // a cancelled COD order is never collected, so only its advance is shown
  const showBalance = cod && invoice.status === "active";
  const rightHeight = summary.length * 14 + 30 + (cod ? 15 : 0) + (showBalance ? 15 : 0);
  if (y - Math.max(leftHeight, rightHeight) < FOOTER_TOP + 6) {
    w.addPage();
    y = PAGE[1] - MARGIN;
  }

  let left = y;
  w.text("AMOUNT IN WORDS", MARGIN, left, { size: 7, bold: true, color: MUTED });
  for (const line of words) {
    left -= 12;
    w.text(line, MARGIN, left, { size: 9, bold: true });
  }
  left -= 18;
  w.text("Whether tax is payable under reverse charge: No", MARGIN, left, { size: 8 });
  left -= 18;
  w.text("PAYMENT", MARGIN, left, { size: 7, bold: true, color: MUTED });
  for (const line of payment) {
    left -= 11.5;
    w.text(line.text, MARGIN, left, { size: 8.5, bold: line.bold });
  }

  const boxX = MARGIN + WIDTH - 210;
  const boxWidth = 210;
  let right = y + 4;
  for (const [label, value] of summary) {
    right -= 14;
    w.text(label, boxX, right, { size: 8.5, color: MUTED });
    w.text(value, boxX, right, { size: 8.5, align: "right", width: boxWidth });
  }
  right -= 9;
  w.rule(boxX, right, boxX + boxWidth, right, INK, 0.8);
  right -= 17;
  w.text("Invoice Total", boxX, right, { size: 11, bold: true });
  w.text(rupees(t.total), boxX, right, { size: 11, bold: true, align: "right", width: boxWidth });
  if (cod) {
    right -= 15;
    w.text("Paid online (advance)", boxX, right, { size: 8.5, color: MUTED });
    w.text(rupees(invoice.payment.paidOnline), boxX, right, { size: 8.5, align: "right", width: boxWidth });
  }
  if (showBalance) {
    right -= 13;
    w.text(invoice.payment.collected ? "Paid on delivery" : "To pay on delivery", boxX, right, { size: 8.5, bold: true });
    w.text(rupees(invoice.payment.dueOnDelivery), boxX, right, { size: 8.5, bold: true, align: "right", width: boxWidth });
  }

  drawFooters(w, invoice);
}

/** "CDC/26-27/00001" → "Invoice-CDC-26-27-00001.pdf" */
export function invoiceFileName(invoice: Pick<Invoice, "number">) {
  return `Invoice-${invoice.number.replace(/[^A-Za-z0-9-]+/g, "-")}.pdf`;
}

/** A PDF download (never cached: invoices carry customers' addresses). */
function pdfDownload(pdf: Uint8Array, fileName: string, headers: Record<string, string> = {}) {
  return new Response(new Blob([pdf.slice()], { type: "application/pdf" }), {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${fileName}"`,
      "cache-control": "private, no-store",
      "x-robots-tag": "noindex",
      ...headers,
    },
  });
}

/** One invoice as a PDF download. */
export async function invoicePdfResponse(invoice: Invoice): Promise<Response> {
  return pdfDownload(await renderInvoicePdf(invoice), invoiceFileName(invoice));
}

/** Several invoices merged into one PDF download; `x-invoice-count` says how many it holds. */
export async function invoicesPdfResponse(invoices: Invoice[], fileName: string): Promise<Response> {
  return pdfDownload(await renderInvoicesPdf(invoices), fileName, { "x-invoice-count": String(invoices.length) });
}
