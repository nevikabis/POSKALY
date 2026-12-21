import "server-only";

import { scopeOf } from "@/lib/access/scope";
import type { AuthUser } from "@/lib/auth/auth";
import { listRegistersForTill } from "@/lib/locations/registers";
import { buildPOSSettings } from "@/lib/pos/build-pos-settings";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What the till's page (app/[locale]/(app)/pos) reads, as plain data: the
 * selling settings with the seat's rights, and the registers this account
 * may stand at.
 */
export async function posPageData(user: AuthUser) {
  const settings = await getSettingsLean();
  const [posSettings, branches] = await Promise.all([buildPOSSettings(user, settings), listRegistersForTill(scopeOf(user))]);
  return { settings: posSettings, branches };
}
