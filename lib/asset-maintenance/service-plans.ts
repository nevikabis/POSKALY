import { and, asc, eq, inArray, lte, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { assetMaintenanceTickets, assetServicePlans, fixedAssets, locations, type ServicePlanStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "../api/errors";
import { isValidId, newId } from "../ids";
import { addDays, dueState, isDay, planProblems, SERVICE_PLAN_STATUSES, type DueState } from "./maintenance-rules";
import { assertMaintenanceOn, inScope, readAsset, textOrNull, todayOfShop, type MaintenanceActor } from "./maintenance-store";
import { openTicket, readTicket, type TicketView } from "./maintenance-tickets";

/**
 * BT Wave 1 Lane S (D-778): planned service by days. A plan on an asset says what is done and every how many days; its next
 * due day starts at the day it starts (today unless named) and moves on to the close day plus the interval each time a ticket
 * made from it closes (maintenance-tickets.ts). `duePlans` lists what is overdue or due within a week; a ticket is made from
 * a plan with `ticketFromPlan` (one open ticket per plan: a second call answers the open one). Paused plans are not due;
 * ended ones are kept for the history.
 */

export interface ServicePlanView {
  id: string;
  assetId: string;
  assetName: string;
  assetNumber: string;
  locationId: string | null;
  locationName: string | null;
  title: string;
  everyDays: number;
  lastDoneDay: string | null;
  nextDueDay: string;
  status: ServicePlanStatus;
  note: string | null;
  /** Against the shop's today (paused or ended: null). */
  due: DueState | null;
  /** The plan's open ticket, when one is open. */
  openTicketId: string | null;
}

async function planViews(where: SQL | undefined, executor: Executor, today: string, limit = 500): Promise<ServicePlanView[]> {
  const rows = await executor
    .select({ plan: assetServicePlans, assetName: fixedAssets.name, assetNumber: fixedAssets.number, locationId: fixedAssets.locationId, locationName: locations.name })
    .from(assetServicePlans)
    .innerJoin(fixedAssets, eq(fixedAssets._id, assetServicePlans.assetId))
    .leftJoin(locations, eq(locations._id, fixedAssets.locationId))
    .where(where)
    .orderBy(asc(assetServicePlans.nextDueDay))
    .limit(limit);
  const ids = rows.map((row) => row.plan._id);
  const open = ids.length
    ? await executor
        .select({ id: assetMaintenanceTickets._id, planId: assetMaintenanceTickets.servicePlanId })
        .from(assetMaintenanceTickets)
        .where(and(inArray(assetMaintenanceTickets.servicePlanId, ids), eq(assetMaintenanceTickets.status, "open")))
    : [];
  const openByPlan = new Map(open.map((row) => [String(row.planId), String(row.id)]));
  return rows.map(({ plan, assetName, assetNumber, locationId, locationName }) => ({
    id: String(plan._id),
    assetId: String(plan.assetId),
    assetName,
    assetNumber,
    locationId: locationId ? String(locationId) : null,
    locationName: locationName ?? null,
    title: plan.title,
    everyDays: plan.everyDays,
    lastDoneDay: plan.lastDoneDay ?? null,
    nextDueDay: plan.nextDueDay,
    status: plan.status,
    note: plan.note ?? null,
    due: plan.status === "active" ? dueState(plan.nextDueDay, today) : null,
    openTicketId: openByPlan.get(String(plan._id)) ?? null,
  }));
}

export interface ServicePlanInput {
  assetId: string;
  title: string;
  everyDays: number;
  /** The first due day (today when absent). */
  startDay?: string | null;
  note?: string | null;
}

export async function createServicePlan(input: ServicePlanInput, actor: MaintenanceActor): Promise<ServicePlanView> {
  await assertMaintenanceOn();
  const problems = planProblems(input);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const today = await todayOfShop();
  const id = await withTransaction("assetMaintenance.plan.create", async (tx: Tx) => {
    const asset = await readAsset(input.assetId, actor, tx, { forWork: true });
    const planId = newId();
    await tx.insert(assetServicePlans).values({
      _id: planId,
      assetId: asset.id,
      title: input.title.trim().slice(0, 200),
      everyDays: Math.trunc(input.everyDays),
      nextDueDay: input.startDay && isDay(input.startDay) ? input.startDay : today,
      status: "active",
      note: textOrNull(input.note, 500),
      createdBy: actor.userId,
    });
    return planId;
  });
  return readServicePlan(id, actor);
}

export async function readServicePlan(planId: string, viewer: { scope: MaintenanceActor["scope"] }): Promise<ServicePlanView> {
  if (!isValidId(planId)) throw new NotFoundError("Planned service");
  const [view] = await planViews(eq(assetServicePlans._id, planId.toLowerCase()), db, await todayOfShop(), 1);
  if (!view || !inScope(viewer.scope, view.locationId)) throw new NotFoundError("Planned service");
  return view;
}

/** Edits a plan: its words, interval (the next due day moves with it from the last done day), next due day, or status. */
export async function updateServicePlan(
  planId: string,
  input: { title?: string; everyDays?: number; nextDueDay?: string | null; status?: ServicePlanStatus; note?: string | null },
  actor: MaintenanceActor,
): Promise<ServicePlanView> {
  await assertMaintenanceOn();
  if (input.status !== undefined && !(SERVICE_PLAN_STATUSES as readonly string[]).includes(input.status)) throw new ValidationError({ status: ["Active, paused or ended"] });
  if (input.nextDueDay !== undefined && input.nextDueDay !== null && !isDay(input.nextDueDay)) throw new ValidationError({ nextDueDay: ["A day as YYYY-MM-DD"] });
  await withTransaction("assetMaintenance.plan.update", async (tx: Tx) => {
    const current = await readServicePlan(planId, actor);
    const title = input.title ?? current.title;
    const everyDays = input.everyDays ?? current.everyDays;
    const problems = planProblems({ title, everyDays });
    if (Object.keys(problems).length > 0) throw new ValidationError(problems);
    const nextDueDay = input.nextDueDay ?? (everyDays !== current.everyDays && current.lastDoneDay ? addDays(current.lastDoneDay, everyDays) : current.nextDueDay);
    await tx
      .update(assetServicePlans)
      .set({ title: title.trim().slice(0, 200), everyDays: Math.trunc(everyDays), nextDueDay, status: input.status ?? current.status, note: input.note === undefined ? current.note : textOrNull(input.note, 500), updatedAt: new Date() })
      .where(eq(assetServicePlans._id, current.id));
  });
  return readServicePlan(planId, actor);
}

/** An asset's plans (every status), soonest due first. */
export async function plansOfAsset(assetId: string, viewer: { scope: MaintenanceActor["scope"] }): Promise<ServicePlanView[]> {
  const asset = await readAsset(assetId, viewer);
  return planViews(eq(assetServicePlans.assetId, asset.id), db, await todayOfShop());
}

/** The active plans overdue or due within `soonDays` (7), in the asker's branches, soonest first. */
export async function duePlans(viewer: { scope: MaintenanceActor["scope"] }, options: { soonDays?: number; locationId?: string | null } = {}): Promise<ServicePlanView[]> {
  const today = await todayOfShop();
  const horizon = addDays(today, Math.min(Math.max(Math.trunc(options.soonDays ?? 7), 0), 365));
  const rows = await planViews(and(eq(assetServicePlans.status, "active"), lte(assetServicePlans.nextDueDay, horizon)), db, today);
  const locationId = options.locationId && isValidId(options.locationId) ? options.locationId.toLowerCase() : null;
  return rows.filter((row) => inScope(viewer.scope, row.locationId) && (!locationId || row.locationId === locationId));
}

/** Opens the plan's ticket (or answers the one already open). */
export async function ticketFromPlan(planId: string, input: { technicianId?: string | null; technicianName?: string | null; takeDown?: boolean }, actor: MaintenanceActor): Promise<TicketView> {
  const plan = await readServicePlan(planId, actor);
  if (plan.status !== "active") throw new ValidationError({ planId: [`The planned service is ${plan.status}`] });
  if (plan.openTicketId) return readTicket(plan.openTicketId, actor);
  return openTicket(
    {
      assetId: plan.assetId,
      title: plan.title,
      problem: plan.note,
      priority: plan.due === "overdue" ? "high" : "normal",
      technicianId: input.technicianId ?? null,
      technicianName: input.technicianName ?? null,
      servicePlanId: plan.id,
      takeDown: input.takeDown === true,
    },
    actor,
  );
}
