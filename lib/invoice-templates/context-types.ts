/**
 * The render context (docs/INVOICE_TEMPLATE_BUILDER.md §4.5): the plain,
 * whitelisted object a template is filled from. `buildPrintContext`
 * (context.ts) makes it from a sale's print payload and the print kit, for
 * the till, the sale invoice, the preview and the editor's sample alike; the
 * renderer and the field registry read nothing else.
 *
 * Every piece of missing data is `null`, never `undefined` or `NaN`, so a
 * bound field prints its fallback or nothing. Dates travel as ISO strings and
 * money as plain numbers in `money.currency`; the template's formats turn
 * them into text.
 *
 * Client-safe: types only.
 */
import type { ReceiptPrintPayload, POSReceiptLine } from "@/lib/pos/pos-types";
import type { QuotationListStatus } from "@/lib/sales/quotations/quotation-types";
import type { ReceiptTemplate } from "@/lib/settings/sections/receipt";
import type { SaleChannel, SalePaymentStatus } from "@/lib/sales/sale-types";
import type { TemplateCategory, TemplateLocale } from "./types";
import type { PrintWords } from "./words";

/** A printed value that may be missing. */
export type ContextText = string | null;

// ---------------------------------------------------------------------------
// What a print is made from
// ---------------------------------------------------------------------------

/** What the template layer adds to a receipt line; every field optional, so the till's lines fit as they are. */
export interface PrintLineExtras {
  sku?: string;
  /** The variant as sold ("Red / M"). */
  variant?: string;
  barcode?: string;
  image?: string;
  note?: string;
  /** Percent, as the sale recorded it. */
  taxRate?: number;
  /** The tax the sale recorded on the line. */
  taxAmount?: number;
  /** A combo's line: the tax its parts recorded, each at its own rate (the tax rows add them up). */
  partTaxes?: Array<{ taxRate: number; taxAmount: number }>;
}

/**
 * A sale as a template prints it: the till's receipt payload (every print
 * path already builds one), with what a template can show besides. The
 * till's own payload is a valid source as it is; `salePrintPayload`
 * (print-payload.ts) fills the rest from a stored sale.
 */
export interface PrintSource extends Omit<ReceiptPrintPayload, "lines" | "payments"> {
  lines: Array<POSReceiptLine & PrintLineExtras>;
  /** `method` is the tender kind, for its name in the template's language. */
  payments: Array<{ label: string; amount: number; method?: string }>;
  channel?: SaleChannel;
  paymentStatus?: SalePaymentStatus;
  note?: string;
  /** What was returned of the sale so far. */
  returnedTotal?: number;
  /** A quotation's own facts (`quotationPrintPayload`); absent on a sale. */
  quote?: PrintQuote;
}

/** What a quotation prints besides its lines and totals (docs/QUOTATION_PLAN.md §4.5). */
export interface PrintQuote {
  number: string;
  revision: number;
  /** Business days, YYYY-MM-DD. */
  issuedOn: string;
  validUntil: string;
  /** As a list reads it: `expired` when it is past its last day and still open (P6). */
  status: QuotationListStatus;
  terms?: string;
  salesperson?: string;
  /** Printed as a pro-forma invoice: its title and the line under it say so. */
  proForma: boolean;
}

/**
 * The business and branch a print is for: Settings → Receipt's identity
 * (`resolveReceiptTemplate`), the branch's own lines applied.
 */
export type PrintIdentity = Pick<
  ReceiptTemplate,
  "logoUrl" | "businessName" | "address" | "phone" | "email" | "branchName" | "branchCode" | "header" | "footer"
> &
  Partial<Pick<ReceiptTemplate, "taxNumber" | "taxNumberLabel">>;

/** The customer a sale invoice addresses; the till's receipt has the name only. */
export interface PrintCustomer {
  phone?: string;
  email?: string;
  /** G2: their tax ID (the sale's own, when it kept one, comes first). */
  taxId?: string;
  /** CRM 2 P33: when their loyalty points expire (an ISO instant); absent while they never do. */
  pointsExpireAt?: string;
  /** The address line by line. */
  addressLines?: string[];
}

// ---------------------------------------------------------------------------
// The context
// ---------------------------------------------------------------------------

export interface ContextStore {
  name: ContextText;
  phone: ContextText;
  email: ContextText;
  /** One or more lines, as Settings holds it. */
  address: ContextText;
  /** An image URL; null when the logo is off or there is none. */
  logo: ContextText;
  /** G1: the business's tax number (the branch's own when it has one). */
  taxNumber: ContextText;
  /** G1: what the business calls it ("VAT No.", "GSTIN"); null: the field's own word. */
  taxNumberLabel: ContextText;
}

export interface ContextBranch {
  name: ContextText;
  code: ContextText;
  /** Settings → Receipt's header and footer, or the branch's own. */
  header: ContextText;
  footer: ContextText;
}

export interface ContextSale {
  /** The sale number; an offline sale prints its provisional number. */
  number: string;
  /** ISO 8601, or null. */
  date: ContextText;
  /** The stored value; `fields.ts` words it. */
  paymentStatus: SalePaymentStatus | null;
  /** The tenders' names in the template's language, joined by " + ". */
  paymentMethod: ContextText;
  cashier: ContextText;
  register: ContextText;
  channel: SaleChannel | null;
  note: ContextText;
  /** The number is provisional: the sale was taken offline and has not synced. */
  provisional: boolean;
  taxExemptReason: ContextText;
  /** v1.1 (W5-T2): the table a restaurant sale was made on, as the business calls it ("T4"); null: none (a counter sale, or Settings → Receipt hides it). */
  table: ContextText;
}

export interface ContextCustomer {
  name: ContextText;
  phone: ContextText;
  email: ContextText;
  /** The address line by line; empty when there is none. */
  addressLines: string[];
  /** G2: their tax ID. */
  taxId: ContextText;
  /** CRM 2 P33: when their loyalty points expire, ISO 8601, or null. */
  pointsExpiry: ContextText;
}

export interface ContextItem {
  /**
   * A combo (docs/COMBO_PLAN.md P9): its own row at its price ("comboHeader"), then one row per
   * part ("comboPart") with the name and quantity and no money. Absent on any other line.
   */
  row?: "comboHeader" | "comboPart";
  name: string;
  variant: ContextText;
  sku: ContextText;
  barcode: ContextText;
  qty: number;
  /** The unit's symbol when it is not a plain count ("kg"); null for pieces. */
  unit: ContextText;
  /** The shelf price, as the receipt prints it. */
  unitPrice: number;
  /** `unitPrice × qty`, as the till's receipt prints it: the lines' amounts add up to the Subtotal. */
  amount: number;
  /** The line's own markdown (also inside the Discount row). */
  lineDiscount: number;
  /** `amount − lineDiscount`. */
  lineTotal: number;
  taxRate: number | null;
  image: ContextText;
  note: ContextText;
  /** CRM 2 P37: the units' serials (IMEI) on the line, comma separated; null when it sold none by serial. */
  serials: ContextText;
  /** CRM 2 P37: the last day of the units' warranty (YYYY-MM-DD, the latest of them); null without one. */
  warrantyUntil: ContextText;
}

export type ContextTaxMode = ReceiptPrintPayload["taxMode"];

export interface ContextTaxRate {
  /** The rate's name ("VAT", "SD"); absent on a sale stored before G18, which had only the percent. */
  name?: string;
  /** Percent (0 for a fixed rate). */
  rate: number;
  /** A fixed rate's amount per unit (G4). */
  fixed?: number;
  /** What the rate was charged on (G18); absent when unknown. */
  taxable?: number;
  amount: number;
}

export interface ContextMoney {
  /** The sale's currency. */
  currency: string;
  /** At shelf prices: the lines add up to it. */
  subtotal: number;
  /** Every markdown, counted once. */
  discount: number;
  tax: number;
  /** Added on top, inside the prices, or waived (lib/pos/receipt-figures.ts). */
  taxMode: ContextTaxMode;
  /** One row per rate, from the lines' recorded tax; empty when the sale holds none. */
  taxBreakdown: ContextTaxRate[];
  /** G18: one row per rate the sale charged, with its name and base (a row asking for them prints these); empty without them. */
  taxBreakdownByRate?: ContextTaxRate[];
  rounding: number;
  total: number;
  /** Paid so far: the tenders taken. */
  paid: number;
  change: number;
  due: number;
  returned: number;
}

export interface ContextPayment {
  label: string;
  amount: number;
}

export interface ContextExtra {
  label: string;
  value: string;
  /** CRM 2 P42: an amount the renderer formats as money (an offer, "You saved"); `value` is then empty. */
  amount?: number;
}

export interface ContextPage {
  number: number;
  count: number;
}

/** The statuses a quotation prints a corner mark for: it is no longer an offer. */
export type QuoteWatermark = Extract<QuotationListStatus, "expired" | "declined" | "cancelled">;

export interface ContextQuote {
  number: string;
  revision: number;
  /** ISO 8601, noon of the business day in its time zone (a date prints as that day there), or null. */
  issuedOn: ContextText;
  validUntil: ContextText;
  status: QuotationListStatus;
  terms: ContextText;
  salesperson: ContextText;
  proForma: boolean;
  watermark: QuoteWatermark | null;
}

export interface PrintContext {
  category: TemplateCategory;
  /** The language of the words below and of dates. */
  locale: TemplateLocale;
  /** True for the editor's sample data; a sample never writes anything either. */
  isSample: boolean;
  words: PrintWords;
  /** The business's time zone, for the printed date. */
  timeZone: string | null;
  store: ContextStore;
  branch: ContextBranch;
  sale: ContextSale;
  customer: ContextCustomer;
  items: ContextItem[];
  money: ContextMoney;
  payments: ContextPayment[];
  /** Lines modules add under the totals (loyalty points, a gift card's balance). */
  extras: ContextExtra[];
  /** Set per page by pagination; `{ 1, 1 }` until then. */
  page: ContextPage;
  /** The quotation printed (its number is also `sale.number`, for the QR code); absent or null on a sale. */
  quote?: ContextQuote | null;
}
