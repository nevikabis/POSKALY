import "server-only";

import parsePhoneNumber, { type PhoneNumber } from "libphonenumber-js/max";
import { checkRateLimit } from "@/lib/rate-limit";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { dispatchNotification, ownerRecipients } from "@/lib/notifications/dispatch";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * G8: what keeps sign-in and recovery codes by text from costing money they
 * should not. "SMS pumping" floods a form with premium-rate or far-away
 * numbers and takes a share of what the business pays; the defences:
 *
 * - only numbers in the countries the business allows (its own by default);
 * - only numbers that can be a phone: mobile, or a line that may be either —
 *   never premium-rate, shared-cost, toll-free or "universal access";
 * - at most `sms.authDailyCap` codes a day for the whole business, after which
 *   the Owners are told and codes by text pause until tomorrow (UTC).
 */

export const DEFAULT_AUTH_DAILY_CAP = 50;

type GuardSettings = Pick<ISettingsData, "sms" | "security" | "general">;

/** The countries a code may go to: the list in Settings → Security, else the business's own. */
export function allowedSmsCountries(settings: GuardSettings | null | undefined): string[] | null {
  const listed = (settings?.security as { smsRecoveryCountries?: string[] } | undefined)?.smsRecoveryCountries;
  if (Array.isArray(listed) && listed.length > 0) return listed;
  const own = partyDefaultsFrom(settings as Parameters<typeof partyDefaultsFrom>[0]).defaultCountry;
  // No country known at all (a business that never set one): nothing to narrow to.
  return own ? [own] : null;
}

const ALLOWED_TYPES = new Set(["MOBILE", "FIXED_LINE_OR_MOBILE"]);

export type DestinationProblem = "invalid" | "country" | "type";

/** Why a code may not be texted to this number, or null when it may. */
export function smsDestinationProblem(e164: string, settings: GuardSettings | null | undefined): DestinationProblem | null {
  let parsed: PhoneNumber | undefined;
  try {
    parsed = parsePhoneNumber(e164);
  } catch {
    parsed = undefined;
  }
  if (!parsed?.isValid()) return "invalid";
  const countries = allowedSmsCountries(settings);
  if (countries && (!parsed.country || !countries.includes(parsed.country))) return "country";
  const type = parsed.getType();
  // Unknown is let through: some countries' numbering plans do not say.
  if (type && !ALLOWED_TYPES.has(type)) return "type";
  return null;
}

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

/**
 * Takes one code from today's allowance. False when the day's codes are used
 * up (or the cap is 0, codes by text off); the first refusal of the day tells
 * the Owners, once.
 */
export async function takeAuthSmsAllowance(settings: GuardSettings | null | undefined, now = new Date()): Promise<boolean> {
  const cap = Number((settings?.sms as { authDailyCap?: number } | undefined)?.authDailyCap ?? DEFAULT_AUTH_DAILY_CAP);
  if (!Number.isFinite(cap) || cap <= 0) return false;
  const day = utcDay(now);
  const result = await checkRateLimit(`sms-auth-codes:${day}`, { windowMs: 24 * 60 * 60 * 1000, max: cap });
  if (result.allowed) return true;
  void tellOwnersCapReached(day, cap);
  return false;
}

async function tellOwnersCapReached(day: string, cap: number) {
  try {
    await dispatchNotification({
      type: "system",
      recipients: await ownerRecipients(),
      link: "/settings/sms",
      // Once a day: the dedupe key holds every later refusal back.
      dedupeKey: `sms-auth-cap:${day}`,
      data: { cap, day },
      render: (t) => ({
        title: t("notifications.system.smsCodeCap.title", "Codes by text paused for today"),
        message: t(
          "notifications.system.smsCodeCap.message",
          "Today's {cap} sign-in and recovery codes by text are used up, so no more go out until tomorrow. Many requests in one day can be someone running up your SMS bill; check the SMS log. You can raise the limit in Settings → SMS.",
          { cap },
        ),
      }),
    });
  } catch (error) {
    console.error("Could not tell the owners the daily SMS code limit was reached:", error);
  }
}
