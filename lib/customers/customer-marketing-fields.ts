import * as z from "zod";
import type { ConsentChannel, ConsentSource, ConsentState } from "@/lib/marketing/marketing-values";

/**
 * A customer's marketing fields as the form, the till, the import and the
 * profile's Marketing card send and read them (docs/CRM_PLAN.md §4.2, P2–P5):
 * the two consent channels, the birthday and the language. Client-safe.
 *
 * Consent itself is written only by `setMarketingConsent`
 * (lib/customers/marketing-consent.ts); these are the shapes around it.
 */

/**
 * What staff may set a channel to. `not_asked` comes back on its own with a
 * new number or address; `invalid` is posify's alone (a dead number, a bounce).
 */
export const STAFF_CONSENT_STATES = ["subscribed", "unsubscribed"] as const;
export type StaffConsentState = (typeof STAFF_CONSENT_STATES)[number];

/** How many of a customer's consent changes the Marketing card lists. */
export const CONSENT_HISTORY_SHOWN = 10;

export interface CustomerBirthday {
  /** 1–12. */
  month: number;
  /** 1–31, as the month allows (29 February is a birthday). */
  day: number;
  /** Optional: many would rather not say how old they are (P5). */
  year?: number | null;
}

const MONTH_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** The first and the last birth year a form takes; the schema's CHECK allows 1900–2100. */
export const BIRTH_YEAR_MIN = 1900;
export function birthYearMax(now: Date = new Date()): number {
  return now.getFullYear();
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

/** Why a birthday is not one, or null when it is. */
export function birthdayProblem(birthday: CustomerBirthday, now: Date = new Date()): string | null {
  const { month, day, year } = birthday;
  if (!Number.isInteger(month) || month < 1 || month > 12) return "Choose a month";
  if (!Number.isInteger(day) || day < 1 || day > MONTH_DAYS[month - 1]!) return "That month has no such day";
  if (year !== undefined && year !== null) {
    if (!Number.isInteger(year) || year < BIRTH_YEAR_MIN || year > birthYearMax(now)) return "Enter the year they were born, or leave it empty";
    if (month === 2 && day === 29 && !isLeapYear(year)) return "That year had no 29 February";
  }
  return null;
}

/**
 * The day a birthday falls on in `year` (P5): 29 February is the 28th in a
 * year that has none. Month is 1–12, as stored.
 */
export function birthdayIn(year: number, birthday: Pick<CustomerBirthday, "month" | "day">): { month: number; day: number } {
  if (birthday.month === 2 && birthday.day === 29 && !isLeapYear(year)) return { month: 2, day: 28 };
  return { month: birthday.month, day: birthday.day };
}

/** The birthday in a request body: month and day, the year optional; null clears it. */
export const BirthdayBodySchema = z
  .object({
    month: z.number().int(),
    day: z.number().int(),
    year: z.number().int().nullable().optional(),
  })
  .superRefine((birthday, context) => {
    const problem = birthdayProblem(birthday);
    if (problem) context.addIssue({ code: "custom", message: problem, path: problem.includes("year") ? ["year"] : ["day"] });
  });

/** A locale code as a body sends it; the service checks it is one the business serves. */
export const LanguageBodySchema = z.string().trim().toLowerCase().max(10).regex(/^[a-z]{2,3}(-[a-z0-9]{2,8})?$/, "Choose a language");

/**
 * A birthday as a file writes it: `YYYY-MM-DD`, or `MM-DD` / `--MM-DD` with
 * no year. Null for a blank cell, "invalid" for anything else.
 */
export function readBirthdayText(value: string | undefined): CustomerBirthday | null | "invalid" {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const full = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(text);
  const short = /^(?:--)?(\d{1,2})-(\d{1,2})$/.exec(text);
  const birthday: CustomerBirthday | null = full
    ? { year: Number(full[1]), month: Number(full[2]), day: Number(full[3]) }
    : short
      ? { month: Number(short[1]), day: Number(short[2]) }
      : null;
  if (!birthday || birthdayProblem(birthday)) return "invalid";
  return birthday;
}

/** A birthday as the export and the import write it (see `readBirthdayText`). */
export function birthdayText(birthday: CustomerBirthday | null | undefined): string {
  if (!birthday) return "";
  const pad = (value: number) => String(value).padStart(2, "0");
  const monthDay = `${pad(birthday.month)}-${pad(birthday.day)}`;
  return birthday.year ? `${birthday.year}-${monthDay}` : `--${monthDay}`;
}

export interface ConsentChannelView {
  state: ConsentState;
  /** When it last changed (ISO); null: never. */
  at: string | null;
}

export interface ConsentEventView {
  id: string;
  channel: ConsentChannel;
  from: ConsentState;
  to: ConsentState;
  source: ConsentSource;
  note: string | null;
  /** Who made it; null: posify itself (a bounce, a STOP, an unsubscribe link). */
  byName: string | null;
  at: string;
}

/** `GET /api/customers/:id/marketing`: what the profile's Marketing card shows. */
export interface CustomerMarketingView {
  sms: ConsentChannelView;
  email: ConsentChannelView;
  /** Whether there is a phone number / an email address to agree on. */
  hasPhone: boolean;
  hasEmail: boolean;
  birthday: CustomerBirthday | null;
  /** The locale their messages go out in; null: the business's default. */
  language: string | null;
  /** The newest changes first, `CONSENT_HISTORY_SHOWN` at most. */
  events: ConsentEventView[];
  /** The languages the business serves, its default first. */
  languages: string[];
  defaultLanguage: string;
}
