import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { auditSettingsChange, type AuditContext } from "@/lib/audit";
import { invalidateSettingsCache } from "@/lib/cache-invalidation";
import { MAX_QUICK_KEYS, normalizePosSettings, normalizeQuickKeys } from "@/lib/settings/sections/pos";
import { getSettingsLean, loadSettingsDraft } from "@/lib/settings/settings-store";

/**
 * The till's quick keys (main-app F10): `settings.pos.quickKeys`, one list
 * for every register of the business, in the order the till shows them.
 *
 * Settings → POS shows how many there are and can clear them; the till
 * arranges them. This is that write, so the settings document keeps one write
 * path besides the settings form. T1's till route decides who may call it
 * (`QUICK_KEYS_PERMISSION` on the operator) and
 * which products may stand there (its own catalogue read: active, sellable),
 * then hands the ids here.
 */
export async function savePosQuickKeys(productIds: readonly string[], context: AuditContext): Promise<string[]> {
  if (productIds.length > MAX_QUICK_KEYS) {
    throw new ValidationError(`A POS holds up to ${MAX_QUICK_KEYS} quick keys`);
  }
  const keys = normalizeQuickKeys(productIds);
  const settings = await loadSettingsDraft();
  const before = normalizeQuickKeys((settings.data.pos?.quickKeys ?? []).map(String));
  settings.set("pos.quickKeys", keys);
  await settings.save();
  invalidateSettingsCache();
  await auditSettingsChange(context, "pos", { quickKeys: before }, { quickKeys: keys });
  return keys;
}

/** The quick keys as stored: product ids, in order. */
export async function readPosQuickKeys(): Promise<string[]> {
  return normalizePosSettings((await getSettingsLean()).pos).quickKeys;
}
