import {
  currencyDisplayName,
  isValidCurrencyCode,
  normalizeCurrencyCode,
} from "@/lib/intl/currency-codes";
import { ISO_CURRENCIES, isIsoCurrencyCode } from "@/lib/intl/iso-currencies";
import { localeConfig, locales } from "@/config/i18n.config";

/**
 * The languages a business can offer: exactly the ones the app is translated
 * into. Each is named in its own language, as the dashboard's language
 * switcher names them; the English name is there to search by.
 */
export const LANGUAGE_OPTIONS = locales.map((code) => ({
  code,
  name: localeConfig[code].nativeName,
  englishName: localeConfig[code].name.replace(/\s*\(.*\)$/, ""),
}));

/**
 * The currencies the currency picker offers first. Not a whitelist:
 * `storeCurrencyOptions` follows them with every other ISO 4217 currency.
 */
const COMMON_CURRENCIES = [
  "USD",
  "EUR",
  "GBP",
  "INR",
  "TRY",
  "PKR",
  "BDT",
  "JPY",
  "CNY",
  "AUD",
  "CAD",
  "PEN",
  "SAR",
  "AED",
  "ZAR",
  "KES",
  "UGX",
  "NGN",
  "DZD",
  "QAR",
  "KWD",
  "BHD",
  "OMR",
  "XOF",
  "XAF",
  "MGA",
  "GNF",
  "SLE",
  "CDF",
  "BWP",
  "LRD",
  "TZS",
  "RWF",
  "ZMW",
  "MWK",
];

/**
 * The one business currency's picker: the common ones above first, then every
 * other current ISO 4217 currency (the install wizard's list), and the store's
 * own code even when it is neither — so any real currency can still be
 * chosen, and a business set up on a withdrawn one keeps it.
 */
export function storeCurrencyOptions(
  current?: string,
  locale = "en",
): { value: string; label: string }[] {
  const seen = new Set<string>();
  const options: { value: string; label: string }[] = [];
  const own = normalizeCurrencyCode(current);
  for (const entry of [
    ...COMMON_CURRENCIES,
    ...Object.keys(ISO_CURRENCIES),
    current,
  ]) {
    const code = normalizeCurrencyCode(entry);
    if (!isValidCurrencyCode(code) || seen.has(code)) continue;
    // The list the API accepts (lib/settings/sections/general.ts), and the
    // business's own code even when it has since been withdrawn.
    if (code !== own && !isIsoCurrencyCode(code)) continue;
    seen.add(code);
    options.push({ value: code, label: currencyLabel(code, locale) });
  }
  return options;
}

/**
 * "USD — US Dollar", named in the admin's language, falling back to the bare
 * code for a currency the runtime does not know.
 */
function currencyLabel(code: string, locale: string): string {
  const name = currencyDisplayName(code, locale);
  return name ? `${code} — ${name}` : code;
}

/**
 * The time zones the picker offers: every IANA zone this runtime knows, the
 * configured one included even when the runtime does not list it. Labelled
 * with the current offset, which is what a shop owner recognises.
 */
export function timeZoneOptions(current?: string): { value: string; label: string }[] {
  const known =
    typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  const zones = new Set<string>(["UTC", ...known]);
  if (current && isKnownTimeZone(current)) zones.add(current);
  return [...zones].map((zone) => ({ value: zone, label: timeZoneLabel(zone) }));
}

function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** "Asia/Dhaka (GMT+6)", or the bare name where the offset cannot be read. */
function timeZoneLabel(zone: string): string {
  try {
    const offset = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      timeZoneName: "shortOffset",
    })
      .formatToParts(new Date())
      .find((part) => part.type === "timeZoneName")?.value;
    return offset ? `${zone} (${offset})` : zone;
  } catch {
    return zone;
  }
}

/** The twelve months, named in the viewer's language, as `1`–`12`. */
export function MONTH_OPTIONS(locale = "en"): { value: string; label: string }[] {
  const names = new Intl.DateTimeFormat(locale, { month: "long" });
  return Array.from({ length: 12 }, (_, index) => ({
    value: String(index + 1),
    label: names.format(new Date(Date.UTC(2026, index, 1))),
  }));
}
