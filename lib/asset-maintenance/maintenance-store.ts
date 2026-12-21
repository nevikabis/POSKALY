import { eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { fixedAssets, locations } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "../access/scope";
import { NotFoundError, ValidationError } from "../api/errors";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { isValidId } from "../ids";
import { normalizeInventorySettings } from "../settings/sections/inventory";
import { getSettingsLean } from "../settings/settings-store";

/**
 * BT Wave 1 Lane S (D-778): what every asset maintenance service shares: the owner's switch (Settings → Inventory "Asset
 * maintenance"; the plan feature `assets.maintenance` is the contract gate's), who is asking, and the asset as maintenance
 * reads it (accounting's `fixed_assets` row: its number, name, branch and status). An asset of a branch outside the asker's
 * scope is not found; one of the whole business (no branch) is everyone's who may maintain.
 */

export const MAINTENANCE_OFF_MESSAGE = "Asset maintenance is switched off in Settings → Inventory";

export interface MaintenanceActor {
  userId: string;
  name?: string;
  scope: LocationScope;
}

export interface MaintainedAsset {
  id: string;
  number: string;
  name: string;
  status: "active" | "disposed" | "voided";
  locationId: string | null;
  locationName: string | null;
}

export async function maintenanceOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).assetMaintenance === true;
}

export async function assertMaintenanceOn(): Promise<void> {
  if (!(await maintenanceOn())) throw new ValidationError(MAINTENANCE_OFF_MESSAGE);
}

export function inScope(scope: LocationScope, locationId: string | null): boolean {
  return locationId === null || canAccessLocation(scope, locationId);
}

/** The asset, in the asker's scope (404 otherwise). `forWork`: refused unless active (a disposed or voided asset is not maintained). */
export async function readAsset(assetId: string, viewer: { scope: LocationScope }, executor: Executor = db, options: { forWork?: boolean } = {}): Promise<MaintainedAsset> {
  if (!isValidId(assetId)) throw new NotFoundError("Asset");
  const [row] = await executor
    .select({ id: fixedAssets._id, number: fixedAssets.number, name: fixedAssets.name, status: fixedAssets.status, locationId: fixedAssets.locationId, locationName: locations.name })
    .from(fixedAssets)
    .leftJoin(locations, eq(locations._id, fixedAssets.locationId))
    .where(eq(fixedAssets._id, assetId.toLowerCase()))
    .limit(1);
  const locationId = row?.locationId ? String(row.locationId) : null;
  if (!row || !inScope(viewer.scope, locationId)) throw new NotFoundError("Asset");
  const asset: MaintainedAsset = { id: String(row.id), number: row.number, name: row.name, status: row.status as MaintainedAsset["status"], locationId, locationName: row.locationName ?? null };
  if (options.forWork && asset.status !== "active") throw new ValidationError({ assetId: [`The asset is ${asset.status}`] });
  return asset;
}

/** The shop's business day now (its time zone). */
export async function todayOfShop(at: Date = new Date()): Promise<string> {
  const settings = await getSettingsLean();
  return businessDay(at, resolveTimeZone((settings as { general?: { timezone?: unknown } }).general?.timezone));
}

export function textOrNull(value: string | null | undefined, max: number): string | null {
  const text = (value ?? "").trim();
  return text ? text.slice(0, max) : null;
}
