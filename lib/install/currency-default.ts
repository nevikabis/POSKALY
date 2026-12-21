/**
 * rst-t5: the install wizard's first currency, from where the business is: the browser's time zone (Asia/Dhaka → BDT),
 * else the chosen language's country (config/i18n.config.ts `countryCode`), else US dollars. The owner can still pick
 * any currency; this only stops a shop in Dhaka starting in USD. Client-safe.
 */

/** A country's currency (ISO 3166-1 alpha-2 → ISO 4217). */
const COUNTRY_CURRENCY: Readonly<Record<string, string>> = {
  BD: "BDT", IN: "INR", PK: "PKR", LK: "LKR", NP: "NPR", CN: "CNY", JP: "JPY", KR: "KRW", SG: "SGD", MY: "MYR", ID: "IDR",
  TH: "THB", PH: "PHP", VN: "VND", AE: "AED", SA: "SAR", QA: "QAR", KW: "KWD", OM: "OMR", BH: "BHD", TR: "TRY", EG: "EGP",
  KE: "KES", NG: "NGN", ZA: "ZAR", ET: "ETB", GH: "GHS", TZ: "TZS", UG: "UGX", MA: "MAD", GB: "GBP", US: "USD", CA: "CAD",
  AU: "AUD", NZ: "NZD", DE: "EUR", FR: "EUR", ES: "EUR", NL: "EUR", IT: "EUR", IE: "EUR", PT: "EUR", BE: "EUR", AT: "EUR",
  FI: "EUR", GR: "EUR", CH: "CHF", SE: "SEK", NO: "NOK", DK: "DKK", PL: "PLN", BR: "BRL", MX: "MXN", AR: "ARS",
};

/** A time zone's country, for the zones a browser commonly reports. */
const ZONE_COUNTRY: Readonly<Record<string, string>> = {
  "Asia/Dhaka": "BD", "Asia/Kolkata": "IN", "Asia/Calcutta": "IN", "Asia/Karachi": "PK", "Asia/Colombo": "LK", "Asia/Kathmandu": "NP",
  "Asia/Shanghai": "CN", "Asia/Tokyo": "JP", "Asia/Seoul": "KR", "Asia/Singapore": "SG", "Asia/Kuala_Lumpur": "MY", "Asia/Jakarta": "ID",
  "Asia/Bangkok": "TH", "Asia/Manila": "PH", "Asia/Ho_Chi_Minh": "VN", "Asia/Dubai": "AE", "Asia/Riyadh": "SA", "Asia/Qatar": "QA",
  "Asia/Kuwait": "KW", "Asia/Muscat": "OM", "Asia/Bahrain": "BH", "Europe/Istanbul": "TR", "Africa/Cairo": "EG", "Africa/Nairobi": "KE",
  "Africa/Lagos": "NG", "Africa/Johannesburg": "ZA", "Africa/Addis_Ababa": "ET", "Africa/Accra": "GH", "Africa/Dar_es_Salaam": "TZ",
  "Africa/Kampala": "UG", "Africa/Casablanca": "MA", "Europe/London": "GB", "Europe/Dublin": "IE", "Europe/Berlin": "DE", "Europe/Paris": "FR",
  "Europe/Madrid": "ES", "Europe/Amsterdam": "NL", "Europe/Rome": "IT", "Europe/Lisbon": "PT", "Europe/Brussels": "BE", "Europe/Vienna": "AT",
  "Europe/Helsinki": "FI", "Europe/Athens": "GR", "Europe/Zurich": "CH", "Europe/Stockholm": "SE", "Europe/Oslo": "NO", "Europe/Copenhagen": "DK",
  "Europe/Warsaw": "PL", "America/New_York": "US", "America/Chicago": "US", "America/Denver": "US", "America/Los_Angeles": "US",
  "America/Phoenix": "US", "America/Toronto": "CA", "America/Vancouver": "CA", "America/Sao_Paulo": "BR", "America/Mexico_City": "MX",
  "America/Argentina/Buenos_Aires": "AR", "Australia/Sydney": "AU", "Australia/Melbourne": "AU", "Pacific/Auckland": "NZ",
};

export function currencyOfCountry(countryCode: string | null | undefined): string | null {
  return countryCode ? (COUNTRY_CURRENCY[countryCode.toUpperCase()] ?? null) : null;
}

export function currencyOfTimeZone(timeZone: string | null | undefined): string | null {
  return timeZone ? currencyOfCountry(ZONE_COUNTRY[timeZone]) : null;
}

/** The wizard's first currency: the zone's country's, else the language's country's, else USD. */
export function defaultInstallCurrency(timeZone: string | null | undefined, languageCountry: string | null | undefined): string {
  return currencyOfTimeZone(timeZone) ?? currencyOfCountry(languageCountry) ?? "USD";
}
