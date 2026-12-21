import "server-only";
import { isValidId } from "@/lib/ids";

import { eq } from "drizzle-orm";
import {
  createPasswordToken,
  markPasswordTokenUsed,
  PASSWORD_TOKEN_LIFETIME_MS,
  type PasswordTokenPurpose,
} from "@/lib/auth/password-tokens";
import { getDb } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { type ISettingsData } from "@/lib/settings/settings-types";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { DEFAULT_STORE_NAME } from "@/config/branding.config";
import { isValidLocale, type Locale } from "@/config/i18n.config";
import { getCredentialAccount } from "@/lib/auth/auth-credentials";
import {
  discardEmailContent,
  isEmailDeliveryConfigured,
  queueEmailWithEvidence,
  recentEmailRecipients,
  sendEmail,
} from "@/lib/email/email";
import { accountAccessEmail } from "@/lib/email/account-access-email";
import { appBaseUrl } from "@/lib/app-url";
import { getLocaleRouting, localeHref } from "@/lib/i18n/locale-routing";
import { audit, type AuditContext } from "@/lib/audit";

/**
 * The emailed "set a password" link, made and sent in one place.
 *
 * The account holder's own forgot-password request and the Team page's "Send
 * password reset" / "Send account invite" both come through here, so the
 * link, its lifetime, its wording and its language are decided once.
 *
 * The token itself never leaves this module except inside the email: it is
 * not logged, not audited and not returned.
 */

export type AccountAccessPurpose = PasswordTokenPurpose;

/** The outbox category of each kind of email — what the 15-minute rule reads. */
export const ACCOUNT_ACCESS_EMAIL_CATEGORY: Record<AccountAccessPurpose, string> = {
  reset: "password-reset",
  invite: "account-invite",
};

/** No second account email to one address within this long. */
export const ACCOUNT_ACCESS_RESEND_AFTER_MS = 15 * 60 * 1000;

/**
 * Reset when the account has a password to reset, invite when it has none —
 * an account the Team page made and never gave one. The email and the page
 * then say "set" rather than "reset".
 */
export async function resolveAccountAccessPurpose(
  userId: string,
): Promise<AccountAccessPurpose> {
  const credential = await getCredentialAccount(userId);
  return credential?.password ? "reset" : "invite";
}

/**
 * The language a link opens in: the one asked for when the business serves
 * it, else the default. A language that has been switched off would open the
 * English page under a foreign prefix.
 */
export async function resolveAccountAccessLocale(
  preferred?: string | null,
): Promise<Locale> {
  const routing = await getLocaleRouting();
  const wanted = String(preferred ?? "").toLowerCase();
  if (isValidLocale(wanted) && routing.enabled.includes(wanted)) return wanted;
  return routing.storeDefault;
}

/** The link in the email, on the app's own address and in the recipient's language. */
export async function accountAccessUrl(token: string, locale: string): Promise<string> {
  const path = await localeHref(locale, "/reset-password");
  return `${appBaseUrl()}${path}?token=${encodeURIComponent(token)}`;
}

export type AccountAccessResult =
  | { status: "sent"; purpose: AccountAccessPurpose; email: string }
  | {
      status: "failed";
      purpose: AccountAccessPurpose;
      email: string;
      /** The mail server's answer, sanitized by the outbox. Never holds the link. */
      error?: string;
      /** The address itself was refused; trying again will not help. */
      hardBounce?: boolean;
    }
  | { status: "unconfigured" }
  | { status: "refused"; reason: "missing" | "suspended" | "no_email" };

interface SendAccountAccessEmailParams {
  userId: string;
  /** "auto" (the default) picks reset or invite from the account itself. */
  purpose?: AccountAccessPurpose | "auto";
  locale?: string | null;
  settings?: ISettingsData;
  /**
   * "outbox" leaves a failed send to the email retry job, with the link still
   * good — the person who asked for it is not watching for an answer.
   *
   * "once" tries one time and, when that fails, spends the link and takes it
   * out of the outbox row, so neither a retry from the email log nor a later
   * look at the row can use it. The caller retries with a fresh link: an
   * administrator who is shown the failure.
   */
  delivery?: "outbox" | "once";
  /** "once" only: the outbox key, so a repeated attempt is recognised. */
  dedupeKey?: string;
  /** Present when an administrator sent it: one row per account in the Activity Log. */
  auditContext?: AuditContext;
  /**
   * The account's owner asked for it themselves (forgot-password). The link
   * then works for an hour whatever it is for: they asked a moment ago and
   * are at their inbox, and a self-requested link left lying there for a
   * week is a key nobody is watching. An invitation the business sends keeps
   * its week.
   */
  selfService?: boolean;
}

export async function sendAccountAccessEmail(
  params: SendAccountAccessEmailParams,
): Promise<AccountAccessResult> {
  if (!isValidId(params.userId)) return { status: "refused", reason: "missing" };

  const [user] = await getDb()
    .select({ name: users.name, email: users.email, status: users.status })
    .from(users)
    .where(eq(users.id, params.userId))
    .limit(1);
  if (!user) return { status: "refused", reason: "missing" };
  // A suspended account gets no way back in by email, whoever asks.
  if (user.status === USER_ACCOUNT_STATUS.SUSPENDED) {
    return { status: "refused", reason: "suspended" };
  }
  const email = user.email?.trim().toLowerCase();
  if (!email) return { status: "refused", reason: "no_email" };

  const settings = params.settings ?? (await getSettingsLean());
  if (!isEmailDeliveryConfigured(settings)) return { status: "unconfigured" };

  const purpose =
    !params.purpose || params.purpose === "auto"
      ? await resolveAccountAccessPurpose(params.userId)
      : params.purpose;
  const locale = await resolveAccountAccessLocale(params.locale);

  const lifetimeMs = params.selfService
    ? PASSWORD_TOKEN_LIFETIME_MS.reset
    : PASSWORD_TOKEN_LIFETIME_MS[purpose];
  const { token, resetDoc } = await createPasswordToken(params.userId, purpose, {
    lifetimeMs,
  });
  const { subject, html } = accountAccessEmail({
    purpose,
    name: user.name || "there",
    storeName: settings.general?.storeName || DEFAULT_STORE_NAME,
    url: await accountAccessUrl(token, locale),
    lifetimeMs,
    selfService: params.selfService,
  });
  const category = ACCOUNT_ACCESS_EMAIL_CATEGORY[purpose];

  let result: AccountAccessResult;
  if (params.delivery === "once") {
    const outcome = await queueEmailWithEvidence({
      to: email,
      subject,
      html,
      settings: settings,
      category,
      maxAttempts: 1,
      dedupeKey: params.dedupeKey ?? `account-access:${String(resetDoc._id)}`,
    });
    if (outcome.status === "sent") {
      result = { status: "sent", purpose, email };
    } else {
      await markPasswordTokenUsed(resetDoc._id);
      if (outcome.jobId) await discardEmailContent(outcome.jobId);
      result =
        outcome.status === "unconfigured"
          ? { status: "unconfigured" }
          : {
              status: "failed",
              purpose,
              email,
              ...(outcome.error ? { error: outcome.error } : {}),
              ...(outcome.hardBounce ? { hardBounce: true } : {}),
            };
    }
  } else {
    const sent = await sendEmail({ to: email, subject, html, settings: settings, category });
    result = sent ? { status: "sent", purpose, email } : { status: "failed", purpose, email };
  }

  if (result.status === "sent" && params.auditContext) {
    await audit(params.auditContext, {
      action: purpose === "invite" ? "INVITE_SENT" : "PASSWORD_RESET",
      resource: "user",
      resourceId: params.userId,
      resourceName: email,
      changes: {
        summary:
          purpose === "invite"
            ? `Sent an account invitation to ${email} to set their password`
            : `Sent a password reset link to ${email}`,
      },
      metadata: { purpose },
    });
  }

  return result;
}

/**
 * Whether an account email already went to this address within the last 15
 * minutes, or is on its way: either kind counts, since the purpose is chosen
 * from the account and a second email would only replace the first link.
 */
export async function recentAccountAccessEmails(
  emails: string[],
  now: number = Date.now(),
): Promise<Set<string>> {
  return recentEmailRecipients({
    to: emails,
    categories: Object.values(ACCOUNT_ACCESS_EMAIL_CATEGORY),
    since: new Date(now - ACCOUNT_ACCESS_RESEND_AFTER_MS),
  });
}
