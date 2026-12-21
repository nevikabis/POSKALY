import { and, asc, eq, gt, ilike, inArray, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { assetDowntimes, assetMaintenanceTickets, assetResourceLinks, assetServicePlans, fixedAssets, locations, resources } from "@/lib/pg/schema";
import { isValidId } from "../ids";
import { inScope, type MaintenanceActor } from "./maintenance-store";

/**
 * BT Wave 1 Lane S (D-778): the assets as the Maintenance page lists them: every active fixed asset in the asker's branches
 * with its open tickets, whether it is down now, its next planned service and its linked resource. One read per list.
 */

export interface MaintainedAssetRow {
  id: string;
  number: string;
  name: string;
  locationId: string | null;
  locationName: string | null;
  openTickets: number;
  downNow: boolean;
  nextDueDay: string | null;
  resourceId: string | null;
  resourceName: string | null;
}

export async function listMaintainedAssets(query: { search?: string | null; locationId?: string | null } = {}, viewer: { scope: MaintenanceActor["scope"] }): Promise<MaintainedAssetRow[]> {
  const now = new Date();
  const where: SQL[] = [eq(fixedAssets.status, "active")];
  const search = (query.search ?? "").trim();
  if (search) {
    const pattern = `%${search.replace(/[%_\\]/g, (match) => `\\${match}`)}%`;
    where.push(or(ilike(fixedAssets.name, pattern), ilike(fixedAssets.number, pattern))!);
  }
  if (query.locationId && isValidId(query.locationId)) where.push(eq(fixedAssets.locationId, query.locationId.toLowerCase()));
  const assets = await db
    .select({ id: fixedAssets._id, number: fixedAssets.number, name: fixedAssets.name, locationId: fixedAssets.locationId, locationName: locations.name })
    .from(fixedAssets)
    .leftJoin(locations, eq(locations._id, fixedAssets.locationId))
    .where(and(...where))
    .orderBy(asc(fixedAssets.name))
    .limit(1000);
  const visible = assets.filter((asset) => inScope(viewer.scope, asset.locationId ? String(asset.locationId) : null));
  const ids = visible.map((asset) => String(asset.id));
  if (ids.length === 0) return [];
  const [open, down, due, links] = await Promise.all([
    db
      .select({ assetId: assetMaintenanceTickets.assetId, count: sql<number>`count(*)::int` })
      .from(assetMaintenanceTickets)
      .where(and(inArray(assetMaintenanceTickets.assetId, ids), eq(assetMaintenanceTickets.status, "open")))
      .groupBy(assetMaintenanceTickets.assetId),
    db
      .selectDistinct({ assetId: assetDowntimes.assetId })
      .from(assetDowntimes)
      .where(and(inArray(assetDowntimes.assetId, ids), inArray(assetDowntimes.status, ["open", "ended"]), lte(assetDowntimes.startsAt, now), or(isNull(assetDowntimes.endsAt), gt(assetDowntimes.endsAt, now)))),
    db
      .select({ assetId: assetServicePlans.assetId, next: sql<string>`min(${assetServicePlans.nextDueDay})::text` })
      .from(assetServicePlans)
      .where(and(inArray(assetServicePlans.assetId, ids), eq(assetServicePlans.status, "active")))
      .groupBy(assetServicePlans.assetId),
    db
      .select({ assetId: assetResourceLinks.assetId, resourceId: assetResourceLinks.resourceId, resourceName: resources.name })
      .from(assetResourceLinks)
      .innerJoin(resources, eq(resources._id, assetResourceLinks.resourceId))
      .where(and(inArray(assetResourceLinks.assetId, ids), eq(assetResourceLinks.status, "active"))),
  ]);
  const openBy = new Map(open.map((row) => [String(row.assetId), Number(row.count)]));
  const downSet = new Set(down.map((row) => String(row.assetId)));
  const dueBy = new Map(due.map((row) => [String(row.assetId), row.next]));
  const linkBy = new Map(links.map((row) => [String(row.assetId), row]));
  return visible.map((asset) => {
    const id = String(asset.id);
    const link = linkBy.get(id);
    return {
      id,
      number: asset.number,
      name: asset.name,
      locationId: asset.locationId ? String(asset.locationId) : null,
      locationName: asset.locationName ?? null,
      openTickets: openBy.get(id) ?? 0,
      downNow: downSet.has(id),
      nextDueDay: dueBy.get(id) ?? null,
      resourceId: link ? String(link.resourceId) : null,
      resourceName: link?.resourceName ?? null,
    };
  });
}
