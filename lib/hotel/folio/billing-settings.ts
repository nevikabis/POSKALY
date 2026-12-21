import { inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { HOTEL_SERVICE_CHARGE_SCOPES, hotelBillingSettings, taxGroups, type HotelFolioLineKind, type HotelServiceChargeScope } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { audit, type AuditContext } from "../../audit";
import { hasPermission } from "../../access/permissions";
import { AuthorizationError } from "../../api/errors";
import { listTaxGroups } from "../../tax/tax-admin";
import { failIf, HOTEL_KEYS, HOTEL_READERS, isId, moneyOk, problemsBag, requireHotel, round4, type HotelViewer } from "../hotel-access";

/**
 * HC lane B (D-811, HC-05, Q1, Q13): a hotel's billing settings (`hotel_billing_settings`, one row; none: the defaults).
 *
 * - **The folio tax map** (tax configuration, so the platform's): which tax group each kind of folio line is sold in on the
 *   final bill, and the service charge's (`service_charge`). A group's id, or `none` (tax free); a kind left out takes the
 *   shop's default treatment (as a custom line always did). Written only under the platform's tax grant
 *   (`saveFolioTaxMap`: tax permission, packages/platform/src/admin/shop-tax-setup.ts); a shop's call is
 *   refused 403 `TAX_PLATFORM_ONLY` (tax-lock.ts). The owner sees it on Hotel settings.
 * - **The service charge** (the shop's own, Restaurant's `service_charge` alike): off to start; a percent of the room's lines
 *   (room nights, early check-in, late check-out), of food and drink (`fnb`), or both. A line of the final bill of its own,
 *   in the map's `service_charge` group: VAT is worked on the total with the service charge. `hotel.setup` changes it.
 *
 * A sale charged to the room (`room_charge`) is never in either: its POS sale already sold it, with its tax.
 */

/** The keys of the tax map: the folio line kinds a final bill sells, and the service charge's line. */
export const FOLIO_TAX_KEYS = ["room_night", "early_check_in", "late_check_out", "extra", "fnb", "damage", "adjustment", "service_charge"] as const satisfies ReadonlyArray<Exclude<HotelFolioLineKind, "room_charge"> | "service_charge">;
export type FolioTaxKey = (typeof FOLIO_TAX_KEYS)[number];
/** A map value that sells the line tax free. */
export const TAX_FREE = "none";

/** The lines the service charge takes, by its scope. */
export const SERVICE_CHARGE_KINDS: Readonly<Record<HotelServiceChargeScope, readonly HotelFolioLineKind[]>> = {
  off: [],
  room: ["room_night", "early_check_in", "late_check_out"],
  fnb: ["fnb"],
  both: ["room_night", "early_check_in", "late_check_out", "fnb"],
};

export interface HotelBilling {
  folioTaxGroups: Partial<Record<FolioTaxKey, string>>;
  serviceChargePercent: number;
  serviceChargeOn: HotelServiceChargeScope;
}

export const HOTEL_BILLING_DEFAULTS: Readonly<HotelBilling> = Object.freeze({ folioTaxGroups: {}, serviceChargePercent: 0, serviceChargeOn: "off" as const });

const isTaxKey = (value: string): value is FolioTaxKey => (FOLIO_TAX_KEYS as readonly string[]).includes(value);

/** The stored map, known keys only, each a group id or `none`. Pure. */
export function cleanFolioTaxMap(raw: unknown): Partial<Record<FolioTaxKey, string>> {
  const out: Partial<Record<FolioTaxKey, string>> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!isTaxKey(key) || typeof value !== "string") continue;
    const text = value.trim().toLowerCase();
    if (text === TAX_FREE || isId(text)) out[key] = text;
  }
  return out;
}

export async function readHotelBilling(executor: Executor = db): Promise<HotelBilling> {
  const [row] = await executor.select().from(hotelBillingSettings).limit(1);
  if (!row) return { ...HOTEL_BILLING_DEFAULTS, folioTaxGroups: {} };
  return { folioTaxGroups: cleanFolioTaxMap(row.folioTaxGroups), serviceChargePercent: round4(Number(row.serviceChargePercent) || 0), serviceChargeOn: row.serviceChargeOn };
}

/** The tax group (or `none`) a folio line of this kind is sold in; null: the shop's default treatment. Pure. */
export function taxGroupOfKind(billing: Pick<HotelBilling, "folioTaxGroups">, key: FolioTaxKey): string | null {
  return billing.folioTaxGroups[key] ?? null;
}

export interface HotelBillingView extends HotelBilling {
  /** The map as the owner sees it: each key with its group's name (`none`: tax free; null: the shop's default). */
  taxMap: Array<{ key: FolioTaxKey; groupId: string | null; groupName: string | null }>;
}

async function viewOf(billing: HotelBilling): Promise<HotelBillingView> {
  const ids = [...new Set(Object.values(billing.folioTaxGroups).filter((value): value is string => typeof value === "string" && value !== TAX_FREE))];
  const names = new Map((ids.length ? await db.select({ id: taxGroups._id, name: taxGroups.name }).from(taxGroups).where(inArray(taxGroups._id, ids)) : []).map((row) => [row.id, row.name]));
  return {
    ...billing,
    taxMap: FOLIO_TAX_KEYS.map((key) => {
      const groupId = billing.folioTaxGroups[key] ?? null;
      return { key, groupId, groupName: groupId === null ? null : groupId === TAX_FREE ? TAX_FREE : (names.get(groupId) ?? null) };
    }),
  };
}

/** What Hotel settings shows: the service charge and (read only) the tax map. */
export async function hotelBillingFor(viewer: HotelViewer): Promise<HotelBillingView> {
  if (!hasPermission(viewer.permissions, "settings.tax")) requireHotel(viewer, HOTEL_READERS);
  return viewOf(await readHotelBilling());
}

export interface ServiceChargeInput {
  serviceChargePercent?: number;
  serviceChargeOn?: HotelServiceChargeScope;
}

/** The problems of a service charge change (pure). */
export function serviceChargeProblems(input: ServiceChargeInput): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.serviceChargePercent !== undefined && (!moneyOk(input.serviceChargePercent) || input.serviceChargePercent > 100)) add("serviceChargePercent", "0 to 100 percent");
  if (input.serviceChargeOn !== undefined && !(HOTEL_SERVICE_CHARGE_SCOPES as readonly string[]).includes(input.serviceChargeOn)) add("serviceChargeOn", "Off, the room, food and drink, or both");
  if (input.serviceChargeOn !== undefined && input.serviceChargeOn !== "off" && input.serviceChargePercent !== undefined && !(input.serviceChargePercent > 0)) add("serviceChargePercent", "A percent above 0, or switch the service charge off");
  return problems;
}

async function upsert(values: Partial<typeof hotelBillingSettings.$inferInsert>): Promise<void> {
  const now = new Date();
  await db
    .insert(hotelBillingSettings)
    .values({ ...values, updatedAt: now })
    .onConflictDoUpdate({ target: [hotelBillingSettings.singleton], set: { ...values, updatedAt: now } });
}

/** The shop's own service charge (`hotel.setup`). */
export async function saveServiceCharge(input: ServiceChargeInput, viewer: HotelViewer, auditContext: AuditContext): Promise<HotelBillingView> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  failIf(serviceChargeProblems(input));
  const before = await readHotelBilling();
  const next = {
    serviceChargePercent: input.serviceChargePercent !== undefined ? round4(input.serviceChargePercent) : before.serviceChargePercent,
    serviceChargeOn: input.serviceChargeOn ?? before.serviceChargeOn,
  };
  if (next.serviceChargeOn !== "off" && !(next.serviceChargePercent > 0)) failIf({ serviceChargePercent: ["A percent above 0, or switch the service charge off"] });
  await upsert({ ...next, updatedBy: isId(viewer.userId) ? viewer.userId.toLowerCase() : null });
  await audit(auditContext, { action: "UPDATE", resource: "hotelBillingSettings", resourceName: "Service charge", changes: { before: { serviceChargePercent: before.serviceChargePercent, serviceChargeOn: before.serviceChargeOn }, after: next } });
  return viewOf(await readHotelBilling());
}

/**
 * The folio tax map, edited in Hotel settings (`withTaxGrant`: the console's shop tax set-up). Each key a tax
 * group of the shop (checked), `none`, or null (back to the shop's default); keys left out stay.
 */
export async function saveFolioTaxMap(input: Partial<Record<string, string | null>>, viewer: HotelViewer, auditContext: AuditContext): Promise<HotelBillingView> {
  if (!hasPermission(viewer.permissions, "settings.tax")) throw new AuthorizationError("You cannot edit tax settings");
  const { problems, add } = problemsBag();
  const entries = Object.entries(input ?? {});
  for (const [key, value] of entries) {
    if (!isTaxKey(key)) add(`map.${key}`, "Not a kind of folio line");
    else if (value !== null && !(typeof value === "string" && (value === TAX_FREE || isId(value)))) add(`map.${key}`, "A tax group, none, or the shop's default");
  }
  failIf(problems);
  const groupIds = [...new Set(entries.map(([, value]) => value).filter((value): value is string => typeof value === "string" && value !== TAX_FREE).map((value) => value.toLowerCase()))];
  if (groupIds.length) {
    const found = new Set((await db.select({ id: taxGroups._id }).from(taxGroups).where(inArray(taxGroups._id, groupIds))).map((row) => row.id));
    for (const [key, value] of entries) if (typeof value === "string" && value !== TAX_FREE && !found.has(value.toLowerCase())) add(`map.${key}`, "No such tax group in this shop");
    failIf(problems);
  }
  const before = await readHotelBilling();
  const next: Record<string, string> = { ...before.folioTaxGroups };
  for (const [key, value] of entries) {
    if (value === null) delete next[key];
    else next[key] = value!.toLowerCase();
  }
  await upsert({ folioTaxGroups: next, updatedBy: isId(auditContext.userId) ? String(auditContext.userId).toLowerCase() : null });
  await audit(auditContext, { action: "UPDATE", resource: "hotelBillingSettings", resourceName: "Folio tax map", changes: { before: { folioTaxGroups: before.folioTaxGroups }, after: { folioTaxGroups: next } } });
  return viewOf(await readHotelBilling());
}

export async function folioTaxGroupsFor(viewer: HotelViewer) {
  if (!hasPermission(viewer.permissions, "settings.tax")) throw new AuthorizationError("You cannot edit tax settings");
  const groups = await listTaxGroups();
  return { groups: groups.map((group) => ({ id: group._id, name: group.name })) };
}
