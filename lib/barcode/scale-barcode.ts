import { calculateGtinCheckDigit } from "@/lib/barcode/standards";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { currencyPriceScale, quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import type { ScaleBarcodeMode, ScaleBarcodeSettings } from "@/lib/settings/sections/pos";

/**
 * CRM 2 P43, P44: a scale's label barcode. A shop's scale prints a UPC-A or
 * an EAN-13 in the layout Settings → POS describes: a prefix (GS1 keeps 20–29
 * for a shop's own codes), the item's code (the product's `scale_code`), the
 * weight or the price, and the check digit. "2 01234 01250 7" is item 01234,
 * 1.250 kg.
 *
 * One reader for every place a code is looked up: /api/pos/barcode on the
 * server, and on the till the offline lookup (lib/pos/offline-catalog.ts),
 * which the hardware scanner and the camera both go through. Client-safe.
 */

export type ScaleBarcodeReading =
  /** Not a scale label under these settings (or they are off): look the code up as any other. */
  | { status: "not_scale" }
  /** A scale label's shape and prefix, but its check digit is wrong: a misread, refused. */
  | { status: "bad_check_digit" }
  | {
      status: "read";
      /** The item's code as printed, leading zeros kept. */
      itemCode: string;
      mode: ScaleBarcodeMode;
      /** The weight in the product's unit, or the price in the business's currency. */
      value: number;
    };

const NOT_SCALE: ScaleBarcodeReading = { status: "not_scale" };

/** Reads a scanned code as a scale label, when the settings say there are any. Pure. */
export function parseScaleBarcode(rawCode: string, settings: ScaleBarcodeSettings): ScaleBarcodeReading {
  if (!settings.enabled) return NOT_SCALE;
  let code = rawCode.trim();
  if (!/^\d+$/.test(code)) return NOT_SCALE;
  const prefixLength = settings.prefixes[0]?.length ?? 0;
  if (prefixLength === 0) return NOT_SCALE;
  const length = prefixLength + settings.itemDigits + settings.valueDigits + 1;
  // A UPC-A label read by an EAN-13 scanner comes with a leading 0.
  if (length === 12 && code.length === 13 && code.startsWith("0")) code = code.slice(1);
  if (code.length !== length) return NOT_SCALE;
  if (!settings.prefixes.includes(code.slice(0, prefixLength))) return NOT_SCALE;
  if (calculateGtinCheckDigit(code.slice(0, -1)) !== code.slice(-1)) return { status: "bad_check_digit" };
  const itemEnd = prefixLength + settings.itemDigits;
  const digits = code.slice(itemEnd, itemEnd + settings.valueDigits);
  return {
    status: "read",
    itemCode: code.slice(prefixLength, itemEnd),
    mode: settings.mode,
    value: Number(digits) / 10 ** settings.decimals,
  };
}

/** Item codes are numbers: "01234" and "1234" are one item. */
export function scaleCodeKey(code: string): string {
  return code.replace(/^0+(?=\d)/, "");
}

/** Every way `code` may be stored (leading zeros up to six digits), for an indexed lookup. */
export function scaleCodeSpellings(code: string): string[] {
  const key = scaleCodeKey(code);
  const spellings: string[] = [];
  for (let length = key.length; length <= 6; length += 1) spellings.push(key.padStart(length, "0"));
  return spellings;
}

export type ScaleLineQuantity =
  | { ok: true; quantity: number }
  /**
   * `empty`: a zero weight or price. `unit`: a weight finer than the product's
   * unit can hold. `price`: no quantity of the unit gives the label's price at
   * this price per unit (the scale's price differs from the till's).
   */
  | { ok: false; reason: "empty" | "unit" | "price" };

/** The most quantities a price label tries on either side of the exact one. */
const PRICE_SEARCH_STEPS = 500;

/**
 * The line's quantity for a label. A weight is the quantity. A price is the
 * line's total, exactly: the quantity (in the unit's decimals) nearest the
 * price ÷ the unit price whose price × quantity, rounded as the till and the
 * sale round a line (lib/pos/sale-math.ts `lineGrossAmount`, and
 * `computeSaleTotals`), is the label's price. In a currency with cents, a
 * scale that weighs at the unit's own decimals and charges the till's price
 * always has one: the weight it weighed. (In one without, the sale keeps
 * cents the till rounds away, so a price label fits only when both agree.)
 */
export function scaleLineQuantity(
  reading: { mode: ScaleBarcodeMode; value: number },
  line: { unitPrice: number; unitDecimals: number; currency: string },
): ScaleLineQuantity {
  if (!(reading.value > 0)) return { ok: false, reason: "empty" };
  const decimals = Math.max(0, Math.trunc(line.unitDecimals));
  if (reading.mode === "weight") {
    return isValidQuantity(reading.value, decimals) ? { ok: true, quantity: reading.value } : { ok: false, reason: "unit" };
  }
  if (!(line.unitPrice > 0)) return { ok: false, reason: "price" };
  const scale = 10 ** decimals;
  const ideal = (reading.value / line.unitPrice) * scale;
  // The steps one minor unit of the currency spans, and one more: past them none can round to the label.
  const minor = 10 ** -currencyPriceScale(line.currency);
  const reach = Math.min(PRICE_SEARCH_STEPS, Math.ceil(minor / (line.unitPrice / scale)) + 1);
  const candidates: number[] = [];
  for (let n = Math.floor(ideal) - reach; n <= Math.ceil(ideal) + reach; n += 1) if (n > 0) candidates.push(n);
  candidates.sort((a, b) => Math.abs(a - ideal) - Math.abs(b - ideal));
  const isLabel = (amount: number) => Math.abs(amount - reading.value) < 1e-9;
  for (const n of candidates) {
    const quantity = Math.round(n) / scale;
    const amount = line.unitPrice * quantity;
    // The till's line, and the sale's (`roundMoney`, lib/tax/sale-totals.ts): the same in a currency with cents.
    if (isLabel(quantizeToCurrency(amount, line.currency)) && isLabel(roundMoney(amount))) return { ok: true, quantity };
  }
  return { ok: false, reason: "price" };
}
