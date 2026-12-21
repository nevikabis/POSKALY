import "server-only";

import { and, asc, count, eq, inArray, sql, type SQL } from "drizzle-orm";
import { isValidLocale } from "@/config/i18n.config";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { isValidId, newId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { categories, kioskOrders, kiosks, locations } from "@/lib/pg/schema";
import { newKioskPairingCode, kioskPairingExpiry } from "./pairing";
import { hashKioskSecret } from "./kiosk-auth";
import type { KioskKind } from "./contracts";

export interface KioskRow {
  id: string;
  locationId: string;
  locationName: string;
  name: string;
  kind: KioskKind;
  categoryIds: string[];
  defaultLocale: string;
  isActive: boolean;
  isPaired: boolean;
  pairingReady: boolean;
  pairedAt: string | null;
  lastSeenAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface KioskCategoryOption {
  id: string;
  name: string;
}

export interface KioskInput {
  locationId?: string;
  name?: string;
  kind?: KioskKind;
  categoryIds?: string[];
  defaultLocale?: string;
  active?: boolean;
}

type KioskRecord = typeof kiosks.$inferSelect;

function toKioskRow(record: KioskRecord, locationName: string, now = new Date()): KioskRow {
  return {
    id: record._id,
    locationId: record.locationId,
    locationName,
    name: record.name,
    kind: record.kind,
    categoryIds: [...(record.categoryIds ?? [])],
    defaultLocale: record.defaultLocale,
    isActive: record.active !== false,
    isPaired: Boolean(record.tokenHash),
    pairingReady: Boolean(record.pairingCodeHash && record.pairingExpiresAt && record.pairingExpiresAt.getTime() > now.getTime()),
    pairedAt: record.pairedAt?.toISOString() ?? null,
    lastSeenAt: record.lastSeenAt?.toISOString() ?? null,
    revokedAt: record.revokedAt?.toISOString() ?? null,
    createdAt: (record.createdAt ?? new Date(0)).toISOString(),
    updatedAt: (record.updatedAt ?? new Date(0)).toISOString(),
  };
}

function scopeCondition(scope: LocationScope): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  const ids = scope.locationIds.filter(isValidId);
  return ids.length > 0 ? inArray(kiosks.locationId, ids) : sql`false`;
}

async function requireKiosk(scope: LocationScope, id: string): Promise<{ record: KioskRecord; locationName: string }> {
  if (!isValidId(id)) throw new NotFoundError("Kiosk");
  const [row] = await getDb()
    .select({ kiosk: kiosks, locationName: locations.name })
    .from(kiosks)
    .innerJoin(locations, eq(locations._id, kiosks.locationId))
    .where(and(eq(kiosks._id, id), scopeCondition(scope)))
    .limit(1);
  if (!row || !canAccessLocation(scope, row.kiosk.locationId)) throw new NotFoundError("Kiosk");
  return { record: row.kiosk, locationName: row.locationName };
}

async function assertKioskBranch(scope: LocationScope, locationId: string): Promise<{ name: string }> {
  if (!isValidId(locationId) || !canAccessLocation(scope, locationId)) throw new NotFoundError("Branch");
  const [branch] = await getDb()
    .select({ name: locations.name, isActive: locations.isActive })
    .from(locations)
    .where(eq(locations._id, locationId))
    .limit(1);
  if (!branch || !branch.isActive) throw new ValidationError("A kiosk must stand at an active branch");
  return branch;
}

function normalizedCategoryIds(value: string[] | undefined): string[] {
  const ids = [...new Set((value ?? []).map((id) => String(id).toLowerCase()))];
  if (ids.length > 100 || ids.some((id) => !isValidId(id))) {
    throw new ValidationError({ categoryIds: ["Choose up to 100 valid categories"] });
  }
  return ids;
}

async function assertCategoriesExist(ids: readonly string[]): Promise<void> {
  if (ids.length === 0) return;
  const rows = await getDb().select({ id: categories._id }).from(categories).where(and(inArray(categories._id, [...ids]), eq(categories.isActive, true)));
  if (rows.length !== ids.length) throw new ValidationError({ categoryIds: ["One of these categories does not exist or is inactive"] });
}

function normalizeKioskInput(input: KioskInput, existing?: KioskRecord): Pick<typeof kiosks.$inferInsert, "name" | "kind" | "categoryIds" | "defaultLocale" | "active"> {
  const out: Record<string, unknown> = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) throw new ValidationError({ name: ["Kiosk name is required"] });
    if (name.length > 100) throw new ValidationError({ name: ["Kiosk name cannot exceed 100 characters"] });
    out.name = name;
  }
  if (input.kind !== undefined) {
    if (input.kind !== "order" && input.kind !== "board") throw new ValidationError({ kind: ["Choose an order or board kiosk"] });
    out.kind = input.kind;
  }
  if (input.categoryIds !== undefined) out.categoryIds = normalizedCategoryIds(input.categoryIds);
  if (input.defaultLocale !== undefined) {
    if (!isValidLocale(input.defaultLocale)) throw new ValidationError({ defaultLocale: ["Choose a supported language"] });
    out.defaultLocale = input.defaultLocale;
  }
  if (input.active !== undefined) out.active = input.active;
  if (!existing) {
    for (const key of ["name", "kind", "categoryIds", "defaultLocale"] as const) {
      if (out[key] === undefined) throw new ValidationError({ [key]: ["This field is required"] });
    }
  }
  return out as Pick<typeof kiosks.$inferInsert, "name" | "kind" | "categoryIds" | "defaultLocale" | "active">;
}

/** Settings → Kiosks list, constrained by the caller's branch scope. */
export async function listKiosks(scope: LocationScope): Promise<KioskRow[]> {
  const rows = await getDb()
    .select({ kiosk: kiosks, locationName: locations.name })
    .from(kiosks)
    .innerJoin(locations, eq(locations._id, kiosks.locationId))
    .where(scopeCondition(scope))
    .orderBy(asc(sql`${locations.name} collate "C"`), asc(sql`${kiosks.name} collate "C"`));
  const now = new Date();
  return rows.map((row) => toKioskRow(row.kiosk, row.locationName, now));
}

/** Category names are harmless configuration data and are returned only with this settings screen. */
export async function listKioskCategoryOptions(): Promise<KioskCategoryOption[]> {
  const rows = await getDb()
    .select({ id: categories._id, name: categories.name })
    .from(categories)
    .where(eq(categories.isActive, true))
    .orderBy(asc(sql`${categories.name} collate "C"`));
  return rows;
}

/** Adds an unpaired device and creates its one-time code. The raw code is returned once, never stored. */
export async function createKiosk(
  scope: LocationScope,
  input: Required<Pick<KioskInput, "locationId" | "name" | "kind" | "categoryIds" | "defaultLocale">> & Pick<KioskInput, "active">,
  createdBy?: string,
): Promise<{ kiosk: KioskRow; pairingCode: string; pairingExpiresAt: Date }> {
  const branch = await assertKioskBranch(scope, input.locationId);
  const fields = normalizeKioskInput(input);
  await assertCategoriesExist((fields.categoryIds as string[] | undefined) ?? []);
  const pairingCode = newKioskPairingCode();
  const pairingExpiresAt = kioskPairingExpiry();
  const [created] = await getDb()
    .insert(kiosks)
    .values({
      _id: newId(),
      locationId: input.locationId,
      ...fields,
      active: fields.active ?? true,
      pairingCodeHash: hashKioskSecret(pairingCode),
      pairingExpiresAt,
      ...(createdBy && isValidId(createdBy) ? { createdBy } : {}),
    })
    .returning();
  return { kiosk: toKioskRow(created!, branch.name), pairingCode, pairingExpiresAt };
}

export async function updateKiosk(scope: LocationScope, id: string, input: KioskInput): Promise<{ before: KioskRow; after: KioskRow }> {
  const found = await requireKiosk(scope, id);
  const fields = normalizeKioskInput(input, found.record);
  if (fields.categoryIds !== undefined) await assertCategoriesExist(fields.categoryIds as string[]);
  if (Object.keys(fields).length > 0) await getDb().update(kiosks).set(fields).where(eq(kiosks._id, id));
  const after = await requireKiosk(scope, id);
  return { before: toKioskRow(found.record, found.locationName), after: toKioskRow(after.record, after.locationName) };
}

/** Stop the current device immediately and remove any unused pairing code. */
export async function revokeKiosk(scope: LocationScope, id: string, now = new Date()): Promise<KioskRow> {
  const found = await requireKiosk(scope, id);
  await getDb()
    .update(kiosks)
    .set({ tokenHash: null, pairingCodeHash: null, pairingExpiresAt: null, revokedAt: now })
    .where(eq(kiosks._id, id));
  return toKioskRow({ ...found.record, tokenHash: null, pairingCodeHash: null, pairingExpiresAt: null, revokedAt: now }, found.locationName, now);
}

/** A currently paired device must be revoked explicitly before it can be re-paired. */
export async function issueKioskPairingCode(scope: LocationScope, id: string, now = new Date()): Promise<{ kiosk: KioskRow; pairingCode: string; pairingExpiresAt: Date }> {
  const found = await requireKiosk(scope, id);
  if (!found.record.active) throw new ConflictError("Switch this kiosk on before pairing it");
  if (found.record.tokenHash) throw new ConflictError("Revoke the current device before issuing a new pairing code");
  await assertKioskBranch(scope, found.record.locationId);
  const pairingCode = newKioskPairingCode();
  const pairingExpiresAt = kioskPairingExpiry(now);
  await getDb()
    .update(kiosks)
    .set({ pairingCodeHash: hashKioskSecret(pairingCode), pairingExpiresAt, revokedAt: null })
    .where(eq(kiosks._id, id));
  return {
    kiosk: toKioskRow({ ...found.record, pairingCodeHash: hashKioskSecret(pairingCode), pairingExpiresAt, revokedAt: null }, found.locationName, now),
    pairingCode,
    pairingExpiresAt,
  };
}

/** Devices with history keep their record. Deactivation remains the safe option. */
export async function deleteKiosk(scope: LocationScope, id: string): Promise<KioskRow> {
  const found = await requireKiosk(scope, id);
  const [references] = await getDb().select({ count: count() }).from(kioskOrders).where(eq(kioskOrders.kioskId, id));
  if ((references?.count ?? 0) > 0) throw new ConflictError("This kiosk has orders; switch it off instead of deleting it");
  await getDb().delete(kiosks).where(eq(kiosks._id, id));
  return toKioskRow(found.record, found.locationName);
}
