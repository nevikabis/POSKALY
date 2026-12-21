/**
 * The words a template prints besides its own text (D-P13): field labels a
 * block prints when the designer gave none, payment statuses, tender names,
 * "Page 1 of 3", and the till's receipt words the standard receipt is made
 * of. They come from the locale files in the template's language
 * (`printWords` in words-server.ts) and travel with the template to wherever
 * it prints: the print kit, the till's snapshot, the editor.
 *
 * Client-safe: types and lookups only. Nothing here holds a translation.
 */
import type { QuotationListStatus } from "@/lib/sales/quotations/quotation-types";
import type { SaleChannel, SalePaymentStatus } from "@/lib/sales/sale-types";
import type { FieldKey, ItemFieldKey } from "./field-keys";
import type { TemplateLocale } from "./types";

/** `invoiceTemplates.print.text.*`: words of the renderer and the presets. */
export const PRINT_TEXT_KEYS = [
  // The renderer's own words. `{page}`, `{count}` and `{rate}` are filled in.
  "pageLabel",
  "moreRows",
  "pcs",
  "taxRate",
  // G18: a rate with its base, "{tax} on {base}".
  "taxOnBase",
  // CRM 2 P42: under a receipt's offers, what they and every other discount saved.
  "youSaved",
  // On screen only: why a barcode or QR code can't be drawn (never printed).
  "codeEmpty",
  "codeInvalid",
  "codeFormat",
  "codeFailed",
  // Preset text (stored in the template when it is made).
  "invoice",
  "billTo",
  "invoiceNo",
  "invoiceDate",
  "servedBy",
  "branch",
  "description",
  "unitPrice",
  "lineTotal",
  "notesTitle",
  "thanksInvoice",
  "signature",
  "paymentsTitle",
  // docs/QUOTATION_PLAN.md §4.5: a quotation's titles (the pro-forma's too) and preset text.
  "quotation",
  "proForma",
  "proFormaNote",
  "quotationNo",
  "quotationDate",
  "validUntil",
  "quoteFor",
  "termsTitle",
  "acceptance",
  "thanksQuotation",
  // The editor: a new Text element's words, and the mark on a copy's name ("Header (copy)").
  "textSample",
  "copyWord",
  // Element names, shown in Layers and Review.
  "nHeader",
  "nTitle",
  "nSummary",
  "nCustomer",
  "nProducts",
  "nTotals",
  "nNotes",
  "nThanks",
  "nDivider",
  "nBarcode",
  "nQr",
  "nBox",
  "nLogo",
  "nHeaderNote",
  "nFooterNote",
  "nProvisional",
  "nSignature",
  "nTerms",
  "nWatermark",
] as const;
export type PrintTextKey = (typeof PRINT_TEXT_KEYS)[number];

/** `pos.receipt.*`: the till's receipt words, already in every language. */
export const RECEIPT_WORD_KEYS = [
  "receipt",
  "date",
  "cashier",
  "customer",
  "qty",
  "item",
  "price",
  "amount",
  "subtotal",
  "discount",
  "tax",
  "taxIncluded",
  "taxExempt",
  "rounding",
  "total",
  "paid",
  "change",
  "due",
  "thanks",
  "provisional",
  "scanHint",
  // G1/G2: the business's tax number and the customer's, when nothing else names them.
  "taxNumber",
  "customerTaxId",
] as const;
export type ReceiptWordKey = (typeof RECEIPT_WORD_KEYS)[number];

export interface PrintWords {
  locale: TemplateLocale;
  /** `invoiceTemplates.print.fields.<key>`: each field's printed label. */
  fields: Record<FieldKey | ItemFieldKey, string>;
  paymentStatus: Record<SalePaymentStatus, string>;
  channel: Record<SaleChannel, string>;
  /** `invoiceTemplates.print.quoteStatus.<status>`: a quotation's status, and its corner mark. */
  quoteStatus: Record<QuotationListStatus, string>;
  /** `pos.tenders.<kind>`: a tender kind's name; a kind with no word prints as stored. */
  tenders: Record<string, string>;
  receipt: Record<ReceiptWordKey, string>;
  text: Record<PrintTextKey, string>;
}

/** A word with `{name}` arguments filled in (the locale files' simple ICU arguments). */
export function fillWord(word: string, values: Record<string, string | number>): string {
  return word.replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}

export function tenderWord(words: PrintWords, method: string): string {
  return words.tenders[method] ?? method;
}
