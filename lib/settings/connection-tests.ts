import "server-only";

import {
  DEFAULT_PRIMARY_COLOR,
  DEFAULT_STORE_NAME,
} from "@/config/branding.config";
import { invalidateSettingsCache } from "@/lib/cache-invalidation";
import { createSmtpTransport, sendEmailWithOutcome } from "@/lib/email/email";
import { escapeHtml } from "@/lib/email/escape-html";
import { getSmtpConfigurationFingerprint } from "@/lib/email/smtp-verification";
import { resolveStorageCredentials } from "@/lib/settings/credentials";
import { normalizePhoneNumber } from "@/lib/sms/phone";
import { getSmsSenderFingerprint } from "@/lib/sms/sms-verification";
import {
  buildNotificationSmsBody,
  isSmsDeliveryConfigured,
  SMS_TEST_CATEGORY,
  sendSms,
} from "@/lib/sms/sms";
import { getSettings, updateSettings } from "@/lib/settings/settings-store";

/**
 * The settings page's tests of the SAVED email, SMS and storage setup. A
 * passing email or SMS test is what proves the sender, so it is recorded on
 * the settings for exactly the configuration it went through.
 */

export type SmtpTestResult =
  | { status: "unconfigured" }
  | { status: "failed"; error?: string }
  | { status: "unverifiable" }
  | { status: "sent"; verifiedAt: Date; message: string };

/** One test email to `to` through the saved SMTP setup; a sent one proves it. */
export async function runSmtpTest(to: string): Promise<SmtpTestResult> {
  const settings = await getSettings();

  // Resolve SMTP config from DB settings with per-field .env fallback.
  const transport = createSmtpTransport(settings);
  if (!transport) return { status: "unconfigured" };

  const { config: smtp } = transport;
  const storeName = settings.general?.storeName || DEFAULT_STORE_NAME;
  const safeStoreName = escapeHtml(storeName);
  const primaryColor = escapeHtml(
    settings.appearance?.primaryColor || DEFAULT_PRIMARY_COLOR,
  );

  // One try only: a failed test that went out by itself half an hour
  // later (the outbox's retries) proved nothing about these settings.
  const { sent, error } = await sendEmailWithOutcome({
    to,
    subject: `Test Email from ${storeName}`,
    settings: settings,
    category: "smtp-test",
    maxAttempts: 1,
    html: `
          <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
            <h2 style="color: ${primaryColor};">Email Configuration Test</h2>
            <p>This is a test email from <strong>${safeStoreName}</strong>.</p>
            <p>If you received this email, your SMTP configuration is working correctly!</p>
            <hr style="border: none; border-top: 1px solid #eee; margin: 20px 0;" />
            <p style="color: #666; font-size: 12px;">
              Sent from the ${safeStoreName} settings page
            </p>
          </div>
        `,
  });

  if (!sent) return { status: "failed", error };

  const fingerprint = getSmtpConfigurationFingerprint(settings);
  if (!fingerprint) return { status: "unverifiable" };
  const verifiedAt = new Date();
  await updateSettings({
    "security.smtpVerifiedAt": verifiedAt,
    "security.smtpVerificationFingerprint": fingerprint,
  });
  invalidateSettingsCache();

  // Off in Settings, the .env sender is used and the page's is not.
  const requestedFrom = settings.email?.enabled
    ? settings.email.fromEmail?.trim()
    : undefined;
  const authenticatedAs = smtp.auth.user.trim().toLowerCase();
  const aliasWarning =
    smtp.host.toLowerCase().includes("gmail") &&
    requestedFrom &&
    requestedFrom.toLowerCase() !== authenticatedAs
      ? ` Confirm that ${requestedFrom} appears as the From address in the received message; otherwise authorize it as a Gmail sender alias.`
      : "";

  return {
    status: "sent",
    verifiedAt,
    message: `Test email sent successfully using ${smtp.port === 465 ? "implicit TLS" : smtp.port === 587 ? "STARTTLS" : `SMTP port ${smtp.port}`}.${aliasWarning}`,
  };
}

export type SmsTestResult =
  | { status: "unconfigured" }
  | { status: "invalid_number" }
  | { status: "failed"; error?: string }
  | { status: "sent"; phone: string };

/** One test text to `to` through the saved SMS setup; a sent one proves the sender (N1). */
export async function runSmsTest(to: string): Promise<SmsTestResult> {
  const settings = await getSettings();

  if (!isSmsDeliveryConfigured(settings)) return { status: "unconfigured" };

  const phone = normalizePhoneNumber(to, {
    defaultCountry: settings.sms?.defaultCountry,
  });
  if (!phone) return { status: "invalid_number" };

  const result = await sendSms({
    to: phone,
    body: buildNotificationSmsBody({
      storeName: settings.general?.storeName?.trim() || DEFAULT_STORE_NAME,
      message: "This is a test message. Your SMS notifications are working.",
    }),
    category: SMS_TEST_CATEGORY,
    settings,
  });

  if (result.status !== "sent") return { status: "failed", error: result.error };

  // N1: the sender is verified by this test, and only for exactly these
  // credentials; until then no notification or receipt goes out by text.
  const fingerprint = getSmsSenderFingerprint(settings);
  if (fingerprint) {
    await updateSettings({ "sms.verifiedAt": new Date(), "sms.verificationFingerprint": fingerprint });
    invalidateSettingsCache();
  }

  return { status: "sent", phone };
}

/** The saved credentials of a storage provider, for a field the form left blank. */
export async function savedStorageCredentials(provider: Parameters<typeof resolveStorageCredentials>[1]) {
  const settings = await getSettings();
  return resolveStorageCredentials(settings.storage, provider);
}
