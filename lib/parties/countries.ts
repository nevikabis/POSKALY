/**
 * Countries for a party's address: stored as the ISO-2 code, shown by name in
 * the reader's language (Intl.DisplayNames), and read back from a file that
 * wrote either. Client-safe.
 */

/** ISO 3166-1 alpha-2, every assigned code. */
export const COUNTRY_CODES = [
  "AD", "AE", "AF", "AG", "AI", "AL", "AM", "AO", "AQ", "AR", "AS", "AT", "AU", "AW", "AX", "AZ",
  "BA", "BB", "BD", "BE", "BF", "BG", "BH", "BI", "BJ", "BL", "BM", "BN", "BO", "BQ", "BR", "BS",
  "BT", "BV", "BW", "BY", "BZ", "CA", "CC", "CD", "CF", "CG", "CH", "CI", "CK", "CL", "CM", "CN",
  "CO", "CR", "CU", "CV", "CW", "CX", "CY", "CZ", "DE", "DJ", "DK", "DM", "DO", "DZ", "EC", "EE",
  "EG", "EH", "ER", "ES", "ET", "FI", "FJ", "FK", "FM", "FO", "FR", "GA", "GB", "GD", "GE", "GF",
  "GG", "GH", "GI", "GL", "GM", "GN", "GP", "GQ", "GR", "GS", "GT", "GU", "GW", "GY", "HK", "HM",
  "HN", "HR", "HT", "HU", "ID", "IE", "IL", "IM", "IN", "IO", "IQ", "IR", "IS", "IT", "JE", "JM",
  "JO", "JP", "KE", "KG", "KH", "KI", "KM", "KN", "KP", "KR", "KW", "KY", "KZ", "LA", "LB", "LC",
  "LI", "LK", "LR", "LS", "LT", "LU", "LV", "LY", "MA", "MC", "MD", "ME", "MF", "MG", "MH", "MK",
  "ML", "MM", "MN", "MO", "MP", "MQ", "MR", "MS", "MT", "MU", "MV", "MW", "MX", "MY", "MZ", "NA",
  "NC", "NE", "NF", "NG", "NI", "NL", "NO", "NP", "NR", "NU", "NZ", "OM", "PA", "PE", "PF", "PG",
  "PH", "PK", "PL", "PM", "PN", "PR", "PS", "PT", "PW", "PY", "QA", "RE", "RO", "RS", "RU", "RW",
  "SA", "SB", "SC", "SD", "SE", "SG", "SH", "SI", "SJ", "SK", "SL", "SM", "SN", "SO", "SR", "SS",
  "ST", "SV", "SX", "SY", "SZ", "TC", "TD", "TF", "TG", "TH", "TJ", "TK", "TL", "TM", "TN", "TO",
  "TR", "TT", "TV", "TW", "TZ", "UA", "UG", "UM", "US", "UY", "UZ", "VA", "VC", "VE", "VG", "VI",
  "VN", "VU", "WF", "WS", "XK", "YE", "YT", "ZA", "ZM", "ZW",
] as const;

const CODE_SET: ReadonlySet<string> = new Set(COUNTRY_CODES);

/** Names other files spell a few countries by that Intl does not print. */
const ALIASES: Record<string, string> = {
  uk: "GB",
  "great britain": "GB",
  england: "GB",
  usa: "US",
  "united states of america": "US",
  america: "US",
  uae: "AE",
  "south korea": "KR",
  "north korea": "KP",
  russia: "RU",
  vietnam: "VN",
  "czech republic": "CZ",
};

const displayNames = new Map<string, Intl.DisplayNames | null>();

function namesIn(locale: string): Intl.DisplayNames | null {
  if (!displayNames.has(locale)) {
    try {
      displayNames.set(locale, new Intl.DisplayNames([locale, "en"], { type: "region" }));
    } catch {
      displayNames.set(locale, null);
    }
  }
  return displayNames.get(locale) ?? null;
}

export function isCountryCode(value: unknown): value is string {
  return typeof value === "string" && CODE_SET.has(value.trim().toUpperCase());
}

/** The country's name in `locale`, or the code when the runtime does not know it. */
export function countryName(code: string | null | undefined, locale = "en"): string {
  if (!code) return "";
  const upper = code.toUpperCase();
  return namesIn(locale)?.of(upper) ?? upper;
}

let englishIndex: Map<string, string> | null = null;

/**
 * The code a file's country cell means: a code as written ("bd", "BD"), or a
 * name in English ("Bangladesh", "United Kingdom", "UK"). Null when unknown.
 */
export function countryCodeFor(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  const key = text.toLowerCase();
  if (ALIASES[key]) return ALIASES[key]!;
  if (/^[a-z]{2}$/i.test(text)) return isCountryCode(text) ? text.toUpperCase() : null;
  if (!englishIndex) {
    englishIndex = new Map();
    const english = namesIn("en");
    for (const code of COUNTRY_CODES) {
      const name = english?.of(code);
      if (name) englishIndex.set(name.toLowerCase(), code);
    }
  }
  return englishIndex.get(key) ?? null;
}

/** Every country as `{ value: code, label: name }`, sorted by name in `locale`. */
export function countryOptions(locale = "en"): Array<{ value: string; label: string }> {
  const collator = new Intl.Collator(locale);
  return COUNTRY_CODES.map((code) => ({ value: code, label: countryName(code, locale) })).sort((a, b) =>
    collator.compare(a.label, b.label),
  );
}
