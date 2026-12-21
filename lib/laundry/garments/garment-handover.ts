import { and, asc, eq, inArray, notInArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { laundryDeliveries, laundryGarments, type JobSignatureJson } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import type { JobActor } from "../../service-jobs/job-actor";
import { recordJobEvent } from "../../service-jobs/job-events";
import { lockJob } from "../../service-jobs/job-store";
import { assertJobOpen, clean, garmentsOn, idOrNotFound, requireKey, textOrNull } from "../laundry-access";
import { readLaundrySettings } from "../laundry-settings";
import { retireGarmentTagsInTx } from "../tags/garment-tags";
import { jobGarments, type JobGarmentsView } from "./garments";
import { deliveryRefusal } from "./garment-rules";

/**
 * BT L Laundry (D-780, 11-laundry.md "Job intake থেকে handover", the handover's partial delivery): some of a job's garments
 * handed over now and the rest later. Each garment handed over must be ready, with a passed QC when the shop asks for it
 * (garment-rules.ts `deliveryRefusal`); the customer signs; the delivery is kept (`laundry_deliveries`) and the garments
 * are `delivered`. The money stays the job's: the job's one hand-over sale (job-handover.ts) bills every line when the job
 * is handed over, and that hand over:
 *
 *   - refuses while a garment not yet handed over is not ready or has not passed QC (`assertGarmentsHandOver`, before the
 *     sale is made), naming it;
 *   - hands over the garments still in the shop as the final delivery (`deliverRestInTx`, inside its transaction).
 *
 * A lost garment does not hold the job back: its complaint settles it (complaints.ts). With `laundry.garments` off, or a
 * job without garments, the hand over is as before.
 *
 * BT L2 (D-783): a garment that leaves (partial, final or a rider's drop-off) has its tags retired in the same transaction
 * (garment-tags.ts `retireGarmentTagsInTx`), so a later scan says it was handed over.
 */

const LEFT_STATUSES = ["delivered", "void", "lost"] as const;

/** The job hand over's guard (job-handover.ts calls it first): every garment still here must be ready to go. */
export async function assertGarmentsHandOver(jobId: string, executor: Executor = getDb()): Promise<void> {
  if (!(await garmentsOn())) return;
  const rows = await executor
    .select({ number: laundryGarments.number, status: laundryGarments.status, qcState: laundryGarments.qcState })
    .from(laundryGarments)
    .where(and(eq(laundryGarments.jobId, jobId), notInArray(laundryGarments.status, [...LEFT_STATUSES])))
    .orderBy(asc(laundryGarments.number));
  if (rows.length === 0) return;
  const { qcRequired } = await readLaundrySettings(executor);
  const refusals = rows.map((row) => deliveryRefusal(row, qcRequired)).filter((reason): reason is string => reason !== null);
  if (refusals.length > 0) throw new ConflictError(`Not every garment can go: ${refusals.slice(0, 5).join("; ")}${refusals.length > 5 ? ` and ${refusals.length - 5} more` : ""}`, { garments: refusals });
}

/** Inside the job hand over's transaction: the garments still here leave as the final delivery. */
export async function deliverRestInTx(tx: Tx, jobId: string, actor: JobActor, input: { signature?: JobSignatureJson | null; note?: string | null; now: Date }): Promise<number> {
  const rows = await tx
    .select({ id: laundryGarments._id })
    .from(laundryGarments)
    .where(and(eq(laundryGarments.jobId, jobId), eq(laundryGarments.status, "ready")))
    .for("update");
  if (rows.length === 0) return 0;
  const [delivery] = await tx
    .insert(laundryDeliveries)
    .values({ jobId, kind: "final", garmentCount: rows.length, receiverName: input.signature?.signerName ?? null, signature: input.signature ?? null, note: textOrNull(input.note, 500), deliveredAt: input.now, deliveredBy: actor.operator.id })
    .returning({ id: laundryDeliveries._id });
  await tx
    .update(laundryGarments)
    .set({ status: "delivered", deliveredAt: input.now, deliveryId: delivery!.id, department: null, updatedAt: input.now })
    .where(inArray(laundryGarments._id, rows.map((row) => row.id)));
  await retireGarmentTagsInTx(tx, rows.map((row) => row.id), "Handed over", actor);
  return rows.length;
}

export interface DeliverInput {
  garmentIds: string[];
  receiverName?: string | null;
  signature?: JobSignatureJson | null;
  note?: string | null;
  requestKey: string;
}

export interface DeliveryView {
  id: string;
  jobId: string;
  kind: "partial" | "final";
  garmentCount: number;
  garments: string[];
  receiverName: string | null;
  signed: boolean;
  note: string | null;
  deliveredAt: Date;
}

/** Hand some garments over now (partial delivery); the job's sale comes with its own hand over. */
export async function deliverGarments(jobIdValue: string, input: DeliverInput, actor: JobActor, now: Date = new Date()): Promise<{ delivery: DeliveryView; job: JobGarmentsView; replayed: boolean }> {
  requireKey(actor, "jobs.complete", "Handing garments over needs access to hand jobs over");
  const jobId = idOrNotFound(jobIdValue, "Job");
  const requestKey = clean(input.requestKey).slice(0, 200);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  const ids = [...new Set((input.garmentIds ?? []).map((id) => idOrNotFound(id, "Garment")))];
  if (ids.length === 0) throw new ValidationError({ garmentIds: ["Choose the garments handed over"] });
  const db = getDb();
  const [earlier] = await db.select().from(laundryDeliveries).where(and(eq(laundryDeliveries.jobId, jobId), eq(laundryDeliveries.requestKey, requestKey))).limit(1);
  if (earlier) return { delivery: await deliveryView(earlier), job: await jobGarments(jobId, actor), replayed: true };
  const { qcRequired } = await readLaundrySettings();
  const deliveryId = await withTransaction("laundry.garments.deliver", async (tx) => {
    const job = await lockJob(tx, jobId, actor);
    return deliverGarmentsInTx(tx, job, ids, { receiverName: input.receiverName, signature: input.signature, note: input.note, requestKey, qcRequired, now }, actor);
  });
  const [row] = await db.select().from(laundryDeliveries).where(eq(laundryDeliveries._id, deliveryId)).limit(1);
  return { delivery: await deliveryView(row!), job: await jobGarments(jobId, actor), replayed: false };
}

/**
 * Inside the caller's transaction, the job locked (a partial delivery at the counter, a rider's drop-off): these garments
 * leave now, each ready (QC passed when asked), signed; partial unless nothing else is left. Answers the delivery's id.
 */
export async function deliverGarmentsInTx(
  tx: Tx,
  job: { _id: string; number: string; stage: string },
  ids: readonly string[],
  input: { receiverName?: string | null; signature?: JobSignatureJson | null; note?: string | null; requestKey: string | null; qcRequired: boolean; now: Date },
  actor: JobActor,
): Promise<string> {
  const now = input.now;
  const qcRequired = input.qcRequired;
  const requestKey = input.requestKey;
  assertJobOpen(job);
  const rows = await tx.select().from(laundryGarments).where(and(eq(laundryGarments.jobId, job._id), inArray(laundryGarments._id, [...ids]))).for("update");
  if (rows.length !== ids.length) throw new ValidationError({ garmentIds: ["Not every garment is on this job"] });
  const refusals = rows.map((row) => deliveryRefusal(row, qcRequired)).filter((reason): reason is string => reason !== null);
  if (refusals.length > 0) throw new ConflictError(refusals.join("; "), { garments: refusals });
  const [left] = await tx
    .select({ id: laundryGarments._id })
    .from(laundryGarments)
    .where(and(eq(laundryGarments.jobId, job._id), notInArray(laundryGarments.status, [...LEFT_STATUSES]), notInArray(laundryGarments._id, [...ids])))
    .limit(1);
  const [delivery] = await tx
    .insert(laundryDeliveries)
    .values({
      jobId: job._id,
      kind: left ? "partial" : "final",
      garmentCount: rows.length,
      receiverName: textOrNull(input.receiverName, 160) ?? input.signature?.signerName ?? null,
      signature: input.signature ?? null,
      note: textOrNull(input.note, 500),
      deliveredAt: now,
      deliveredBy: actor.operator.id,
      requestKey,
    })
    .returning({ id: laundryDeliveries._id });
  await tx.update(laundryGarments).set({ status: "delivered", deliveredAt: now, deliveryId: delivery!.id, department: null, updatedAt: now }).where(inArray(laundryGarments._id, [...ids]));
  await retireGarmentTagsInTx(tx, ids, "Handed over", actor);
  const numbers = rows.map((row) => row.number).sort();
  await recordJobEvent(tx, job._id, "handover", `Garments handed over: ${numbers.join(", ")}${left ? "; the rest later" : ""}`.slice(0, 500), actor, { at: now, meta: { deliveryId: delivery!.id } });
  await audit(actor.audit, { action: "UPDATE", resource: "serviceJob", resourceId: job._id, resourceName: job.number, changes: { after: { garmentsHandedOver: numbers } } }, { tx });
  return delivery!.id;
}

export async function deliveryView(row: typeof laundryDeliveries.$inferSelect): Promise<DeliveryView> {
  const garments = await getDb().select({ number: laundryGarments.number }).from(laundryGarments).where(eq(laundryGarments.deliveryId, row._id)).orderBy(asc(laundryGarments.number));
  return {
    id: row._id,
    jobId: row.jobId,
    kind: row.kind,
    garmentCount: row.garmentCount,
    garments: garments.map((garment) => garment.number),
    receiverName: row.receiverName ?? null,
    signed: Boolean(row.signature?.png),
    note: row.note ?? null,
    deliveredAt: row.deliveredAt,
  };
}

/** A job's deliveries, oldest first. */
export async function jobDeliveries(jobIdValue: string, actor: JobActor): Promise<DeliveryView[]> {
  const jobId = idOrNotFound(jobIdValue, "Job");
  await jobGarments(jobId, actor); // the branch check
  const rows = await getDb().select().from(laundryDeliveries).where(eq(laundryDeliveries.jobId, jobId)).orderBy(asc(laundryDeliveries.deliveredAt));
  return Promise.all(rows.map(deliveryView));
}
