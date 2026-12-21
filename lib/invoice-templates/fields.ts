/**
 * The field registry (docs/INVOICE_TEMPLATE_BUILDER.md §4.6): every key a
 * template element can be bound to, with its group, scope, the categories it
 * is valid in, its value type and a resolver over the render context.
 *
 * `resolve` returns `null` when the data is missing. **`null` prints the
 * fallback, or nothing, and skips the before/after text.** Nothing here ever
 * returns `undefined` or `NaN`: a missing figure is `null`, a present one is
 * a finite number.
 *
 * Labels are words (D-P13): `fieldLabel(key, words)` reads the printed label
 * in the template's language. The editor names fields in the viewer's
 * language from the same locale keys.
 *
 * Values are typed by `valueType` so the renderer can format them: `money` is
 * a number in `context.money.currency`, `date` an ISO string, `multiline` a
 * string with `\n` between lines, `image` a URL.
 *
 * Client-safe: the editor, the preview and the till all read it.
 */
import { FIELD_KEYS, ITEM_FIELD_KEYS, type FieldKey, type ItemFieldKey } from "./field-keys";
import type { ContextItem, PrintContext } from "./context-types";
import { TEMPLATE_CATEGORIES, type TemplateCategory } from "./types";
import { fillWord, type PrintWords } from "./words";

export type FieldScope = "sale" | "item" | "store" | "branch" | "page";
export type FieldGroup = "sale" | "quote" | "customer" | "money" | "items" | "store" | "branch" | "page";
export type FieldValueType = "text" | "multiline" | "money" | "number" | "date" | "image";
export type FieldValue = string | number | null;

export interface FieldDefinition {
  key: FieldKey;
  group: FieldGroup;
  scope: FieldScope;
  categories: readonly TemplateCategory[];
  valueType: FieldValueType;
  resolve: (context: PrintContext) => FieldValue;
}

export interface ItemFieldDefinition {
  key: ItemFieldKey;
  valueType: FieldValueType;
  resolve: (item: ContextItem, context: PrintContext) => FieldValue;
}

const ALL = TEMPLATE_CATEGORIES;
/** What only a sale has (its tenders, till, channel, what was paid): a quotation takes no money. */
const SALES: readonly TemplateCategory[] = ["receipt", "invoice"];
/** A quotation's own facts (docs/QUOTATION_PLAN.md §4.5). */
const QUOTATION: readonly TemplateCategory[] = ["quotation"];

const text = (value: unknown): string | null => {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

const amount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const lines = (values: ReadonlyArray<string | null | undefined>): string | null => {
  const kept = values.filter((line): line is string => Boolean(line && line.trim()));
  return kept.length > 0 ? kept.join("\n") : null;
};

// ---------------------------------------------------------------------------
// Words for stored values
// ---------------------------------------------------------------------------

export function pageLabel(page: { number: number; count: number }, words: PrintWords): string {
  return fillWord(words.text.pageLabel, { page: page.number, count: page.count });
}

function itemDisplayName(item: ContextItem): string {
  return item.variant ? `${item.name} (${item.variant})` : item.name;
}

/** The lines as sold: a combo once, by its own name, not its parts (docs/COMBO_PLAN.md P9). */
export function soldItems(items: ReadonlyArray<ContextItem>): ContextItem[] {
  return items.filter((item) => item.row !== "comboPart");
}

export function itemsNames(items: ReadonlyArray<ContextItem>): string | null {
  const sold = soldItems(items);
  return sold.length > 0 ? sold.map(itemDisplayName).join(", ") : null;
}

export function itemsTotalUnits(items: ReadonlyArray<ContextItem>): number {
  return soldItems(items).reduce((sum, item) => sum + (Number.isFinite(item.qty) ? item.qty : 0), 0);
}

// ---------------------------------------------------------------------------
// The registry
// ---------------------------------------------------------------------------

const field = (definition: FieldDefinition): FieldDefinition => definition;

export const FIELDS: readonly FieldDefinition[] = [
  // Sale
  field({ key: "sale.number", group: "sale", scope: "sale", categories: SALES, valueType: "text", resolve: (ctx) => text(ctx.sale.number) }),
  // v1.1 (W5-T2): the table a restaurant sale was made on ("T4"), printed after its label ("Table").
  field({ key: "sale.table", group: "sale", scope: "sale", categories: SALES, valueType: "text", resolve: (ctx) => text(ctx.sale.table) }),
  field({ key: "sale.date", group: "sale", scope: "sale", categories: SALES, valueType: "date", resolve: (ctx) => text(ctx.sale.date) }),
  field({
    key: "sale.paymentStatus",
    group: "sale",
    scope: "sale",
    categories: SALES,
    valueType: "text",
    resolve: (ctx) => (ctx.sale.paymentStatus ? text(ctx.words.paymentStatus[ctx.sale.paymentStatus]) : null),
  }),
  field({ key: "sale.paymentMethod", group: "sale", scope: "sale", categories: SALES, valueType: "text", resolve: (ctx) => text(ctx.sale.paymentMethod) }),
  field({ key: "sale.cashier", group: "sale", scope: "sale", categories: SALES, valueType: "text", resolve: (ctx) => text(ctx.sale.cashier) }),
  field({ key: "sale.register", group: "sale", scope: "sale", categories: SALES, valueType: "text", resolve: (ctx) => text(ctx.sale.register) }),
  field({
    key: "sale.channel",
    group: "sale",
    scope: "sale",
    categories: SALES,
    valueType: "text",
    resolve: (ctx) => (ctx.sale.channel ? text(ctx.words.channel[ctx.sale.channel]) : null),
  }),
  field({ key: "sale.note", group: "sale", scope: "sale", categories: SALES, valueType: "multiline", resolve: (ctx) => text(ctx.sale.note) }),
  field({
    key: "sale.provisionalNote",
    group: "sale",
    scope: "sale",
    categories: SALES,
    valueType: "multiline",
    resolve: (ctx) => (ctx.sale.provisional ? text(ctx.words.receipt.provisional) : null),
  }),
  field({ key: "sale.taxExemptReason", group: "sale", scope: "sale", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.sale.taxExemptReason) }),

  // Customer
  field({ key: "customer.name", group: "customer", scope: "sale", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.customer.name) }),
  field({ key: "customer.phone", group: "customer", scope: "sale", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.customer.phone) }),
  field({ key: "customer.email", group: "customer", scope: "sale", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.customer.email) }),
  field({ key: "customer.address", group: "customer", scope: "sale", categories: ALL, valueType: "multiline", resolve: (ctx) => lines(ctx.customer.addressLines) }),
  field({ key: "customer.taxId", group: "customer", scope: "sale", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.customer.taxId) }),
  field({ key: "customer.pointsExpiry", group: "customer", scope: "sale", categories: ALL, valueType: "date", resolve: (ctx) => text(ctx.customer.pointsExpiry) }),

  // Money
  field({ key: "money.subtotal", group: "money", scope: "sale", categories: ALL, valueType: "money", resolve: (ctx) => amount(ctx.money.subtotal) }),
  field({ key: "money.discount", group: "money", scope: "sale", categories: ALL, valueType: "money", resolve: (ctx) => amount(ctx.money.discount) }),
  field({ key: "money.tax", group: "money", scope: "sale", categories: ALL, valueType: "money", resolve: (ctx) => amount(ctx.money.tax) }),
  field({ key: "money.rounding", group: "money", scope: "sale", categories: ALL, valueType: "money", resolve: (ctx) => amount(ctx.money.rounding) }),
  field({ key: "money.total", group: "money", scope: "sale", categories: ALL, valueType: "money", resolve: (ctx) => amount(ctx.money.total) }),
  field({ key: "money.paid", group: "money", scope: "sale", categories: SALES, valueType: "money", resolve: (ctx) => amount(ctx.money.paid) }),
  field({ key: "money.change", group: "money", scope: "sale", categories: SALES, valueType: "money", resolve: (ctx) => amount(ctx.money.change) }),
  field({ key: "money.due", group: "money", scope: "sale", categories: SALES, valueType: "money", resolve: (ctx) => amount(ctx.money.due) }),
  field({ key: "money.returned", group: "money", scope: "sale", categories: SALES, valueType: "money", resolve: (ctx) => amount(ctx.money.returned) }),

  // Items (single-value summaries; per-line fields are columns)
  field({ key: "items.names", group: "items", scope: "sale", categories: ALL, valueType: "text", resolve: (ctx) => itemsNames(ctx.items) }),
  field({ key: "items.count", group: "items", scope: "sale", categories: ALL, valueType: "number", resolve: (ctx) => soldItems(ctx.items).length }),
  field({ key: "items.totalUnits", group: "items", scope: "sale", categories: ALL, valueType: "number", resolve: (ctx) => itemsTotalUnits(ctx.items) }),

  // Store (the business, with the branch's own address, phone and email applied)
  field({ key: "store.name", group: "store", scope: "store", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.store.name) }),
  field({ key: "store.phone", group: "store", scope: "store", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.store.phone) }),
  field({ key: "store.email", group: "store", scope: "store", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.store.email) }),
  field({ key: "store.address", group: "store", scope: "store", categories: ALL, valueType: "multiline", resolve: (ctx) => text(ctx.store.address) }),
  field({ key: "store.taxNumber", group: "store", scope: "store", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.store.taxNumber) }),
  field({ key: "store.logo", group: "store", scope: "store", categories: ALL, valueType: "image", resolve: (ctx) => text(ctx.store.logo) }),

  // Branch
  field({ key: "branch.name", group: "branch", scope: "branch", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.branch.name) }),
  field({ key: "branch.code", group: "branch", scope: "branch", categories: ALL, valueType: "text", resolve: (ctx) => text(ctx.branch.code) }),
  field({ key: "branch.header", group: "branch", scope: "branch", categories: ALL, valueType: "multiline", resolve: (ctx) => text(ctx.branch.header) }),
  field({ key: "branch.footer", group: "branch", scope: "branch", categories: ALL, valueType: "multiline", resolve: (ctx) => text(ctx.branch.footer) }),

  // Page
  field({ key: "page.number", group: "page", scope: "page", categories: ALL, valueType: "number", resolve: (ctx) => ctx.page.number }),
  field({ key: "page.count", group: "page", scope: "page", categories: ALL, valueType: "number", resolve: (ctx) => ctx.page.count }),
  field({ key: "page.label", group: "page", scope: "page", categories: ALL, valueType: "text", resolve: (ctx) => pageLabel(ctx.page, ctx.words) }),

  // Quotation (docs/QUOTATION_PLAN.md §4.5)
  field({ key: "quote.number", group: "quote", scope: "sale", categories: QUOTATION, valueType: "text", resolve: (ctx) => text(ctx.quote?.number) }),
  field({
    key: "quote.revision",
    group: "quote",
    scope: "sale",
    categories: QUOTATION,
    valueType: "number",
    // The first revision prints nothing: "Rev 2" only once it was edited after it was sent (P9).
    resolve: (ctx) => (ctx.quote && ctx.quote.revision > 1 ? ctx.quote.revision : null),
  }),
  field({ key: "quote.issuedOn", group: "quote", scope: "sale", categories: QUOTATION, valueType: "date", resolve: (ctx) => text(ctx.quote?.issuedOn) }),
  field({ key: "quote.validUntil", group: "quote", scope: "sale", categories: QUOTATION, valueType: "date", resolve: (ctx) => text(ctx.quote?.validUntil) }),
  field({
    key: "quote.status",
    group: "quote",
    scope: "sale",
    categories: QUOTATION,
    valueType: "text",
    resolve: (ctx) => (ctx.quote ? text(ctx.words.quoteStatus[ctx.quote.status]) : null),
  }),
  field({ key: "quote.terms", group: "quote", scope: "sale", categories: QUOTATION, valueType: "multiline", resolve: (ctx) => text(ctx.quote?.terms) }),
  // The note for the customer: the quotation keeps it where a sale keeps its own.
  field({ key: "quote.note", group: "quote", scope: "sale", categories: QUOTATION, valueType: "multiline", resolve: (ctx) => (ctx.quote ? text(ctx.sale.note) : null) }),
  field({ key: "quote.salesperson", group: "quote", scope: "sale", categories: QUOTATION, valueType: "text", resolve: (ctx) => text(ctx.quote?.salesperson) }),
  field({
    key: "quote.title",
    group: "quote",
    scope: "sale",
    categories: QUOTATION,
    valueType: "text",
    resolve: (ctx) => (ctx.quote ? text(ctx.quote.proForma ? ctx.words.text.proForma : ctx.words.text.quotation) : null),
  }),
  field({
    key: "quote.proFormaNote",
    group: "quote",
    scope: "sale",
    categories: QUOTATION,
    valueType: "multiline",
    resolve: (ctx) => (ctx.quote?.proForma ? text(ctx.words.text.proFormaNote) : null),
  }),
  field({
    key: "quote.watermark",
    group: "quote",
    scope: "sale",
    categories: QUOTATION,
    valueType: "text",
    // Expired, declined or cancelled: no longer an offer, and the paper says so in its corner.
    resolve: (ctx) => (ctx.quote?.watermark ? text(ctx.words.quoteStatus[ctx.quote.watermark]) : null),
  }),
];

const itemField = (definition: ItemFieldDefinition): ItemFieldDefinition => definition;

export const ITEM_FIELDS: readonly ItemFieldDefinition[] = [
  itemField({ key: "item.name", valueType: "text", resolve: (item) => text(item.name) }),
  itemField({ key: "item.variant", valueType: "text", resolve: (item) => text(item.variant) }),
  itemField({ key: "item.sku", valueType: "text", resolve: (item) => text(item.sku) }),
  itemField({ key: "item.barcode", valueType: "text", resolve: (item) => text(item.barcode) }),
  itemField({ key: "item.qty", valueType: "number", resolve: (item) => amount(item.qty) }),
  itemField({ key: "item.unit", valueType: "text", resolve: (item) => text(item.unit) }),
  itemField({ key: "item.unitPrice", valueType: "money", resolve: (item) => amount(item.unitPrice) }),
  itemField({ key: "item.amount", valueType: "money", resolve: (item) => amount(item.amount) }),
  itemField({ key: "item.lineDiscount", valueType: "money", resolve: (item) => amount(item.lineDiscount) }),
  itemField({ key: "item.lineTotal", valueType: "money", resolve: (item) => amount(item.lineTotal) }),
  itemField({ key: "item.taxRate", valueType: "number", resolve: (item) => amount(item.taxRate) }),
  itemField({ key: "item.image", valueType: "image", resolve: (item) => text(item.image) }),
  itemField({ key: "item.note", valueType: "text", resolve: (item) => text(item.note) }),
  itemField({ key: "item.serials", valueType: "text", resolve: (item) => text(item.serials) }),
  itemField({ key: "item.warranty", valueType: "text", resolve: (item) => text(item.warrantyUntil) }),
];

const FIELD_BY_KEY: ReadonlyMap<FieldKey, FieldDefinition> = new Map(FIELDS.map((entry) => [entry.key, entry]));
const ITEM_FIELD_BY_KEY: ReadonlyMap<ItemFieldKey, ItemFieldDefinition> = new Map(
  ITEM_FIELDS.map((entry) => [entry.key, entry]),
);

if (FIELD_BY_KEY.size !== FIELD_KEYS.length || ITEM_FIELD_BY_KEY.size !== ITEM_FIELD_KEYS.length) {
  throw new Error("invoice-templates: the field registry and field-keys.ts disagree");
}

export function getField(key: FieldKey): FieldDefinition {
  return FIELD_BY_KEY.get(key)!;
}

export function getItemField(key: ItemFieldKey): ItemFieldDefinition {
  return ITEM_FIELD_BY_KEY.get(key)!;
}

/** A field's printed label in the template's language. */
export function fieldLabel(key: FieldKey | ItemFieldKey, words: PrintWords): string {
  return words.fields[key] || key;
}

/** Whether a field is valid for a category (the picker hides the rest). */
export function isFieldAvailable(key: FieldKey, category: TemplateCategory): boolean {
  return getField(key).categories.includes(category);
}

/** The fields the picker offers for a category, in registry order. */
export function fieldsForCategory(category: TemplateCategory): FieldDefinition[] {
  return FIELDS.filter((entry) => entry.categories.includes(category));
}

/**
 * The value a field prints for a context, or `null`. A key that is not valid
 * for the context's category still resolves (the Review tab warns instead).
 */
export function resolveField(key: FieldKey, context: PrintContext): FieldValue {
  const value = getField(key).resolve(context);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return value ?? null;
}

/** A combo's part row prints its name and quantity: its money is the combo's. */
const PART_ROW_FIELDS: ReadonlySet<ItemFieldKey> = new Set(["item.name", "item.qty", "item.unit"]);

export function resolveItemField(key: ItemFieldKey, item: ContextItem, context: PrintContext): FieldValue {
  if (item.row === "comboPart" && !PART_ROW_FIELDS.has(key)) return null;
  const value = getItemField(key).resolve(item, context);
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  return value ?? null;
}

/** Every field with its value, for the Review tab and tests. */
export function resolveAllFields(context: PrintContext): Record<FieldKey, FieldValue> {
  const out = {} as Record<FieldKey, FieldValue>;
  for (const key of FIELD_KEYS) out[key] = resolveField(key, context);
  return out;
}

export function resolveAllItemFields(item: ContextItem, context: PrintContext): Record<ItemFieldKey, FieldValue> {
  const out = {} as Record<ItemFieldKey, FieldValue>;
  for (const key of ITEM_FIELD_KEYS) out[key] = resolveItemField(key, item, context);
  return out;
}
