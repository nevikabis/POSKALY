import { locales } from "@/config/i18n.config";
import { FEEDBACK_AUDIENCES, type FeedbackAudience } from "@/lib/marketing/marketing-values";
import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, readInteger, requireBoolean, requireInteger, type SectionProblems } from "./shared";

/**
 * Settings → Marketing (docs/CRM_PLAN.md §4.9): the limits every offer obeys
 * and how long a customer's message history is kept. The page is W2-A's; the
 * engine, the automations and the housekeeping read this shape.
 *
 * - `quietHours` (P16a): no offer goes out from `start` to `end`, in the
 *   business's time zone; a campaign scheduled inside starts at `end`. The
 *   same time twice means no quiet hours.
 * - `frequencyCap` (P16b): at most `count` offers to one customer in `days`
 *   days; one more is skipped as "frequency". A count of 0: no cap.
 * - `dailySmsCap` (P16c): at most this many offer texts a day, across the
 *   business; reaching it pauses a campaign until the next day. 0: no cap.
 * - `smsOptOutLine` (P18): the line added under an offer text, by locale; a
 *   locale left empty uses the translation of "Reply STOP to opt out".
 * - `historyMonths` (P19): how long `customer_messages` rows are kept.
 * - `returnWindowDays` (P23): the days after a message in which a sale
 *   counts as "came back" on the results page (the page may change it).
 * - `couponsEnabled` (D4, P1): coupons at all; off hides Marketing → Coupons
 *   and the server refuses every coupon (lib/marketing/coupon-switch.ts). A
 *   new business starts with it off.
 * - `promotionsEnabled` (CRM 2 P42): automatic offers at all, as coupons; off
 *   hides Marketing → Promotions and no sale, quote or till cart gets an offer
 *   (lib/marketing/promotion-switch.ts). Off for a new business.
 * - `feedbackEnabled`, `feedbackAudience` (CRM 2 P46): asking customers how
 *   it was the day after a sale (lib/marketing/feedback-switch.ts), off for a
 *   new business; asked of those who agreed to offers on the channel
 *   (`subscribed`), or of `everyone`.
 *
 * Client-safe: the settings page and the server read the same shape; every
 * reader falls back to the default on a bad value.
 */

export interface MarketingSettings {
  quietHours: { start: string; end: string };
  frequencyCap: { count: number; days: number };
  dailySmsCap: number;
  /** By locale code; "" or missing: the locale's translation of the default line. */
  smsOptOutLine: Record<string, string>;
  historyMonths: number;
  returnWindowDays: number;
  couponsEnabled: boolean;
  promotionsEnabled: boolean;
  feedbackEnabled: boolean;
  feedbackAudience: FeedbackAudience;
}

export const MARKETING_BOUNDS = {
  frequencyCount: { min: 0, max: 50 },
  frequencyDays: { min: 1, max: 90 },
  dailySmsCap: { min: 0, max: 1_000_000 },
  historyMonths: { min: 1, max: 120 },
  returnWindowDays: { min: 1, max: 90 },
  optOutLine: 60,
} as const;

export const DEFAULT_MARKETING_SETTINGS: MarketingSettings = {
  quietHours: { start: "21:00", end: "09:00" },
  frequencyCap: { count: 2, days: 7 },
  dailySmsCap: 1000,
  smsOptOutLine: {},
  historyMonths: 24,
  returnWindowDays: 7,
  couponsEnabled: false,
  promotionsEnabled: false,
  feedbackEnabled: false,
  feedbackAudience: "subscribed",
};

/** The locales an opt-out line may be written for: the app's own. */
export const MARKETING_OPT_OUT_LOCALES: readonly string[] = locales;

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

function isTime(value: unknown): value is string {
  return typeof value === "string" && TIME_PATTERN.test(value);
}

function isFeedbackAudience(value: unknown): value is FeedbackAudience {
  return typeof value === "string" && (FEEDBACK_AUDIENCES as readonly string[]).includes(value);
}

function readOptOutLines(raw: unknown): Record<string, string> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string> = {};
  for (const locale of MARKETING_OPT_OUT_LOCALES) {
    const value = raw[locale];
    if (typeof value !== "string") continue;
    const line = value.trim().slice(0, MARKETING_BOUNDS.optOutLine);
    if (line) out[locale] = line;
  }
  return out;
}

export function normalizeMarketingSettings(raw: unknown): MarketingSettings {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_MARKETING_SETTINGS;
  const quiet = isRecord(stored.quietHours) ? stored.quietHours : {};
  const cap = isRecord(stored.frequencyCap) ? stored.frequencyCap : {};
  return {
    quietHours: {
      start: isTime(quiet.start) ? quiet.start : d.quietHours.start,
      end: isTime(quiet.end) ? quiet.end : d.quietHours.end,
    },
    frequencyCap: {
      count: readInteger(cap.count, { ...MARKETING_BOUNDS.frequencyCount, default: d.frequencyCap.count }),
      days: readInteger(cap.days, { ...MARKETING_BOUNDS.frequencyDays, default: d.frequencyCap.days }),
    },
    dailySmsCap: readInteger(stored.dailySmsCap, { ...MARKETING_BOUNDS.dailySmsCap, default: d.dailySmsCap }),
    smsOptOutLine: readOptOutLines(stored.smsOptOutLine),
    historyMonths: readInteger(stored.historyMonths, { ...MARKETING_BOUNDS.historyMonths, default: d.historyMonths }),
    returnWindowDays: readInteger(stored.returnWindowDays, { ...MARKETING_BOUNDS.returnWindowDays, default: d.returnWindowDays }),
    couponsEnabled: readBoolean(stored.couponsEnabled, d.couponsEnabled),
    promotionsEnabled: readBoolean(stored.promotionsEnabled, d.promotionsEnabled),
    feedbackEnabled: readBoolean(stored.feedbackEnabled, d.feedbackEnabled),
    feedbackAudience: isFeedbackAudience(stored.feedbackAudience) ? stored.feedbackAudience : d.feedbackAudience,
  };
}

/** Whether coupons are switched on at all (Settings → Marketing → Coupons). */
export function couponsSwitchedOnIn(marketing: unknown): boolean {
  return normalizeMarketingSettings(marketing).couponsEnabled;
}

/** CRM 2 P42: whether automatic offers are switched on at all (Settings → Marketing → Promotions). */
export function promotionsSwitchedOnIn(marketing: unknown): boolean {
  return normalizeMarketingSettings(marketing).promotionsEnabled;
}

/** CRM 2 P46: whether customers are asked for their feedback after a sale (Settings → Marketing → Feedback). */
export function feedbackSwitchedOnIn(marketing: unknown): boolean {
  return normalizeMarketingSettings(marketing).feedbackEnabled;
}

/** Validates a Settings → Marketing save in place (times kept, lines trimmed). */
export function marketingProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  requireBoolean(data, "couponsEnabled", problems, "marketing.couponsEnabled");
  requireBoolean(data, "promotionsEnabled", problems, "marketing.promotionsEnabled");
  requireBoolean(data, "feedbackEnabled", problems, "marketing.feedbackEnabled");
  if (has(data, "feedbackAudience") && !isFeedbackAudience(data.feedbackAudience)) {
    addProblem(problems, "marketing.feedbackAudience", "Ask those who agreed to offers (subscribed) or everyone");
  }
  requireInteger(data, "dailySmsCap", MARKETING_BOUNDS.dailySmsCap, problems, "marketing.dailySmsCap");
  requireInteger(data, "historyMonths", MARKETING_BOUNDS.historyMonths, problems, "marketing.historyMonths");
  requireInteger(data, "returnWindowDays", MARKETING_BOUNDS.returnWindowDays, problems, "marketing.returnWindowDays");
  if (has(data, "quietHours")) {
    const quiet = data.quietHours;
    if (!isRecord(quiet) || !isTime(quiet.start) || !isTime(quiet.end)) {
      addProblem(problems, "marketing.quietHours", "Quiet hours are a start and an end time, HH:MM");
    } else {
      data.quietHours = { start: quiet.start, end: quiet.end };
    }
  }
  if (has(data, "frequencyCap")) {
    const cap = data.frequencyCap;
    if (!isRecord(cap)) {
      addProblem(problems, "marketing.frequencyCap", "Unknown frequency limit");
    } else {
      requireInteger(cap, "count", MARKETING_BOUNDS.frequencyCount, problems, "marketing.frequencyCap.count");
      requireInteger(cap, "days", MARKETING_BOUNDS.frequencyDays, problems, "marketing.frequencyCap.days");
      if (!problems["marketing.frequencyCap.count"] && !problems["marketing.frequencyCap.days"]) {
        data.frequencyCap = { count: cap.count, days: cap.days };
      }
    }
  }
  if (has(data, "smsOptOutLine")) {
    const lines = data.smsOptOutLine;
    if (!isRecord(lines)) {
      addProblem(problems, "marketing.smsOptOutLine", "Unknown opt-out lines");
    } else {
      for (const [locale, value] of Object.entries(lines)) {
        if (!MARKETING_OPT_OUT_LOCALES.includes(locale)) {
          addProblem(problems, "marketing.smsOptOutLine", `Unknown language: ${locale}`);
        } else if (value !== null && value !== undefined && typeof value !== "string") {
          addProblem(problems, `marketing.smsOptOutLine.${locale}`, "The opt-out line must be text");
        } else if (typeof value === "string" && value.trim().length > MARKETING_BOUNDS.optOutLine) {
          addProblem(problems, `marketing.smsOptOutLine.${locale}`, `The opt-out line cannot be longer than ${MARKETING_BOUNDS.optOutLine} characters`);
        }
      }
      if (!problems["marketing.smsOptOutLine"]) data.smsOptOutLine = readOptOutLines(lines);
    }
  }
  return problems;
}
