/**
 * The keys a template element can be bound to (docs/INVOICE_TEMPLATE_BUILDER.md
 * §4.6), as data only: the schema validates bindings and product-table
 * columns against these lists, and `fields.ts` (the field registry) gives each
 * key its scope, categories, value type and resolver. A key that is not listed
 * here cannot be saved in a template.
 *
 * Each key is also the path of its printed label under
 * `invoiceTemplates.print.fields` in the locale files (D-P13), so a key
 * added here needs that label in all 18 locales.
 *
 * Client-safe: no model or server import.
 */

/** Single-value fields: any text-like element can print one. */
export const FIELD_KEYS = [
  "sale.number",
  // v1.1 (W5-T2): the table a restaurant sale was made on ("T4"); none for a counter sale, and none when Settings → Receipt hides it.
  "sale.table",
  "sale.date",
  "sale.paymentStatus",
  "sale.paymentMethod",
  "sale.cashier",
  "sale.register",
  "sale.channel",
  "sale.note",
  "sale.provisionalNote",
  "sale.taxExemptReason",
  "customer.name",
  "customer.phone",
  "customer.email",
  "customer.address",
  // G2 (2026-10-26 tax review): the customer's tax ID, as it stood at the sale.
  "customer.taxId",
  // CRM 2 P33: when the customer's loyalty points expire, as it stands at the print.
  "customer.pointsExpiry",
  "money.subtotal",
  "money.discount",
  "money.tax",
  "money.rounding",
  "money.total",
  "money.paid",
  "money.change",
  "money.due",
  "money.returned",
  "items.names",
  "items.count",
  "items.totalUnits",
  "store.name",
  "store.phone",
  "store.email",
  "store.address",
  // G1: the business's tax number (the branch's own when it has one).
  "store.taxNumber",
  "store.logo",
  "branch.name",
  "branch.code",
  "branch.header",
  "branch.footer",
  "page.number",
  "page.count",
  "page.label",
  // docs/QUOTATION_PLAN.md §4.5: a quotation's own facts (the quotation category only).
  "quote.number",
  "quote.revision",
  "quote.issuedOn",
  "quote.validUntil",
  "quote.status",
  "quote.terms",
  "quote.note",
  "quote.salesperson",
  // "Quotation", or "Pro-forma invoice" when printed as one; the line a pro-forma prints under it; the corner mark.
  "quote.title",
  "quote.proFormaNote",
  "quote.watermark",
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];

/** Per-line fields: only columns of a product table or product rows print these. */
export const ITEM_FIELD_KEYS = [
  "item.name",
  "item.variant",
  "item.sku",
  "item.barcode",
  "item.qty",
  "item.unit",
  "item.unitPrice",
  "item.amount",
  "item.lineDiscount",
  "item.lineTotal",
  "item.taxRate",
  "item.image",
  "item.note",
  // CRM 2 P37: the units' serials (IMEI) and their warranty's last day.
  "item.serials",
  "item.warranty",
] as const;
export type ItemFieldKey = (typeof ITEM_FIELD_KEYS)[number];

export function isFieldKey(value: unknown): value is FieldKey {
  return typeof value === "string" && (FIELD_KEYS as readonly string[]).includes(value);
}

export function isItemFieldKey(value: unknown): value is ItemFieldKey {
  return typeof value === "string" && (ITEM_FIELD_KEYS as readonly string[]).includes(value);
}
