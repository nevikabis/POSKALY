import "server-only";

import { resolveTwilioCredentials } from "@/lib/settings/credentials";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The Twilio account a delivery receipt has to come from: its SID and the
 * Auth Token its signature is keyed with, the saved ones or the .env ones.
 */
export async function twilioReceiptCredentials(): Promise<{ accountSid?: string; authToken?: string }> {
  const settings = await getSettingsLean();
  const { accountSid, authToken } = resolveTwilioCredentials(settings.sms);
  return { accountSid, authToken };
}
