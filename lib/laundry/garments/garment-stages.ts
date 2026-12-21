import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  laundryGarments,
  laundryGarmentStages,
  laundryQcChecks,
  serviceJobs,
  users as staff,
  LAUNDRY_DEPARTMENTS,
  type LaundryDepartment,
  type LaundryQcResult,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import type { JobActor } from "../../service-jobs/job-actor";
import { recordJobEvent } from "../../service-jobs/job-events";
import { clean, idOrNotFound, LAUNDRY_QC_PERMISSION, requireKey, textOrNull } from "../laundry-access";
import { readLaundrySettings } from "../laundry-settings";
import { garmentViews, lockGarment, type GarmentView } from "./garments";
import { isDepartment, nextMove, rewashIndex } from "./garment-rules";

/**
 * BT L Laundry (D-780, 11-laundry.md "Service-specific stages ও department queue", "Quality control"): a garment's way
 * through its route. Moving on closes the department it is in (out, who, when) and opens the next (in); leaving the last
 * makes it ready, which needs a passed QC when the shop asks for it (Settings → Laundry). The department queue is the
 * garments in a department now, oldest in first, with how long each has waited, its job's due time and its warnings.
 *
 * QC: an inspector (`laundry.qc`) records pass or fail with the reasons and the time (append-only `laundry_qc_checks`). A
 * fail sends the garment back to its route's first wash or dry clean for another pass (`rewash_count` + 1); the hand over
 * then refuses it until a pass (garment-handover.ts). A failed wash batch sends its garments back the same way
 * (wash-batches.ts calls `sendBackInTx`).
 */

type GarmentRow = typeof laundryGarments.$inferSelect;

async function closeOpenStage(tx: Tx, garmentId: string, actor: JobActor, now: Date, batchId: string | null): Promise<void> {
  await tx
    .update(laundryGarmentStages)
    .set({ outAt: now, outBy: actor.operator.id, ...(batchId ? { batchId } : {}), updatedAt: now })
    .where(and(eq(laundryGarmentStages.garmentId, garmentId), isNull(laundryGarmentStages.outAt)));
}

async function openStage(tx: Tx, garmentId: string, department: LaundryDepartment, pass: number, actor: JobActor, now: Date): Promise<void> {
  await tx.insert(laundryGarmentStages).values({ garmentId, department, pass, inAt: now, inBy: actor.operator.id });
}

/**
 * Move one locked garment on, inside the caller's transaction. `expect`: the department the caller saw it in (a queue page
 * or a batch), so a garment someone else moved meanwhile is refused, not moved twice.
 */
export async function moveInTx(tx: Tx, garment: GarmentRow, actor: JobActor, options: { qcRequired: boolean; expect?: LaundryDepartment | null; batchId?: string | null; now?: Date }): Promise<{ department: LaundryDepartment | null; ready: boolean }> {
  if (options.expect !== undefined && (garment.department ?? null) !== options.expect) throw new ConflictError(`${garment.number} is no longer in ${options.expect ?? "intake"}: it is ${garment.department ?? garment.status}`);
  const answer = nextMove({ stages: garment.stages, stageIndex: garment.stageIndex, status: garment.status, qcState: garment.qcState }, options.qcRequired);
  if (!answer.ok) throw new ConflictError(`${garment.number}: ${answer.reason}`);
  const now = options.now ?? new Date();
  await closeOpenStage(tx, garment._id, actor, now, options.batchId ?? null);
  if (answer.department) await openStage(tx, garment._id, answer.department, garment.rewashCount, actor, now);
  await tx
    .update(laundryGarments)
    .set({ stageIndex: answer.nextIndex, department: answer.department, status: answer.becomesReady ? "ready" : "in_process", updatedAt: now })
    .where(eq(laundryGarments._id, garment._id));
  return { department: answer.department, ready: answer.becomesReady };
}

/** Send a locked garment back for another pass (a failed QC or a failed batch), inside the caller's transaction. */
export async function sendBackInTx(tx: Tx, garment: GarmentRow, actor: JobActor, options: { batchId?: string | null; now?: Date; to?: LaundryDepartment }): Promise<LaundryDepartment> {
  const now = options.now ?? new Date();
  const index = options.to && garment.stages.includes(options.to) ? garment.stages.indexOf(options.to) : rewashIndex(garment.stages);
  const department = garment.stages[index]!;
  const pass = garment.rewashCount + 1;
  await closeOpenStage(tx, garment._id, actor, now, options.batchId ?? null);
  await openStage(tx, garment._id, department, pass, actor, now);
  await tx
    .update(laundryGarments)
    .set({ stageIndex: index, department, status: "in_process", rewashCount: pass, updatedAt: now })
    .where(eq(laundryGarments._id, garment._id));
  return department;
}

/** Move garments on (the queue page's "Done, next"), each from the department the caller saw it in. */
export async function moveGarments(input: { garmentIds: string[]; from?: LaundryDepartment | null }, actor: JobActor): Promise<GarmentView[]> {
  requireKey(actor, "jobs.update", "Moving garments needs access to update jobs");
  const ids = [...new Set((input.garmentIds ?? []).map((id) => idOrNotFound(id, "Garment")))];
  if (ids.length === 0) throw new ValidationError({ garmentIds: ["Choose the garments"] });
  if (ids.length > 200) throw new ValidationError({ garmentIds: ["At most 200 at a time"] });
  if (input.from !== undefined && input.from !== null && !isDepartment(input.from)) throw new ValidationError({ from: ["Unknown department"] });
  const settings = await readLaundrySettings();
  await withTransaction("laundry.garments.move", async (tx) => {
    const now = new Date();
    const moved = new Map<string, string[]>();
    for (const id of ids.sort()) {
      const garment = await lockGarment(tx, id, actor);
      const result = await moveInTx(tx, garment, actor, { qcRequired: settings.qcRequired, ...(input.from !== undefined ? { expect: input.from } : {}), now });
      const list = moved.get(garment.jobId) ?? [];
      list.push(`${garment.number} → ${result.ready ? "ready" : result.department}`);
      moved.set(garment.jobId, list);
    }
    for (const [jobId, list] of moved) await recordJobEvent(tx, jobId, "note", `Garments moved: ${list.join(", ")}`.slice(0, 500), actor);
  });
  return garmentViews(await getDb().select().from(laundryGarments).where(inArray(laundryGarments._id, ids)).orderBy(asc(laundryGarments.number)));
}

// ── Quality control ────────────────────────────────────────────────────────────

export interface QcInput {
  result: LaundryQcResult;
  reasons?: string[];
  note?: string | null;
}

export interface QcCheckView {
  id: string;
  garmentId: string;
  inspectorId: string;
  inspectorName: string | null;
  result: LaundryQcResult;
  reasons: string[];
  note: string | null;
  at: Date;
}

const qcView = (row: typeof laundryQcChecks.$inferSelect): QcCheckView => ({
  id: row._id,
  garmentId: row.garmentId,
  inspectorId: row.inspectorId,
  inspectorName: row.inspectorName ?? null,
  result: row.result,
  reasons: [...row.reasons],
  note: row.note ?? null,
  at: row.at,
});

/** Record an inspection. A pass lets the garment move on; a fail sends it back for another wash. */
export async function recordQc(garmentIdValue: string, input: QcInput, actor: JobActor): Promise<GarmentView> {
  requireKey(actor, LAUNDRY_QC_PERMISSION, "Recording a quality check needs the laundry QC key");
  if (input.result !== "pass" && input.result !== "fail") throw new ValidationError({ result: ["Pass or fail"] });
  const reasons = [...new Set((input.reasons ?? []).map((reason) => clean(reason).slice(0, 120)).filter(Boolean))].slice(0, 10);
  if (input.result === "fail" && reasons.length === 0 && !clean(input.note)) throw new ValidationError({ reasons: ["Say why it failed"] });
  const garmentId = await withTransaction("laundry.qc.record", async (tx) => {
    const garment = await lockGarment(tx, garmentIdValue, actor);
    if (garment.status !== "in_process") throw new ConflictError(`${garment.number} is ${garment.status.replace("_", " ")}: inspect a garment in process`);
    const now = new Date();
    await tx.insert(laundryQcChecks).values({ garmentId: garment._id, inspectorId: actor.operator.id, inspectorName: actor.operator.name, result: input.result, reasons, note: textOrNull(input.note, 500), at: now });
    if (input.result === "pass") {
      await tx.update(laundryGarments).set({ qcState: "passed", updatedAt: now }).where(eq(laundryGarments._id, garment._id));
      await recordJobEvent(tx, garment.jobId, "note", `${garment.number} passed its quality check`, actor);
    } else {
      await tx.update(laundryGarments).set({ qcState: "failed", updatedAt: now }).where(eq(laundryGarments._id, garment._id));
      const back = await sendBackInTx(tx, { ...garment, qcState: "failed" }, actor, { now });
      await recordJobEvent(tx, garment.jobId, "note", `${garment.number} failed its quality check (${[...reasons, clean(input.note)].filter(Boolean).join(", ")}): back to ${back}`.slice(0, 500), actor);
    }
    await audit(actor.audit, { action: "UPDATE", resource: "laundryGarment", resourceId: garment._id, resourceName: garment.number, changes: { after: { qc: input.result, reasons } } as never }, { tx });
    return garment._id;
  });
  const [row] = await getDb().select().from(laundryGarments).where(eq(laundryGarments._id, garmentId)).limit(1);
  return (await garmentViews([row!]))[0]!;
}

// ── Queues and history ─────────────────────────────────────────────────────────

export interface QueueItem {
  garment: GarmentView;
  inAt: Date | null;
  waitingMinutes: number;
  jobDueAt: Date | null;
  overdue: boolean;
}

export interface DepartmentQueueView {
  department: LaundryDepartment;
  items: QueueItem[];
  /** Garments in each department now (the tabs' counts). */
  counts: Record<LaundryDepartment, number>;
}

export async function departmentQueue(query: { department: LaundryDepartment; locationId?: string | null }, actor: JobActor, now: Date = new Date()): Promise<DepartmentQueueView> {
  if (!isDepartment(query.department)) throw new ValidationError({ department: ["Unknown department"] });
  const db = getDb();
  const locationId = query.locationId ? idOrNotFound(query.locationId, "Branch") : null;
  if (locationId && !canAccessLocation(actor.scope, locationId)) throw new NotFoundError("Branch");
  const where = [eq(laundryGarments.status, "in_process"), ...(locationId ? [eq(laundryGarments.locationId, locationId)] : [])];
  const tally = await db
    .select({ department: laundryGarments.department, locationId: laundryGarments.locationId, count: sql<number>`count(*)::int` })
    .from(laundryGarments)
    .where(and(...where))
    .groupBy(laundryGarments.department, laundryGarments.locationId);
  const counts = Object.fromEntries(LAUNDRY_DEPARTMENTS.map((department) => [department, 0])) as Record<LaundryDepartment, number>;
  for (const row of tally) if (row.department && canAccessLocation(actor.scope, row.locationId)) counts[row.department] += Number(row.count);

  const rows = await db
    .select({ garment: laundryGarments, inAt: laundryGarmentStages.inAt, dueAt: serviceJobs.dueAt })
    .from(laundryGarments)
    .innerJoin(serviceJobs, eq(serviceJobs._id, laundryGarments.jobId))
    .leftJoin(laundryGarmentStages, and(eq(laundryGarmentStages.garmentId, laundryGarments._id), isNull(laundryGarmentStages.outAt)))
    .where(and(...where, eq(laundryGarments.department, query.department)))
    .orderBy(asc(laundryGarmentStages.inAt), asc(laundryGarments.number))
    .limit(500);
  const visible = rows.filter((row) => canAccessLocation(actor.scope, row.garment.locationId));
  const views = await garmentViews(visible.map((row) => row.garment));
  return {
    department: query.department,
    counts,
    items: visible.map((row, index) => ({
      garment: views[index]!,
      inAt: row.inAt ?? null,
      waitingMinutes: row.inAt ? Math.max(0, Math.floor((now.getTime() - row.inAt.getTime()) / 60_000)) : 0,
      jobDueAt: row.dueAt ?? null,
      overdue: Boolean(row.dueAt && row.dueAt.getTime() < now.getTime()),
    })),
  };
}

export interface GarmentStageView {
  id: string;
  department: LaundryDepartment;
  pass: number;
  inAt: Date;
  inBy: string | null;
  outAt: Date | null;
  outBy: string | null;
  minutes: number | null;
  batchId: string | null;
}

export interface GarmentHistoryView {
  garment: GarmentView;
  stages: GarmentStageView[];
  qc: QcCheckView[];
}

export async function garmentHistory(garmentIdValue: string, actor: JobActor, executor: Executor = getDb()): Promise<GarmentHistoryView> {
  const garmentId = idOrNotFound(garmentIdValue, "Garment");
  const [row] = await executor.select().from(laundryGarments).where(eq(laundryGarments._id, garmentId)).limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Garment");
  const [stages, checks] = await Promise.all([
    executor.select({ stage: laundryGarmentStages, inName: staff.name }).from(laundryGarmentStages).leftJoin(staff, eq(staff.id, laundryGarmentStages.inBy)).where(eq(laundryGarmentStages.garmentId, garmentId)).orderBy(asc(laundryGarmentStages.inAt)),
    executor.select().from(laundryQcChecks).where(eq(laundryQcChecks.garmentId, garmentId)).orderBy(desc(laundryQcChecks.at)),
  ]);
  return {
    garment: (await garmentViews([row], executor))[0]!,
    stages: stages.map(({ stage, inName }) => ({
      id: stage._id,
      department: stage.department,
      pass: stage.pass,
      inAt: stage.inAt,
      inBy: inName ?? null,
      outAt: stage.outAt ?? null,
      outBy: stage.outBy ?? null,
      minutes: stage.outAt ? Math.round((stage.outAt.getTime() - stage.inAt.getTime()) / 60_000) : null,
      batchId: stage.batchId ?? null,
    })),
    qc: checks.map(qcView),
  };
}

