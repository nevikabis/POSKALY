import { DEFAULT_PRIMARY_COLOR } from "@/config/branding.config";
import { escapeHtml } from "@/lib/email/escape-html";

/**
 * How the password came to change, which decides the wording:
 * - `reset`: from an emailed reset link;
 * - `changed`: by the holder, signed in, with their current password;
 * - `set`: a first password added by the holder, signed in, to an account
 *   that had none;
 * - `admin`: by an administrator, who is not named.
 */
export type PasswordChangeKind = "reset" | "changed" | "set" | "admin";

/** "20 Oct 2026, 14:05" in `timeZone`. */
function formatInstant(at: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(at);
}

/** UTC always; the store's own clock beside it when it keeps another zone. */
export function describeChangeTime(at: Date, storeTimeZone?: string): string {
  const utc = `${formatInstant(at, "UTC")} UTC`;
  if (!storeTimeZone || storeTimeZone === "UTC") return utc;
  try {
    return `${utc} (${formatInstant(at, storeTimeZone)} ${storeTimeZone})`;
  } catch {
    return utc;
  }
}

/**
 * The email an account holder gets once their password has been reset or
 * changed: the alarm for a change they did not make. It holds no link that
 * signs anyone in, only the way to the forgot-password page.
 *
 * The name and the business name are typed by people, and the device line is
 * read off a request, so everything printed here is escaped. English, like
 * the other emails.
 */
export function passwordChangedEmail(params: {
  kind: PasswordChangeKind;
  name: string;
  storeName: string;
  changedAt: Date;
  /** The business's timezone, shown beside UTC. */
  timeZone?: string;
  /** "Chrome on Windows": approximate, never the full user agent. */
  device?: string;
  ip?: string;
  /** The forgot-password page, in the account's language. */
  forgotPasswordUrl: string;
}): { subject: string; html: string } {
  const name = escapeHtml(params.name || "there");
  const storeName = escapeHtml(params.storeName);
  const url = escapeHtml(params.forgotPasswordUrl);
  const admin = params.kind === "admin";

  const heading =
    params.kind === "set"
      ? "A password was added to your account"
      : params.kind === "reset"
        ? "Your password was reset"
        : "Your password was changed";
  const lead = {
    reset: `The password for your <strong>${storeName}</strong> account was just reset with a link sent to this email address. You were signed out on every device.`,
    changed: `The password for your <strong>${storeName}</strong> account was just changed. Your other devices were signed out.`,
    set: `A password was just set on your <strong>${storeName}</strong> account. It can now be used to sign in.`,
    admin: `An administrator at <strong>${storeName}</strong> changed the password for your account.`,
  }[params.kind];
  const warning = admin
    ? `If you weren't expecting this, contact <strong>${storeName}</strong>. You can also reset your password yourself.`
    : "If this wasn't you, reset your password now.";

  const details: Array<[string, string]> = [
    ["When", describeChangeTime(params.changedAt, params.timeZone)],
    ...(params.device && !admin ? [["Device", params.device] as [string, string]] : []),
    ...(params.ip && !admin ? [["IP address", params.ip] as [string, string]] : []),
  ];
  const detailRows = details
    .map(
      ([label, value]) => `
        <tr>
          <td style="color: #71717a; font-size: 13px; padding: 4px 12px 4px 0; white-space: nowrap; vertical-align: top;">${label}</td>
          <td style="color: #18181b; font-size: 13px; padding: 4px 0;">${escapeHtml(value)}</td>
        </tr>`,
    )
    .join("");

  const html = `
<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
</head>
<body style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif; margin: 0; padding: 0; background-color: #f4f4f5;">
  <div style="max-width: 600px; margin: 0 auto; padding: 20px;">
    <div style="background: white; border-radius: 8px; padding: 32px; margin-bottom: 20px; box-shadow: 0 1px 3px rgba(0,0,0,0.1);">
      <div style="text-align: center; padding-bottom: 20px; border-bottom: 1px solid #e4e4e7; margin-bottom: 24px;">
        <h1 style="font-size: 24px; font-weight: bold; color: #18181b; margin: 0;">${storeName}</h1>
      </div>

      <h2 style="font-size: 20px; font-weight: 600; color: #18181b; margin: 0 0 8px 0;">${heading}</h2>
      <p style="color: #52525b; font-size: 15px; line-height: 1.6;">
        Hi ${name},
      </p>
      <p style="color: #52525b; font-size: 15px; line-height: 1.6;">
        ${lead}
      </p>

      <table style="border-collapse: collapse; margin: 16px 0;">${detailRows}
      </table>

      <p style="color: #52525b; font-size: 15px; line-height: 1.6; font-weight: 600;">
        ${warning}
      </p>

      <div style="text-align: center; margin: 32px 0;">
        <a href="${url}" style="display: inline-block; padding: 14px 32px; background-color: ${DEFAULT_PRIMARY_COLOR}; color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px;">
          Reset your password
        </a>
      </div>

      <p style="color: #71717a; font-size: 13px; line-height: 1.6;">
        Or copy and paste this link into your browser:
      </p>
      <p style="color: ${DEFAULT_PRIMARY_COLOR}; font-size: 13px; word-break: break-all;">
        ${url}
      </p>

      <div style="height: 1px; background: #e4e4e7; margin: 24px 0;"></div>

      <p style="color: #71717a; font-size: 13px; line-height: 1.6;">
        ${admin ? "This is a security notice sent to the account holder." : "If you made this change, you can ignore this email."}
      </p>
    </div>
    <div style="text-align: center; padding: 16px 0;">
      <p style="color: #a1a1aa; font-size: 12px; margin: 0;">
        &copy; ${new Date().getFullYear()} ${storeName}. All rights reserved.
      </p>
    </div>
  </div>
</body>
</html>`;

  return {
    subject:
      params.kind === "set"
        ? `A password was added to your account - ${params.storeName}`
        : `Your password was ${params.kind === "reset" ? "reset" : "changed"} - ${params.storeName}`,
    html,
  };
}
