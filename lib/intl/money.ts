import { resolveCurrency } from "@/lib/intl/currencies";

// Currencies with no minor unit — charged in whole units, so an amount must
// never be multiplied by 100. Charging UGX/JPY with a blanket ×100 overcharges
// the payer 100×.
const ZERO_DECIMAL_CURRENCIES = new Set([
  "BIF", "CLP", "DJF", "GNF", "JPY", "KMF", "KRW", "MGA", "PYG", "RWF",
  "UGX", "VND", "VUV", "XAF", "XOF", "XPF",
]);

// Currencies whose smallest unit is 1/1000.
const THREE_DECIMAL_CURRENCIES = new Set([
  "BHD", "IQD", "JOD", "KWD", "LYD", "OMR", "TND",
]);

/**
 * How many digits the currency's smallest unit has. Every gateway adapter
 * builds its charge with this exponent (`toStripeAmount`,
 * `toRazorpayAmountSubunits`, `toPaystackAmountSubunits`) and reports back in
 * the same unit, so anything comparing a stored price against a gateway-
 * reported amount MUST use it too — a hardcoded ×100 disagrees with the actual
 * charge for every non-2-decimal currency.
 */
export function currencyMinorUnitExponent(currency: string): number {
  const normalized = (currency || "USD").trim().toUpperCase();
  if (ZERO_DECIMAL_CURRENCIES.has(normalized)) return 0;
  if (THREE_DECIMAL_CURRENCIES.has(normalized)) return 3;
  return 2;
}

/**
 * Decimal places a *stored* price may use for a currency.
 *
 * Zero-decimal currencies accept whole units only. Three-decimal currencies are
 * deliberately quantised to 2 places rather than 3: Stripe requires their
 * smallest-unit amount to be a multiple of 10, so a third decimal would be
 * rounded away by the gateway and then fail the amount cross-check that guards
 * finalization.
 */
export function currencyPriceScale(currency: string): number {
  return currencyMinorUnitExponent(currency) === 0 ? 0 : 2;
}

/**
 * Round a price to something the currency can actually represent, so the
 * amount charged and the amount stored can never disagree.
 */
export function quantizeToCurrency(amount: number, currency: string): number {
  const factor = 10 ** currencyPriceScale(currency);
  const value = Number(amount);
  if (!Number.isFinite(value)) return 0;
  return roundScaled(value, factor);
}

/**
 * Half-up rounding that survives binary floating point. 1.005 is stored as
 * 1.00499999999999989…, so `Math.round(1.005 * 100)` lands on 100 — one cent
 * short of what every human (and every gateway) expects. Scaling first and
 * trimming the noise below the 15th significant digit, the precision a double
 * reliably carries, puts the product back on 100.5 before rounding. Ties still
 * round toward +∞ exactly as Math.round always did, so nothing that was right
 * before changes.
 */
function roundScaled(value: number, factor: number): number {
  return Math.round(Number((value * factor).toPrecision(15))) / factor;
}

/**
 * Pin a formatting locale to Western digits.
 *
 * Money is formatted with the *currency's* regional locale (BDT → bn-BD,
 * SAR → ar-SA) so the symbol, separators and symbol placement match the
 * currency — but that locale also carries a native numbering system, which
 * would print Bengali (১,২৩৪৳) or Arabic-Indic (١٬٢٣٤) numerals on an English
 * store. The currency is not a language choice, so digits stay Latin.
 */
function withLatinDigits(locale?: string): string | undefined {
  if (!locale) return locale;
  try {
    return new Intl.Locale(locale, { numberingSystem: "latn" }).toString();
  } catch {
    // Structurally invalid tag — Intl.NumberFormat would reject it too, so
    // fall back to the runtime default instead of throwing.
    return undefined;
  }
}

/**
 * Money as every screen, list, statement, email and export writes it: in the
 * currency's own regional locale (`resolveCurrency`: BDT → bn-BD
 * "6,13,867.11৳", USD → en-US "$613,867.11"), whatever language the page is
 * in, so one figure reads the same on the dashboard, at the till and in a
 * list. Pass `locale` only for text written in a language of its own on
 * purpose, such as an invoice template's symbol amounts.
 */
export function formatCurrency(
  amount: number,
  currency: string,
  locale?: string,
  options?: Intl.NumberFormatOptions,
): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const currencyCode = (currency || "USD").toUpperCase();
  const formatLocale = withLatinDigits(locale ?? resolveCurrency(currencyCode).locale);

  try {
    return new Intl.NumberFormat(formatLocale, {
      style: "currency",
      currency: currencyCode,
      ...options,
    }).format(safeAmount);
  } catch {
    const formatted = new Intl.NumberFormat(formatLocale, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(safeAmount);
    return `${formatted} ${currencyCode}`;
  }
}

/** The symbol `formatCurrency` writes for a currency ("৳", "$"), for a field that shows it apart from the figure. */
export function currencySymbolOf(currency: string): string {
  const currencyCode = (currency || "USD").toUpperCase();
  try {
    const parts = new Intl.NumberFormat(withLatinDigits(resolveCurrency(currencyCode).locale), {
      style: "currency",
      currency: currencyCode,
    }).formatToParts(0);
    return parts.find((part) => part.type === "currency")?.value ?? currencyCode;
  } catch {
    return currencyCode;
  }
}

/**
 * Round to two decimals the way the order, return, discount and earnings maths
 * always has — half up, now float-safe (see `roundScaled`). Currency-aware
 * rounding (zero- and three-decimal currencies) is `quantizeToCurrency`; this
 * is the plain 2-dp helper those modules share so they all round identically.
 */
export function roundMoney(value: number): number {
  return roundScaled(value, 100);
}

/**
 * Split `amount` across `weights` in amounts the currency can hold, the
 * rounding remainder going to the biggest share so the parts always add back
 * up to the whole. Nothing to weight by gives it all to the first share.
 * The ledger's `allocate` (lib/finance/postings.ts) and the tax engine
 * (lib/tax/tax-engine.ts) both split money with this.
 */
export function allocateMoney(amount: number, weights: number[], currency: string): number[] {
  const totalWeight = weights.reduce((sum, w) => sum + Math.max(0, w), 0);
  if (weights.length === 0) return [];
  if (totalWeight <= 0) {
    return weights.map((_, index) => (index === 0 ? amount : 0));
  }
  const shares = weights.map((weight) =>
    quantizeToCurrency((amount * Math.max(0, weight)) / totalWeight, currency),
  );
  const assigned = shares.reduce((sum, share) => sum + share, 0);
  const remainder = quantizeToCurrency(amount - assigned, currency);
  if (remainder !== 0) {
    let absorber = 0;
    for (let index = 1; index < weights.length; index += 1) {
      if (Math.max(0, weights[index]!) > Math.max(0, weights[absorber]!)) {
        absorber = index;
      }
    }
    shares[absorber] = quantizeToCurrency(shares[absorber]! + remainder, currency);
  }
  return shares;
}

/**
 * An update-pipeline `$set` that adds `amount` to a money field and rounds the
 * sum to the currency in the same atomic write. A bare `$inc` of floats
 * leaves residue in a cache (44.73 − 30 = 14.729999999999997; the demo's NGO
 * owed 1492.5500000000002), and a credit-limit check against such a cache can
 * refuse a sale that fits exactly. Used by every balance cache that moves by
 * money (customers' dues, suppliers' payables).
 */
export function roundedMoneyIncrement(path: string, amount: number, currency: string) {
  return roundedIncrements({ [path]: amount }, currencyPriceScale(currency));
}

/**
 * The same for several fields at once, rounded to `places`, plus plain values
 * set in the same write (taken literally): one stage for an update pipeline
 * (`updatePipeline: true`). Gift card balances, store credit lots, returned
 * quantities.
 */
export function roundedIncrements(increments: Record<string, number>, places: number, set: Record<string, unknown> = {}) {
  const stage: Record<string, unknown> = {};
  for (const [path, amount] of Object.entries(increments)) {
    stage[path] = { $round: [{ $add: [{ $ifNull: [`$${path}`, 0] }, amount] }, places] };
  }
  for (const [path, value] of Object.entries(set)) stage[path] = { $literal: value };
  return { $set: stage };
}

/** The parts of a formatted amount that are the figure itself (no symbol, code or direction marks). */
const FIGURE_PARTS: ReadonlySet<string> = new Set(["minusSign", "plusSign", "integer", "group", "decimal", "fraction"]);

/**
 * BT port wave 8 (posmic RCP, D-676): the figure `formatCurrency` writes, without the currency ("1,640.00" where it
 * writes "1,640.00৳"), for a column whose total carries the currency (the restaurant bill's lines). An amount that
 * cannot be formatted is written with two places.
 */
export function formatAmount(amount: number, currency: string): string {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const currencyCode = (currency || "USD").toUpperCase();
  const formatLocale = withLatinDigits(resolveCurrency(currencyCode).locale);
  try {
    return new Intl.NumberFormat(formatLocale, { style: "currency", currency: currencyCode })
      .formatToParts(safeAmount)
      .filter((part) => FIGURE_PARTS.has(part.type))
      .map((part) => part.value)
      .join("");
  } catch {
    return new Intl.NumberFormat(formatLocale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(safeAmount);
  }
}
