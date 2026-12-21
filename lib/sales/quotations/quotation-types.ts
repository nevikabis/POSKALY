/**
 * A quotation's vocabulary (docs/QUOTATION_PLAN.md §4.2): what it can be, what
 * its history records and what a stored one looks like, as the schema, the
 * rules (quotation-rules.ts), the store (quotation-store.ts) and the screens
 * read it. Client-safe and runtime-free but for the lists.
 */

/**
 * A quotation's life (P6): a draft is edited and sent; the customer accepts
 * or declines; an accepted (or sent) one is converted into one sale. It can be
 * cancelled at any point before that. "Expired" is never stored: it is read
 * from `validUntil` (quotation-rules.ts `isQuotationExpired`).
 */
export const QUOTATION_STATUSES = ["draft", "sent", "accepted", "declined", "converted", "cancelled"] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];

/** A list tab: a stored status, or `expired` (read, never stored). */
export type QuotationListStatus = QuotationStatus | "expired";

/**
 * What a quotation's history records. `edited` is a sent or accepted one going
 * back to draft with its `revision` raised (P9); `extended` moves its last day
 * only; `reopened` is its sale voided (P12); `emailed` is a copy sent to the
 * customer (it does not change the status by itself).
 */
export const QUOTATION_EVENT_TYPES = [
  "created",
  "edited",
  "sent",
  "emailed",
  "extended",
  "accepted",
  "declined",
  "converted",
  "reopened",
  "cancelled",
] as const;
export type QuotationEventType = (typeof QUOTATION_EVENT_TYPES)[number];

/** Where a line's price came from when it was quoted (sale-pricing.ts' source, as the quotation keeps it). */
export const QUOTATION_PRICE_SOURCES = ["catalogue", "group", "typed"] as const;
export type QuotationPriceSource = (typeof QUOTATION_PRICE_SOURCES)[number];

/** One entry of a quotation's history (`quotations.events`). */
export interface QuotationEventEntry {
  _id: string;
  type: QuotationEventType;
  /** ISO time. */
  at: string;
  actor?: { userId?: string; name?: string };
  note?: string;
  /** The revision the quotation is at after this entry. */
  revision?: number;
  /** `extended`: the last day before and after (YYYY-MM-DD). */
  fromValidUntil?: string;
  toValidUntil?: string;
  /** `declined`: why, as the customer said. */
  reason?: string;
  /** `converted` / `reopened`: the sale. */
  saleId?: string;
  saleNumber?: string;
  /** `emailed`: where to, and the queued email's id. */
  to?: string;
  emailId?: string;
}

/** The sale-wide discount as asked for (sale_records' `discountMeta`). */
export interface QuotationDiscount {
  type: "percent" | "amount";
  value: number;
  reason?: string;
  note?: string;
}

/** The customer's tax exemption as the quotation was worked out with (lib/tax/sale-tax.ts). */
export interface QuotationTaxExemption {
  reason: string;
  reference?: string;
  source: "manual" | "customer";
}

/** A line's own discount, as a sale line keeps it (`amount` is what came off; a combo's part: `source` "combo"). */
export interface QuotationLineDiscount {
  type: "percent" | "amount";
  value: number;
  amount: number;
  source?: "combo";
  extra?: number;
}

/** The line's tax group as quoted: the effective rate in percent. */
export interface QuotationLineTaxGroup {
  id: string | null;
  name: string;
  rate: number;
}

/** A combo quoted as one line: how it was priced and the parts it was broken into. */
export interface QuotationLineCombo {
  comboId: string;
  priceMode: "fixed" | "percent_off";
  percentOff?: number;
  parts: Array<{ productId: string; variantId: string | null; qty: number; price: number }>;
}

export interface QuotationLineRecord {
  _id: string;
  position: number;
  productId: string;
  variantId: string | null;
  kind: "stock" | "service" | "combo" | "digital";
  name: string;
  sku: string | null;
  unitSymbol: string;
  unitDecimals: number;
  qty: number;
  /** Per unit, net of tax when the quotation's prices include tax (as a sale stores it). */
  unitPrice: number;
  priceSource: QuotationPriceSource;
  lineDiscount: QuotationLineDiscount | null;
  taxGroup: QuotationLineTaxGroup | null;
  taxAmount: number;
  /** `unitPrice × qty − line discount`, before the sale-wide discount and tax. */
  amount: number;
  combo: QuotationLineCombo | null;
  note: string | null;
}

export interface QuotationRecord {
  _id: string;
  number: string;
  revision: number;
  status: QuotationStatus;
  locationId: string;
  /** Null for a walk-in named on the quotation (P2). */
  customerId: string | null;
  customerName: string;
  customerPhone: string | null;
  customerEmail: string | null;
  customerAddress: string | null;
  customerTaxId: string | null;
  salespersonId: string | null;
  createdBy: string;
  /** P7: whose limits the discounts fall within, when it is not the creator's. */
  approvedBy: string | null;
  /** Business days (YYYY-MM-DD), in the business's time zone. */
  issuedOn: string;
  validUntil: string;
  currency: string;
  pricesIncludeTax: boolean;
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  /** Signed: what cash rounding moves the total by; 0 without it. */
  rounding: number;
  total: number;
  discount: QuotationDiscount | null;
  taxExemption: QuotationTaxExemption | null;
  /** Printed for the customer. */
  note: string | null;
  /** Staff only. */
  internalNote: string | null;
  terms: string | null;
  events: QuotationEventEntry[];
  sentAt: Date | null;
  acceptedAt: Date | null;
  declinedAt: Date | null;
  convertedAt: Date | null;
  cancelledAt: Date | null;
  convertedSaleId: string | null;
  requestKey: string | null;
  createdAt: Date;
  updatedAt: Date;
  lines: QuotationLineRecord[];
}

/** A quotation to write: the store gives the ids, the times and the history's first entry's `_id`. */
export type NewQuotationRecord = Omit<QuotationRecord, "_id" | "lines" | "createdAt" | "updatedAt" | "events"> & {
  _id?: string;
  events?: QuotationEventEntry[];
  lines: Array<Omit<QuotationLineRecord, "_id" | "position"> & { _id?: string }>;
};
