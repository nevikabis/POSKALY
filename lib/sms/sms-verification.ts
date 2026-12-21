import { createHmac } from "crypto";
import { resolveSmsSender } from "@/lib/settings/credentials";
import type { SettingsData } from "@/lib/settings/settings-types";

/**
 * Whether the business's SMS sender has proved it can send (N1).
 *
 * Switching SMS on is not enough for anything to go out by text: an admin
 * also sends a test message from Settings → SMS, and only a test Twilio
 * accepted marks the sender verified. The proof is a fingerprint of the
 * credentials and sender it went through, so changing any of them (or the
 * environment's fallbacks) un-verifies it without anyone having to remember
 * to. Mirrors the SMTP check (`lib/email/smtp-verification.ts`).
 *
 * The test route itself only needs SMS configured (`isSmsDeliveryConfigured`);
 * every other text — notifications, receipts — needs `isSmsReady`.
 */

type SmsSettingsOnly = Pick<SettingsData, "sms">;

export function getSmsSenderFingerprint(settings: SmsSettingsOnly | null | undefined): string | null {
  const sender = resolveSmsSender(settings);
  if (!sender) return null;
  const signingKey = process.env.BETTER_AUTH_SECRET || process.env.AUTH_SECRET || process.env.NEXTAUTH_SECRET;
  if (!signingKey) return null;
  if (sender.provider === "http") {
    // Every field that changes where a text goes or who it is from.
    const { url, method, encoding, authHeaderName, authHeaderValue, bodyTemplate, from } = sender.config;
    const payload = JSON.stringify({ url, method, encoding, authHeaderName: authHeaderName ?? "", authHeaderValue: authHeaderValue ?? "", bodyTemplate, from: from ?? "" });
    return createHmac("sha256", signingKey).update(`sms-sender:http:${payload}`).digest("hex");
  }
  // Twilio's payload is exactly what it was before there was a choice of
  // provider: a sender verified then stays verified.
  const config = sender.config;
  const payload = JSON.stringify({
    accountSid: config.accountSid.trim(),
    authToken: config.authToken,
    messagingServiceSid: config.messagingServiceSid?.trim() || "",
    fromNumber: config.fromNumber?.trim() || "",
  });
  return createHmac("sha256", signingKey).update(`sms-sender:${payload}`).digest("hex");
}

/** SMS switched on, credentials and a sender, and a test sent through exactly those. */
export function isSmsReady(settings: SmsSettingsOnly | null | undefined): boolean {
  const fingerprint = getSmsSenderFingerprint(settings);
  const sms = settings?.sms as { verifiedAt?: Date | string | null; verificationFingerprint?: string | null } | undefined;
  return Boolean(fingerprint && sms?.verifiedAt && sms.verificationFingerprint === fingerprint);
}
