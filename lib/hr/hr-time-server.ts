import "server-only";

import { inArray } from "drizzle-orm";
import { resolveTimeZone } from "@/lib/dates/business-time";
import { branchZone } from "@/lib/hr/hr-time";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { locations } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The clocks HR reads days on (lib/hr/hr-time.ts): each branch's own zone
 * (Settings → Branches), else the business's (Settings → General).
 */

/** The business's clock; an unknown zone reads as UTC. */
export async function businessTimeZone(settings?: { general?: { timezone?: unknown } | null }): Promise<string> {
  return resolveTimeZone((settings ?? (await getSettingsLean())).general?.timezone);
}

/** Each branch's clock, by branch id; a branch not found keeps the business's. */
export async function branchTimeZones(locationIds: readonly string[], settings?: { general?: { timezone?: unknown } | null }): Promise<Map<string, string>> {
  const business = await businessTimeZone(settings);
  const ids = [...new Set(locationIds.filter(isValidId))];
  const zones = new Map(ids.map((id) => [id, business]));
  if (ids.length === 0) return zones;
  const rows = await getDb().select({ _id: locations._id, timezone: locations.timezone }).from(locations).where(inArray(locations._id, ids));
  for (const row of rows) zones.set(row._id, branchZone(row.timezone, business));
  return zones;
}

/** One branch's clock. */
export async function branchTimeZone(locationId: string, settings?: { general?: { timezone?: unknown } | null }): Promise<string> {
  return (await branchTimeZones([locationId], settings)).get(locationId) ?? (await businessTimeZone(settings));
}
