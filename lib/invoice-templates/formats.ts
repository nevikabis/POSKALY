/**
 * Formats (main-app §4.3 `format`): how an amount, a date and digits print.
 * The template sets them; an element can override any of them
 * (`element.format`). Money is always in the context's currency (the sale's).
 *
 * posify prints in any of the app's languages (D-P13), so:
 * - `symbol` amounts are written the way the template's language writes that
 *   currency (`$3,150.00`, `3.150,00 €`), with the currency's own decimals —
 *   as the till's receipt writes them (its `fp`); digits stay Latin unless the
 *   format asks for Bengali or Arabic-Indic ones;
 * - month names come from `Intl` in the template's language.
 *
 * Client-safe: used by the renderer on the page, in the preview and on the
 * till.
 */
import { formatCurrency } from "@/lib/intl/money";
import type { FieldValue, FieldValueType } from "./fields";
import { DEFAULT_FORMAT, type ElementFormat, type TemplateFormat, type TemplateLocale } from "./types";

const DIGITS: Record<Exclude<TemplateFormat["digits"], "latin">, readonly string[]> = {
  bengali: ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"],
  arabic: ["٠", "١", "٢", "٣", "٤", "٥", "٦", "٧", "٨", "٩"],
};

/** The format an element prints with: the template's, overridden by its own. */
export function effectiveFormat(template: TemplateFormat | undefined, element?: ElementFormat): TemplateFormat {
  const base = { ...DEFAULT_FORMAT, ...template };
  if (!element) return base;
  const out = { ...base };
  if (element.amount) out.amount = element.amount;
  if (element.date) out.date = element.date;
  if (element.digits) out.digits = element.digits;
  if (element.amountSuffix !== undefined) out.amountSuffix = element.amountSuffix;
  return out;
}

/** Latin digits as Bengali or Arabic-Indic ones when the format asks; anything else untouched. */
export function formatDigits(text: string, digits: TemplateFormat["digits"]): string {
  if (digits === "latin" || !DIGITS[digits]) return text;
  const set = DIGITS[digits];
  return text.replace(/[0-9]/g, (digit) => set[Number(digit)]!);
}

export interface AmountOptions {
  currency: string;
  format: TemplateFormat;
  /** The template's language: how `symbol` amounts are written. */
  locale?: TemplateLocale;
  /** Printed as a deduction: "−$50.00". */
  deduction?: boolean;
}

/**
 * An amount as the template prints it: `$3,150.00` (symbol, in the
 * template's language), `3150` (plain) or `3150.00` (fixed2), then the
 * suffix, in the chosen digits. Not finite → "".
 */
export function formatAmount(value: number, options: AmountOptions): string {
  if (!Number.isFinite(value)) return "";
  const { format } = options;
  const magnitude = Math.abs(value);
  let text: string;
  if (format.amount === "symbol") {
    // Without the bidi marks Intl adds for right-to-left languages: the printed text sets its own direction
    // (`dir="auto"`), and a leading mark would turn "18.00 US$" into "$US 18.00".
    text = formatCurrency(magnitude, options.currency, options.locale ?? "en", { currencyDisplay: "narrowSymbol" }).replace(/[‎‏؜]/g, "");
  } else if (format.amount === "fixed2") {
    text = magnitude.toFixed(2);
  } else {
    text = String(Number(magnitude.toFixed(2)));
  }
  if (format.amountSuffix) text += format.amountSuffix;
  const negative = value < 0;
  const sign = negative !== Boolean(options.deduction) ? "−" : "";
  return formatDigits(sign + text, format.digits);
}

export interface DateOptions {
  format: TemplateFormat;
  locale: TemplateLocale;
  /** An IANA zone for the printed day (the business's); the runtime's local zone when absent. */
  timeZone?: string | null;
}

function dateParts(date: Date, timeZone?: string | null): { day: number; month: number; year: number } {
  if (!timeZone) return { day: date.getDate(), month: date.getMonth() + 1, year: date.getFullYear() };
  try {
    const parts = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "numeric", day: "numeric" }).formatToParts(date);
    const get = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? 0);
    return { day: get("day"), month: get("month"), year: get("year") };
  } catch {
    // An unknown zone prints the runtime's day.
    return dateParts(date, null);
  }
}

/** A month's short name in a language ("Oct", "অক্টো", "أكتوبر"); Latin digits where a language writes it with a number. */
export function monthName(month: number, locale: TemplateLocale): string {
  try {
    const formatLocale = new Intl.Locale(locale, { numberingSystem: "latn" }).toString();
    return new Intl.DateTimeFormat(formatLocale, { month: "short", timeZone: "UTC" }).format(new Date(Date.UTC(2026, month - 1, 15)));
  } catch {
    return String(month);
  }
}

/** An ISO date as `11 Oct 2026`, `11/10/26`, `11/10/2026`, `10/11/2026` or `2026-10-11`; invalid → null. */
export function formatDate(iso: string | null | undefined, options: DateOptions): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const { day, month, year } = dateParts(date, options.timeZone);
  const pad = (n: number) => String(n).padStart(2, "0");
  let text: string;
  switch (options.format.date) {
    case "dd/MM/yy":
      text = `${pad(day)}/${pad(month)}/${pad(year % 100)}`;
      break;
    case "dd/MM/yyyy":
      text = `${pad(day)}/${pad(month)}/${year}`;
      break;
    case "M/d/yyyy":
      text = `${month}/${day}/${year}`;
      break;
    case "yyyy-MM-dd":
      text = `${year}-${pad(month)}-${pad(day)}`;
      break;
    default:
      text = `${day} ${monthName(month, options.locale)} ${year}`;
  }
  return formatDigits(text, options.format.digits);
}

export interface ValueFormatOptions {
  currency: string;
  format: TemplateFormat;
  locale: TemplateLocale;
  timeZone?: string | null;
}

/**
 * A field's value as text, by its registry `valueType`: money through the
 * amount format, dates through the date format, numbers and text through the
 * digit set. `null` stays `null` (the fallback, or nothing, prints).
 */
export function formatFieldValue(value: FieldValue, valueType: FieldValueType, options: ValueFormatOptions): string | null {
  if (value === null || value === undefined) return null;
  switch (valueType) {
    case "money":
      return typeof value === "number"
        ? formatAmount(value, { currency: options.currency, format: options.format, locale: options.locale })
        : formatDigits(String(value), options.format.digits);
    case "date":
      return typeof value === "string" ? formatDate(value, options) : null;
    case "number":
      return formatDigits(typeof value === "number" ? String(Number(value.toFixed(3))) : String(value), options.format.digits);
    case "image":
      return String(value);
    default:
      return formatDigits(String(value), options.format.digits);
  }
}
