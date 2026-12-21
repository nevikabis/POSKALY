import { defaultLocale, isValidLocale } from "@/config/i18n.config";
import { normalizeCurrencyCode } from "@/lib/intl/currency-codes";
import { isIsoCurrencyCode } from "@/lib/intl/iso-currencies";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { isPlainObject } from "@/lib/utils";
import { addProblem, has, type SectionProblems } from "./shared";
import { LOGIN_SLIDE_SECONDS, LOGIN_SLIDE_TRANSITIONS, MAX_LOGIN_SLIDES } from "@/lib/settings/login-slides";

export { MAX_LOGIN_SLIDES } from "@/lib/settings/login-slides";

/**
 * Settings → General: the business's name and contact details, its one
 * currency and time zone, the financial year, whether catalogue prices
 * include tax, and the languages it is served in. Validates the allow-listed
 * payload and normalises it in place, like the other section modules.
 *
 * Only the values are checked here. Whether the books still let the currency
 * and the time zone move is `assertBooksSettingsChange`'s question
 * (lib/accounting/accounting-settings.ts), asked after this passes.
 */

export const MAX_STORE_NAME_LENGTH = 120;
export const MAX_STORE_EMAIL_LENGTH = 320;
export const MAX_STORE_PHONE_LENGTH = 40;
/** Printed under the name on receipts and in every email's footer. */
export const MAX_STORE_ADDRESS_LENGTH = 500;
export const MAX_STORE_DESCRIPTION_LENGTH = 1000;
const MAX_SLIDE_URL_LENGTH = 2048;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * What the books have fixed, for the form to show before a save is tried
 * (`_meta.booksLocks`, from `booksSettingsLocks`). A key is absent while its
 * setting may still move.
 */
export interface BooksSettingsLocks {
  /** Journals exist, all kept in this currency. */
  currency?: { currency: string };
  /** The last closed month ("2026-09"), closed in this zone. */
  timezone?: { closedThrough: string; timezone: string };
}

export interface GeneralValidationContext {
  /**
   * The currency stored now. It may be saved again even when it is no longer
   * a current ISO 4217 code: a business set up on one keeps it.
   */
  currentCurrency?: string;
  /**
   * The time zone stored now, kept exactly as stored when sent back: the
   * books guard compares the two spellings, and respelling an old
   * "asia/dhaka" would read as a move once a month is closed.
   */
  currentTimezone?: string;
  /**
   * The brand colour stored now (`appearance.primaryColor`). A 1.0 business may hold one white words do not read on: sent back
   * as it is, it saves; a changed one must pass the brand rule (lib/branding/look-contrast.ts).
   */
  currentPrimaryColor?: string;
  /**
   * The phone stored now. One saved before phones were kept in E.164
   * ("01711-223344") may be sent back as it is; a changed one may not.
   */
  currentPhone?: string;
  /**
   * The country a phone typed without its code is read for: Settings → SMS's
   * default country, as for customers' and suppliers' numbers.
   */
  phoneCountry?: string;
}

function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/**
 * The zone as the runtime spells it ("asia/dhaka" → "Asia/Dhaka"). Spelling
 * only: an alias stays the alias, because the books compare the stored zone
 * with the saved one and a renamed alias would read as a change.
 */
function canonicalZoneSpelling(zone: string): string {
  if (typeof Intl.supportedValuesOf !== "function") return zone;
  const lower = zone.toLowerCase();
  return Intl.supportedValuesOf("timeZone").find((known) => known.toLowerCase() === lower) ?? zone;
}

function checkText(
  data: Record<string, unknown>,
  key: string,
  maxLength: number,
  tooLong: string,
  problems: SectionProblems,
): void {
  if (!has(data, key)) return;
  const value = data[key];
  if (value === null || value === undefined) {
    data[key] = "";
    return;
  }
  if (typeof value !== "string") {
    addProblem(problems, key, `${key} must be text`);
    return;
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) addProblem(problems, key, tooLong);
  else data[key] = trimmed;
}

/** Every problem with a General save, by field; normalises the payload in place. */
export function generalProblems(
  data: Record<string, unknown>,
  context: GeneralValidationContext = {},
): SectionProblems {
  const problems: SectionProblems = {};

  if (has(data, "defaultCurrency")) {
    const code = normalizeCurrencyCode(data.defaultCurrency);
    if (isIsoCurrencyCode(code) || (code && code === normalizeCurrencyCode(context.currentCurrency))) {
      data.defaultCurrency = code;
    } else {
      addProblem(problems, "defaultCurrency", `Unsupported currency: ${String(data.defaultCurrency)}`);
    }
  }

  if (has(data, "storeName")) {
    const name = typeof data.storeName === "string" ? data.storeName.trim() : "";
    if (!name) addProblem(problems, "storeName", "Business name is required");
    else if (name.length > MAX_STORE_NAME_LENGTH) addProblem(problems, "storeName", "Business name is too long");
    else data.storeName = name;
  }
  if (has(data, "storeEmail")) {
    const email = typeof data.storeEmail === "string" ? data.storeEmail.trim() : "";
    if (!EMAIL_PATTERN.test(email) || email.length > MAX_STORE_EMAIL_LENGTH) {
      addProblem(problems, "storeEmail", "Enter a valid email address");
    } else {
      data.storeEmail = email;
    }
  }
  // Kept in E.164 ("+8801711223344"), like every other phone in the app: the
  // country it carries reads customers' numbers typed the national way
  // (lib/parties/party-settings.ts), and receipts print it internationally.
  if (has(data, "storePhone")) {
    const raw = data.storePhone;
    const phone = typeof raw === "string" ? raw.trim() : raw === null || raw === undefined ? "" : null;
    if (phone === null) {
      addProblem(problems, "storePhone", "storePhone must be text");
    } else if (phone.length > MAX_STORE_PHONE_LENGTH) {
      addProblem(problems, "storePhone", "Phone number is too long");
    } else if (!phone || phone === context.currentPhone?.trim()) {
      data.storePhone = phone;
    } else {
      const e164 = normalizePhoneNumber(phone, { defaultCountry: context.phoneCountry });
      if (e164) data.storePhone = e164;
      else addProblem(problems, "storePhone", "Enter a valid phone number with its country code, e.g. +880 1711-223344");
    }
  }
  checkText(
    data,
    "storeAddress",
    MAX_STORE_ADDRESS_LENGTH,
    `Address cannot be longer than ${MAX_STORE_ADDRESS_LENGTH} characters`,
    problems,
  );
  checkText(
    data,
    "storeDescription",
    MAX_STORE_DESCRIPTION_LENGTH,
    `Description cannot be longer than ${MAX_STORE_DESCRIPTION_LENGTH} characters`,
    problems,
  );

  if (has(data, "timezone")) {
    const zone = typeof data.timezone === "string" ? data.timezone.trim() : "";
    if (!zone || !isKnownTimeZone(zone)) addProblem(problems, "timezone", "Choose a known time zone");
    else data.timezone = zone === context.currentTimezone ? zone : canonicalZoneSpelling(zone);
  }

  if (has(data, "fiscalYearStart")) {
    const start = data.fiscalYearStart;
    const month = isPlainObject(start) ? Number(start.month) : Number.NaN;
    const day = isPlainObject(start) ? Number(start.day ?? 1) : Number.NaN;
    // 31 in a shorter month is that month's last day (lib/accounting/statements/statement-period.ts).
    if (!Number.isInteger(month) || month < 1 || month > 12 || !Number.isInteger(day) || day < 1 || day > 31) {
      addProblem(problems, "fiscalYearStart", "The financial year must start on a day of a month");
    } else {
      data.fiscalYearStart = { month, day };
    }
  }

  // An empty slot is dropped; a picture is an uploaded file's address (http(s) or a path on this app), never a script URL.
  if (has(data, "loginSlides")) {
    const raw = data.loginSlides ?? [];
    if (!Array.isArray(raw)) {
      addProblem(problems, "loginSlides", "Sign-in slides must be a list");
    } else {
      const slides = raw.map((url) => (typeof url === "string" ? url.trim() : "")).filter(Boolean);
      if (slides.length > MAX_LOGIN_SLIDES) {
        addProblem(problems, "loginSlides", `At most ${MAX_LOGIN_SLIDES} sign-in slides`);
      } else if (slides.some((url) => url.length > MAX_SLIDE_URL_LENGTH || !/^(https?:\/\/|\/(?!\/))/i.test(url))) {
        addProblem(problems, "loginSlides", "A sign-in slide must be an uploaded picture");
      } else {
        data.loginSlides = slides;
      }
    }
  }

  if (has(data, "loginSlideSeconds")) {
    const seconds = Number(data.loginSlideSeconds);
    if (!Number.isInteger(seconds) || seconds < LOGIN_SLIDE_SECONDS.min || seconds > LOGIN_SLIDE_SECONDS.max) {
      addProblem(problems, "loginSlideSeconds", `Each slide stays from ${LOGIN_SLIDE_SECONDS.min} to ${LOGIN_SLIDE_SECONDS.max} seconds`);
    } else {
      data.loginSlideSeconds = seconds;
    }
  }
  if (has(data, "loginSlideTransition") && !LOGIN_SLIDE_TRANSITIONS.includes(data.loginSlideTransition as never)) {
    addProblem(problems, "loginSlideTransition", "The transition is slide or fade");
  }

  if (has(data, "pricesIncludeTax") && typeof data.pricesIncludeTax !== "boolean") {
    addProblem(problems, "pricesIncludeTax", "Prices include tax must be true or false");
  }

  // Languages are the ones the app is translated into. A code without a
  // translation is dropped from the list rather than refused.
  let supportedLanguages: string[] | undefined;
  if (has(data, "supportedLanguages")) {
    if (!Array.isArray(data.supportedLanguages)) {
      addProblem(problems, "supportedLanguages", "Supported languages must be a list");
    } else {
      supportedLanguages = [
        ...new Set(
          data.supportedLanguages.map((code) => String(code).trim().toLowerCase()).filter(isValidLocale),
        ),
      ];
      if (supportedLanguages.length === 0) {
        addProblem(problems, "supportedLanguages", "Select at least one supported language");
      } else {
        data.supportedLanguages = supportedLanguages;
      }
    }
  }
  if (has(data, "defaultLanguage")) {
    // An untranslated default is replaced, not refused: routing already
    // serves the fallback in its place.
    const requested = String(data.defaultLanguage ?? "").trim().toLowerCase();
    const code = isValidLocale(requested) ? requested : (supportedLanguages?.[0] ?? defaultLocale);
    data.defaultLanguage = code;
    if (supportedLanguages && !supportedLanguages.includes(code)) {
      data.supportedLanguages = [...supportedLanguages, code];
    }
  }

  return problems;
}
