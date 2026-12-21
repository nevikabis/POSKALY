import "server-only";

import { and, eq, ne } from "drizzle-orm";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { appBaseUrl } from "@/lib/app-url";
import { audit } from "@/lib/audit";
import { isUniqueViolation } from "@/lib/access/pg-helpers";
import { createPasswordToken } from "@/lib/auth/password-tokens";
import { issuePhoneCode, PHONE_CODE_LIFETIME_MS, verifyPhoneCode, type PhoneOtpPurpose } from "@/lib/auth/phone-otp";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { normalizePhoneNumber, maskPhoneNumber } from "@/lib/sms/phone";
import { sendSms, SMS_AUTH_CODE_CATEGORY } from "@/lib/sms/sms";
import { smsDestinationProblem, takeAuthSmsAllowance, type DestinationProblem } from "@/lib/sms/sms-guard";
import { smsStoreName } from "@/lib/sms/sms-text";
import { isSmsReady } from "@/lib/sms/sms-verification";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * G8: a forgotten password back by a code texted to a number the account
 * holder proved beforehand. It hands over to the one reset there is — the
 * code buys a short-lived password token (lib/auth/password-tokens.ts), and the new password goes
 * through `/api/auth/reset-password` with every rule an emailed link has.
 *
 * Who can use it: an active account whose verified number is this one. The
 * Owner only with two-step verification on, so a stolen SIM alone never
 * opens the business. A suspended account gets nothing.
 */

/** How long the token a right code buys works: enough to type a new password. */
export const SMS_RESET_TOKEN_LIFETIME_MS = 10 * 60 * 1000;

type RecoverySettings = Pick<ISettingsData, "sms" | "security" | "general">;

/** Whether "Forgot password?" offers a code by text right now: switched on, SMS proved, and codes allowed. */
export function isSmsRecoveryAvailable(settings: RecoverySettings | null | undefined): boolean {
  if (!(settings?.security as { passwordResetBySms?: boolean } | undefined)?.passwordResetBySms) return false;
  if (!isSmsReady(settings as Parameters<typeof isSmsReady>[0])) return false;
  const cap = (settings?.sms as { authDailyCap?: number } | undefined)?.authDailyCap;
  return cap === undefined || cap > 0;
}

/** A number as typed on a form, in E.164: its own country code, else the one picked, else the business's. */
export function recoveryPhoneFrom(raw: unknown, country: unknown, settings: RecoverySettings | null | undefined): string | undefined {
  return normalizePhoneNumber(raw, {
    country,
    defaultCountry: partyDefaultsFrom(settings as Parameters<typeof partyDefaultsFrom>[0]).defaultCountry,
  });
}

/**
 * The text a code goes out in, in the person's language. Its last line is the
 * origin-bound form ("@shop.example #123456") browsers read to offer the code
 * on the right site only, and phones to fill it in.
 */
function codeText(params: { purpose: PhoneOtpPurpose; code: string; locale?: string | null; storeName: string }) {
  const t = notificationTranslator(params.locale);
  const minutes = Math.round(PHONE_CODE_LIFETIME_MS / 60000);
  const text =
    params.purpose === "recovery"
      ? t(
          "notifications.authCode.recovery",
          "{store}: {code} is your code to reset your password. It expires in {minutes} minutes. Never share it.",
          { store: params.storeName, code: params.code, minutes },
        )
      : t(
          "notifications.authCode.verify",
          "{store}: {code} is your code to confirm this number. It expires in {minutes} minutes.",
          { store: params.storeName, code: params.code, minutes },
        );
  const base = appBaseUrl();
  if (!base.startsWith("https://")) return text;
  return `${text}\n\n@${new URL(base).host} #${params.code}`;
}

async function textCode(params: {
  phone: string;
  purpose: PhoneOtpPurpose;
  code: string;
  locale?: string | null;
  settings: ISettingsData;
}) {
  const storeName = smsStoreName(params.settings.general?.storeName);
  return sendSms({
    to: params.phone,
    body: codeText({ ...params, storeName }),
    category: SMS_AUTH_CODE_CATEGORY,
    settings: params.settings,
    maxAttempts: 1,
    redactBodyAs: `${storeName}: ${params.purpose === "recovery" ? "password reset" : "number check"} code •••••• (removed after sending)`,
  });
}

/**
 * The recovery request, after the answer has gone (the route says the same
 * whether or not the number has an account). Sends nothing — and costs
 * nothing — for a number no account verified.
 */
export async function sendRecoveryCode(params: { phone: string; ip?: string | null; locale?: string | null }): Promise<void> {
  const settings = await getSettingsLean();
  if (!isSmsRecoveryAvailable(settings)) return;

  const [user] = await getDb()
    .select({
      _id: users.id,
      email: users.email,
      status: users.status,
      isOwner: users.isOwner,
      twoFactorEnabled: users.twoFactorEnabled,
      preferences: users.preferences,
    })
    .from(users)
    .where(and(eq(users.phoneVerified, params.phone), eq(users.phone, params.phone)))
    .limit(1);
  if (!user || (user.status && user.status !== USER_ACCOUNT_STATUS.ACTIVE)) return;
  // The Owner holds the whole business: a SIM swap alone must not be enough.
  if (user.isOwner && !user.twoFactorEnabled) return;
  if (smsDestinationProblem(params.phone, settings)) return;

  const issued = await issuePhoneCode({ phone: params.phone, purpose: "recovery", userId: String(user._id), ip: params.ip });
  if (issued.status !== "issued") return;
  if (!(await takeAuthSmsAllowance(settings))) return;

  const sent = await textCode({
    phone: params.phone,
    purpose: "recovery",
    code: issued.code,
    locale: params.locale ?? user.preferences?.language,
    settings,
  });
  await audit(
    { userId: String(user._id), userEmail: user.email, userRole: user.isOwner ? "owner" : undefined, origin: params.ip ? { ip: params.ip } : undefined },
    {
      action: "PASSWORD_RESET",
      resource: "user",
      resourceId: String(user._id),
      resourceName: user.email,
      changes: { summary: `A password reset code was texted to ${maskPhoneNumber(params.phone)}` },
      metadata: { channel: "sms", step: "code_sent", status: sent.status },
    },
  );
}

/**
 * A right code buys a reset token for the account the number belongs to —
 * if it still belongs to it, still verified, and the account is still
 * allowed in. Null for anything else, without saying what.
 */
export async function redeemRecoveryCode(params: { phone: string; code: string }): Promise<{ token: string } | null> {
  const result = await verifyPhoneCode({ phone: params.phone, purpose: "recovery", code: params.code });
  if (!result.ok || !result.userId) return null;
  const [user] = await getDb()
    .select({ _id: users.id, status: users.status, isOwner: users.isOwner, twoFactorEnabled: users.twoFactorEnabled })
    .from(users)
    .where(and(eq(users.id, result.userId), eq(users.phoneVerified, params.phone), eq(users.phone, params.phone)))
    .limit(1);
  if (!user || (user.status && user.status !== USER_ACCOUNT_STATUS.ACTIVE)) return null;
  if (user.isOwner && !user.twoFactorEnabled) return null;
  const { token } = await createPasswordToken(user._id, "reset", {
    lifetimeMs: SMS_RESET_TOKEN_LIFETIME_MS,
    channel: "sms",
  });
  return { token };
}

// ---------------------------------------------------------------------------
// Proving a number (the profile's "Verify for password recovery")
// ---------------------------------------------------------------------------

export type VerificationRefusal =
  | { reason: "unavailable" }
  | { reason: "no_phone" }
  | { reason: "destination"; problem: DestinationProblem }
  | { reason: "too_soon"; retryAfterMs: number }
  | { reason: "too_many" }
  | { reason: "daily_cap" }
  | { reason: "send_failed"; error?: string };

/** Texts a code to the person's own saved number. Only they can ask, from their own session. */
export async function sendVerificationCode(params: {
  userId: string;
  ip?: string | null;
}): Promise<{ ok: true; phone: string } | { ok: false; refusal: VerificationRefusal }> {
  const settings = await getSettingsLean();
  if (!isSmsRecoveryAvailable(settings)) return { ok: false, refusal: { reason: "unavailable" } };
  const [user] = await getDb()
    .select({ phone: users.phone, preferences: users.preferences })
    .from(users)
    .where(eq(users.id, params.userId))
    .limit(1);
  if (!user?.phone) return { ok: false, refusal: { reason: "no_phone" } };
  const problem = smsDestinationProblem(user.phone, settings);
  if (problem) return { ok: false, refusal: { reason: "destination", problem } };

  const issued = await issuePhoneCode({ phone: user.phone, purpose: "verify", userId: params.userId, ip: params.ip });
  if (issued.status === "too_soon") return { ok: false, refusal: { reason: "too_soon", retryAfterMs: issued.retryAfterMs } };
  if (issued.status === "too_many") return { ok: false, refusal: { reason: "too_many" } };
  if (!(await takeAuthSmsAllowance(settings))) return { ok: false, refusal: { reason: "daily_cap" } };

  const sent = await textCode({ phone: user.phone, purpose: "verify", code: issued.code, locale: user.preferences?.language, settings });
  if (sent.status === "failed") return { ok: false, refusal: { reason: "send_failed", error: sent.error } };
  return { ok: true, phone: user.phone };
}

/**
 * The code typed back: the saved number becomes the recovery number. One
 * account per number — another account's live claim refuses it; a stale
 * claim (that account's number has changed since) is released.
 */
export async function confirmVerificationCode(params: {
  userId: string;
  code: string;
}): Promise<{ ok: true; phone: string } | { ok: false; reason: "wrong_code" | "no_phone" | "taken" }> {
  const db = getDb();
  const [user] = await db.select({ phone: users.phone }).from(users).where(eq(users.id, params.userId)).limit(1);
  if (!user?.phone) return { ok: false, reason: "no_phone" };
  const phone = user.phone;
  const result = await verifyPhoneCode({ phone, purpose: "verify", code: params.code });
  if (!result.ok || result.userId !== params.userId) return { ok: false, reason: "wrong_code" };

  const [holder] = await db
    .select({ _id: users.id, phone: users.phone })
    .from(users)
    .where(and(eq(users.phoneVerified, phone), ne(users.id, params.userId)))
    .limit(1);
  if (holder) {
    if (holder.phone === phone) return { ok: false, reason: "taken" };
    await db
      .update(users)
      .set({ phoneVerified: null, phoneVerifiedAt: null })
      .where(and(eq(users.id, holder._id), eq(users.phoneVerified, phone)));
  }
  try {
    await db
      .update(users)
      .set({ phoneVerified: phone, phoneVerifiedAt: new Date() })
      .where(and(eq(users.id, params.userId), eq(users.phone, phone)));
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, reason: "taken" };
    throw error;
  }
  return { ok: true, phone };
}

/** Whether this account's saved number is its proved recovery number. */
export function isPhoneVerified(user: { phone?: string | null; phoneVerified?: string | null }): boolean {
  return Boolean(user.phone && user.phoneVerified && user.phone === user.phoneVerified);
}
