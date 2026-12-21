/**
 * The editor's sample sale (§4.5): what the canvas, the preview and Test
 * Print fill a template with before a real sale is chosen. Marked
 * `isSample: true`; the preview says so outside the page. It goes through
 * `buildPrintContext` like a real sale, so a template that reads well here
 * reads the same on a real one.
 *
 * The figures add up the till's way (lib/pos/receipt-figures.ts): Subtotal
 * at shelf prices, every markdown once in Discount, tax added on top. A
 * quotation's sample is the same lines as an offer: its own number, days and
 * terms, and no tenders (docs/QUOTATION_PLAN.md §4.5).
 *
 * Client-safe.
 */
import { roundMoney } from "@/lib/intl/money";
import { buildPrintContext } from "./context";
import type { PrintContext, PrintIdentity, PrintSource } from "./context-types";
import type { TemplateCategory } from "./types";
import type { PrintWords } from "./words";

export const SAMPLE_CURRENCY = "USD";

export const SAMPLE_IDENTITY: PrintIdentity = {
  logoUrl: null,
  businessName: "Sample Store",
  address: "12 Market Street, Springfield",
  phone: "+1 555 0100",
  email: "hello@example.com",
  branchName: "Main branch",
  branchCode: "MAIN",
  header: "",
  footer: "Exchanges within 14 days with this receipt.",
  // G1: printed where a template shows the business's tax number.
  taxNumber: "12-3456789",
  taxNumberLabel: "",
};

const SAMPLE_PRODUCTS = [
  { name: "Cotton T-shirt", variant: "Blue / M", sku: "TSH-BLU-M", barcode: "4006381333931", price: 18, qty: 2, discount: 4 },
  { name: "Ceramic mug", variant: undefined, sku: "MUG-WHT", barcode: "5012345678900", price: 9.5, qty: 1, discount: 0 },
  { name: "Ground coffee 250 g", variant: undefined, sku: "COF-250", barcode: "7612345678904", price: 12, qty: 3, discount: 0 },
  { name: "Notebook A5", variant: "Dotted", sku: "NB-A5-DOT", barcode: "9780201379624", price: 6.25, qty: 4, discount: 0 },
] as const;

const TAX_RATE = 10;

/** The sample quotation's facts: issued the sample sale's day, good for 15 days. */
export const SAMPLE_QUOTE = {
  number: "QT-000123",
  revision: 2,
  issuedOn: "2026-10-18",
  validUntil: "2026-11-02",
  status: "sent",
  terms: "Prices valid until the date above. Delivery within 3 days of confirmation. 50% advance, balance on delivery.",
  salesperson: "Alex Morgan",
} as const;

/**
 * A sample sale with `rows` lines (the products repeated with a number when
 * more are asked for, so page flow can be seen at 60 lines).
 */
export function sampleSource(category: TemplateCategory, rows = category === "receipt" ? 3 : 4): PrintSource {
  const saleDiscount = 5;
  const products = Array.from({ length: Math.max(1, rows) }, (_, index) => {
    const product = SAMPLE_PRODUCTS[index % SAMPLE_PRODUCTS.length]!;
    return { product, round: Math.floor(index / SAMPLE_PRODUCTS.length), amount: roundMoney(product.price * product.qty) };
  });
  const netBeforeSale = products.reduce((sum, { product, amount }) => sum + amount - product.discount, 0);
  // Each line's tax is on what it was charged: its own markdown off, and its share of the sale discount (as a sale records it).
  const lines = products.map(({ product, round, amount }) => {
    const net = amount - product.discount;
    const charged = net - (saleDiscount * net) / netBeforeSale;
    return {
      name: round === 0 ? product.name : `${product.name} ${round + 1}`,
      quantity: product.qty,
      unit: "",
      price: product.price,
      amount,
      ...(product.discount ? { discount: product.discount } : {}),
      ...(product.variant ? { variant: product.variant } : {}),
      sku: product.sku,
      barcode: product.barcode,
      taxRate: TAX_RATE,
      taxAmount: roundMoney((charged * TAX_RATE) / 100),
      taxable: roundMoney(charged),
    };
  });
  const subtotal = roundMoney(lines.reduce((sum, line) => sum + line.amount, 0));
  const discount = roundMoney(lines.reduce((sum, line) => sum + (line.discount ?? 0), 0) + saleDiscount);
  const tax = roundMoney(lines.reduce((sum, line) => sum + line.taxAmount, 0));
  // G18: the rate by name with what it was charged on, as a stored sale gives it.
  const taxLines = [{ name: "Sales tax", rate: TAX_RATE, taxable: roundMoney(lines.reduce((sum, line) => sum + line.taxable, 0)), tax }];
  const total = roundMoney(subtotal - discount + tax);
  const card = roundMoney(Math.floor(total / 2));
  const cash = roundMoney(total - card);
  if (category === "quotation") {
    return {
      number: SAMPLE_QUOTE.number,
      soldAt: `${SAMPLE_QUOTE.issuedOn}T12:00:00.000Z`,
      branchName: SAMPLE_IDENTITY.branchName,
      customerName: "Jordan Lee",
      customerTaxId: "TAX-4471029",
      lines: lines.map(({ taxable: _taxable, ...line }) => line),
      subtotal,
      discount,
      tax,
      taxMode: "added",
      taxLines,
      total,
      payments: [],
      change: 0,
      due: 0,
      dueKind: null,
      extraLines: [],
      note: "Delivery to the back gate, please.",
      quote: { ...SAMPLE_QUOTE, proForma: false },
    };
  }
  return {
    number: category === "receipt" ? "SAL-000123" : "INV-000123",
    // v1.1 (W5-T2): a receipt's sample is a dine-in sale, so the editor shows the table's row.
    ...(category === "receipt" ? { tableName: "T4" } : {}),
    soldAt: "2026-10-18T09:30:00.000Z",
    branchName: SAMPLE_IDENTITY.branchName,
    registerName: "Front till",
    cashierName: "Alex Morgan",
    customerName: "Jordan Lee",
    customerTaxId: "TAX-4471029",
    lines: lines.map(({ taxable: _taxable, ...line }) => line),
    subtotal,
    discount,
    tax,
    taxMode: "added",
    taxLines,
    total,
    payments: [
      { label: "Card", amount: card, method: "card" },
      { label: "Cash", amount: cash, method: "cash" },
    ],
    change: 0,
    due: 0,
    dueKind: null,
    extraLines: [{ label: "Points earned", value: "12" }],
    channel: category === "receipt" ? "pos" : "backoffice",
    paymentStatus: "paid",
    note: "Gift wrap the mug, please.",
    returnedTotal: 0,
  };
}

export function sampleContext(category: TemplateCategory, words: PrintWords, options: { rows?: number; proForma?: boolean } = {}): PrintContext {
  const source = sampleSource(category, options.rows);
  return buildPrintContext({
    category,
    source: source.quote && options.proForma ? { ...source, quote: { ...source.quote, proForma: true } } : source,
    identity: SAMPLE_IDENTITY,
    words,
    currency: SAMPLE_CURRENCY,
    timeZone: "UTC",
    customer: {
      phone: "+1 555 0142",
      email: "jordan@example.com",
      // CRM 2 P33: the optional "points expire" field's preview.
      pointsExpireAt: "2027-05-05T10:00:00.000Z",
      addressLines: ["48 Elm Avenue", "Springfield 62704"],
    },
    isSample: true,
  });
}
