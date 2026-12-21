import "server-only";

import type { PortalCodeChannel } from "@/lib/pg/schema";
import { ApiError } from "@/lib/api/errors";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { normalizePhoneNumber } from "@/lib/sms/phone";

/**
 * BT port wave 3: the parts of posmic's customers/portal-sign-in that the B2B portal's sign-in uses (its limits, its
 * address rule and its error). Posify's customer page is a staff-made link (lib/customers/portal.ts) with no code
 * sign-in, so the rest of posmic's module is not ported.
 */

export const PORTAL_CODE_LIFETIME_MS = 10 * 60_000;
export const PORTAL_CODE_MAX_ATTEMPTS = 5;
export const PORTAL_CODE_RESEND_AFTER_MS = 60_000;
export const PORTAL_CODES_PER_HOUR = 3;

export const PORTAL_SIGN_IN_LIMITS = {
  codesPerIp: { windowMs: 60 * 60_000, max: 20 },
  triesPerIp: { windowMs: 15 * 60_000, max: 30 },
} as const;

export interface PortalAddress {
  channel: PortalCodeChannel;
  /** E.164, or the address in lower case. */
  value: string;
}

export interface PortalCodeAnswer {
  channel: PortalCodeChannel;
  /** When another code may be asked for. */
  resendAfterSeconds: number;
  /** How long the code works. */
  expiresInSeconds: number;
}

export class PortalCodeInvalidError extends ApiError {
  constructor() {
    super("The code is not right or no longer works. Ask for a new one.", 400, "PORTAL_CODE_INVALID");
    this.name = "PortalCodeInvalidError";
  }
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** What was typed, as a number (E.164, read in the business's country) or an email address; null when it is neither. */
export function portalAddressOf(raw: unknown, settings: Pick<ISettingsData, "general"> | null | undefined): PortalAddress | null {
  if (typeof raw !== "string") return null;
  const typed = raw.trim();
  if (!typed || typed.length > 254) return null;
  if (typed.includes("@")) {
    const email = typed.toLowerCase();
    return EMAIL.test(email) ? { channel: "email", value: email } : null;
  }
  const phone = normalizePhoneNumber(typed, { defaultCountry: partyDefaultsFrom(settings as Parameters<typeof partyDefaultsFrom>[0]).defaultCountry });
  return phone ? { channel: "sms", value: phone } : null;
}
