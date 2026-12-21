import { and, asc, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { assetDowntimes, assetMaintenanceCosts, assetMaintenanceTickets, assetServicePlans, fixedAssets, locations, users as staff, type DowntimeNote, type MaintenancePaidWith, type MaintenancePriority, type MaintenanceTicketStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { enqueueAccountingPost } from "@/lib/port-shims/jobs";
import { ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { businessDay, resolveTimeZone } from "../dates/business-time";
import { getSettingsLean } from "../settings/settings-store";
import { isValidId, newId } from "../ids";
import { nextDocumentNumber } from "../numbering";
import { downtimesOfAsset, endTicketDowntimesInTx, openDowntimeInTx, type DowntimeView } from "./asset-downtime";
import { ASSET_MAINTENANCE_EVENT } from "./maintenance-postings";
import { closeProblems, isPriority, nextDueAfter, ticketMoves, ticketProblems, TICKET_PREFIX, type TicketCloseInput, type TicketInput } from "./maintenance-rules";
import { assertMaintenanceOn, inScope, readAsset, textOrNull, todayOfShop, type MaintenanceActor } from "./maintenance-store";
import { coveredOn, warrantiesOf } from "./warranties";

/**
 * BT Wave 1 Lane S (D-778): maintenance tickets on the fixed assets.
 *
 * Opened on an active asset in the asker's branches (`MT-000014`, numbered inside the transaction; a request key makes a
 * replay answer the same ticket), with the problem, a priority, the technician (staff, or an outside name) and notes; it may
 * take the asset down at once (`takeDown`: a downtime from now, or `downFrom`, until the close). Closed with its cost (0 or
 * more) and how it was paid: a cost above 0 writes an `asset_maintenance_costs` row and enqueues its posting in the same
 * transaction (the accounting job posts it after the commit: Dr repairs and maintenance / Cr cash, bank or payable). The close
 * ends the ticket's open downtimes and, for a ticket made from a planned service, moves the plan's next due day on. A reopen
 * puts it back to open and takes the cost back (a reversal row, posted the same way); a cancel (only while open) cancels its
 * downtimes. Never deleted.
 *
 * BT Wave 2 Lane H3 (D-785): a ticket says whether the asset's warranty covers the day it was opened (`underWarranty`, with the
 * provider), and carries the notes of its open downtimes (`downNotes`: bookings already made on the linked resource, a hotel
 * room it could not take out of order and why). The technician is picked from the staff (`technicianId`,
 * technicians.ts `technicianChoices`) or typed by name.
 */

export interface TicketView {
  id: string;
  number: string;
  assetId: string;
  assetName: string;
  assetNumber: string;
  locationId: string | null;
  locationName: string | null;
  status: MaintenanceTicketStatus;
  priority: MaintenancePriority;
  title: string;
  problem: string | null;
  technicianId: string | null;
  technicianName: string | null;
  /** The staff member's name, else the outside technician's. */
  technician: string | null;
  notes: string | null;
  servicePlanId: string | null;
  cost: number;
  paidWith: MaintenancePaidWith | null;
  vendorName: string | null;
  openedBy: string | null;
  openedAt: string;
  closedAt: string | null;
  closeNote: string | null;
  reopenCount: number;
  cancelledAt: string | null;
  can: { close: boolean; reopen: boolean; cancel: boolean; edit: boolean };
  /** BT H3 (D-785): the asset's active warranty covers the day the ticket was opened. */
  underWarranty: boolean;
  warrantyProvider: string | null;
  /** BT H3 (D-785): the notes of the ticket's open downtimes (what they found in their way, listed not moved). */
  downNotes: DowntimeNote[];
}

export interface TicketCostView {
  id: string;
  kind: "cost" | "reversal";
  amount: number;
  paidWith: MaintenancePaidWith;
  vendorName: string | null;
  posted: boolean;
  at: string;
}

export interface TicketDetail extends TicketView {
  downtimes: DowntimeView[];
  costs: TicketCostView[];
}

async function ticketViews(where: SQL | undefined, executor: Executor, limit = 200): Promise<TicketView[]> {
  const rows = await executor
    .select({ ticket: assetMaintenanceTickets, assetName: fixedAssets.name, assetNumber: fixedAssets.number, locationName: locations.name, staffName: staff.name })
    .from(assetMaintenanceTickets)
    .innerJoin(fixedAssets, eq(fixedAssets._id, assetMaintenanceTickets.assetId))
    .leftJoin(locations, eq(locations._id, assetMaintenanceTickets.locationId))
    .leftJoin(staff, eq(staff.id, assetMaintenanceTickets.technicianId))
    .where(where)
    .orderBy(desc(assetMaintenanceTickets.createdAt))
    .limit(limit);
  const warranties = await warrantiesOf(rows.map((row) => String(row.ticket.assetId)), executor);
  const ticketIds = rows.map((row) => row.ticket._id);
  const openDowns = ticketIds.length
    ? await executor.select({ ticketId: assetDowntimes.ticketId, notes: assetDowntimes.notes }).from(assetDowntimes).where(and(inArray(assetDowntimes.ticketId, ticketIds), eq(assetDowntimes.status, "open")))
    : [];
  const notesBy = new Map<string, DowntimeNote[]>();
  for (const row of openDowns) notesBy.set(String(row.ticketId), [...(notesBy.get(String(row.ticketId)) ?? []), ...(row.notes ?? [])]);
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return rows.map(({ ticket, assetName, assetNumber, locationName, staffName }) => ({
    id: String(ticket._id),
    number: ticket.number,
    assetId: String(ticket.assetId),
    assetName,
    assetNumber,
    locationId: ticket.locationId ? String(ticket.locationId) : null,
    locationName: locationName ?? null,
    status: ticket.status,
    priority: ticket.priority,
    title: ticket.title,
    problem: ticket.problem ?? null,
    technicianId: ticket.technicianId ? String(ticket.technicianId) : null,
    technicianName: ticket.technicianName ?? null,
    technician: staffName ?? ticket.technicianName ?? null,
    notes: ticket.notes ?? null,
    servicePlanId: ticket.servicePlanId ? String(ticket.servicePlanId) : null,
    cost: Number(ticket.cost),
    paidWith: ticket.paidWith ?? null,
    vendorName: ticket.vendorName ?? null,
    openedBy: ticket.openedBy ? String(ticket.openedBy) : null,
    openedAt: ticket.createdAt.toISOString(),
    closedAt: ticket.closedAt ? ticket.closedAt.toISOString() : null,
    closeNote: ticket.closeNote ?? null,
    reopenCount: ticket.reopenCount,
    cancelledAt: ticket.cancelledAt ? ticket.cancelledAt.toISOString() : null,
    can: ticketMoves(ticket.status),
    underWarranty: coveredOn(warranties.get(String(ticket.assetId)), businessDay(ticket.createdAt, timeZone)),
    warrantyProvider: warranties.get(String(ticket.assetId))?.provider ?? null,
    downNotes: notesBy.get(String(ticket._id)) ?? [],
  }));
}

export interface TicketQuery {
  status?: MaintenanceTicketStatus | "any" | null;
  assetId?: string | null;
  locationId?: string | null;
  search?: string | null;
  limit?: number | null;
}

/** The tickets, newest first (open by default), in the asker's branches. */
export async function listTickets(query: TicketQuery, viewer: { scope: MaintenanceActor["scope"] }): Promise<TicketView[]> {
  const where: SQL[] = [];
  const status = query.status ?? "open";
  if (status !== "any") where.push(eq(assetMaintenanceTickets.status, status));
  if (query.assetId && isValidId(query.assetId)) where.push(eq(assetMaintenanceTickets.assetId, query.assetId.toLowerCase()));
  if (query.locationId && isValidId(query.locationId)) where.push(eq(assetMaintenanceTickets.locationId, query.locationId.toLowerCase()));
  const search = (query.search ?? "").trim();
  if (search) {
    const pattern = `%${search.replace(/[%_\\]/g, (match) => `\\${match}`)}%`;
    where.push(or(ilike(assetMaintenanceTickets.number, pattern), ilike(assetMaintenanceTickets.title, pattern), ilike(fixedAssets.name, pattern))!);
  }
  if (viewer.scope.locationIds !== null) {
    const branches = viewer.scope.locationIds.length ? viewer.scope.locationIds : ["000000000000000000000000"];
    where.push(or(isNull(assetMaintenanceTickets.locationId), inArray(assetMaintenanceTickets.locationId, [...branches]))!);
  }
  const limit = Math.min(Math.max(Math.trunc(query.limit ?? 200), 1), 500);
  return ticketViews(where.length ? and(...where) : undefined, db, limit);
}

async function ticketById(ticketId: string, viewer: { scope: MaintenanceActor["scope"] }, executor: Executor): Promise<TicketView> {
  if (!isValidId(ticketId)) throw new NotFoundError("Ticket");
  const [view] = await ticketViews(eq(assetMaintenanceTickets._id, ticketId.toLowerCase()), executor, 1);
  if (!view || !inScope(viewer.scope, view.locationId)) throw new NotFoundError("Ticket");
  return view;
}

/** A ticket with its downtimes and cost rows. */
export async function readTicket(ticketId: string, viewer: { scope: MaintenanceActor["scope"] }): Promise<TicketDetail> {
  const ticket = await ticketById(ticketId, viewer, db);
  const [downtimes, costs] = await Promise.all([
    downtimesOfAsset(ticket.assetId, viewer).then((rows) => rows.filter((row) => row.ticketId === ticket.id)),
    db.select().from(assetMaintenanceCosts).where(eq(assetMaintenanceCosts.ticketId, ticket.id)).orderBy(asc(assetMaintenanceCosts.createdAt)),
  ]);
  return {
    ...ticket,
    downtimes,
    costs: costs.map((row) => ({ id: String(row._id), kind: row.kind, amount: Number(row.amount), paidWith: row.paidWith, vendorName: row.vendorName ?? null, posted: row.postedAt !== null, at: row.createdAt.toISOString() })),
  };
}

async function checkTechnician(technicianId: string | null | undefined, executor: Executor): Promise<string | null> {
  if (!technicianId) return null;
  if (!isValidId(technicianId)) throw new ValidationError({ technicianId: ["Not one of the staff"] });
  const [row] = await executor.select({ id: staff.id }).from(staff).where(eq(staff.id, technicianId.toLowerCase())).limit(1);
  if (!row) throw new ValidationError({ technicianId: ["Not one of the staff"] });
  return String(row.id);
}

/** Opens a ticket (see the module comment). */
export async function openTicket(input: TicketInput, actor: MaintenanceActor): Promise<TicketView> {
  await assertMaintenanceOn();
  const problems = ticketProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const requestKey = textOrNull(input.requestKey, 100);
  if (requestKey) {
    const [done] = await db.select({ id: assetMaintenanceTickets._id }).from(assetMaintenanceTickets).where(eq(assetMaintenanceTickets.requestKey, requestKey)).limit(1);
    if (done) return ticketById(String(done.id), actor, db);
  }
  const id = await withTransaction("assetMaintenance.ticket.open", async (tx: Tx) => {
    const asset = await readAsset(input.assetId, actor, tx, { forWork: true });
    let servicePlanId: string | null = null;
    if (input.servicePlanId) {
      if (!isValidId(input.servicePlanId)) throw new ValidationError({ servicePlanId: ["Planned service not found"] });
      const [plan] = await tx.select({ id: assetServicePlans._id, assetId: assetServicePlans.assetId }).from(assetServicePlans).where(eq(assetServicePlans._id, input.servicePlanId.toLowerCase())).limit(1);
      if (!plan || String(plan.assetId) !== asset.id) throw new ValidationError({ servicePlanId: ["Planned service not found"] });
      servicePlanId = String(plan.id);
    }
    const ticketId = newId();
    const number = await nextDocumentNumber({ kind: "assetMaintenance", prefix: TICKET_PREFIX, seedFrom: { column: assetMaintenanceTickets.number }, tx });
    await tx.insert(assetMaintenanceTickets).values({
      _id: ticketId,
      number,
      assetId: asset.id,
      locationId: asset.locationId,
      status: "open",
      priority: isPriority(input.priority) ? input.priority : "normal",
      title: input.title.trim().slice(0, 200),
      problem: textOrNull(input.problem, 2000),
      technicianId: await checkTechnician(input.technicianId, tx),
      technicianName: textOrNull(input.technicianName, 200),
      notes: textOrNull(input.notes, 4000),
      servicePlanId,
      openedBy: actor.userId,
      requestKey,
    });
    if (input.takeDown) {
      const startsAt = input.downFrom ? new Date(Date.parse(input.downFrom)) : new Date();
      const endsAt = input.downUntil ? new Date(Date.parse(input.downUntil)) : null;
      await openDowntimeInTx(tx, { assetId: asset.id, startsAt, endsAt, reason: input.title, ticketId }, actor);
    }
    return ticketId;
  });
  return ticketById(id, actor, db);
}

async function lockTicket(tx: Tx, ticketId: string, actor: MaintenanceActor): Promise<typeof assetMaintenanceTickets.$inferSelect> {
  if (!isValidId(ticketId)) throw new NotFoundError("Ticket");
  const [row] = await tx.select().from(assetMaintenanceTickets).where(eq(assetMaintenanceTickets._id, ticketId.toLowerCase())).for("update").limit(1);
  if (!row || !inScope(actor.scope, row.locationId ? String(row.locationId) : null)) throw new NotFoundError("Ticket");
  return row;
}

/** Edits an open ticket's words, priority and technician. */
export async function updateTicket(ticketId: string, input: Partial<Pick<TicketInput, "title" | "problem" | "priority" | "technicianId" | "technicianName" | "notes">>, actor: MaintenanceActor): Promise<TicketView> {
  await assertMaintenanceOn();
  await withTransaction("assetMaintenance.ticket.update", async (tx: Tx) => {
    const row = await lockTicket(tx, ticketId, actor);
    if (!ticketMoves(row.status).edit) throw new ConflictError(`A ${row.status} ticket is not edited`);
    const merged = { title: input.title ?? row.title, problem: input.problem === undefined ? row.problem : input.problem, priority: input.priority ?? row.priority, notes: input.notes === undefined ? row.notes : input.notes, technicianName: input.technicianName === undefined ? row.technicianName : input.technicianName };
    const problems = ticketProblems(merged);
    if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    await tx
      .update(assetMaintenanceTickets)
      .set({
        title: merged.title.trim().slice(0, 200),
        problem: textOrNull(merged.problem, 2000),
        priority: isPriority(merged.priority) ? merged.priority : row.priority,
        notes: textOrNull(merged.notes, 4000),
        technicianName: textOrNull(merged.technicianName, 200),
        technicianId: input.technicianId === undefined ? row.technicianId : await checkTechnician(input.technicianId, tx),
        updatedAt: new Date(),
      })
      .where(eq(assetMaintenanceTickets._id, row._id));
  });
  return ticketById(ticketId, actor, db);
}

/** Closes an open ticket with its cost (see the module comment). */
export async function closeTicket(ticketId: string, input: TicketCloseInput, actor: MaintenanceActor): Promise<TicketView> {
  await assertMaintenanceOn();
  const problems = closeProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const today = await todayOfShop();
  await withTransaction("assetMaintenance.ticket.close", async (tx: Tx) => {
    const row = await lockTicket(tx, ticketId, actor);
    if (!ticketMoves(row.status).close) throw new ConflictError(`The ticket is ${row.status}`);
    const cost = Math.round(Number(input.cost) * 10_000) / 10_000;
    const paidWith = cost > 0 ? (input.paidWith as MaintenancePaidWith) : null;
    const vendorName = textOrNull(input.vendorName, 200);
    const now = new Date();
    await tx
      .update(assetMaintenanceTickets)
      .set({ status: "closed", cost, paidWith, vendorName, closedAt: now, closedBy: actor.userId, closeNote: textOrNull(input.closeNote, 1000), updatedAt: now })
      .where(eq(assetMaintenanceTickets._id, row._id));
    if (cost > 0) {
      const costId = newId();
      await tx.insert(assetMaintenanceCosts).values({ _id: costId, ticketId: row._id, assetId: row.assetId, kind: "cost", amount: cost, paidWith: paidWith!, locationId: row.locationId, vendorName, createdBy: actor.userId });
      await enqueueAccountingPost(tx, ASSET_MAINTENANCE_EVENT, costId);
    }
    if (input.endDowntime !== false) await endTicketDowntimesInTx(tx, String(row._id), actor);
    if (row.servicePlanId) {
      const [plan] = await tx.select().from(assetServicePlans).where(eq(assetServicePlans._id, row.servicePlanId)).for("update").limit(1);
      if (plan && plan.status !== "ended") await tx.update(assetServicePlans).set({ lastDoneDay: today, nextDueDay: nextDueAfter(today, plan.everyDays), updatedAt: now }).where(eq(assetServicePlans._id, plan._id));
    }
  });
  return ticketById(ticketId, actor, db);
}

/** Reopens a closed ticket: open again, its cost taken back (a reversal row posted after the commit). */
export async function reopenTicket(ticketId: string, input: { reason?: string | null }, actor: MaintenanceActor): Promise<TicketView> {
  await assertMaintenanceOn();
  await withTransaction("assetMaintenance.ticket.reopen", async (tx: Tx) => {
    const row = await lockTicket(tx, ticketId, actor);
    if (!ticketMoves(row.status).reopen) throw new ConflictError(`The ticket is ${row.status}`);
    const now = new Date();
    const reason = textOrNull(input.reason, 500);
    await tx
      .update(assetMaintenanceTickets)
      .set({
        status: "open",
        closedAt: null,
        closedBy: null,
        cost: 0,
        paidWith: null,
        reopenCount: sql`${assetMaintenanceTickets.reopenCount} + 1`,
        notes: reason ? textOrNull([row.notes, `Reopened: ${reason}`].filter(Boolean).join("\n"), 4000) : row.notes,
        updatedAt: now,
      })
      .where(eq(assetMaintenanceTickets._id, row._id));
    const costs = await tx.select().from(assetMaintenanceCosts).where(eq(assetMaintenanceCosts.ticketId, row._id)).orderBy(asc(assetMaintenanceCosts.createdAt));
    const reversed = new Set(costs.filter((cost) => cost.kind === "reversal").map((cost) => String(cost.reversesId)));
    for (const cost of costs) {
      if (cost.kind !== "cost" || reversed.has(String(cost._id))) continue;
      const reversalId = newId();
      await tx.insert(assetMaintenanceCosts).values({ _id: reversalId, ticketId: row._id, assetId: row.assetId, kind: "reversal", amount: cost.amount, paidWith: cost.paidWith, locationId: cost.locationId, reversesId: cost._id, vendorName: cost.vendorName, createdBy: actor.userId });
      await enqueueAccountingPost(tx, ASSET_MAINTENANCE_EVENT, reversalId);
    }
  });
  return ticketById(ticketId, actor, db);
}

/** Cancels an open ticket (entered by mistake, or not needed); its downtimes are cancelled. */
export async function cancelTicket(ticketId: string, input: { reason?: string | null }, actor: MaintenanceActor): Promise<TicketView> {
  await assertMaintenanceOn();
  await withTransaction("assetMaintenance.ticket.cancel", async (tx: Tx) => {
    const row = await lockTicket(tx, ticketId, actor);
    if (!ticketMoves(row.status).cancel) throw new ConflictError(`The ticket is ${row.status}`);
    const now = new Date();
    const reason = textOrNull(input.reason, 500);
    await tx
      .update(assetMaintenanceTickets)
      .set({ status: "cancelled", cancelledAt: now, cancelledBy: actor.userId, notes: reason ? textOrNull([row.notes, `Cancelled: ${reason}`].filter(Boolean).join("\n"), 4000) : row.notes, updatedAt: now })
      .where(eq(assetMaintenanceTickets._id, row._id));
    await endTicketDowntimesInTx(tx, String(row._id), actor, true);
  });
  return ticketById(ticketId, actor, db);
}

/** An asset's tickets (its service history), newest first. */
export async function ticketsOfAsset(assetId: string, viewer: { scope: MaintenanceActor["scope"] }): Promise<TicketView[]> {
  const asset = await readAsset(assetId, viewer);
  return ticketViews(eq(assetMaintenanceTickets.assetId, asset.id), db, 500);
}
