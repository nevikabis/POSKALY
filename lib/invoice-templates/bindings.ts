/**
 * Bindings (main-app §4.3, §4.7.2): what a text-like element prints for a
 * context. Fixed text prints as it is. A data field resolves through the
 * registry and is formatted by its value type; `null` prints the fallback, or
 * nothing, and skips the before/after text.
 *
 * Also the words blocks print when the designer gave none (D-P13): the
 * context's print words, in the template's language — field labels, the tax
 * row's added / included / exempt wording (the till's own words), the
 * Price Summary's list rows (D-P15), "+ N more" and "pcs".
 *
 * Client-safe.
 */
import type { ContextItem, PrintContext } from "./context-types";
import type { FieldKey, ItemFieldKey } from "./field-keys";
import { fieldLabel as registryLabel, getField, getItemField, resolveField, resolveItemField } from "./fields";
import { formatAmount, formatDigits, formatFieldValue, type ValueFormatOptions } from "./formats";
import type { ElementBinding, PriceSummaryRowKey } from "./types";
import { fillWord, type PrintWords } from "./words";

export type BindingOptions = Omit<ValueFormatOptions, "currency">;

const money = (context: PrintContext, options: BindingOptions) => ({
  currency: context.money.currency,
  format: options.format,
  locale: options.locale,
});

/** The text an element prints, or null when nothing should print. */
export function resolveBinding(binding: ElementBinding | undefined, context: PrintContext, options: BindingOptions): string | null {
  if (!binding) return null;
  if (binding.mode === "fixed") {
    const text = binding.text ?? "";
    return text === "" ? null : text;
  }
  if (!binding.field) return binding.fallback || null;
  const formatted = fieldText(binding.field, context, options);
  if (formatted === null) return binding.fallback || null;
  return `${binding.before ?? ""}${formatted}${binding.after ?? ""}`;
}

/** A field's printed value (no before/after), or null. */
export function fieldText(key: FieldKey, context: PrintContext, options: BindingOptions): string | null {
  const formatted = formatFieldValue(resolveField(key, context), getField(key).valueType, { ...options, currency: context.money.currency });
  return formatted === "" ? null : formatted;
}

/** An item column's printed value, or null. */
export function itemFieldText(key: ItemFieldKey, item: ContextItem, context: PrintContext, options: BindingOptions): string | null {
  const formatted = formatFieldValue(resolveItemField(key, item, context), getItemField(key).valueType, {
    ...options,
    currency: context.money.currency,
  });
  return formatted === "" ? null : formatted;
}

export function fieldLabel(key: FieldKey, words: PrintWords): string {
  return registryLabel(key, words);
}

export function itemFieldLabel(key: ItemFieldKey, words: PrintWords): string {
  return registryLabel(key, words);
}

// ---------------------------------------------------------------------------
// Price Summary
// ---------------------------------------------------------------------------

type FigureRowKey = Exclude<PriceSummaryRowKey, "taxBreakdown" | "payments" | "extras">;

/** The money field behind each figure row. */
export const PRICE_ROW_FIELD: Record<FigureRowKey, FieldKey> = {
  subtotal: "money.subtotal",
  discount: "money.discount",
  tax: "money.tax",
  rounding: "money.rounding",
  total: "money.total",
  change: "money.change",
  paid: "money.paid",
  due: "money.due",
  returned: "money.returned",
};

export function isListRow(key: PriceSummaryRowKey): key is "taxBreakdown" | "payments" | "extras" {
  return key === "taxBreakdown" || key === "payments" || key === "extras";
}

export function priceRowLabel(key: FigureRowKey, words: PrintWords): string {
  return fieldLabel(PRICE_ROW_FIELD[key], words);
}

export function priceRowValue(key: FigureRowKey, context: PrintContext): number {
  const value = context.money[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * How the tax row reads, so the paper adds up the way the till's receipt
 * does (lib/pos/receipt-print.ts): tax added on top is a plain row; tax
 * inside the prices reads "Tax (included)" and is not added; an exempt sale's
 * row says so, with its reason, and the tax it was spared comes off (shown
 * even at zero, since the exemption itself is the information). A designer's
 * own label replaces the till's word.
 */
export function priceTaxRow(
  label: string | undefined,
  context: Pick<PrintContext, "money" | "sale" | "words">,
): { label: string; deduction: boolean; keepAtZero: boolean } {
  const { receipt } = context.words;
  const mode = context.money.taxMode;
  if (mode === "included") return { label: label ?? receipt.taxIncluded, deduction: false, keepAtZero: false };
  if (mode === "exempt") {
    const reason = context.sale.taxExemptReason?.trim();
    const base = label ?? receipt.taxExempt;
    return { label: reason ? `${base} · ${reason}` : base, deduction: true, keepAtZero: true };
  }
  return { label: label ?? receipt.tax, deduction: false, keepAtZero: false };
}

/**
 * A list row's rows (D-P15): one per tax rate, tender or extra line, as the
 * till's receipt prints its payments and extra lines under the totals.
 * `hideWhenZero` drops a zero rate or tender.
 */
export function priceListRows(
  key: "taxBreakdown" | "payments" | "extras",
  context: PrintContext,
  options: BindingOptions,
  hideWhenZero = false,
  /** G18: each rate by its name, and with what it was charged on (both off: as before G18). */
  taxRows: { named?: boolean; showBase?: boolean } = {},
): Array<{ label: string; value: string }> {
  const amount = (value: number) => formatAmount(value, money(context, options));
  switch (key) {
    case "taxBreakdown": {
      // G18: names or bases read the rates as the sale charged them; a sale without them (or a row asking for neither) prints as before.
      const byRate = context.money.taxBreakdownByRate ?? [];
      const rows = (taxRows.named || taxRows.showBase) && byRate.length > 0 ? byRate : context.money.taxBreakdown;
      return rows
        .filter((row) => !(hideWhenZero && row.amount === 0))
        .map((row) => {
          const percent = formatDigits(String(Number(row.rate.toFixed(3))), options.format.digits);
          const label =
            taxRows.named && row.name
              ? typeof row.fixed === "number"
                ? row.name
                : `${row.name} ${percent}%`
              : fillWord(context.words.text.taxRate, { rate: percent });
          return {
            label:
              taxRows.showBase && typeof row.taxable === "number" && context.words.text.taxOnBase
                ? fillWord(context.words.text.taxOnBase, { tax: label, base: amount(row.taxable) })
                : label,
            value: amount(row.amount),
          };
        });
    }
    case "payments":
      return context.payments
        .filter((payment) => !(hideWhenZero && payment.amount === 0))
        .map((payment) => ({ label: payment.label, value: amount(payment.amount) }));
    case "extras":
      return context.extras.map((line) => ({ label: line.label, value: typeof line.amount === "number" ? amount(line.amount) : formatDigits(line.value, options.format.digits) }));
  }
}

// ---------------------------------------------------------------------------
// Block words
// ---------------------------------------------------------------------------

export function moreRowsText(words: PrintWords, count: number, digits: BindingOptions["format"]["digits"]): string {
  return formatDigits(fillWord(words.text.moreRows, { count }), digits);
}

export function piecesWord(words: PrintWords): string {
  return words.text.pcs;
}
