import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { appointmentItems, appointments, assetDowntimes, assetMaintenanceTickets, assetResourceLinks, fixedAssets, locations, resources, type DowntimeNote, type DowntimeStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { isValidId, newId } from "../ids";
import { runDowntimeListeners, type DowntimeChangeKind } from "./downtime-hooks";
import { appointmentClashNote, availableAt, blockIdOf, resourceBlockOf } from "./maintenance-rules";
import { assertMaintenanceOn, inScope, readAsset, textOrNull, type MaintenanceActor } from "./maintenance-store";

/**
 * BT Wave 1 Lane S (D-778): when an asset is out of use, and the appointments resource it belongs to.
 *
 * A downtime runs from its start to its end (open-ended until someone ends it). While the asset has an active link to a
 * resource, each downtime writes one block into that resource's `blocks` (its id the downtime's, appointments' own
 * shape), so the booking check and the free slots refuse the resource for that window as for any block (slots.ts,
 * `RESOURCE_BLOCKED`); an open-ended downtime blocks a year ahead until it is ended. Ending or cancelling a downtime takes its
 * block away; linking an asset while it is down blocks the new resource, unlinking unblocks the old one. Bookings already
 * made in the window are not moved (the equipment-down list and the resource's calendar show the clash).
 *
 * BT Wave 2 Lane H3 (D-785): a new downtime lists the bookings already made on the linked resource in its window (a note on
 * the downtime, `notes`: listed, never moved), and every downtime opened, ended or cancelled runs the registered listeners
 * (downtime-hooks.ts, `onDowntimeChange`) inside its transaction; their notes are kept with it (a hotel room it could not take
 * out of order, and why).
 *
 * `assetAvailable(assetId, at)`: no downtime covers the instant and the asset is active. `equipmentDown()`: the assets down now.
 */

export interface DowntimeView {
  id: string;
  assetId: string;
  assetName: string;
  assetNumber: string;
  locationId: string | null;
  locationName: string | null;
  ticketId: string | null;
  ticketNumber: string | null;
  startsAt: string;
  endsAt: string | null;
  reason: string;
  status: DowntimeStatus;
  resourceId: string | null;
  resourceName: string | null;
  endedAt: string | null;
  /** BT H3 (D-785): what it found in its way when it opened (bookings already made, a room it could not take out). */
  notes: DowntimeNote[];
}

export interface AssetLinkView {
  assetId: string;
  resourceId: string;
  resourceName: string;
  resourceType: string;
  locationId: string;
  linkedAt: string;
}

const NOT_ENDED: DowntimeStatus[] = ["open"];

async function downtimeViews(where: SQL | undefined, executor: Executor, limit = 200, order: "recent" | "start" = "recent"): Promise<DowntimeView[]> {
  const rows = await executor
    .select({
      downtime: assetDowntimes,
      assetName: fixedAssets.name,
      assetNumber: fixedAssets.number,
      locationId: fixedAssets.locationId,
      locationName: locations.name,
      ticketNumber: assetMaintenanceTickets.number,
      resourceName: resources.name,
    })
    .from(assetDowntimes)
    .innerJoin(fixedAssets, eq(fixedAssets._id, assetDowntimes.assetId))
    .leftJoin(locations, eq(locations._id, fixedAssets.locationId))
    .leftJoin(assetMaintenanceTickets, eq(assetMaintenanceTickets._id, assetDowntimes.ticketId))
    .leftJoin(resources, eq(resources._id, assetDowntimes.resourceId))
    .where(where)
    .orderBy(order === "start" ? asc(assetDowntimes.startsAt) : desc(assetDowntimes.startsAt))
    .limit(limit);
  return rows.map(({ downtime, assetName, assetNumber, locationId, locationName, ticketNumber, resourceName }) => ({
    id: String(downtime._id),
    assetId: String(downtime.assetId),
    assetName,
    assetNumber,
    locationId: locationId ? String(locationId) : null,
    locationName: locationName ?? null,
    ticketId: downtime.ticketId ? String(downtime.ticketId) : null,
    ticketNumber: ticketNumber ?? null,
    startsAt: downtime.startsAt.toISOString(),
    endsAt: downtime.endsAt ? downtime.endsAt.toISOString() : null,
    reason: downtime.reason,
    status: downtime.status,
    resourceId: downtime.resourceId ? String(downtime.resourceId) : null,
    resourceName: resourceName ?? null,
    endedAt: downtime.endedAt ? downtime.endedAt.toISOString() : null,
    notes: downtime.notes ?? [],
  }));
}

// ── The resource's blocks ───────────────────────────────────────────────────────────────────

async function writeBlock(tx: Tx, resourceId: string, downtime: { id: string; startsAt: Date; endsAt: Date | null; reason: string }): Promise<string | null> {
  const [locked] = await tx.select({ blocks: resources.blocks }).from(resources).where(eq(resources._id, resourceId)).for("update").limit(1);
  if (!locked) return null;
  const block = resourceBlockOf(downtime);
  const blocks = [...(locked.blocks ?? []).filter((entry) => entry.id !== block.id), block].slice(-200);
  await tx.update(resources).set({ blocks, guardVersion: sql`${resources.guardVersion} + 1`, updatedAt: new Date() }).where(eq(resources._id, resourceId));
  return block.id;
}

async function removeBlock(tx: Tx, resourceId: string, downtimeId: string): Promise<void> {
  const [locked] = await tx.select({ blocks: resources.blocks }).from(resources).where(eq(resources._id, resourceId)).for("update").limit(1);
  if (!locked) return;
  const id = blockIdOf(downtimeId);
  const blocks = (locked.blocks ?? []).filter((entry) => entry.id !== id);
  if (blocks.length === (locked.blocks ?? []).length) return;
  await tx.update(resources).set({ blocks, guardVersion: sql`${resources.guardVersion} + 1`, updatedAt: new Date() }).where(eq(resources._id, resourceId));
}

async function activeLinkOf(assetId: string, executor: Executor): Promise<string | null> {
  const [link] = await executor
    .select({ resourceId: assetResourceLinks.resourceId })
    .from(assetResourceLinks)
    .where(and(eq(assetResourceLinks.assetId, assetId), eq(assetResourceLinks.status, "active")))
    .limit(1);
  return link ? String(link.resourceId) : null;
}

// ── Downtimes ──────────────────────────────────────────────────────────────────────────────

export interface DowntimeInput {
  assetId: string;
  startsAt?: string | null;
  endsAt?: string | null;
  reason: string;
  ticketId?: string | null;
}

/** Opens a downtime inside the caller's transaction (a ticket's `takeDown` uses it). Answers its id. */
export async function openDowntimeInTx(tx: Tx, input: { assetId: string; startsAt: Date; endsAt: Date | null; reason: string; ticketId: string | null }, actor: MaintenanceActor): Promise<string> {
  if (input.endsAt && !(input.endsAt.getTime() > input.startsAt.getTime())) throw new ValidationError({ endsAt: ["After the start"] });
  const id = newId();
  const resourceId = await activeLinkOf(input.assetId, tx);
  const reason = textOrNull(input.reason, 500) ?? "Maintenance";
  await tx.insert(assetDowntimes).values({ _id: id, assetId: input.assetId, ticketId: input.ticketId, startsAt: input.startsAt, endsAt: input.endsAt, reason, status: "open", resourceId, createdBy: actor.userId });
  if (resourceId) {
    const blockId = await writeBlock(tx, resourceId, { id, startsAt: input.startsAt, endsAt: input.endsAt, reason });
    if (blockId) await tx.update(assetDowntimes).set({ resourceBlockId: blockId }).where(eq(assetDowntimes._id, id));
  }
  const notes: DowntimeNote[] = [];
  if (resourceId) {
    const clash = await bookingsInWindow(tx, resourceId, input.startsAt, input.endsAt);
    if (clash.numbers.length) notes.push(appointmentClashNote(clash.resourceName, clash.numbers));
  }
  notes.push(...(await runDowntimeListeners(tx, { kind: "opened", downtime: { id, assetId: input.assetId, ticketId: input.ticketId, startsAt: input.startsAt, endsAt: input.endsAt, reason }, actor })));
  if (notes.length) await tx.update(assetDowntimes).set({ notes }).where(eq(assetDowntimes._id, id));
  return id;
}

/** The live bookings of a resource whose busy time meets the window (their numbers; at most 50), and the resource's name. */
export async function bookingsInWindow(executor: Executor, resourceId: string, startsAt: Date, endsAt: Date | null): Promise<{ resourceName: string; numbers: string[] }> {
  const [resource] = await executor.select({ name: resources.name }).from(resources).where(eq(resources._id, resourceId)).limit(1);
  const rows = await executor
    .select({ number: appointments.number, startsAt: appointmentItems.startsAt })
    .from(appointmentItems)
    .innerJoin(appointments, eq(appointments._id, appointmentItems.appointmentId))
    .where(
      and(
        eq(appointmentItems.resourceId, resourceId),
        inArray(appointments.status, ["requested", "confirmed", "checked_in", "in_progress"]),
        gt(appointmentItems.busyUntil, startsAt),
        endsAt ? lt(appointmentItems.busyFrom, endsAt) : undefined,
      ),
    )
    .orderBy(asc(appointmentItems.startsAt))
    .limit(100);
  return { resourceName: resource?.name ?? "", numbers: [...new Set(rows.map((row) => row.number))].slice(0, 50) };
}

/** Tells the listeners a downtime ended or was cancelled; their notes join the downtime's. */
async function tellListeners(tx: Tx, row: typeof assetDowntimes.$inferSelect, kind: DowntimeChangeKind, actor: MaintenanceActor, endsAt: Date | null): Promise<void> {
  const notes = await runDowntimeListeners(tx, { kind, downtime: { id: String(row._id), assetId: String(row.assetId), ticketId: row.ticketId ? String(row.ticketId) : null, startsAt: row.startsAt, endsAt, reason: row.reason }, actor });
  if (notes.length) await tx.update(assetDowntimes).set({ notes: [...(row.notes ?? []), ...notes].slice(-50) }).where(eq(assetDowntimes._id, row._id));
}

function instantOrNull(value: string | null | undefined, field: string): Date | null {
  if (value === undefined || value === null || value === "") return null;
  const time = Date.parse(value);
  if (Number.isNaN(time)) throw new ValidationError({ [field]: ["A date and time"] });
  return new Date(time);
}

/** Opens a downtime on its own (a room out of order, a machine waiting for a part). */
export async function openDowntime(input: DowntimeInput, actor: MaintenanceActor): Promise<DowntimeView> {
  await assertMaintenanceOn();
  if (!(input.reason ?? "").trim()) throw new ValidationError({ reason: ["Say why it is down"] });
  const startsAt = instantOrNull(input.startsAt, "startsAt") ?? new Date();
  const endsAt = instantOrNull(input.endsAt, "endsAt");
  const id = await withTransaction("assetMaintenance.downtime.open", async (tx: Tx) => {
    const asset = await readAsset(input.assetId, actor, tx, { forWork: true });
    let ticketId: string | null = null;
    if (input.ticketId) {
      if (!isValidId(input.ticketId)) throw new ValidationError({ ticketId: ["Ticket not found"] });
      const [ticket] = await tx.select({ id: assetMaintenanceTickets._id, assetId: assetMaintenanceTickets.assetId }).from(assetMaintenanceTickets).where(eq(assetMaintenanceTickets._id, input.ticketId.toLowerCase())).limit(1);
      if (!ticket || String(ticket.assetId) !== asset.id) throw new ValidationError({ ticketId: ["Ticket not found"] });
      ticketId = String(ticket.id);
    }
    return openDowntimeInTx(tx, { assetId: asset.id, startsAt, endsAt, reason: input.reason, ticketId }, actor);
  });
  return readDowntime(id, actor);
}

async function lockDowntime(tx: Tx, downtimeId: string, actor: MaintenanceActor): Promise<typeof assetDowntimes.$inferSelect> {
  if (!isValidId(downtimeId)) throw new NotFoundError("Downtime");
  const [row] = await tx.select().from(assetDowntimes).where(eq(assetDowntimes._id, downtimeId.toLowerCase())).for("update").limit(1);
  if (!row) throw new NotFoundError("Downtime");
  await readAsset(String(row.assetId), actor, tx);
  return row;
}

/** Ends a downtime inside the caller's transaction: at `at` (now), its block taken away. One not yet started is cancelled. */
export async function endDowntimeInTx(tx: Tx, row: typeof assetDowntimes.$inferSelect, actor: MaintenanceActor, at: Date = new Date()): Promise<void> {
  if (row.status !== "open") return;
  const notStarted = row.startsAt.getTime() >= at.getTime();
  const endsAt = row.endsAt && row.endsAt.getTime() <= at.getTime() ? row.endsAt : at;
  await tx
    .update(assetDowntimes)
    .set(notStarted ? { status: "cancelled", endedAt: at, endedBy: actor.userId, updatedAt: at } : { status: "ended", endsAt, endedAt: at, endedBy: actor.userId, updatedAt: at })
    .where(eq(assetDowntimes._id, row._id));
  if (row.resourceId) await removeBlock(tx, String(row.resourceId), String(row._id));
  await tellListeners(tx, row, notStarted ? "cancelled" : "ended", actor, notStarted ? null : endsAt);
}

/** Ends the open downtimes of a ticket (its close), inside the caller's transaction. */
export async function endTicketDowntimesInTx(tx: Tx, ticketId: string, actor: MaintenanceActor, cancel = false): Promise<void> {
  const rows = await tx.select().from(assetDowntimes).where(and(eq(assetDowntimes.ticketId, ticketId), inArray(assetDowntimes.status, NOT_ENDED))).for("update");
  for (const row of rows) {
    if (cancel) {
      const now = new Date();
      await tx.update(assetDowntimes).set({ status: "cancelled", endedAt: now, endedBy: actor.userId, updatedAt: now }).where(eq(assetDowntimes._id, row._id));
      if (row.resourceId) await removeBlock(tx, String(row.resourceId), String(row._id));
      await tellListeners(tx, row, "cancelled", actor, null);
    } else await endDowntimeInTx(tx, row, actor);
  }
}

export async function endDowntime(downtimeId: string, actor: MaintenanceActor): Promise<DowntimeView> {
  await assertMaintenanceOn();
  const id = await withTransaction("assetMaintenance.downtime.end", async (tx: Tx) => {
    const row = await lockDowntime(tx, downtimeId, actor);
    if (row.status !== "open") throw new ConflictError(`The downtime is ${row.status} already`);
    await endDowntimeInTx(tx, row, actor);
    return String(row._id);
  });
  return readDowntime(id, actor);
}

/** Cancels a downtime entered by mistake (it never counted). */
export async function cancelDowntime(downtimeId: string, actor: MaintenanceActor): Promise<DowntimeView> {
  await assertMaintenanceOn();
  const id = await withTransaction("assetMaintenance.downtime.cancel", async (tx: Tx) => {
    const row = await lockDowntime(tx, downtimeId, actor);
    if (row.status !== "open") throw new ConflictError(`The downtime is ${row.status} already`);
    const now = new Date();
    await tx.update(assetDowntimes).set({ status: "cancelled", endedAt: now, endedBy: actor.userId, updatedAt: now }).where(eq(assetDowntimes._id, row._id));
    if (row.resourceId) await removeBlock(tx, String(row.resourceId), String(row._id));
    await tellListeners(tx, row, "cancelled", actor, null);
    return String(row._id);
  });
  return readDowntime(id, actor);
}

export async function readDowntime(downtimeId: string, viewer: { scope: MaintenanceActor["scope"] }): Promise<DowntimeView> {
  if (!isValidId(downtimeId)) throw new NotFoundError("Downtime");
  const [view] = await downtimeViews(eq(assetDowntimes._id, downtimeId.toLowerCase()), db, 1);
  if (!view || !inScope(viewer.scope, view.locationId)) throw new NotFoundError("Downtime");
  return view;
}

/** An asset's downtimes, newest first. */
export async function downtimesOfAsset(assetId: string, viewer: { scope: MaintenanceActor["scope"] }, limit = 100): Promise<DowntimeView[]> {
  const asset = await readAsset(assetId, viewer);
  return downtimeViews(eq(assetDowntimes.assetId, asset.id), db, Math.min(Math.max(Math.trunc(limit), 1), 500));
}

// ── Availability ───────────────────────────────────────────────────────────────────────────

export interface AssetAvailability {
  assetId: string;
  at: string;
  available: boolean;
  /** Why not: `down` (a downtime covers it) or the asset's own status (`disposed`, `voided`). */
  reason: "down" | "disposed" | "voided" | null;
  downtime: DowntimeView | null;
}

/** Whether the asset can be used at `at` (see the module comment), with the downtime that stops it. */
export async function assetAvailability(assetId: string, at: Date, viewer: { scope: MaintenanceActor["scope"] }): Promise<AssetAvailability> {
  const asset = await readAsset(assetId, viewer);
  const instant = at.toISOString();
  if (asset.status !== "active") return { assetId: asset.id, at: instant, available: false, reason: asset.status, downtime: null };
  const covering = await downtimeViews(
    and(eq(assetDowntimes.assetId, asset.id), inArray(assetDowntimes.status, ["open", "ended"]), lte(assetDowntimes.startsAt, at), or(isNull(assetDowntimes.endsAt), gt(assetDowntimes.endsAt, at))),
    db,
    10,
  );
  const windows = covering.map((row) => ({ startsAt: Date.parse(row.startsAt), endsAt: row.endsAt ? Date.parse(row.endsAt) : null, status: row.status }));
  const available = availableAt(windows, at.getTime());
  return { assetId: asset.id, at: instant, available, reason: available ? null : "down", downtime: available ? null : (covering[0] ?? null) };
}

/** `assetAvailable(assetId, at)`: true when the asset is active and no downtime covers the instant. */
export async function assetAvailable(assetId: string, at: Date, viewer: { scope: MaintenanceActor["scope"] }): Promise<boolean> {
  return (await assetAvailability(assetId, at, viewer)).available;
}

/** The equipment down at `at` (now): every downtime covering it, oldest first, in the asker's branches (or one branch). */
export async function equipmentDown(query: { locationId?: string | null; at?: Date | null } = {}, viewer: { scope: MaintenanceActor["scope"] }): Promise<DowntimeView[]> {
  const at = query.at ?? new Date();
  const rows = await downtimeViews(
    and(inArray(assetDowntimes.status, ["open", "ended"]), lte(assetDowntimes.startsAt, at), or(isNull(assetDowntimes.endsAt), gt(assetDowntimes.endsAt, at))),
    db,
    500,
    "start",
  );
  const locationId = query.locationId && isValidId(query.locationId) ? query.locationId.toLowerCase() : null;
  return rows.filter((row) => inScope(viewer.scope, row.locationId) && (!locationId || row.locationId === locationId));
}

/** The downtimes still to come (planned), soonest first. */
export async function upcomingDowntimes(viewer: { scope: MaintenanceActor["scope"] }, from: Date = new Date()): Promise<DowntimeView[]> {
  const rows = await downtimeViews(and(eq(assetDowntimes.status, "open"), gt(assetDowntimes.startsAt, from)), db, 200, "start");
  return rows.filter((row) => inScope(viewer.scope, row.locationId));
}

// ── The asset's resource ───────────────────────────────────────────────────────────────────

export async function assetLinkOf(assetId: string, viewer: { scope: MaintenanceActor["scope"] }): Promise<AssetLinkView | null> {
  const asset = await readAsset(assetId, viewer);
  const [row] = await db
    .select({ link: assetResourceLinks, name: resources.name, resourceType: resources.resourceType, locationId: resources.locationId })
    .from(assetResourceLinks)
    .innerJoin(resources, eq(resources._id, assetResourceLinks.resourceId))
    .where(and(eq(assetResourceLinks.assetId, asset.id), eq(assetResourceLinks.status, "active")))
    .limit(1);
  return row ? { assetId: asset.id, resourceId: String(row.link.resourceId), resourceName: row.name, resourceType: row.resourceType, locationId: String(row.locationId), linkedAt: row.link.createdAt.toISOString() } : null;
}

/** The assets linked to a resource (a room's air conditioner and TV). */
export async function assetsOfResource(resourceId: string): Promise<Array<{ assetId: string; assetName: string; assetNumber: string }>> {
  if (!isValidId(resourceId)) return [];
  const rows = await db
    .select({ assetId: assetResourceLinks.assetId, assetName: fixedAssets.name, assetNumber: fixedAssets.number })
    .from(assetResourceLinks)
    .innerJoin(fixedAssets, eq(fixedAssets._id, assetResourceLinks.assetId))
    .where(and(eq(assetResourceLinks.resourceId, resourceId.toLowerCase()), eq(assetResourceLinks.status, "active")))
    .orderBy(asc(fixedAssets.name));
  return rows.map((row) => ({ assetId: String(row.assetId), assetName: row.assetName, assetNumber: row.assetNumber }));
}

/**
 * Links the asset to a resource (null: unlinks it). The open downtimes move with it: their blocks leave the old resource and
 * are written on the new one.
 */
export async function linkAssetResource(assetId: string, resourceId: string | null, actor: MaintenanceActor): Promise<AssetLinkView | null> {
  await assertMaintenanceOn();
  await withTransaction("assetMaintenance.link", async (tx: Tx) => {
    const asset = await readAsset(assetId, actor, tx);
    let target: string | null = null;
    if (resourceId) {
      if (!isValidId(resourceId)) throw new ValidationError({ resourceId: ["Resource not found"] });
      const [resource] = await tx.select({ id: resources._id, locationId: resources.locationId }).from(resources).where(eq(resources._id, resourceId.toLowerCase())).limit(1);
      if (!resource || !inScope(actor.scope, String(resource.locationId))) throw new ValidationError({ resourceId: ["Resource not found"] });
      target = String(resource.id);
    }
    const current = await activeLinkOf(asset.id, tx);
    if (current === target) return;
    const now = new Date();
    if (current) await tx.update(assetResourceLinks).set({ status: "unlinked", unlinkedAt: now, unlinkedBy: actor.userId, updatedAt: now }).where(and(eq(assetResourceLinks.assetId, asset.id), eq(assetResourceLinks.status, "active")));
    if (target) await tx.insert(assetResourceLinks).values({ _id: newId(), assetId: asset.id, resourceId: target, status: "active", createdBy: actor.userId });
    const open = await tx.select().from(assetDowntimes).where(and(eq(assetDowntimes.assetId, asset.id), eq(assetDowntimes.status, "open"))).for("update");
    for (const row of open) {
      if (row.resourceId) await removeBlock(tx, String(row.resourceId), String(row._id));
      let blockId: string | null = null;
      if (target) blockId = await writeBlock(tx, target, { id: String(row._id), startsAt: row.startsAt, endsAt: row.endsAt, reason: row.reason });
      await tx.update(assetDowntimes).set({ resourceId: target, resourceBlockId: blockId, updatedAt: now }).where(eq(assetDowntimes._id, row._id));
    }
  });
  return assetLinkOf(assetId, actor);
}
