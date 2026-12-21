import "server-only";

import { ValidationError } from "@/lib/api/errors";
import { auditUpdate, type AuditContext } from "@/lib/audit";
import { invalidateSettingsCache } from "@/lib/cache-invalidation";
import { getSettingsLean, updateSettings } from "@/lib/settings/settings-store";
import { CATERING_ADDON_SETTING, CATERING_ADDON_TYPES, DEFAULT_BUSINESS_TYPE } from "./catalogue";
import type { BusinessAddon } from "./addon-view";

/**
 * Posmic D-854, D-855: the add-ons a business type lets its Owner switch on and off themselves: today a restaurant's catering.
 * Posify has no plans or console, so an add-on is one settings switch (`restaurant.catering`), never held on by a plan nor
 * off by support. Switching it off hides catering's screens (hasFeature) and keeps its data; switching it on again brings
 * them back. Turning catering on also turns Settings → Quotations on: an event's quotation is one, and the quotation
 * routes need the switch. The switch sits on Catering → Settings (Settings → Catering while off).
 */

export const ADDON_KEYS = ["catering"] as const;

/** The add-on of this business, or null when its type has no such switch (or another key). */
export async function readBusinessAddon(key: string): Promise<BusinessAddon | null> {
  if (key !== "catering") return null;
  const data = await getSettingsLean();
  const type = data.businessType ?? DEFAULT_BUSINESS_TYPE;
  if (!CATERING_ADDON_TYPES.includes(type)) return null;
  const on = (data as { restaurant?: { catering?: unknown } }).restaurant?.catering === true;
  return { key: "catering", name: "Catering", chosen: on, on, byPlan: false, blocked: false };
}

/** The Owner switches an add-on on or off (the caller checked the person is the Owner). 400 for one the type does not have. */
export async function setBusinessAddon(input: { addon: string; on: boolean }, context: AuditContext): Promise<{ on: boolean; changed: boolean }> {
  const addon = await readBusinessAddon(input.addon);
  if (!addon) throw new ValidationError({ addon: ["Not an add-on this business can switch: only a restaurant switches catering."] });
  if (addon.on === input.on) return { on: addon.on, changed: false };
  await updateSettings(input.on ? { [CATERING_ADDON_SETTING]: true, "quotations.enabled": true } : { [CATERING_ADDON_SETTING]: false });
  invalidateSettingsCache();
  await auditUpdate(context, "settings", "restaurant", { catering: addon.on }, { catering: input.on }, "Catering");
  return { on: input.on, changed: true };
}
