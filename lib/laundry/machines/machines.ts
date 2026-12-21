import { and, asc, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { laundryBatches, laundryMachines, locations, type LaundryMachineType, type LaundryRowStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { roundQuantity } from "@/lib/till-core/money";
import { canAccessLocation } from "../../access/scope";
import { AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { assetAvailability, equipmentDown, type DowntimeView } from "../../asset-maintenance/asset-downtime";
import { listMaintainedAssets } from "../../asset-maintenance/maintenance-overview";
import { readAsset, type MaintenanceActor } from "../../asset-maintenance/maintenance-store";
import { openTicket, ticketsOfAsset, type TicketView } from "../../asset-maintenance/maintenance-tickets";
import { audit } from "../../audit";
import type { JobActor } from "../../service-jobs/job-actor";
import { clean, failIf, idOrNotFound, idOrNull, mayDo, problemsBag, requireKey, textOrNull } from "../laundry-access";
import { isMachineType } from "./machine-rules";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Machine register"): a laundry's machines on accounting's fixed assets (no second
 * asset register). A machine names its asset (one active machine per asset), its type (wash, dry, dry clean, press, iron),
 * its capacity in kg and its branch (the asset's, else chosen). Settings, routes and packages are `jobs.manage`'s, and so is
 * the register.
 *
 * Down or not, tickets and the downtime are Lane S's asset maintenance (core/asset-maintenance, D-778): this file calls its
 * functions and never writes its tables. A breakdown opens a Lane S ticket with `takeDown` (the machine is down from now
 * until the ticket closes), so the batch screen shows it down and a batch is refused on it (wash-batches.ts asks
 * `assetAvailability`). Reporting a breakdown is `jobs.update`'s (the operator at the machine) as well as the maintenance
 * key's; the ticket's close and cost stay in Inventory → Maintenance.
 */

export interface MachineView {
  id: string;
  assetId: string;
  assetNumber: string;
  name: string;
  machineType: LaundryMachineType;
  capacityKg: number | null;
  locationId: string;
  locationName: string | null;
  note: string | null;
  status: LaundryRowStatus;
  /** Lane S: no downtime covers now and the asset is active. */
  available: boolean;
  /** Why not: the downtime (a breakdown's ticket) or the asset's status. */
  downReason: string | null;
  downSince: string | null;
  ticketNumber: string | null;
  /** The batch running in it now, when one is. */
  runningBatch: string | null;
}

type MachineRow = typeof laundryMachines.$inferSelect;

export const maintenanceActorOf = (actor: JobActor): MaintenanceActor => ({ userId: actor.operator.id, name: actor.operator.name, scope: actor.scope });

async function machineViews(rows: readonly MachineRow[], actor: JobActor, executor: Executor = getDb()): Promise<MachineView[]> {
  if (rows.length === 0) return [];
  const viewer = { scope: actor.scope };
  const [assets, places, running, down] = await Promise.all([
    listMaintainedAssets({}, viewer),
    executor.select({ id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, [...new Set(rows.map((row) => row.locationId))])),
    executor
      .select({ machineId: laundryBatches.machineId, number: laundryBatches.number })
      .from(laundryBatches)
      .where(and(inArray(laundryBatches.machineId, rows.map((row) => row._id)), eq(laundryBatches.status, "running"))),
    equipmentDown({}, viewer),
  ]);
  const assetBy = new Map(assets.map((asset) => [asset.id, asset]));
  const placeBy = new Map(places.map((place) => [place.id, place.name]));
  const runningBy = new Map(running.map((row) => [String(row.machineId), row.number]));
  const downBy = new Map<string, DowntimeView>();
  for (const downtime of down) if (!downBy.has(downtime.assetId)) downBy.set(downtime.assetId, downtime);
  return rows.map((row) => {
    const asset = assetBy.get(row.assetId);
    const downtime = downBy.get(row.assetId) ?? null;
    // An asset no longer listed (disposed or voided) cannot be used either.
    const gone = !asset;
    return {
      id: row._id,
      assetId: row.assetId,
      assetNumber: asset?.number ?? "",
      name: row.name,
      machineType: row.machineType,
      capacityKg: row.capacityKg === null ? null : Number(row.capacityKg),
      locationId: row.locationId,
      locationName: placeBy.get(row.locationId) ?? null,
      note: row.note ?? null,
      status: row.status,
      available: row.status === "active" && !gone && !downtime,
      downReason: downtime ? downtime.reason : gone ? "The asset is disposed or voided" : null,
      downSince: downtime ? downtime.startsAt : null,
      ticketNumber: downtime?.ticketNumber ?? null,
      runningBatch: runningBy.get(row._id) ?? null,
    };
  });
}

export async function listMachines(query: { locationId?: string | null; machineType?: LaundryMachineType | null; includeArchived?: boolean }, actor: JobActor): Promise<MachineView[]> {
  const conditions = [];
  if (!query.includeArchived) conditions.push(eq(laundryMachines.status, "active"));
  if (query.locationId) conditions.push(eq(laundryMachines.locationId, idOrNotFound(query.locationId, "Branch")));
  if (query.machineType) conditions.push(eq(laundryMachines.machineType, query.machineType));
  const rows = await getDb()
    .select()
    .from(laundryMachines)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(laundryMachines.name))
    .limit(500);
  return machineViews(rows.filter((row) => canAccessLocation(actor.scope, row.locationId)), actor);
}

/** One machine, in the actor's branches (else not found). */
export async function readMachineRow(id: string, actor: JobActor, executor: Executor = getDb()): Promise<MachineRow> {
  const [row] = await executor.select().from(laundryMachines).where(eq(laundryMachines._id, idOrNotFound(id, "Machine"))).limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Machine");
  return row;
}

export interface MachineDetail extends MachineView {
  tickets: TicketView[];
}

export async function readMachine(id: string, actor: JobActor): Promise<MachineDetail> {
  const row = await readMachineRow(id, actor);
  const [view] = await machineViews([row], actor);
  const tickets = await ticketsOfAsset(row.assetId, { scope: actor.scope }).catch(() => []);
  return { ...view!, tickets };
}

export interface MachineInput {
  assetId: string;
  name?: string | null;
  machineType: LaundryMachineType;
  capacityKg?: number | null;
  locationId?: string | null;
  note?: string | null;
}

function capacityOf(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 10_000) return undefined;
  return roundQuantity(n);
}

/** Add a machine to the register, or change one (its asset stays). */
export async function saveMachine(idValue: string | null, input: MachineInput, actor: JobActor): Promise<MachineView> {
  requireKey(actor, "jobs.manage", "The machine register needs access to the service counter's settings");
  const { problems, add } = problemsBag();
  if (!isMachineType(input.machineType)) add("machineType", "Wash, dry, dry clean, press or iron");
  const capacity = capacityOf(input.capacityKg);
  if (capacity === undefined) add("capacityKg", "A weight in kg above 0, or empty");
  failIf(problems);
  const id = idValue ? idOrNotFound(idValue, "Machine") : null;
  const assetId = idOrNotFound(input.assetId, "Asset");
  const chosenLocation = idOrNull(input.locationId, "locationId");
  try {
    const savedId = await withTransaction("laundry.machine.save", async (tx) => {
      // Lane S's read: the asset in the actor's scope, active (a disposed or voided asset takes no work).
      const asset = await readAsset(assetId, { scope: actor.scope }, tx, { forWork: true });
      const locationId = asset.locationId ?? chosenLocation;
      if (!locationId) throw new ValidationError({ locationId: ["The asset belongs to the whole business: choose the branch the machine is at"] });
      if (!canAccessLocation(actor.scope, locationId)) throw new ValidationError({ locationId: ["Choose a branch you work at"] });
      const values = {
        assetId: asset.id,
        locationId,
        name: (clean(input.name) || asset.name).slice(0, 120),
        machineType: input.machineType,
        capacityKg: capacity ?? null,
        note: textOrNull(input.note, 500),
        updatedAt: new Date(),
      };
      if (id) {
        const row = await readMachineRow(id, actor, tx);
        if (row.assetId !== asset.id) throw new ValidationError({ assetId: ["A machine keeps its asset: archive it and add the other asset"] });
        await tx.update(laundryMachines).set(values).where(eq(laundryMachines._id, row._id));
        await audit(actor.audit, { action: "UPDATE", resource: "laundryMachine", resourceId: row._id, resourceName: values.name, changes: { after: { ...values, updatedAt: undefined } } }, { tx });
        return row._id;
      }
      const [made] = await tx.insert(laundryMachines).values(values).returning({ id: laundryMachines._id });
      await audit(actor.audit, { action: "CREATE", resource: "laundryMachine", resourceId: made!.id, resourceName: values.name, changes: { after: { asset: asset.number, machineType: values.machineType, capacityKg: values.capacityKg } } }, { tx });
      return made!.id;
    });
    return (await machineViews([await readMachineRow(savedId, actor)], actor))[0]!;
  } catch (error) {
    if (isUniqueViolation(error) && uniqueViolationConstraint(error) === "laundry_machines_asset_key") throw new ConflictError("This asset is already a machine of the register");
    throw error;
  }
}

/** Archive a machine (or bring it back); a machine with a running batch stays. */
export async function setMachineStatus(id: string, status: LaundryRowStatus, actor: JobActor): Promise<MachineView> {
  requireKey(actor, "jobs.manage", "The machine register needs access to the service counter's settings");
  if (status !== "active" && status !== "archived") throw new ValidationError({ status: ["Active or archived"] });
  try {
    await withTransaction("laundry.machine.status", async (tx) => {
      const row = await readMachineRow(id, actor, tx);
      if (status === "archived") {
        const [busy] = await tx.select({ number: laundryBatches.number }).from(laundryBatches).where(and(eq(laundryBatches.machineId, row._id), inArray(laundryBatches.status, ["open", "running"]))).limit(1);
        if (busy) throw new ConflictError(`Batch ${busy.number} is still in ${row.name}`);
      }
      await tx.update(laundryMachines).set({ status, updatedAt: new Date() }).where(eq(laundryMachines._id, row._id));
      await audit(actor.audit, { action: "UPDATE", resource: "laundryMachine", resourceId: row._id, resourceName: row.name, changes: { after: { status } } }, { tx });
    });
  } catch (error) {
    if (isUniqueViolation(error) && uniqueViolationConstraint(error) === "laundry_machines_asset_key") throw new ConflictError("This asset is already a machine of the register");
    throw error;
  }
  return (await machineViews([await readMachineRow(id, actor)], actor))[0]!;
}

/**
 * A breakdown: a Lane S ticket for the machine's asset, taking it down from now until the ticket closes. A retry with the
 * same key answers the same ticket.
 */
export async function reportBreakdown(id: string, input: { problem: string; priority?: "low" | "normal" | "high" | "urgent"; technicianName?: string | null; requestKey: string }, actor: JobActor): Promise<{ machine: MachineView; ticket: TicketView }> {
  if (!mayDo(actor, "jobs.update") && !mayDo(actor, "inventory.maintenance")) throw new AuthorizationError("Reporting a breakdown needs access to update jobs or to maintenance");
  const problem = clean(input.problem).slice(0, 2000);
  if (!problem) throw new ValidationError({ problem: ["Say what is wrong"] });
  const requestKey = clean(input.requestKey).slice(0, 80);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  const row = await readMachineRow(id, actor);
  const ticket = await openTicket(
    {
      assetId: row.assetId,
      title: `${row.name}: breakdown`.slice(0, 200),
      problem,
      priority: input.priority ?? "high",
      technicianName: input.technicianName ?? null,
      takeDown: true,
      requestKey: `laundry-machine:${row._id}:${requestKey}`,
    },
    maintenanceActorOf(actor),
  );
  return { machine: (await machineViews([row], actor))[0]!, ticket };
}

/** Lane S's word on the machine at `at`: available or the reason it is not. */
export async function machineAvailability(row: MachineRow, at: Date, actor: JobActor): Promise<{ available: boolean; reason: string | null }> {
  if (row.status !== "active") return { available: false, reason: `${row.name} is archived` };
  const answer = await assetAvailability(row.assetId, at, { scope: actor.scope });
  if (answer.available) return { available: true, reason: null };
  if (answer.reason === "down") return { available: false, reason: `${row.name} is down${answer.downtime ? `: ${answer.downtime.reason}` : ""}` };
  return { available: false, reason: `${row.name}'s asset is ${answer.reason}` };
}

/** The fixed assets that may become machines: active, in the actor's branches, not already a machine. */
export async function machineAssetChoices(actor: JobActor): Promise<Array<{ id: string; number: string; name: string; locationId: string | null; locationName: string | null }>> {
  const [assets, taken] = await Promise.all([
    listMaintainedAssets({}, { scope: actor.scope }),
    getDb().select({ assetId: laundryMachines.assetId }).from(laundryMachines).where(eq(laundryMachines.status, "active")),
  ]);
  const used = new Set(taken.map((row) => row.assetId));
  return assets.filter((asset) => !used.has(asset.id)).map((asset) => ({ id: asset.id, number: asset.number, name: asset.name, locationId: asset.locationId, locationName: asset.locationName }));
}
