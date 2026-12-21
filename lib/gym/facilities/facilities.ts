import { and, asc, eq, gte, inArray, ne, notInArray, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { fixedAssets, GYM_FACILITY_KINDS, MAINTENANCE_PRIORITIES, type MaintenancePriority, gymFacilities, gymFacilityEquipment, gymLockers, gymVisits, locations, type GymFacilityKind, type GymFacilityStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint } from "../../api/errors";
import { assetAvailable } from "../../asset-maintenance/asset-downtime";
import { openTicket, ticketsOfAsset, type TicketView } from "../../asset-maintenance/maintenance-tickets";
import { listMaintainedAssets, type MaintainedAssetRow } from "../../asset-maintenance/maintenance-overview";
import { plansOfAsset, type ServicePlanView } from "../../asset-maintenance/service-plans";
import { warrantiesOf } from "../../asset-maintenance/warranties";
import { equipmentWarranty, type EquipmentWarranty } from "../reports/report-rules";
import { isValidId } from "../../ids";
import { actorId, clean, failIf, idOrNotFound, numberIn, optionalId, problemsBag, READ_ACCESS, requireAny, requireBranch, textOrNull, WRITE_FACILITIES, type GymViewer } from "../gym-access";
import { accessSettingsOf } from "../access/access-settings";
import { ALL_DAYS, daysProblems, minuteOfTime, timeOfMinute } from "../access/access-rules";

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Facility, locker and reports", "Equipment and maintenance"):
 *
 * - A facility (pool, sauna, studio, court…) stands at a branch with its days, hours and capacity; a plan's access may name
 *   it (access-settings.ts) and a gate may guard it (gate-devices.ts). Closed is `closed`, gone is `removed` (never deleted).
 * - Its equipment is accounting's fixed assets, linked here (`gym_facility_equipment`, one place per asset). The equipment
 *   page reads Lane S's maintenance as it is (`listMaintainedAssets`, `ticketsOfAsset`, `plansOfAsset`, `assetAvailable`) and
 *   reports a broken machine through `openTicket` with `takeDown` (its downtime); asset-maintenance is never edited here.
 */

export interface FacilityView {
  id: string;
  name: string;
  kind: GymFacilityKind;
  locationId: string;
  locationName: string | null;
  capacity: number | null;
  days: number[];
  /** "06:00" on the business clock. */
  opensTime: string;
  closesTime: string;
  note: string | null;
  status: GymFacilityStatus;
  equipment: number;
  lockers: number;
  insideNow: number;
}

async function facilityViews(where: SQL): Promise<FacilityView[]> {
  const rows = await db.select({ facility: gymFacilities, locationName: locations.name }).from(gymFacilities).leftJoin(locations, eq(locations._id, gymFacilities.locationId)).where(where).orderBy(asc(gymFacilities.name)).limit(500);
  const ids = rows.map((row) => row.facility._id);
  if (ids.length === 0) return [];
  const settings = await accessSettingsOf();
  const since = new Date(Date.now() - settings.autoCloseHours * 3_600_000);
  const count = async (rowsOf: Promise<{ id: string | null; count: number }[]>) => new Map((await rowsOf).map((row) => [row.id, Number(row.count)]));
  const equipment = await count(
    db.select({ id: gymFacilityEquipment.facilityId, count: sql<number>`count(*)::int` }).from(gymFacilityEquipment).where(and(inArray(gymFacilityEquipment.facilityId, ids), eq(gymFacilityEquipment.status, "active"))).groupBy(gymFacilityEquipment.facilityId),
  );
  const lockers = await count(db.select({ id: gymLockers.facilityId, count: sql<number>`count(*)::int` }).from(gymLockers).where(and(inArray(gymLockers.facilityId, ids), ne(gymLockers.status, "removed"))).groupBy(gymLockers.facilityId));
  const inside = await count(
    db.select({ id: gymVisits.facilityId, count: sql<number>`count(*)::int` }).from(gymVisits).where(and(inArray(gymVisits.facilityId, ids), eq(gymVisits.status, "open"), gte(gymVisits.checkedInAt, since))).groupBy(gymVisits.facilityId),
  );
  return rows.map(({ facility, locationName }) => ({
    id: facility._id,
    name: facility.name,
    kind: facility.kind,
    locationId: facility.locationId,
    locationName: locationName ?? null,
    capacity: facility.capacity ?? null,
    days: facility.days,
    opensTime: timeOfMinute(facility.opensAt),
    closesTime: timeOfMinute(facility.closesAt),
    note: facility.note ?? null,
    status: facility.status,
    equipment: equipment.get(facility._id) ?? 0,
    lockers: lockers.get(facility._id) ?? 0,
    insideNow: inside.get(facility._id) ?? 0,
  }));
}

const scopeOf = (viewer: GymViewer): SQL | null => (viewer.scope.locationIds === null ? null : viewer.scope.locationIds.length ? inArray(gymFacilities.locationId, [...viewer.scope.locationIds]) : sql`false`);

/** The facilities in the asker's branches (removed ones only when asked). A short list (≤ 500). */
export async function listFacilities(query: { locationId?: string; includeRemoved?: boolean }, viewer: GymViewer): Promise<FacilityView[]> {
  requireAny(viewer, READ_ACCESS);
  const where: SQL[] = [];
  const scope = scopeOf(viewer);
  if (scope) where.push(scope);
  if (query.locationId) where.push(eq(gymFacilities.locationId, idOrNotFound(query.locationId, "Branch")));
  if (!query.includeRemoved) where.push(ne(gymFacilities.status, "removed"));
  return facilityViews(where.length ? and(...where)! : sql`true`);
}

export async function readFacility(id: string, viewer: GymViewer): Promise<FacilityView> {
  requireAny(viewer, READ_ACCESS);
  const [view] = await facilityViews(eq(gymFacilities._id, idOrNotFound(id, "Facility")));
  if (!view || !canAccessLocation(viewer.scope, view.locationId)) throw new NotFoundError("Facility");
  return view;
}

export interface FacilityInput {
  name?: string;
  kind?: string;
  locationId?: string;
  capacity?: number | null;
  days?: number[];
  opensTime?: string;
  closesTime?: string;
  note?: string | null;
  status?: "active" | "closed";
}

/** Makes a facility (`id` null) or changes one; the branch is set when it is made. */
export async function saveFacility(id: string | null, input: FacilityInput, viewer: GymViewer): Promise<FacilityView> {
  requireAny(viewer, WRITE_FACILITIES);
  const existing = id ? (await db.select().from(gymFacilities).where(eq(gymFacilities._id, idOrNotFound(id, "Facility"))).limit(1))[0] : undefined;
  if (id && (!existing || existing.status === "removed" || !canAccessLocation(viewer.scope, existing.locationId))) throw new NotFoundError("Facility");
  const { problems, add } = problemsBag();
  const name = input.name === undefined && existing ? existing.name : clean(input.name).slice(0, 120);
  if (!name) add("name", "The facility's name");
  const kind = input.kind ?? existing?.kind ?? "other";
  if (!(GYM_FACILITY_KINDS as readonly string[]).includes(kind)) add("kind", "A kind of facility");
  const locationId = existing ? existing.locationId : optionalId(input.locationId, "locationId", add);
  if (!locationId) add("locationId", "The branch");
  const capacity = input.capacity === undefined ? (existing?.capacity ?? null) : numberIn(input.capacity, "capacity", { min: 1, max: 10_000 }, add);
  if (capacity !== null && !Number.isInteger(capacity)) add("capacity", "A whole number");
  const days = Array.isArray(input.days) ? [...new Set(input.days)].sort((a, b) => a - b) : (existing?.days ?? [...ALL_DAYS]);
  const dayProblem = daysProblems(Array.isArray(input.days) ? input.days : days);
  if (dayProblem) add("days", dayProblem);
  const opensAt = input.opensTime === undefined ? (existing?.opensAt ?? 0) : minuteOfTime(input.opensTime);
  const closesAt = input.closesTime === undefined ? (existing?.closesAt ?? 1440) : minuteOfTime(input.closesTime);
  if (opensAt === null || opensAt > 1439) add("opensTime", "A time as HH:MM");
  if (closesAt === null || closesAt < 1) add("closesTime", "A time as HH:MM");
  if (opensAt !== null && closesAt !== null && closesAt <= opensAt) add("closesTime", "After it opens");
  const status = input.status ?? existing?.status ?? "active";
  if (status !== "active" && status !== "closed") add("status", "active or closed");
  failIf(problems);
  requireBranch(viewer, locationId!);
  const values = {
    name,
    kind: kind as GymFacilityKind,
    locationId: locationId!,
    capacity,
    days,
    opensAt: opensAt!,
    closesAt: closesAt!,
    note: input.note === undefined ? (existing?.note ?? null) : textOrNull(input.note, 500),
    status: status as GymFacilityStatus,
  };
  try {
    if (existing) {
      await db.update(gymFacilities).set({ ...values, updatedAt: new Date() }).where(eq(gymFacilities._id, existing._id));
      return readFacility(existing._id, viewer);
    }
    const [row] = await db.insert(gymFacilities).values({ ...values, createdBy: actorId(viewer) }).returning({ id: gymFacilities._id });
    return readFacility(row!.id, viewer);
  } catch (error) {
    if (uniqueViolationConstraint(error) === "gym_facilities_name_key") throw new ConflictError("The branch has a facility of this name", { gymRefusal: "facility_name_taken" });
    throw error;
  }
}

/** A facility removed (kept as `removed`; its equipment links end with it). */
export async function removeFacility(id: string, viewer: GymViewer): Promise<FacilityView> {
  requireAny(viewer, WRITE_FACILITIES);
  const facilityId = idOrNotFound(id, "Facility");
  await withTransaction("gym.facilities.remove", async (tx) => {
    const [row] = await tx.select().from(gymFacilities).where(eq(gymFacilities._id, facilityId)).for("update").limit(1);
    if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Facility");
    await tx.update(gymFacilities).set({ status: "removed", updatedAt: new Date() }).where(eq(gymFacilities._id, facilityId));
    await tx.update(gymFacilityEquipment).set({ status: "removed", updatedAt: new Date() }).where(and(eq(gymFacilityEquipment.facilityId, facilityId), eq(gymFacilityEquipment.status, "active")));
  });
  const [view] = await facilityViews(eq(gymFacilities._id, facilityId));
  return view!;
}

/**
 * The facility's equipment as a whole list of fixed assets: links not named end, new ones are made; an asset linked to
 * another facility moves here (one place per asset). Assets of another branch are refused.
 */
export async function setFacilityEquipment(id: string, assetIds: readonly string[], viewer: GymViewer): Promise<{ facilityId: string; assetIds: string[] }> {
  requireAny(viewer, WRITE_FACILITIES);
  const facilityId = idOrNotFound(id, "Facility");
  if (!Array.isArray(assetIds) || assetIds.length > 500) failIf({ assetIds: ["Up to 500 assets"] });
  const wanted = [...new Set(assetIds.map((assetId) => (typeof assetId === "string" && isValidId(assetId) ? assetId.toLowerCase() : "")))];
  if (wanted.includes("")) failIf({ assetIds: ["Not a valid id"] });
  await withTransaction("gym.facilities.equipment", async (tx) => {
    const [facility] = await tx.select().from(gymFacilities).where(eq(gymFacilities._id, facilityId)).for("update").limit(1);
    if (!facility || facility.status === "removed" || !canAccessLocation(viewer.scope, facility.locationId)) throw new NotFoundError("Facility");
    if (wanted.length) {
      const assets = await tx.select({ id: fixedAssets._id, locationId: fixedAssets.locationId, status: fixedAssets.status }).from(fixedAssets).where(inArray(fixedAssets._id, wanted));
      if (assets.length !== wanted.length) failIf({ assetIds: ["An asset was not found"] });
      if (assets.some((asset) => asset.locationId && asset.locationId !== facility.locationId)) failIf({ assetIds: ["An asset stands at another branch"] });
      if (assets.some((asset) => asset.status !== "active")) failIf({ assetIds: ["An asset is no longer in use"] });
    }
    const ended = wanted.length
      ? and(eq(gymFacilityEquipment.facilityId, facilityId), eq(gymFacilityEquipment.status, "active"), notInArray(gymFacilityEquipment.assetId, wanted))
      : and(eq(gymFacilityEquipment.facilityId, facilityId), eq(gymFacilityEquipment.status, "active"));
    await tx.update(gymFacilityEquipment).set({ status: "removed", updatedAt: new Date() }).where(ended);
    if (wanted.length) {
      // Moved from another facility: that link ends first (one active link per asset).
      await tx
        .update(gymFacilityEquipment)
        .set({ status: "removed", updatedAt: new Date() })
        .where(and(inArray(gymFacilityEquipment.assetId, wanted), eq(gymFacilityEquipment.status, "active"), ne(gymFacilityEquipment.facilityId, facilityId)));
      const have = new Set((await tx.select({ assetId: gymFacilityEquipment.assetId }).from(gymFacilityEquipment).where(and(eq(gymFacilityEquipment.facilityId, facilityId), eq(gymFacilityEquipment.status, "active")))).map((row) => row.assetId));
      const fresh = wanted.filter((assetId) => !have.has(assetId));
      if (fresh.length) await tx.insert(gymFacilityEquipment).values(fresh.map((assetId) => ({ facilityId, assetId, createdBy: actorId(viewer) })));
    }
  });
  return { facilityId, assetIds: wanted };
}

// ------------------------------------------------------------------ the gym's equipment page

export interface GymEquipmentRow extends MaintainedAssetRow {
  facilityId: string | null;
  facilityName: string | null;
  /** BT Wave 3 G3 (D-786): the asset's active warranty (Lane H3's `warranties.ts`), or null. */
  warranty: EquipmentWarranty | null;
}

async function linksOf(assetIds: readonly string[]): Promise<Map<string, { facilityId: string; facilityName: string }>> {
  if (assetIds.length === 0) return new Map();
  const rows = await db
    .select({ assetId: gymFacilityEquipment.assetId, facilityId: gymFacilities._id, facilityName: gymFacilities.name })
    .from(gymFacilityEquipment)
    .innerJoin(gymFacilities, eq(gymFacilities._id, gymFacilityEquipment.facilityId))
    .where(and(inArray(gymFacilityEquipment.assetId, [...assetIds]), eq(gymFacilityEquipment.status, "active")));
  return new Map(rows.map((row) => [row.assetId, { facilityId: row.facilityId, facilityName: row.facilityName }]));
}

/** The gym's equipment: maintained assets (Lane S) with the facility each stands in; `facilityId` narrows to one. */
export async function gymEquipment(query: { locationId?: string; facilityId?: string; search?: string; downOnly?: boolean }, viewer: GymViewer): Promise<GymEquipmentRow[]> {
  requireAny(viewer, READ_ACCESS);
  const assets = await listMaintainedAssets({ search: query.search ?? null, locationId: query.locationId ?? null }, viewer);
  const links = await linksOf(assets.map((asset) => asset.id));
  const warranties = await warrantiesOf(assets.map((asset) => asset.id));
  const facilityId = query.facilityId ? idOrNotFound(query.facilityId, "Facility") : null;
  return assets
    .map((asset) => ({ ...asset, facilityId: links.get(asset.id)?.facilityId ?? null, facilityName: links.get(asset.id)?.facilityName ?? null, warranty: equipmentWarranty(warranties.get(asset.id)) }))
    .filter((asset) => (!facilityId || asset.facilityId === facilityId) && (!query.downOnly || asset.downNow));
}

/** One machine: its row, tickets, planned services and whether it can be used now. */
export async function gymEquipmentItem(assetId: string, viewer: GymViewer): Promise<{ asset: GymEquipmentRow; tickets: TicketView[]; plans: ServicePlanView[]; available: boolean }> {
  requireAny(viewer, READ_ACCESS);
  const id = idOrNotFound(assetId, "Asset");
  const [asset] = await db.select({ name: fixedAssets.name }).from(fixedAssets).where(eq(fixedAssets._id, id)).limit(1);
  if (!asset) throw new NotFoundError("Asset");
  const row = (await gymEquipment({ search: asset.name }, viewer)).find((item) => item.id === id);
  if (!row) throw new NotFoundError("Asset");
  return { asset: row, tickets: await ticketsOfAsset(id, viewer), plans: await plansOfAsset(id, viewer), available: await assetAvailable(id, new Date(), viewer) };
}

/** A machine reported broken from the floor: Lane S's ticket, taken out of use at once unless `takeDown` is false. */
export async function reportEquipmentProblem(assetId: string, input: { title: string; problem?: string | null; priority?: string | null; takeDown?: boolean; requestKey?: string | null }, viewer: GymViewer): Promise<TicketView> {
  requireAny(viewer, ["gym.facilities", "gym.gate", "gym.fitness"]);
  const id = idOrNotFound(assetId, "Asset");
  const title = clean(input.title).slice(0, 200);
  if (!title) failIf({ title: ["What is wrong"] });
  return openTicket(
    { assetId: id, title, problem: textOrNull(input.problem, 2000), priority: (MAINTENANCE_PRIORITIES as readonly string[]).includes(input.priority ?? "") ? (input.priority as MaintenancePriority) : undefined, takeDown: input.takeDown !== false, requestKey: textOrNull(input.requestKey, 100) },
    { userId: viewer.userId, name: viewer.name, scope: viewer.scope },
  );
}
