import "server-only";

import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { isSmsRecoveryAvailable, recoveryPhoneFrom } from "@/lib/auth/phone-recovery";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Which ways back into an account are open right now: a texted code (G8)
 * and, on the forgot-password page, email too (lib/auth/email-access.ts
 * answers for email alone). From the settings, as yes/no and nothing else of them.
 */

/** Whether "Forgot password?" offers a code by text right now. */
export async function smsRecoveryReady(): Promise<boolean> {
  return isSmsRecoveryAvailable(await getSettingsLean());
}

/** The forgot-password page's ways back in, and the country a number typed there is read in when texts are one. */
export async function passwordRecoveryOptions(): Promise<{ byEmail: boolean; bySms: boolean; defaultCountry: string | null }> {
  const settings = await getSettingsLean();
  const bySms = isSmsRecoveryAvailable(settings);
  return {
    byEmail: isEmailDeliveryConfigured(settings),
    bySms,
    defaultCountry: bySms ? partyDefaultsFrom(settings).defaultCountry : null,
  };
}

/**
 * A recovery code's number, as typed with the country picked beside it: null
 * when codes by text are not offered, else the number in E.164 (`phone` is
 * undefined when what was typed does not read as one).
 */
export async function smsRecoveryNumber(raw: unknown, country: unknown): Promise<{ phone: string | undefined } | null> {
  const settings = await getSettingsLean();
  if (!isSmsRecoveryAvailable(settings)) return null;
  return { phone: recoveryPhoneFrom(raw, country, settings) };
}
