/**
 * The built-in presets (docs/INVOICE_TEMPLATE_BUILDER.md §5.9): real,
 * distinct starting layouts. Their text is made from the print words of the
 * admin's language when a template is created (D-P09, D-P13), and is then
 * stored in the template like any other text. A preset is only a starting
 * point (D-P02): nothing prints from one until a template made from it is set
 * as the default. Visual polish is P2's; what is pinned here is that every
 * preset is a valid template that fits its page.
 *
 * Client-safe.
 */
import { canvasForSize, CATEGORY_DEFAULT_SIZE, type CanvasSizeKey } from "./canvas-sizes";
import type { FieldKey } from "./field-keys";
import {
  DEFAULT_FORMAT,
  defaultElement,
  type ElementBinding,
  type ElementConfigMap,
  type ElementFormat,
  type ElementStyle,
  type ElementType,
  type FlowConfig,
  type PriceSummaryRow,
  type ShowOn,
  type TemplateCategory,
  type TemplateDesign,
  type TemplateElement,
} from "./types";
import type { PrintWords } from "./words";

export const PRESET_KEYS = [
  "standard-receipt",
  "compact-thermal",
  "thermal-58",
  "standard-invoice",
  "minimal",
  "premium",
  "compact-a5",
  "letter",
  "standard-quotation",
  "minimal-quotation",
] as const;
export type PresetKey = (typeof PRESET_KEYS)[number];

export function isPresetKey(value: unknown): value is PresetKey {
  return typeof value === "string" && (PRESET_KEYS as readonly string[]).includes(value);
}

/**
 * The standard print of each category as a preset (main-app, owner
 * 2026-10-13): the receipt is today's `renderReceiptHtml` drawn as a
 * template, so the manager can show it and a template can start from it. The
 * standard print itself is unchanged (D-P02). The invoice has no legacy
 * layout (the page print is the sale page), so its standard preset is new.
 * A quotation has no other print: without a default it prints its standard
 * preset (docs/QUOTATION_PLAN.md §4.5).
 */
export const STANDARD_PRESETS: Record<TemplateCategory, PresetKey> = {
  receipt: "standard-receipt",
  invoice: "standard-invoice",
  quotation: "standard-quotation",
};

export function isStandardPreset(key: string): boolean {
  return Object.values(STANDARD_PRESETS).includes(key as PresetKey);
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

type Placement = [x: number, y: number, width: number, height: number];

type Extra<T extends ElementType> = {
  showOn?: ShowOn;
  style?: Partial<ElementStyle>;
  config?: Partial<ElementConfigMap[T]>;
  binding?: ElementBinding;
  format?: ElementFormat;
  flow?: Partial<FlowConfig>;
};

/** Builds a preset's elements in drawing order, each id and z-index in turn. */
function builder() {
  const elements: TemplateElement[] = [];
  return {
    elements,
    add<T extends ElementType>(type: T, name: string, [x, y, width, height]: Placement, extra: Extra<T> = {}) {
      const base = defaultElement(type, {
        id: `${type}-${elements.length + 1}`,
        name,
        xMm: x,
        yMm: y,
        zIndex: elements.length + 1,
      }) as TemplateElement;
      const element = {
        ...base,
        widthMm: width,
        heightMm: height,
        ...(extra.showOn ? { showOn: extra.showOn } : {}),
        ...(extra.binding ? { binding: extra.binding } : {}),
        ...(extra.format ? { format: extra.format } : {}),
        style: { ...base.style, ...extra.style },
        config: { ...base.config, ...extra.config },
        ...(base.flow ? { flow: { ...base.flow, ...extra.flow } } : {}),
      } as TemplateElement;
      elements.push(element);
      return element;
    },
  };
}

const fixed = (text: string): ElementBinding => ({ mode: "fixed", text });
const field = (key: FieldKey, extra: Omit<ElementBinding, "mode" | "field"> = {}): ElementBinding => ({
  mode: "field",
  field: key,
  ...extra,
});

const row = (key: PriceSummaryRow["key"], label: string, options: Partial<Omit<PriceSummaryRow, "key" | "label">> = {}): PriceSummaryRow => ({
  key,
  label,
  hideWhenZero: options.hideWhenZero ?? false,
  asDeduction: options.asDeduction ?? false,
  bold: options.bold ?? false,
});

/** The invoice's totals, in the order a reader adds them up. */
function invoiceRows(w: PrintWords): PriceSummaryRow[] {
  return [
    row("subtotal", w.receipt.subtotal),
    row("discount", w.receipt.discount, { hideWhenZero: true, asDeduction: true }),
    row("tax", w.receipt.tax, { hideWhenZero: true }),
    row("rounding", w.receipt.rounding, { hideWhenZero: true }),
    row("total", w.receipt.total, { bold: true }),
    row("paid", w.receipt.paid, { hideWhenZero: true }),
    row("due", w.receipt.due, { hideWhenZero: true, bold: true }),
  ];
}

function invoiceColumns(w: PrintWords, withSku = true) {
  return [
    { key: "item.name" as const, label: w.text.description, widthPct: withSku ? 38 : 50, align: "left" as const },
    ...(withSku ? [{ key: "item.sku" as const, label: w.fields["item.sku"], widthPct: 14, align: "left" as const }] : []),
    { key: "item.qty" as const, label: w.receipt.qty, widthPct: 10, align: "center" as const },
    { key: "item.unitPrice" as const, label: w.text.unitPrice, widthPct: 13, align: "right" as const },
    { key: "item.lineDiscount" as const, label: w.receipt.discount, widthPct: 11, align: "right" as const },
    { key: "item.lineTotal" as const, label: w.text.lineTotal, widthPct: 14, align: "right" as const },
  ];
}

function invoiceSummaryFields(w: PrintWords) {
  return [
    { key: "sale.number" as const, visible: true, label: w.text.invoiceNo },
    { key: "sale.date" as const, visible: true, label: w.text.invoiceDate },
    { key: "sale.paymentStatus" as const, visible: true, label: w.fields["sale.paymentStatus"] },
    { key: "branch.name" as const, visible: false, label: w.text.branch },
    { key: "sale.cashier" as const, visible: false, label: w.text.servedBy },
  ];
}

const BILL_TO_FIELDS = [
  { key: "name" as const, visible: true },
  { key: "phone" as const, visible: true },
  { key: "email" as const, visible: true },
  { key: "address" as const, visible: true },
];

/** What a preset is built for, besides its language. */
export interface PresetOptions {
  /**
   * v1.1 (W5-T2): the business runs the restaurant, so its receipts name the sale's table: the receipt presets list
   * `sale.table` in the Sale Summary and draw the box with the row's room. Without it (a retail business) the receipt
   * presets are exactly what 1.0 drew: no field, and no empty row on the paper.
   */
  tableRow?: boolean;
}

type PresetBuild = (w: PrintWords, options: PresetOptions) => Pick<TemplateDesign, "canvas" | "elements"> & { format?: TemplateDesign["format"] };

// ---------------------------------------------------------------------------
// Receipts
// ---------------------------------------------------------------------------

/**
 * v1.1 (W5-T2): the room the table's row takes in the standard receipt's summary at a restaurant. A row of its 9 px type
 * is 3.2 mm with the gap above it, and the box for five rows (15 mm) was 0.7 mm short of them already: six rows need
 * 18.9 mm (`keyValueRowsMm`), so the box grows to 19. Switching the restaurant on makes the same room in a saved
 * receipt (receipt-table-row.ts), so a saved standard receipt and a new one match.
 */
const STANDARD_TABLE_ROOM = 4;

/**
 * Today's receipt (lib/pos/receipt-print.ts) as a template, on the 80 mm
 * roll's printable 72 mm: logo, business name and contact lines with the
 * branch, the header lines, the receipt facts, the lines, the totals with
 * the tax row's rules, TOTAL between rules, the payments, change and balance
 * due, the extra lines, the sale's barcode, the provisional note, the thanks
 * and the footer. Its type sizes are the receipt's. Every block whose data is
 * missing prints nothing, as on the receipt. At a restaurant (`tableRow`) the
 * facts name the sale's table, under the receipt number.
 */
function standardReceipt(w: PrintWords, options: PresetOptions): ReturnType<PresetBuild> {
  const tableRoom = options.tableRow ? STANDARD_TABLE_ROOM : 0;
  const left = 4;
  const width = 72;
  const ink = "#000000";
  const small = { fontSizePx: 9, lineHeight: 1.25, color: ink };
  const dashed = { borderColor: ink, borderStyle: "dashed" as const };
  const solid = { borderColor: ink };
  const b = builder();
  b.add("image", w.text.nLogo, [left + 16, 2, 40, 12], { config: { source: "storeLogo", fit: "contain" } });
  b.add("text", w.text.nHeader, [left, 14.5, width, 5.5], {
    binding: field("store.name"),
    style: { fontSizePx: 13, fontWeight: 700, lineHeight: 1.1, textAlign: "center", color: ink },
  });
  b.add("businessHeader", w.text.nHeader, [left, 20.5, width, 13], {
    config: {
      logoPlacement: "none",
      fields: [
        { key: "address", visible: true },
        { key: "phone", visible: true },
        { key: "email", visible: true },
        { key: "branch", visible: true },
        { key: "logo", visible: false },
        { key: "name", visible: false },
      ],
    },
    style: { ...small, textAlign: "center" },
  });
  b.add("notes", w.text.nHeaderNote, [left, 34, width, 4], {
    config: { source: "header", title: "" },
    style: { ...small, textAlign: "center" },
  });
  b.add("line", w.text.nDivider, [left, 38.5, width, 0.3], { style: dashed });
  b.add("orderSummary", w.text.nSummary, [left, 39.5, width, 15 + tableRoom], {
    config: {
      fields: [
        { key: "sale.number", visible: true, label: w.receipt.receipt },
        // v1.1 (W5-T2): a restaurant sale's table, under the number (a sale without one prints no row).
        ...(options.tableRow ? [{ key: "sale.table" as const, visible: true, label: w.fields["sale.table"] }] : []),
        { key: "sale.date", visible: true, label: w.receipt.date },
        { key: "sale.register", visible: true, label: w.fields["sale.register"] },
        { key: "sale.cashier", visible: true, label: w.receipt.cashier },
        { key: "customer.name", visible: true, label: w.receipt.customer },
      ],
    },
    style: { ...small, gapMm: 0.4 },
  });
  b.add("line", w.text.nDivider, [left, 55.5 + tableRoom, width, 0.3], { style: dashed });
  // The table's box holds its heading and one row: the roll grows with the sale.
  b.add("productTable", w.text.nProducts, [left, 56.5 + tableRoom, width, 9], {
    config: {
      columns: [
        { key: "item.qty", label: w.receipt.qty, widthPct: 14, align: "center" },
        { key: "item.name", label: w.receipt.item, widthPct: 42, align: "left" },
        { key: "item.unitPrice", label: w.receipt.price, widthPct: 22, align: "right" },
        { key: "item.amount", label: w.receipt.amount, widthPct: 22, align: "right" },
      ],
      lines: "none",
      headerFill: "",
      headerColor: ink,
      cells: "wrap",
    },
    style: { ...small, lineHeight: 1.2 },
  });
  b.add("priceSummary", w.text.nTotals, [left, 66.5 + tableRoom, width, 14], {
    config: {
      rows: [
        row("subtotal", w.receipt.subtotal),
        row("discount", w.receipt.discount, { hideWhenZero: true, asDeduction: true }),
        row("tax", w.receipt.tax, { hideWhenZero: true }),
        row("rounding", w.receipt.rounding, { hideWhenZero: true }),
      ],
    },
    style: { ...small, gapMm: 0.4 },
  });
  b.add("line", w.text.nDivider, [left, 81 + tableRoom, width, 0.3], { style: solid });
  b.add("priceSummary", w.text.nTotals, [left, 81.5 + tableRoom, width, 6], {
    config: { rows: [row("total", w.receipt.total, { bold: true })] },
    style: { ...small, fontSizePx: 12, fontWeight: 700 },
  });
  b.add("line", w.text.nDivider, [left, 88 + tableRoom, width, 0.3], { style: solid });
  b.add("priceSummary", w.text.nTotals, [left, 89 + tableRoom, width, 14], {
    config: {
      rows: [
        row("payments", ""),
        row("change", w.receipt.change, { hideWhenZero: true }),
        row("due", w.receipt.due, { hideWhenZero: true, bold: true }),
        row("extras", ""),
      ],
    },
    style: { ...small, gapMm: 0.4 },
  });
  b.add("line", w.text.nDivider, [left, 104 + tableRoom, width, 0.3], { style: dashed });
  b.add("barcode", w.text.nBarcode, [left + 7, 105.5 + tableRoom, width - 14, 12], { config: { source: "saleNumber", textSizePx: 9 } });
  b.add("text", w.text.nProvisional, [left, 118.5 + tableRoom, width, 7], {
    binding: field("sale.provisionalNote"),
    style: { ...small, fontSizePx: 8, textAlign: "center" },
  });
  b.add("text", w.text.nThanks, [left, 126 + tableRoom, width, 4.5], {
    binding: fixed(w.receipt.thanks),
    style: { ...small, fontSizePx: 10, fontWeight: 700, textAlign: "center" },
  });
  b.add("notes", w.text.nFooterNote, [left, 131 + tableRoom, width, 4], {
    config: { source: "footer", title: "" },
    style: { ...small, textAlign: "center" },
  });
  const bottom = 137 + tableRoom;
  return { canvas: canvasForSize("thermal-80", { heightMm: bottom, minHeightMm: bottom }), elements: b.elements };
}

/**
 * A dense receipt, on an 80 or 58 mm roll: the business, the sale facts, the
 * lines, the totals with the payments, and a QR code of the sale number a
 * till can scan for a return. The 58 mm one keeps three columns.
 */
function compactReceipt(w: PrintWords, size: "thermal-80" | "thermal-58", options: PresetOptions): ReturnType<PresetBuild> {
  const narrow = size === "thermal-58";
  const left = narrow ? 5 : 4;
  const width = narrow ? 48 : 72;
  const small = { fontSizePx: narrow ? 9 : 10, lineHeight: 1.2 };
  const b = builder();
  b.add("businessHeader", w.text.nHeader, [left, 2, width, 18], {
    config: { logoPlacement: "top" },
    style: { ...small, textAlign: "center" },
  });
  b.add("text", w.text.nTitle, [left, 21, width, 5], {
    binding: fixed(w.receipt.receipt),
    style: { ...small, fontWeight: 700, textAlign: "center" },
  });
  // v1.1 (W5-T2): at a restaurant the table's row comes with its room, one row of the summary's type and the gap above
  // it (3.4 mm at 9 px, 3.7 at 10), to the half millimetre as switching the restaurant on makes it in a saved one.
  const tableRoom = !options.tableRow ? 0 : narrow ? 3.5 : 4;
  const summaryHeight = (narrow ? 8 : 12) + tableRoom;
  b.add("orderSummary", w.text.nSummary, [left, 27, width, summaryHeight], {
    config: {
      fields: [
        { key: "sale.number", visible: true, label: w.receipt.receipt },
        // A restaurant sale's table, under the number (a sale without one prints no row).
        ...(options.tableRow ? [{ key: "sale.table" as const, visible: true, label: w.fields["sale.table"] }] : []),
        { key: "sale.date", visible: true, label: w.receipt.date },
        { key: "sale.cashier", visible: !narrow, label: w.receipt.cashier },
      ],
    },
    style: small,
  });
  const tableTop = 27 + summaryHeight + 2;
  b.add("line", w.text.nDivider, [left, tableTop - 1, width, 0.3], { style: { borderStyle: "dashed" } });
  b.add("productTable", w.text.nProducts, [left, tableTop, width, 10], {
    config: {
      columns: [
        { key: "item.name", label: w.receipt.item, widthPct: narrow ? 44 : 52, align: "left" },
        { key: "item.qty", label: w.receipt.qty, widthPct: narrow ? 22 : 14, align: "center" },
        { key: "item.lineTotal", label: w.receipt.amount, widthPct: 34, align: "right" },
      ],
      lines: "none",
      headerFill: "",
      cells: "wrap",
    },
    style: small,
  });
  const totalsTop = tableTop + 12;
  b.add("line", w.text.nDivider, [left, totalsTop - 1, width, 0.3], { style: { borderStyle: "dashed" } });
  b.add("priceSummary", w.text.nTotals, [left, totalsTop, width, 30], {
    config: {
      rows: [
        row("subtotal", w.receipt.subtotal),
        row("discount", w.receipt.discount, { hideWhenZero: true, asDeduction: true }),
        row("tax", w.receipt.tax, { hideWhenZero: true }),
        row("rounding", w.receipt.rounding, { hideWhenZero: true }),
        row("total", w.receipt.total, { bold: true }),
        row("payments", ""),
        row("change", w.receipt.change, { hideWhenZero: true }),
        row("due", w.receipt.due, { hideWhenZero: true, bold: true }),
      ],
    },
    style: small,
  });
  const qrSize = narrow ? 18 : 20;
  const qrTop = totalsTop + 32;
  b.add("qr", w.text.nQr, [left + (width - qrSize) / 2, qrTop, qrSize, qrSize], { config: { source: "saleNumber" } });
  b.add("text", w.text.nThanks, [left, qrTop + qrSize + 2, width, 5], {
    binding: fixed(w.receipt.thanks),
    style: { ...small, textAlign: "center" },
  });
  const bottom = qrTop + qrSize + 2 + 5 + 2;
  return { canvas: canvasForSize(size, { heightMm: bottom, minHeightMm: bottom }), elements: b.elements };
}

// ---------------------------------------------------------------------------
// Invoices
// ---------------------------------------------------------------------------

/**
 * A clean A4 sale invoice (new: posify had no A4 layout): "INVOICE" and the
 * logo, the invoice facts, the business and Bill to side by side, the lines
 * with SKU, quantity, unit price, discount and total, the totals at the
 * right, the payments and the note at the left, a signature line, and the
 * thank-you and the footer on every page.
 */
function standardInvoice(w: PrintWords, size: CanvasSizeKey = "a4-portrait"): ReturnType<PresetBuild> {
  const letter = size === "letter-portrait";
  const pageWidth = letter ? 215.9 : 210;
  const pageHeight = letter ? 279.4 : 297;
  const left = 15;
  const width = pageWidth - left * 2;
  const right = left + width;
  const ink = "#1f2933";
  const muted = "#616e7c";
  const body = { fontSizePx: 12, color: ink };
  // Letter is 17.6 mm shorter than A4: the table gives up that height, and what sits under it moves up.
  const shorter = 297 - pageHeight;
  const below = (y: number) => y - shorter;
  const b = builder();
  b.add("text", w.text.nTitle, [left, 14, 90, 11], {
    binding: fixed(w.text.invoice),
    style: { fontSizePx: 28, fontWeight: 700, lineHeight: 1.2, color: ink },
  });
  b.add("image", w.text.nLogo, [right - 70, 12, 70, 16], {
    config: { source: "storeLogo", fit: "contain", nameWhenNoLogo: true },
    style: { fontSizePx: 20, fontWeight: 700, textAlign: "right", verticalAlign: "middle", color: ink },
  });
  b.add("orderSummary", w.text.nSummary, [left, 30, 80, 22], {
    config: { fields: invoiceSummaryFields(w), valueAlign: "left" },
    style: { ...body, gapMm: 1.5 },
  });
  b.add("line", w.text.nDivider, [left, 55, width, 0.3], { style: { borderColor: "#d9dee3" } });
  // The business and the customer print once; later pages give their room to rows.
  b.add("businessHeader", w.text.nHeader, [left, 60, width / 2 - 5, 32], {
    showOn: "first",
    config: {
      logoPlacement: "none",
      fields: [
        { key: "name", visible: true },
        { key: "address", visible: true },
        { key: "phone", visible: true },
        { key: "email", visible: true },
        { key: "branch", visible: false },
        { key: "logo", visible: false },
      ],
    },
    style: { ...body, lineHeight: 1.5, color: muted },
  });
  b.add("customerAddress", w.text.nCustomer, [left + width / 2 + 5, 60, width / 2 - 5, 32], {
    showOn: "first",
    config: { title: w.text.billTo, fields: BILL_TO_FIELDS },
    style: { ...body, lineHeight: 1.5, color: muted },
  });
  // Eight lines fit above the totals on page 1; more continue on the next pages.
  b.add("productTable", w.text.nProducts, [left, 98, width, 100 - shorter], {
    config: { columns: invoiceColumns(w), lines: "rows", headerFill: "#f1f3f5", headerColor: ink },
    style: { ...body, lineHeight: 1.6, borderColor: "#d9dee3" },
  });
  b.add("priceSummary", w.text.nTotals, [right - 75, below(204), 75, 40], {
    config: { rows: invoiceRows(w), labelAlign: "left" },
    style: { ...body, lineHeight: 1.5, gapMm: 1.5 },
  });
  b.add("text", w.text.nTitle, [left, below(204), 90, 5], {
    showOn: "last",
    binding: fixed(w.text.paymentsTitle),
    style: { ...body, fontWeight: 600 },
  });
  b.add("priceSummary", w.text.nTotals, [left, below(210), 90, 14], {
    config: { rows: [row("payments", "")] },
    style: { ...body, color: muted },
  });
  b.add("notes", w.text.nNotes, [left, below(226), 90, 18], {
    showOn: "last",
    config: { source: "saleNote", title: w.text.notesTitle },
    style: { ...body, color: muted },
  });
  b.add("line", w.text.nSignature, [right - 60, pageHeight - 38, 60, 0.3], { showOn: "last", style: { borderColor: ink } });
  b.add("text", w.text.nSignature, [right - 60, pageHeight - 36.5, 60, 5], {
    showOn: "last",
    binding: fixed(w.text.signature),
    style: { fontSizePx: 10, textAlign: "center", color: muted },
  });
  b.add("line", w.text.nDivider, [left, pageHeight - 25, width, 0.3], { style: { borderColor: "#eef0f2" } });
  b.add("text", w.text.nThanks, [left, pageHeight - 22, width / 2, 5], {
    binding: fixed(w.text.thanksInvoice),
    style: { fontSizePx: 11, color: muted },
  });
  b.add("text", w.text.nThanks, [left + width / 2, pageHeight - 22, width / 2, 5], {
    binding: field("page.label"),
    style: { fontSizePx: 10, textAlign: "right", color: muted },
  });
  b.add("notes", w.text.nFooterNote, [left, pageHeight - 16, width, 6], {
    config: { source: "footer", title: "" },
    style: { fontSizePx: 10, color: muted },
  });
  return { canvas: canvasForSize(size), elements: b.elements };
}

/** Clean: thin rules, white space. */
function minimalInvoice(w: PrintWords): ReturnType<PresetBuild> {
  const b = builder();
  b.add("businessHeader", w.text.nHeader, [10, 10, 120, 28]);
  b.add("text", w.text.nTitle, [140, 10, 60, 10], {
    binding: fixed(w.text.invoice),
    style: { fontSizePx: 22, fontWeight: 600, textAlign: "right", color: "#222222" },
  });
  b.add("orderSummary", w.text.nSummary, [140, 22, 60, 16], { config: { fields: invoiceSummaryFields(w).slice(0, 3) } });
  b.add("line", w.text.nDivider, [10, 42, 190, 0.5], { style: { borderColor: "#cccccc" } });
  b.add("customerAddress", w.text.nCustomer, [10, 46, 100, 30], { showOn: "first", config: { title: w.text.billTo, fields: BILL_TO_FIELDS } });
  b.add("productTable", w.text.nProducts, [10, 80, 190, 150], {
    config: { columns: invoiceColumns(w, false), lines: "rows", headerFill: "", headerColor: "#555555" },
  });
  b.add("notes", w.text.nNotes, [10, 236, 100, 26], { showOn: "last", config: { source: "saleNote", title: w.text.notesTitle } });
  b.add("priceSummary", w.text.nTotals, [120, 236, 80, 36], { config: { rows: invoiceRows(w) } });
  b.add("text", w.text.nThanks, [10, 280, 190, 7], {
    showOn: "last",
    binding: fixed(w.text.thanksInvoice),
    style: { textAlign: "center", fontSizePx: 11, color: "#666666" },
  });
  return { canvas: canvasForSize("a4-portrait"), elements: b.elements };
}

/** Logo-led header, an accent colour, boxed sections. */
function premiumInvoice(w: PrintWords): ReturnType<PresetBuild> {
  const accent = "#1f4e79";
  const b = builder();
  b.add("box", w.text.nBox, [10, 10, 190, 34], { style: { background: accent, radiusPx: 6 } });
  b.add("businessHeader", w.text.nHeader, [14, 12, 112, 30], {
    config: { logoPlacement: "top" },
    style: { color: "#ffffff" },
  });
  b.add("text", w.text.nTitle, [136, 14, 60, 12], {
    binding: fixed(w.text.invoice),
    style: { fontSizePx: 24, fontWeight: 600, color: "#ffffff", textAlign: "right", fontFamily: "elegant-serif" },
  });
  b.add("orderSummary", w.text.nSummary, [136, 28, 60, 14], {
    config: { fields: invoiceSummaryFields(w).slice(0, 2) },
    style: { color: "#ffffff", fontSizePx: 10 },
  });
  b.add("customerAddress", w.text.nCustomer, [10, 50, 92, 32], {
    showOn: "first",
    config: { title: w.text.billTo, fields: BILL_TO_FIELDS },
    style: { borderStyle: "solid", borderWidthPx: 1, borderColor: accent, radiusPx: 4, paddingMm: 3 },
  });
  b.add("orderSummary", w.text.nSummary, [108, 50, 92, 32], {
    showOn: "first",
    config: {
      fields: [
        { key: "sale.paymentStatus", visible: true, label: w.fields["sale.paymentStatus"] },
        { key: "sale.paymentMethod", visible: true, label: w.fields["sale.paymentMethod"] },
        { key: "branch.name", visible: true, label: w.text.branch },
        { key: "sale.cashier", visible: true, label: w.text.servedBy },
      ],
    },
    style: { borderStyle: "solid", borderWidthPx: 1, borderColor: accent, radiusPx: 4, paddingMm: 3 },
  });
  b.add("productTable", w.text.nProducts, [10, 90, 190, 140], {
    config: { columns: invoiceColumns(w), lines: "rows", headerFill: accent, headerColor: "#ffffff", stripeColor: "#f3f6fa" },
  });
  b.add("priceSummary", w.text.nTotals, [120, 236, 80, 40], {
    config: { rows: invoiceRows(w) },
    style: { borderStyle: "solid", borderWidthPx: 1, borderColor: accent, radiusPx: 4, paddingMm: 3 },
  });
  b.add("qr", w.text.nQr, [10, 240, 24, 24], { config: { source: "saleNumber" } });
  b.add("text", w.text.nThanks, [38, 248, 76, 8], {
    showOn: "last",
    binding: fixed(w.text.thanksInvoice),
    style: { color: accent, fontStyle: "italic" },
  });
  return { canvas: canvasForSize("a4-portrait"), elements: b.elements };
}

/** Dense, for small printers: A5 landscape. */
function compactA5(w: PrintWords): ReturnType<PresetBuild> {
  const small = { fontSizePx: 9 };
  const b = builder();
  b.add("businessHeader", w.text.nHeader, [8, 8, 90, 20], { config: { logoPlacement: "left" }, style: small });
  b.add("text", w.text.nTitle, [150, 8, 52, 8], {
    binding: fixed(w.text.invoice),
    style: { fontSizePx: 16, fontWeight: 700, textAlign: "right" },
  });
  b.add("orderSummary", w.text.nSummary, [150, 17, 52, 12], { config: { fields: invoiceSummaryFields(w).slice(0, 2) }, style: small });
  b.add("customerAddress", w.text.nCustomer, [100, 8, 48, 22], { config: { title: w.text.billTo }, style: small });
  b.add("productTable", w.text.nProducts, [8, 32, 194, 80], {
    config: { columns: invoiceColumns(w), lines: "grid", headerFill: "#eeeeee" },
    style: { ...small, paddingMm: 0.5 },
  });
  b.add("priceSummary", w.text.nTotals, [140, 115, 62, 25], { config: { rows: invoiceRows(w) }, style: small });
  b.add("notes", w.text.nNotes, [8, 115, 128, 18], { showOn: "last", config: { source: "saleNote", title: w.text.notesTitle }, style: small });
  return { canvas: canvasForSize("a5-landscape"), elements: b.elements };
}

// ---------------------------------------------------------------------------
// Quotations (docs/QUOTATION_PLAN.md §4.5)
// ---------------------------------------------------------------------------

/** A quotation's totals: what it comes to, nothing paid or owed (it takes no money). */
function quotationRows(w: PrintWords): PriceSummaryRow[] {
  return [
    row("subtotal", w.receipt.subtotal),
    row("discount", w.receipt.discount, { hideWhenZero: true, asDeduction: true }),
    row("tax", w.receipt.tax, { hideWhenZero: true }),
    row("rounding", w.receipt.rounding, { hideWhenZero: true }),
    row("total", w.receipt.total, { bold: true }),
  ];
}

/** Its number (with the revision once edited after it was sent, P9), its days and who prepared it. */
function quotationSummaryFields(w: PrintWords) {
  return [
    { key: "quote.number" as const, visible: true, label: w.text.quotationNo },
    { key: "quote.revision" as const, visible: true, label: w.fields["quote.revision"] },
    { key: "quote.issuedOn" as const, visible: true, label: w.text.quotationDate },
    { key: "quote.validUntil" as const, visible: true, label: w.text.validUntil },
    { key: "quote.salesperson" as const, visible: true, label: w.fields["quote.salesperson"] },
    { key: "branch.name" as const, visible: false, label: w.text.branch },
  ];
}

/**
 * The corner mark of a quotation that is no longer an offer (expired,
 * declined, cancelled): the status, large, slightly turned, in the free
 * corner beside the quotation's facts, clear of everything else. It prints
 * nothing on an open one.
 */
function addWatermark(b: ReturnType<typeof builder>, w: PrintWords, placement: Placement) {
  const mark = b.add("text", w.text.nWatermark, placement, {
    binding: field("quote.watermark"),
    style: {
      fontSizePx: 36,
      fontWeight: 700,
      textAlign: "center",
      verticalAlign: "middle",
      color: "#c0392b",
      lineHeight: 1,
      shrinkToFit: true,
      borderWidthPx: 2,
      borderStyle: "solid",
      borderColor: "#c0392b",
      radiusPx: 4,
    },
  });
  mark.rotationDeg = -8;
}

/**
 * The standard A4 quotation, on the standard invoice's lines: the title
 * ("QUOTATION", or "PRO-FORMA INVOICE" when printed as one) and the logo, the
 * quotation's facts with a QR code of its number (the till opens it from
 * that, §4.6), the business and the customer, the lines, the totals, the note
 * and the terms, the pro-forma's line, the customer's acceptance and the
 * authorised signature, and the corner mark.
 */
function standardQuotation(w: PrintWords): ReturnType<PresetBuild> {
  const pageWidth = 210;
  const pageHeight = 297;
  const left = 15;
  const width = pageWidth - left * 2;
  const right = left + width;
  const ink = "#1f2933";
  const muted = "#616e7c";
  const body = { fontSizePx: 12, color: ink };
  const b = builder();
  b.add("text", w.text.nTitle, [left, 14, 120, 11], {
    binding: field("quote.title"),
    style: { fontSizePx: 26, fontWeight: 700, lineHeight: 1.2, color: ink, shrinkToFit: true },
  });
  b.add("image", w.text.nLogo, [right - 60, 12, 60, 16], {
    config: { source: "storeLogo", fit: "contain", nameWhenNoLogo: true },
    style: { fontSizePx: 20, fontWeight: 700, textAlign: "right", verticalAlign: "middle", color: ink },
  });
  b.add("orderSummary", w.text.nSummary, [left, 30, 90, 27], {
    config: { fields: quotationSummaryFields(w), valueAlign: "left" },
    style: { ...body, gapMm: 1.2 },
  });
  b.add("qr", w.text.nQr, [right - 24, 31, 24, 24], { config: { source: "saleNumber" } });
  b.add("line", w.text.nDivider, [left, 60, width, 0.3], { style: { borderColor: "#d9dee3" } });
  b.add("businessHeader", w.text.nHeader, [left, 64, width / 2 - 5, 30], {
    showOn: "first",
    config: {
      logoPlacement: "none",
      fields: [
        { key: "name", visible: true },
        { key: "address", visible: true },
        { key: "phone", visible: true },
        { key: "email", visible: true },
        { key: "taxNumber", visible: true },
        { key: "branch", visible: false },
        { key: "logo", visible: false },
      ],
    },
    style: { ...body, lineHeight: 1.5, color: muted },
  });
  b.add("customerAddress", w.text.nCustomer, [left + width / 2 + 5, 64, width / 2 - 5, 30], {
    showOn: "first",
    config: { title: w.text.quoteFor, fields: [...BILL_TO_FIELDS, { key: "taxId" as const, visible: true }] },
    style: { ...body, lineHeight: 1.5, color: muted },
  });
  b.add("productTable", w.text.nProducts, [left, 98, width, 96], {
    config: { columns: invoiceColumns(w), lines: "rows", headerFill: "#f1f3f5", headerColor: ink },
    style: { ...body, lineHeight: 1.6, borderColor: "#d9dee3" },
  });
  b.add("priceSummary", w.text.nTotals, [right - 75, 200, 75, 32], {
    config: { rows: quotationRows(w), labelAlign: "left" },
    style: { ...body, lineHeight: 1.5, gapMm: 1.5 },
  });
  b.add("notes", w.text.nNotes, [left, 200, 95, 14], {
    showOn: "last",
    config: { source: "saleNote", title: w.text.notesTitle },
    style: { ...body, color: muted },
  });
  b.add("text", w.text.nTerms, [left, 216, 95, 24], {
    showOn: "last",
    binding: field("quote.terms", { before: `${w.text.termsTitle}: ` }),
    style: { fontSizePx: 10, lineHeight: 1.4, color: muted },
  });
  b.add("text", w.text.nTitle, [left, 242, width, 8], {
    showOn: "last",
    binding: field("quote.proFormaNote"),
    style: { fontSizePx: 10, fontStyle: "italic", color: ink },
  });
  b.add("line", w.text.nSignature, [left, pageHeight - 38, 70, 0.3], { showOn: "last", style: { borderColor: ink } });
  b.add("text", w.text.nSignature, [left, pageHeight - 36.5, 70, 5], {
    showOn: "last",
    binding: fixed(w.text.acceptance),
    style: { fontSizePx: 10, color: muted },
  });
  b.add("line", w.text.nSignature, [right - 60, pageHeight - 38, 60, 0.3], { showOn: "last", style: { borderColor: ink } });
  b.add("text", w.text.nSignature, [right - 60, pageHeight - 36.5, 60, 5], {
    showOn: "last",
    binding: fixed(w.text.signature),
    style: { fontSizePx: 10, textAlign: "center", color: muted },
  });
  b.add("line", w.text.nDivider, [left, pageHeight - 25, width, 0.3], { style: { borderColor: "#eef0f2" } });
  b.add("text", w.text.nThanks, [left, pageHeight - 22, width / 2, 5], {
    binding: fixed(w.text.thanksQuotation),
    style: { fontSizePx: 11, color: muted },
  });
  b.add("text", w.text.nThanks, [left + width / 2, pageHeight - 22, width / 2, 5], {
    binding: field("page.label"),
    style: { fontSizePx: 10, textAlign: "right", color: muted },
  });
  b.add("notes", w.text.nFooterNote, [left, pageHeight - 16, width, 6], {
    config: { source: "footer", title: "" },
    style: { fontSizePx: 10, color: muted },
  });
  addWatermark(b, w, [110, 34, 56, 20]);
  return { canvas: canvasForSize("a4-portrait"), elements: b.elements };
}

/** The minimal invoice's thin rules and white space, as a quotation. */
function minimalQuotation(w: PrintWords): ReturnType<PresetBuild> {
  const b = builder();
  b.add("businessHeader", w.text.nHeader, [10, 10, 115, 28]);
  b.add("text", w.text.nTitle, [125, 10, 75, 10], {
    binding: field("quote.title"),
    style: { fontSizePx: 20, fontWeight: 600, textAlign: "right", color: "#222222", shrinkToFit: true },
  });
  b.add("orderSummary", w.text.nSummary, [130, 22, 70, 18], { config: { fields: quotationSummaryFields(w).slice(0, 4) } });
  b.add("line", w.text.nDivider, [10, 42, 190, 0.5], { style: { borderColor: "#cccccc" } });
  b.add("customerAddress", w.text.nCustomer, [10, 46, 100, 30], { showOn: "first", config: { title: w.text.quoteFor, fields: BILL_TO_FIELDS } });
  b.add("qr", w.text.nQr, [180, 50, 20, 20], { config: { source: "saleNumber" } });
  b.add("productTable", w.text.nProducts, [10, 80, 190, 146], {
    config: { columns: invoiceColumns(w, false), lines: "rows", headerFill: "", headerColor: "#555555" },
  });
  b.add("notes", w.text.nNotes, [10, 232, 105, 14], { showOn: "last", config: { source: "saleNote", title: w.text.notesTitle } });
  b.add("text", w.text.nTerms, [10, 248, 105, 22], {
    showOn: "last",
    binding: field("quote.terms", { before: `${w.text.termsTitle}: ` }),
    style: { fontSizePx: 10, lineHeight: 1.4, color: "#555555" },
  });
  b.add("priceSummary", w.text.nTotals, [120, 232, 80, 32], { config: { rows: quotationRows(w) } });
  b.add("text", w.text.nTitle, [10, 272, 190, 6], {
    showOn: "last",
    binding: field("quote.proFormaNote"),
    style: { fontSizePx: 10, fontStyle: "italic", color: "#222222" },
  });
  b.add("text", w.text.nThanks, [10, 280, 190, 7], {
    showOn: "last",
    binding: fixed(w.text.thanksQuotation),
    style: { textAlign: "center", fontSizePx: 11, color: "#666666" },
  });
  addWatermark(b, w, [117, 51, 56, 20]);
  return { canvas: canvasForSize("a4-portrait"), elements: b.elements };
}

const BUILDS: Record<PresetKey, PresetBuild> = {
  "standard-receipt": standardReceipt,
  "compact-thermal": (w, options) => compactReceipt(w, "thermal-80", options),
  "thermal-58": (w, options) => compactReceipt(w, "thermal-58", options),
  "standard-invoice": (w) => standardInvoice(w),
  minimal: minimalInvoice,
  premium: premiumInvoice,
  "compact-a5": compactA5,
  letter: (w) => standardInvoice(w, "letter-portrait"),
  "standard-quotation": standardQuotation,
  "minimal-quotation": minimalQuotation,
};

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

export type PresetDefinition = {
  key: PresetKey;
  category: TemplateCategory;
  size: CanvasSizeKey;
};

export const TEMPLATE_PRESETS: Record<PresetKey, PresetDefinition> = {
  "standard-receipt": { key: "standard-receipt", category: "receipt", size: "thermal-80" },
  "compact-thermal": { key: "compact-thermal", category: "receipt", size: "thermal-80" },
  "thermal-58": { key: "thermal-58", category: "receipt", size: "thermal-58" },
  "standard-invoice": { key: "standard-invoice", category: "invoice", size: "a4-portrait" },
  minimal: { key: "minimal", category: "invoice", size: "a4-portrait" },
  premium: { key: "premium", category: "invoice", size: "a4-portrait" },
  "compact-a5": { key: "compact-a5", category: "invoice", size: "a5-landscape" },
  letter: { key: "letter", category: "invoice", size: "letter-portrait" },
  "standard-quotation": { key: "standard-quotation", category: "quotation", size: "a4-portrait" },
  "minimal-quotation": { key: "minimal-quotation", category: "quotation", size: "a4-portrait" },
};

export function presetsFor(category: TemplateCategory): PresetDefinition[] {
  return PRESET_KEYS.map((key) => TEMPLATE_PRESETS[key]).filter((preset) => preset.category === category);
}

/** A preset's design, with its text in the words' language, for a retail business unless `options` say otherwise. */
export function buildPresetDesign(key: PresetKey, words: PrintWords, options: PresetOptions = {}): TemplateDesign {
  const built = BUILDS[key](words, options);
  return {
    locale: words.locale,
    canvas: built.canvas,
    format: built.format ?? { ...DEFAULT_FORMAT },
    elements: built.elements,
  };
}

/** An empty canvas on the category's default size (80 mm / A4). */
export function blankDesign(category: TemplateCategory, locale: TemplateDesign["locale"]): TemplateDesign {
  return {
    locale,
    canvas: canvasForSize(CATEGORY_DEFAULT_SIZE[category]),
    format: { ...DEFAULT_FORMAT },
    elements: [],
  };
}
