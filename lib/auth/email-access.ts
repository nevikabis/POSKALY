import "server-only";

import { isEmailDeliveryConfigured } from "@/lib/email/email";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Whether email is set up, so a reset link or an invitation would go out;
 * yes/no and nothing else of the settings.
 */
export async function emailDeliveryReady(): Promise<boolean> {
  return isEmailDeliveryConfigured(await getSettingsLean());
}
