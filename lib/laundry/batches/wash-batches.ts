import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  laundryBatchChemicals,
  laundryBatches,
  laundryBatchGarments,
  laundryGarments,
  products,
  productVariants,
  LAUNDRY_BATCH_DEPARTMENTS,
  type LaundryBatchDepartment,
  type LaundryBatchStatus,
} from "@/lib/pg/schema";
import { inStockTransaction, withTransaction, type Tx } from "@/lib/pg/transaction";
import { roundQuantity } from "@/lib/till-core/money";
import { canAccessLocation } from "../../access/scope";
import { postStockAdjustmentSafely } from "../../accounting/post-events";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { recordAppliedAdjustment } from "../../inventory/adjustments";
import type { StockLedgerResult } from "../../inventory/stock-ledger";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import type { JobActor } from "../../service-jobs/job-actor";
import { recordJobEvent } from "../../service-jobs/job-events";
import { clean, idOrNotFound, requireKey, textOrNull } from "../laundry-access";
import { readLaundrySettings } from "../laundry-settings";
import { garmentViews, lockGarment, type GarmentView } from "../garments/garments";
import { moveInTx, sendBackInTx } from "../garments/garment-stages";
import { costPerGarment } from "../garments/garment-rules";
import { batchLoad, capacityRefusal, machineTypeRefusal } from "../machines/machine-rules";
import { machineAvailability, readMachineRow } from "../machines/machines";
import { costPer } from "../reports/report-rules";

/**
 * BT L Laundry (D-780, 11-laundry.md "Wash batch ও chemical costing"; the type-only feature `laundry.batches`): a machine
 * cycle. A batch (`WB-…`, numbered inside its transaction) is made at a branch for a department (wash, dry clean or dry)
 * from garments waiting in that department there; a garment is in one open or running batch at a time. Mixing a garment
 * whose colour may bleed with others is refused unless the person says they accept it.
 *
 *   open      garments can be changed; cancelled here, nothing happened;
 *   running   started: the chemicals used leave stock once, through the single stock writer, as one applied stock
 *             adjustment (`internal_use`, its source this batch), the cost the writer took them at is the batch's
 *             chemical cost; its journal posts after the commit (`stock_adjustment`: Dr the stock loss / Cr inventory);
 *   done      its garments move on to their route's next department (garment-stages.ts `moveInTx`, stamped with the batch);
 *   failed    its garments go back into the department for another pass (`rewash_count` + 1); the chemicals stay used
 *             (their cost is the failure's); `recoverBatch` makes the batch that re-runs them (one per failed batch).
 *
 * The program is the machine's ("Cotton 40°", "Delicates").
 *
 * BT L2 (D-783, "Machine register"): a batch names its machine of the register (`machine_id`; the text column keeps the
 * name as it was, and Wave 1's batches have only the text) and its load in kg (typed, else its garments' weights when every
 * one was weighed). Made, changed or started, it is refused on a machine of another branch or kind, over the machine's
 * capacity, while the machine is down (Lane S's `assetAvailability`: a breakdown's ticket took it down), or, at the start,
 * while another batch runs in it.
 */

export const BATCH_NUMBER_KIND = "laundry-batch";
export const BATCH_NUMBER_PREFIX = "WB-";
const CHEMICAL_REASON_NOTE = "Laundry chemicals";

export interface BatchChemicalView {
  id: string;
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  unitCost: number | null;
  lineCost: number;
}

export interface BatchView {
  id: string;
  number: string;
  locationId: string;
  department: LaundryBatchDepartment;
  machine: string | null;
  /** BT L2 (D-783): the machine of the register, and the load in kg. */
  machineId: string | null;
  loadKg: number | null;
  program: string | null;
  status: LaundryBatchStatus;
  startedAt: Date | null;
  endedAt: Date | null;
  chemicalCost: number;
  costPerGarment: number;
  /** The chemical cost per kg of the load (null: not weighed). */
  costPerKg: number | null;
  adjustmentId: string | null;
  failReason: string | null;
  recoveryBatchId: string | null;
  recoveryOfId: string | null;
  note: string | null;
  garmentCount: number;
  bleedRisk: boolean;
  garments: GarmentView[];
  chemicals: BatchChemicalView[];
  createdAt: Date;
}

type BatchRow = typeof laundryBatches.$inferSelect;

async function batchView(row: BatchRow): Promise<BatchView> {
  const db = getDb();
  const [links, chemicals] = await Promise.all([
    db.select({ garmentId: laundryBatchGarments.garmentId }).from(laundryBatchGarments).where(eq(laundryBatchGarments.batchId, row._id)),
    db.select().from(laundryBatchChemicals).where(eq(laundryBatchChemicals.batchId, row._id)).orderBy(asc(laundryBatchChemicals.createdAt)),
  ]);
  const garmentRows = links.length > 0 ? await db.select().from(laundryGarments).where(inArray(laundryGarments._id, links.map((link) => link.garmentId))).orderBy(asc(laundryGarments.number)) : [];
  const garments = await garmentViews(garmentRows);
  const chemicalCost = Number(row.chemicalCost);
  return {
    id: row._id,
    number: row.number,
    locationId: row.locationId,
    department: row.department,
    machine: row.machine ?? null,
    machineId: row.machineId ?? null,
    loadKg: row.loadKg === null || row.loadKg === undefined ? null : Number(row.loadKg),
    program: row.program ?? null,
    status: row.status,
    startedAt: row.startedAt ?? null,
    endedAt: row.endedAt ?? null,
    chemicalCost,
    costPerGarment: costPerGarment(chemicalCost, garments.length),
    costPerKg: row.loadKg === null || row.loadKg === undefined ? null : costPer(chemicalCost, Number(row.loadKg)),
    adjustmentId: row.adjustmentId ?? null,
    failReason: row.failReason ?? null,
    recoveryBatchId: row.recoveryBatchId ?? null,
    recoveryOfId: row.recoveryOfId ?? null,
    note: row.note ?? null,
    garmentCount: garments.length,
    bleedRisk: garments.length > 1 && garments.some((garment) => garment.bleedRisk),
    garments,
    chemicals: chemicals.map((chemical) => ({
      id: chemical._id,
      productId: chemical.productId,
      variantId: chemical.variantId ?? null,
      name: chemical.name,
      qty: Number(chemical.qty),
      unitCost: chemical.unitCost === null ? null : Number(chemical.unitCost),
      lineCost: Number(chemical.lineCost),
    })),
    createdAt: row.createdAt,
  };
}

async function lockBatch(tx: Tx, id: string, actor: JobActor): Promise<BatchRow> {
  const [row] = await tx.select().from(laundryBatches).where(eq(laundryBatches._id, idOrNotFound(id, "Batch"))).for("update").limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Batch");
  return row;
}

/** Check and lock the garments a batch takes: at its branch, in its department, in process, in no other live batch. */
async function takeGarments(tx: Tx, batch: { _id: string | null; locationId: string; department: LaundryBatchDepartment }, garmentIds: readonly string[], actor: JobActor, acceptBleedRisk: boolean) {
  const ids = [...new Set(garmentIds.map((id) => idOrNotFound(id, "Garment")))].sort();
  if (ids.length === 0) throw new ValidationError({ garmentIds: ["Choose the garments in the machine"] });
  if (ids.length > 300) throw new ValidationError({ garmentIds: ["At most 300 garments in a batch"] });
  const rows = [];
  for (const id of ids) {
    const garment = await lockGarment(tx, id, actor);
    if (garment.locationId !== batch.locationId) throw new ConflictError(`${garment.number} is at another branch`);
    if (garment.status !== "in_process" || garment.department !== batch.department) throw new ConflictError(`${garment.number} is not waiting in ${batch.department.replace("_", " ")}`);
    rows.push(garment);
  }
  const busy = await tx
    .select({ number: laundryGarments.number, batch: laundryBatches.number })
    .from(laundryBatchGarments)
    .innerJoin(laundryBatches, eq(laundryBatches._id, laundryBatchGarments.batchId))
    .innerJoin(laundryGarments, eq(laundryGarments._id, laundryBatchGarments.garmentId))
    .where(and(inArray(laundryBatchGarments.garmentId, ids), inArray(laundryBatches.status, ["open", "running"]), batch._id ? sql`${laundryBatches._id} <> ${batch._id}` : undefined))
    .limit(1);
  if (busy[0]) throw new ConflictError(`${busy[0].number} is already in batch ${busy[0].batch}`);
  if (rows.length > 1 && rows.some((row) => row.bleedRisk) && !acceptBleedRisk) {
    const risky = rows.filter((row) => row.bleedRisk).map((row) => row.number);
    throw new ConflictError(`Colour may bleed from ${risky.join(", ")}: wash it alone or accept the risk`, { bleedRisk: risky });
  }
  return rows;
}

/**
 * The machine a batch names, checked against the batch: its branch and kind, its capacity for the load, and Lane S's word
 * that it is not down now. Answers the machine's id and name and the load (null machine: none named, the typed text kept).
 */
async function checkMachine(
  tx: Tx,
  batch: { locationId: string; department: LaundryBatchDepartment },
  machineId: string | null,
  load: number | null,
  actor: JobActor,
): Promise<{ machineId: string | null; name: string | null }> {
  if (!machineId) {
    return { machineId: null, name: null };
  }
  const machine = await readMachineRow(machineId, actor, tx).catch(() => {
    throw new ValidationError({ machineId: ["No such machine"] });
  });
  if (machine.locationId !== batch.locationId) throw new ValidationError({ machineId: [`${machine.name} is at another branch`] });
  const wrongKind = machineTypeRefusal(machine, batch.department);
  if (wrongKind) throw new ValidationError({ machineId: [wrongKind] });
  const tooMuch = capacityRefusal({ name: machine.name, capacityKg: machine.capacityKg === null ? null : Number(machine.capacityKg) }, load);
  if (tooMuch) throw new ValidationError({ loadKg: [tooMuch] });
  const availability = await machineAvailability(machine, new Date(), actor);
  if (!availability.available) throw new ConflictError(availability.reason ?? `${machine.name} cannot be used now`, { machineId: machine._id });
  return { machineId: machine._id, name: machine.name };
}

/** A typed load in kg: above 0, at most 10 tonnes, six places; null when not given; undefined when wrong. */
function loadOrNull(value: unknown): number | null | undefined {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "string" ? Number(value) : value;
  if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > 10_000) return undefined;
  return roundQuantity(n);
}

export interface BatchInput {
  locationId: string;
  department: LaundryBatchDepartment;
  machine?: string | null;
  /** BT L2 (D-783): the machine of the register; its name replaces `machine`. */
  machineId?: string | null;
  /** The load in kg; default: the garments' weights when every one was weighed. */
  loadKg?: number | null;
  program?: string | null;
  garmentIds: string[];
  note?: string | null;
  acceptBleedRisk?: boolean;
  requestKey: string;
}

export async function createBatch(input: BatchInput, actor: JobActor): Promise<{ batch: BatchView; replayed: boolean }> {
  requireKey(actor, "jobs.update", "Making a wash batch needs access to update jobs");
  const requestKey = clean(input.requestKey).slice(0, 200);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  if (!(LAUNDRY_BATCH_DEPARTMENTS as readonly string[]).includes(input.department)) throw new ValidationError({ department: ["Wash, dry clean or dry"] });
  const locationId = idOrNotFound(input.locationId, "Branch");
  if (!canAccessLocation(actor.scope, locationId)) throw new NotFoundError("Branch");
  const typedLoad = loadOrNull(input.loadKg);
  if (typedLoad === undefined) throw new ValidationError({ loadKg: ["A weight in kg above 0"] });
  const machineId = input.machineId ? idOrNotFound(input.machineId, "Machine") : null;
  const db = getDb();
  const [earlier] = await db.select().from(laundryBatches).where(and(eq(laundryBatches.createdBy, actor.operator.id), eq(laundryBatches.requestKey, requestKey))).limit(1);
  if (earlier) return { batch: await batchView(earlier), replayed: true };
  await prepareDocumentNumber({ kind: BATCH_NUMBER_KIND, prefix: BATCH_NUMBER_PREFIX, seedFrom: { column: laundryBatches.number } });
  const id = await withTransaction("laundry.batch.create", async (tx) => {
    const garments = await takeGarments(tx, { _id: null, locationId, department: input.department }, input.garmentIds, actor, input.acceptBleedRisk === true);
    const load = batchLoad(typedLoad, garments.map((garment) => (garment.weightKg === null ? null : Number(garment.weightKg))));
    const machine = await checkMachine(tx, { locationId, department: input.department }, machineId, load, actor);
    const number = await nextDocumentNumber({ kind: BATCH_NUMBER_KIND, prefix: BATCH_NUMBER_PREFIX, seedFrom: { column: laundryBatches.number }, tx });
    const [row] = await tx
      .insert(laundryBatches)
      .values({
        number,
        locationId,
        department: input.department,
        machine: machine.name ?? textOrNull(input.machine, 120),
        machineId: machine.machineId,
        loadKg: load,
        program: textOrNull(input.program, 120),
        note: textOrNull(input.note, 500),
        createdBy: actor.operator.id,
        requestKey,
      })
      .returning({ id: laundryBatches._id });
    await tx.insert(laundryBatchGarments).values(garments.map((garment) => ({ batchId: row!.id, garmentId: garment._id })));
    await audit(actor.audit, { action: "CREATE", resource: "laundryBatch", resourceId: row!.id, resourceName: number, changes: { after: { garments: garments.length, department: input.department, machine: machine.name, loadKg: load } } }, { tx });
    return row!.id;
  });
  const [row] = await db.select().from(laundryBatches).where(eq(laundryBatches._id, id)).limit(1);
  return { batch: await batchView(row!), replayed: false };
}

/** Change an open batch: its machine, program, note or garments. */
export async function updateBatch(
  id: string,
  input: { machine?: string | null; machineId?: string | null; loadKg?: number | null; program?: string | null; note?: string | null; garmentIds?: string[]; acceptBleedRisk?: boolean },
  actor: JobActor,
): Promise<BatchView> {
  requireKey(actor, "jobs.update", "Changing a wash batch needs access to update jobs");
  const typedLoad = input.loadKg === undefined ? undefined : loadOrNull(input.loadKg);
  if (input.loadKg !== undefined && typedLoad === undefined) throw new ValidationError({ loadKg: ["A weight in kg above 0"] });
  const batchId = await withTransaction("laundry.batch.update", async (tx) => {
    const batch = await lockBatch(tx, id, actor);
    if (batch.status !== "open") throw new ConflictError(`Batch ${batch.number} is ${batch.status}: only an open batch changes`);
    const patch: Partial<typeof laundryBatches.$inferInsert> = { updatedAt: new Date() };
    if (input.machine !== undefined) patch.machine = textOrNull(input.machine, 120);
    if (input.program !== undefined) patch.program = textOrNull(input.program, 120);
    if (input.note !== undefined) patch.note = textOrNull(input.note, 500);
    let garments: Awaited<ReturnType<typeof takeGarments>> | null = null;
    if (input.garmentIds) {
      garments = await takeGarments(tx, batch, input.garmentIds, actor, input.acceptBleedRisk === true);
      await tx.delete(laundryBatchGarments).where(eq(laundryBatchGarments.batchId, batch._id));
      await tx.insert(laundryBatchGarments).values(garments.map((garment) => ({ batchId: batch._id, garmentId: garment._id })));
    }
    // The load and the machine are checked again whenever either, or the garments, changed.
    if (input.machineId !== undefined || input.loadKg !== undefined || garments) {
      const inBatch = garments ?? (await batchGarmentRows(tx, batch._id));
      const typed = typedLoad !== undefined ? typedLoad : input.garmentIds ? null : batch.loadKg === null ? null : Number(batch.loadKg);
      const load = batchLoad(typed, inBatch.map((garment) => (garment.weightKg === null ? null : Number(garment.weightKg))));
      const machineId = input.machineId !== undefined ? (input.machineId ? idOrNotFound(input.machineId, "Machine") : null) : (batch.machineId ?? null);
      const machine = await checkMachine(tx, batch, machineId, load, actor);
      patch.machineId = machine.machineId;
      patch.loadKg = load;
      if (machine.name) patch.machine = machine.name;
    }
    await tx.update(laundryBatches).set(patch).where(eq(laundryBatches._id, batch._id));
    return batch._id;
  });
  return readBatch(batchId, actor);
}

async function batchGarmentRows(tx: Tx, batchId: string): Promise<Array<typeof laundryGarments.$inferSelect>> {
  const links = await tx.select({ garmentId: laundryBatchGarments.garmentId }).from(laundryBatchGarments).where(eq(laundryBatchGarments.batchId, batchId));
  return links.length > 0 ? tx.select().from(laundryGarments).where(inArray(laundryGarments._id, links.map((link) => link.garmentId))) : [];
}

export interface ChemicalInput {
  productId: string;
  variantId?: string | null;
  qty: number;
}

/** Start the machine: the chemicals leave stock now (one applied adjustment), the batch is running. */
export async function startBatch(id: string, input: { chemicals?: ChemicalInput[] }, actor: JobActor): Promise<BatchView> {
  requireKey(actor, "jobs.update", "Starting a wash batch needs access to update jobs");
  // One line per item: the stock writer keys its lines by item.
  const merged = new Map<string, { productId: string; variantId: string | null; qty: number }>();
  for (const [index, chemical] of (input.chemicals ?? []).entries()) {
    const productId = idOrNotFound(chemical.productId, "Product");
    const variantId = chemical.variantId ? idOrNotFound(chemical.variantId, "Variant") : null;
    const qty = Number(chemical.qty);
    if (!Number.isFinite(qty) || qty <= 0 || qty > 1_000_000) throw new ValidationError({ [`chemicals.${index}.qty`]: ["A quantity above 0"] });
    const key = `${productId}:${variantId ?? ""}`;
    const entry = merged.get(key) ?? { productId, variantId, qty: 0 };
    entry.qty = roundQuantity(entry.qty + qty);
    merged.set(key, entry);
  }
  if (merged.size > 30) throw new ValidationError({ chemicals: ["At most 30 chemicals"] });
  let ledger: StockLedgerResult | null = null;
  let adjustmentId: string | null = null;
  // The batch and its stock commit together: the ledger's transaction (retried on contention), as an adjustment is.
  const batchId = await inStockTransaction("laundry.batch.start", async (tx) => {
    ledger = null;
    adjustmentId = null;
    const batch = await lockBatch(tx, id, actor);
    if (batch.status === "running") return batch._id;
    if (batch.status !== "open") throw new ConflictError(`Batch ${batch.number} is ${batch.status}`);
    const [count] = await tx.select({ n: sql<number>`count(*)::int` }).from(laundryBatchGarments).where(eq(laundryBatchGarments.batchId, batch._id));
    if (!Number(count?.n)) throw new ConflictError(`Batch ${batch.number} has no garments`);
    // BT L2 (D-783): the machine again at the start: still up, still able to take the load, and free.
    if (batch.machineId) {
      await checkMachine(tx, batch, batch.machineId, batch.loadKg === null ? null : Number(batch.loadKg), actor);
      const [other] = await tx
        .select({ number: laundryBatches.number })
        .from(laundryBatches)
        .where(and(eq(laundryBatches.machineId, batch.machineId), eq(laundryBatches.status, "running"), sql`${laundryBatches._id} <> ${batch._id}`))
        .limit(1);
      if (other) throw new ConflictError(`Batch ${other.number} is still running in ${batch.machine ?? "this machine"}`);
    }
    const now = new Date();
    let cost = 0;
    const chemicals = [...merged.values()];
    if (chemicals.length > 0) {
      const names = new Map<string, string>();
      const found = await tx.select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, chemicals.map((chemical) => chemical.productId)));
      for (const product of found) names.set(product.id, product.name);
      for (const chemical of chemicals) {
        if (!names.has(chemical.productId)) throw new ValidationError({ chemicals: ["No such product"] });
        if (chemical.variantId) {
          const [variant] = await tx.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, chemical.variantId), eq(productVariants.productId, chemical.productId))).limit(1);
          if (!variant) throw new ValidationError({ chemicals: ["No such variant"] });
        }
      }
      const recorded = await recordAppliedAdjustment(
        {
          locationId: batch.locationId,
          reason: "internal_use",
          movementKind: "adjustment",
          note: `${CHEMICAL_REASON_NOTE}: batch ${batch.number}`,
          lines: chemicals.map((chemical) => ({ productId: chemical.productId, variantId: chemical.variantId, qtyChange: -chemical.qty })),
          source: { kind: "manual", id: batch._id, number: batch.number },
          actor: { userId: actor.operator.id, name: actor.operator.name },
        },
        tx,
      );
      ledger = recorded.ledger;
      adjustmentId = recorded.adjustment._id;
      const lines = [...recorded.adjustment.lines].sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0));
      for (const [index, chemical] of chemicals.entries()) {
        const line = lines.find((entry) => entry.productId === chemical.productId && (entry.variantId ?? null) === chemical.variantId) ?? lines[index];
        const unitCost = line && line.unitCost !== null && line.unitCost !== undefined && Number.isFinite(Number(line.unitCost)) ? Number(line.unitCost) : null;
        const lineCost = unitCost === null ? 0 : roundQuantity(unitCost * chemical.qty); // a cost at six places, the quantity rule
        cost += lineCost;
        await tx.insert(laundryBatchChemicals).values({ batchId: batch._id, productId: chemical.productId, variantId: chemical.variantId, name: names.get(chemical.productId)!.slice(0, 200), qty: chemical.qty, unitCost, lineCost });
      }
    }
    await tx
      .update(laundryBatches)
      .set({ status: "running", startedAt: now, chemicalCost: roundQuantity(cost), adjustmentId, updatedAt: now })
      .where(eq(laundryBatches._id, batch._id));
    await audit(actor.audit, { action: "UPDATE", resource: "laundryBatch", resourceId: batch._id, resourceName: batch.number, changes: { after: { status: "running", chemicals: chemicals.length, cost } } }, { tx });
    return batch._id;
  });
  const done = ledger as StockLedgerResult | null;
  if (done) await done.afterCommit();
  // accounting: stock_adjustment (the chemicals' cost out of inventory), after the commit.
  if (adjustmentId) await postStockAdjustmentSafely(adjustmentId);
  return readBatch(batchId, actor);
}

async function batchGarmentsLocked(tx: Tx, batch: BatchRow, actor: JobActor) {
  const links = await tx.select({ garmentId: laundryBatchGarments.garmentId }).from(laundryBatchGarments).where(eq(laundryBatchGarments.batchId, batch._id));
  const out = [];
  for (const id of links.map((link) => link.garmentId).sort()) out.push(await lockGarment(tx, id, actor));
  return out;
}

/** The cycle finished: its garments move on to their next department. */
export async function finishBatch(id: string, actor: JobActor): Promise<BatchView> {
  requireKey(actor, "jobs.update", "Finishing a wash batch needs access to update jobs");
  const { qcRequired } = await readLaundrySettings();
  const batchId = await withTransaction("laundry.batch.finish", async (tx) => {
    const batch = await lockBatch(tx, id, actor);
    if (batch.status === "done") return batch._id;
    if (batch.status !== "running") throw new ConflictError(`Batch ${batch.number} is ${batch.status}: start it first`);
    const now = new Date();
    const jobs = new Set<string>();
    for (const garment of await batchGarmentsLocked(tx, batch, actor)) {
      // A garment someone moved by hand meanwhile stays where it is.
      if (garment.status !== "in_process" || garment.department !== batch.department) continue;
      await moveInTx(tx, garment, actor, { qcRequired, batchId: batch._id, now });
      jobs.add(garment.jobId);
    }
    await tx.update(laundryBatches).set({ status: "done", endedAt: now, updatedAt: now }).where(eq(laundryBatches._id, batch._id));
    for (const jobId of jobs) await recordJobEvent(tx, jobId, "note", `Batch ${batch.number} finished`, actor);
    return batch._id;
  });
  return readBatch(batchId, actor);
}

/** The cycle failed: its garments go back into the department for another pass; the chemicals stay used. */
export async function failBatch(id: string, reason: string, actor: JobActor): Promise<BatchView> {
  requireKey(actor, "jobs.update", "Recording a failed batch needs access to update jobs");
  const why = clean(reason).slice(0, 500);
  if (!why) throw new ValidationError({ reason: ["Say what went wrong"] });
  const batchId = await withTransaction("laundry.batch.fail", async (tx) => {
    const batch = await lockBatch(tx, id, actor);
    if (batch.status === "failed") return batch._id;
    if (batch.status !== "running") throw new ConflictError(`Batch ${batch.number} is ${batch.status}: only a running batch fails`);
    const now = new Date();
    const jobs = new Set<string>();
    for (const garment of await batchGarmentsLocked(tx, batch, actor)) {
      if (garment.status !== "in_process" || garment.department !== batch.department) continue;
      await sendBackInTx(tx, garment, actor, { batchId: batch._id, now, to: batch.department });
      jobs.add(garment.jobId);
    }
    await tx.update(laundryBatches).set({ status: "failed", endedAt: now, failReason: why, updatedAt: now }).where(eq(laundryBatches._id, batch._id));
    for (const jobId of jobs) await recordJobEvent(tx, jobId, "note", `Batch ${batch.number} failed (${why}): its garments wash again`.slice(0, 500), actor);
    await audit(actor.audit, { action: "UPDATE", resource: "laundryBatch", resourceId: batch._id, resourceName: batch.number, changes: { after: { status: "failed", reason: why } } }, { tx });
    return batch._id;
  });
  return readBatch(batchId, actor);
}

/** The batch that re-runs a failed one: its garments still waiting in the department, open, for the same machine unless named. */
export async function recoverBatch(failedId: string, input: { machine?: string | null; machineId?: string | null; program?: string | null; requestKey: string }, actor: JobActor): Promise<BatchView> {
  requireKey(actor, "jobs.update", "Re-running a batch needs access to update jobs");
  const requestKey = clean(input.requestKey).slice(0, 200);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  await prepareDocumentNumber({ kind: BATCH_NUMBER_KIND, prefix: BATCH_NUMBER_PREFIX, seedFrom: { column: laundryBatches.number } });
  const recoveryId = await withTransaction("laundry.batch.recover", async (tx) => {
    const failed = await lockBatch(tx, failedId, actor);
    if (failed.status !== "failed") throw new ConflictError(`Batch ${failed.number} is ${failed.status}: only a failed batch is re-run`);
    if (failed.recoveryBatchId) return failed.recoveryBatchId;
    const links = await tx.select({ garmentId: laundryBatchGarments.garmentId }).from(laundryBatchGarments).where(eq(laundryBatchGarments.batchId, failed._id));
    const waiting = (await tx.select().from(laundryGarments).where(inArray(laundryGarments._id, links.map((link) => link.garmentId)))).filter(
      (garment) => garment.status === "in_process" && garment.department === failed.department,
    );
    if (waiting.length === 0) throw new ConflictError(`None of batch ${failed.number}'s garments is waiting in ${failed.department.replace("_", " ")} any more`);
    const garments = await takeGarments(tx, { _id: null, locationId: failed.locationId, department: failed.department }, waiting.map((garment) => garment._id), actor, true);
    // BT L2 (D-783): the failed batch's machine unless another is named (a machine that broke down refuses: name another).
    const load = batchLoad(null, garments.map((garment) => (garment.weightKg === null ? null : Number(garment.weightKg)))) ?? (failed.loadKg === null ? null : Number(failed.loadKg));
    const wantedMachine = input.machineId !== undefined ? (input.machineId ? idOrNotFound(input.machineId, "Machine") : null) : (failed.machineId ?? null);
    const machine = await checkMachine(tx, failed, wantedMachine, load, actor);
    const number = await nextDocumentNumber({ kind: BATCH_NUMBER_KIND, prefix: BATCH_NUMBER_PREFIX, seedFrom: { column: laundryBatches.number }, tx });
    const [row] = await tx
      .insert(laundryBatches)
      .values({
        number,
        locationId: failed.locationId,
        department: failed.department,
        machine: machine.name ?? (input.machine === undefined ? failed.machine : textOrNull(input.machine, 120)),
        machineId: machine.machineId,
        loadKg: load,
        program: input.program === undefined ? failed.program : textOrNull(input.program, 120),
        recoveryOfId: failed._id,
        note: `Re-runs ${failed.number}`,
        createdBy: actor.operator.id,
        requestKey,
      })
      .returning({ id: laundryBatches._id });
    await tx.insert(laundryBatchGarments).values(garments.map((garment) => ({ batchId: row!.id, garmentId: garment._id })));
    await tx.update(laundryBatches).set({ recoveryBatchId: row!.id, updatedAt: new Date() }).where(eq(laundryBatches._id, failed._id));
    return row!.id;
  });
  return readBatch(recoveryId, actor);
}

export async function cancelBatch(id: string, actor: JobActor): Promise<BatchView> {
  requireKey(actor, "jobs.update", "Cancelling a wash batch needs access to update jobs");
  const batchId = await withTransaction("laundry.batch.cancel", async (tx) => {
    const batch = await lockBatch(tx, id, actor);
    if (batch.status === "cancelled") return batch._id;
    if (batch.status !== "open") throw new ConflictError(`Batch ${batch.number} is ${batch.status}: only an open batch is cancelled`);
    await tx.update(laundryBatches).set({ status: "cancelled", updatedAt: new Date() }).where(eq(laundryBatches._id, batch._id));
    return batch._id;
  });
  return readBatch(batchId, actor);
}

export async function readBatch(id: string, actor: JobActor): Promise<BatchView> {
  const [row] = await getDb().select().from(laundryBatches).where(eq(laundryBatches._id, idOrNotFound(id, "Batch"))).limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Batch");
  return batchView(row);
}

export interface BatchListItem {
  id: string;
  number: string;
  locationId: string;
  department: LaundryBatchDepartment;
  machine: string | null;
  machineId: string | null;
  loadKg: number | null;
  program: string | null;
  status: LaundryBatchStatus;
  garmentCount: number;
  chemicalCost: number;
  costPerGarment: number;
  costPerKg: number | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
}

export async function listBatches(query: { status?: LaundryBatchStatus; locationId?: string; department?: LaundryBatchDepartment; machineId?: string; limit?: number }, actor: JobActor): Promise<BatchListItem[]> {
  const db = getDb();
  const conditions = [];
  if (query.status) conditions.push(eq(laundryBatches.status, query.status));
  if (query.machineId) conditions.push(eq(laundryBatches.machineId, idOrNotFound(query.machineId, "Machine")));
  if (query.department) conditions.push(eq(laundryBatches.department, query.department));
  if (query.locationId) conditions.push(eq(laundryBatches.locationId, idOrNotFound(query.locationId, "Branch")));
  const rows = await db
    .select({ batch: laundryBatches, garments: sql<number>`(select count(*)::int from ${laundryBatchGarments} where ${laundryBatchGarments.batchId} = ${laundryBatches._id})` })
    .from(laundryBatches)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(laundryBatches._id))
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 200));
  return rows
    .filter((row) => canAccessLocation(actor.scope, row.batch.locationId))
    .map(({ batch, garments }) => ({
      id: batch._id,
      number: batch.number,
      locationId: batch.locationId,
      department: batch.department,
      machine: batch.machine ?? null,
      machineId: batch.machineId ?? null,
      loadKg: batch.loadKg === null ? null : Number(batch.loadKg),
      program: batch.program ?? null,
      status: batch.status,
      garmentCount: Number(garments),
      chemicalCost: Number(batch.chemicalCost),
      costPerGarment: costPerGarment(Number(batch.chemicalCost), Number(garments)),
      costPerKg: batch.loadKg === null ? null : costPer(Number(batch.chemicalCost), Number(batch.loadKg)),
      startedAt: batch.startedAt ?? null,
      endedAt: batch.endedAt ?? null,
      createdAt: batch.createdAt,
    }));
}
