import { DEFAULT_PRIMARY_COLOR } from "@/config/branding.config";
import { escapeHtml } from "@/lib/email/escape-html";
import type { PasswordTokenPurpose } from "@/lib/auth/password-tokens";

/** "1 hour", "7 days": how long a link works, as the email words it. */
function describeLifetime(ms: number): string {
  const hours = Math.max(1, Math.round(ms / 3_600_000));
  if (hours < 48) return `${hours} hour${hours === 1 ? "" : "s"}`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/**
 * The email behind every "set a password" link an account gets: a reset of a
 * password they forgot, or an invitation to set the first one on an account
 * the business made for them (the Team page's "Send account invite").
 *
 * The name is whatever the Team page typed, and the business name is the
 * owner's own, so everything printed here is escaped. English, like the
 * other emails.
 */
export function accountAccessEmail(params: {
  purpose: PasswordTokenPurpose;
  name: string;
  storeName: string;
  url: string;
  /** How long the link works, as the token was made. */
  lifetimeMs: number;
  /**
   * The account's holder asked for it on the forgot-password page, rather
   * than the business sending it. An account with no password then gets the
   * "set" wording, without being told an account was set up for them.
   */
  selfService?: boolean;
}): { subject: string; html: string } {
  const name = escapeHtml(params.name || "there");
  const storeName = escapeHtml(params.storeName);
  const url = escapeHtml(params.url);
  const invite = params.purpose === "invite";
  const lifetime = describeLifetime(params.lifetimeMs);

  const heading = invite
    ? params.selfService
      ? "Set your password"
      : "Set up your account"
    : "Reset your password";
  const lead = invite
    ? params.selfService
      ? `We received a request to set a password for your <strong>${storeName}</strong> account. Click the button below to choose one.`
      : `An account has been set up for you at <strong>${storeName}</strong>. Choose a password to sign in.`
    : `We received a request to reset the password for your <strong>${storeName}</strong> account. Click the button below to choose a new one.`;
  const button = invite ? "Set your password" : "Reset password";
  const expiry =
    invite && !params.selfService
      ? `This link will expire in ${lifetime}. If it expires, ask your administrator for a new one.`
      : `This link will expire in ${lifetime}.`;
  const ignore =
    invite && !params.selfService
      ? "If you weren't expecting this, you can safely ignore this email."
      : invite
        ? "If you didn't ask to set a password, you can safely ignore this email."
        : "If you didn't ask to reset your password, you can safely ignore this email.";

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

      <div style="text-align: center; margin: 32px 0;">
        <a href="${url}" style="display: inline-block; padding: 14px 32px; background-color: ${DEFAULT_PRIMARY_COLOR}; color: white; text-decoration: none; border-radius: 8px; font-weight: 600; font-size: 15px;">
          ${button}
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
        ${expiry}
      </p>
      <p style="color: #71717a; font-size: 13px; line-height: 1.6;">
        ${ignore}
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
    subject: invite
      ? `Set your password for ${params.storeName}`
      : `Reset your password - ${params.storeName}`,
    html,
  };
}
