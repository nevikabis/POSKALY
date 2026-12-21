import "server-only";

import { DEFAULT_STORE_NAME } from "@/config/branding.config";
import { afterResponse } from "@/lib/after-response";
import { appBaseUrl } from "@/lib/app-url";
import { CLIENT_IP_HEADER, resolveClientIp } from "@/lib/api/client-ip";
import { resolveTimeZone } from "@/lib/dates/business-time";
import {
  passwordChangedEmail,
  type PasswordChangeKind,
} from "@/lib/email/password-changed-email";

/**
 * "Your password was changed", to the account's own address, after every
 * path that sets a password: a reset link, the holder's own change (account
 * page, shopper app, Better Auth's `/change-password`) and an administrator.
 *
 * Not after a first password chosen from an invitation link: the holder chose
 * it a moment ago from their own inbox, and an alarm about it would only
 * teach them to ignore the real one.
 *
 * Best effort, after the response: a mail server that is down, or email never
 * set up, neither fails nor slows the change. Nothing secret goes in — no
 * token, no password — and nothing secret is at hand to be logged.
 */

export const PASSWORD_CHANGED_EMAIL_CATEGORY = "password-changed";

/** Where the change came from: a request, or the facts a hook was handed. */
export interface PasswordChangeSource {
  request?: { headers: Headers } | null;
  origin?: { ip?: string | null; userAgent?: string | null } | null;
}

export interface PasswordChangedNotice {
  userId: string;
  kind: PasswordChangeKind;
  /** Read for an approximate device and the IP; an administrator's are not shown. */
  source?: PasswordChangeSource | null;
}

/**
 * "Chrome on Windows", "Safari on iOS": enough for the holder to recognise
 * their own device, never the whole user agent. An app's own agent string
 * reads as neither, and the line is left out.
 */
export function describeDevice(userAgent?: string | null): string | undefined {
  const ua = userAgent ?? "";
  if (!ua || ua === "unknown") return undefined;
  const browser = /Edg(?:e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : undefined;
  const os = /Windows/.test(ua)
    ? "Windows"
    : /iPhone|iPad|iPod/.test(ua)
      ? "iOS"
      : /Android/.test(ua)
        ? "Android"
        : /CrOS/.test(ua)
          ? "ChromeOS"
          : /Macintosh|Mac OS X/.test(ua)
            ? "macOS"
            : /Linux/.test(ua)
              ? "Linux"
              : undefined;
  if (browser && os) return `${browser} on ${os}`;
  return browser ?? os;
}

function readSource(source?: PasswordChangeSource | null): { device?: string; ip?: string } {
  const headers = source?.request?.headers;
  const ip =
    source?.origin?.ip ||
    headers?.get(CLIENT_IP_HEADER) ||
    (headers ? resolveClientIp(headers) : null);
  const userAgent = source?.origin?.userAgent || headers?.get("user-agent");
  return {
    ...(ip && ip !== "unknown" ? { ip } : {}),
    ...(describeDevice(userAgent) ? { device: describeDevice(userAgent) } : {}),
  };
}

export type PasswordChangedOutcome = "sent" | "failed" | "unconfigured" | "no_recipient";

/** The send itself. `notifyPasswordChanged` is the one the paths call. */
export async function sendPasswordChangedEmail(
  notice: PasswordChangedNotice & { changedAt: Date; device?: string; ip?: string },
): Promise<PasswordChangedOutcome> {
  // Loaded here, after the response: the password paths (and Better Auth's
  // hook module, which lib/auth/auth.ts itself imports) stay free of the
  // database and the outbox until a notice is actually sent.
  const [{ eq }, { getDb }, { users }, { getSettingsLean }, outbox, { resolveAccountAccessLocale }, { localeHref }] =
    await Promise.all([
      import("drizzle-orm"),
      import("@/lib/pg/client"),
      import("@/lib/pg/schema"),
      import("@/lib/settings/settings-store"),
      import("@/lib/email/email"),
      import("@/lib/auth/account-access"),
      import("@/lib/i18n/locale-routing"),
    ]);
  const { isEmailDeliveryConfigured, sendEmail } = outbox;
  const [user] = await getDb()
    .select({ name: users.name, email: users.email, preferences: users.preferences })
    .from(users)
    .where(eq(users.id, notice.userId))
    .limit(1);
  const email = user?.email?.trim().toLowerCase();
  if (!email) return "no_recipient";

  const settings = await getSettingsLean();
  if (!isEmailDeliveryConfigured(settings)) return "unconfigured";

  const locale = await resolveAccountAccessLocale(user?.preferences?.language);
  const admin = notice.kind === "admin";
  const { subject, html } = passwordChangedEmail({
    kind: notice.kind,
    name: user?.name || "there",
    storeName: settings.general?.storeName || DEFAULT_STORE_NAME,
    changedAt: notice.changedAt,
    timeZone: resolveTimeZone(settings.general?.timezone),
    ...(admin ? {} : { device: notice.device, ip: notice.ip }),
    forgotPasswordUrl: `${appBaseUrl()}${await localeHref(locale, "/forgot-password")}`,
  });
  const sent = await sendEmail({
    to: email,
    subject,
    html,
    settings: settings,
    category: PASSWORD_CHANGED_EMAIL_CATEGORY,
  });
  return sent ? "sent" : "failed";
}

/**
 * Queues the notice once the response has gone. Never throws, never waits.
 * The time and the device are read now, while the request is still at hand.
 */
export function notifyPasswordChanged(notice: PasswordChangedNotice): void {
  try {
    const changedAt = new Date();
    const { device, ip } = readSource(notice.source);
    afterResponse(async () => {
      try {
        await sendPasswordChangedEmail({ ...notice, changedAt, device, ip });
      } catch (error) {
        console.error(
          "Could not send the password-changed notice:",
          error instanceof Error ? error.message : "unknown error",
        );
      }
    });
  } catch {
    // A notice must never be the reason a password change fails.
  }
}
