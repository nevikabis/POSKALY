import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { customers, jobLines, jobQuotes, serviceJobs, users as staff, type JobPriority, type ServiceJobStage } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "@/lib/access/scope";
import { ALL_PERMISSIONS } from "@/config/permissions.config";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import { queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { nextDocumentNumber } from "@/lib/numbering";
import type { MoneyMethod } from "@/lib/accounting/money-methods";
import { postCustomerReceiptSafely } from "@/lib/accounting/post-events";
import { recordCustomerReceipt, type ReceiptActor } from "@/lib/receivables/customer-receipts";
import { assertJobScope, type JobActor } from "./job-actor";
import { recordJobEvent } from "./job-events";
import { tellJobReady } from "./job-messages";
import { readJobSettings } from "./job-settings";
import { dueFrom, jobLabel, moveRefusal, newJobToken, slaHoursFor, totalsOf } from "./job-rules";
import { readJobCardFor, type JobCardView } from "./job-read";
import { releaseJobHolds } from "./job-stock";
import { SERVICE_JOB_NUMBER_KIND, SERVICE_JOB_NUMBER_PREFIX } from "./jobs";

/**
 * CG3 W3-T5 (G8.5 to G8.7, G2.8; SV15, SV16; flow F8 steps 1, 2, 6 and the stage moves): taking a job in, editing its card,
 * assigning it, moving it between stages, cancelling it and taking a deposit. Quotes are job-quotes.ts, lines, timers,
 * attachments and visits job-work.ts, hand over job-handover.ts. Every write is one transaction that leaves its history row
 * and its Activity-log entry; messages go after the commit.
 */

const TEXT_MAX = 2000;
const text = (value: unknown, max = TEXT_MAX): string | null => {
  const out = String(value ?? "").trim();
  return out ? out.slice(0, max) : null;
};

export interface IntakeJobInput {
  locationId: string;
  customerId: string;
  itemName?: string | null;
  productId?: string | null;
  originSaleId?: string | null;
  serial?: string | null;
  accessories?: string[];
  condition?: string | null;
  complaint: string;
  priority?: JobPriority;
  dueAt?: Date | null;
  technicianId?: string | null;
  isField?: boolean;
  address?: string | null;
  notes?: string | null;
  /** The warranty claim to open with the job (the sold item is under warranty and the person asked for it). */
  warrantyClaimId?: string | null;
  requestKey: string;
}

/** Lock one job inside a transaction and check its branch. */
export async function lockJob(tx: Tx, id: string, actor: JobActor): Promise<typeof serviceJobs.$inferSelect> {
  if (!isValidId(id)) throw new NotFoundError("Job");
  const [row] = await tx.select().from(serviceJobs).where(eq(serviceJobs._id, id.toLowerCase())).for("update").limit(1);
  if (!row) throw new NotFoundError("Job");
  assertJobScope(actor, row.locationId);
  return row;
}

export const isFinished = (stage: ServiceJobStage): boolean => stage === "collected" || stage === "cancelled";

function assertOpen(row: { number: string; stage: ServiceJobStage }): void {
  if (isFinished(row.stage)) throw new ConflictError(`Job ${row.number} is ${row.stage}: it changes no more`, { stage: row.stage });
}

/** Take a job in: Received, numbered inside its transaction, due at intake plus the priority's service level (F8.1). */
export async function intakeJob(input: IntakeJobInput, actor: JobActor, now: Date = new Date()): Promise<{ job: JobCardView; replayed: boolean }> {
  const requestKey = String(input.requestKey ?? "").trim();
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  if (!isValidId(input.locationId)) throw new ValidationError({ locationId: ["Choose the branch that takes the job in"] });
  if (!canAccessLocation(actor.scope, input.locationId)) throw new NotFoundError("Branch");
  if (!isValidId(input.customerId)) throw new ValidationError({ customerId: ["Choose a customer: a job needs someone to call when it is ready"] });
  const complaint = text(input.complaint);
  const itemName = text(input.itemName, 200);
  if (!itemName && !input.productId && !input.originSaleId) throw new ValidationError({ itemName: ["Add the make and model or find a sold item"] });
  if (!complaint) throw new ValidationError({ complaint: ["Say what the customer says is wrong"] });
  const accessories = [...new Set((input.accessories ?? []).map((a) => String(a).trim()).filter(Boolean))].slice(0, 20);
  const priority: JobPriority = input.priority ?? "normal";

  const [earlier] = await getDb().select({ id: serviceJobs._id }).from(serviceJobs).where(and(eq(serviceJobs.createdBy, actor.operator.id), eq(serviceJobs.requestKey, requestKey))).limit(1);
  if (earlier) return { job: await readJobCardFor(earlier.id, actor.scope), replayed: true };

  const settings = await readJobSettings();
  const slaHours = slaHoursFor(priority, settings);
  const dueAt = input.dueAt ?? dueFrom(now, slaHours);
  let jobId: string;
  try {
    jobId = await withTransaction("service-job.intake", async (tx) => {
      const [customer] = await tx.select({ id: customers._id, name: customers.name }).from(customers).where(eq(customers._id, input.customerId.toLowerCase())).limit(1);
      if (!customer) throw new ValidationError({ customerId: ["No such customer"] });
      if (input.technicianId) {
        const [tech] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, input.technicianId.toLowerCase())).limit(1);
        if (!tech) throw new ValidationError({ technicianId: ["No such team member"] });
      }
      const number = await nextDocumentNumber({ kind: SERVICE_JOB_NUMBER_KIND, prefix: SERVICE_JOB_NUMBER_PREFIX, seedFrom: { column: serviceJobs.number }, tx });
      const [row] = await tx
        .insert(serviceJobs)
        .values({
          number,
          locationId: input.locationId.toLowerCase(),
          customerId: customer.id,
          label: jobLabel({ itemName, complaint }),
          stage: "received",
          price: 0,
          pickupAt: dueAt,
          notes: text(input.notes),
          createdBy: actor.operator.id,
          actorKind: actor.kind,
          requestKey,
          stageChangedAt: now,
          itemName,
          productId: input.productId ? input.productId.toLowerCase() : null,
          originSaleId: input.originSaleId ? input.originSaleId.toLowerCase() : null,
          serial: text(input.serial, 120),
          accessories,
          itemCondition: text(input.condition),
          complaint,
          priority,
          dueAt,
          slaHours,
          technicianId: input.technicianId ? input.technicianId.toLowerCase() : null,
          isField: !!input.isField,
          address: text(input.address),
          warrantyClaimId: input.warrantyClaimId ? input.warrantyClaimId.toLowerCase() : null,
          trackToken: newJobToken(),
        })
        .returning({ id: serviceJobs._id, number: serviceJobs.number });
      await recordJobEvent(tx, row!.id, "intake", `Taken in by ${actor.operator.name}`, actor, { stage: "received", at: now });
      await audit(actor.audit, { action: "CREATE", resource: "serviceJob" as never, resourceId: row!.id, resourceName: row!.number, changes: { after: { customer: customer.name, priority, dueAt } } as never }, { tx });
      return row!.id;
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const [winner] = await getDb().select({ id: serviceJobs._id }).from(serviceJobs).where(and(eq(serviceJobs.createdBy, actor.operator.id), eq(serviceJobs.requestKey, requestKey))).limit(1);
      if (winner) return { job: await readJobCardFor(winner.id, actor.scope), replayed: true };
    }
    throw error;
  }
  // NT (D-660): the customer hears the job number and the promised day once the intake committed (best effort).
  await queueModuleNotice({ notice: "job_received", id: jobId });
  return { job: await readJobCardFor(jobId, actor.scope), replayed: false };
}

export interface EditJobInput {
  itemName?: string | null;
  serial?: string | null;
  accessories?: string[];
  condition?: string | null;
  complaint?: string | null;
  fault?: string | null;
  diagnosis?: string | null;
  notes?: string | null;
  priority?: JobPriority;
  dueAt?: Date | null;
  address?: string | null;
  isField?: boolean;
  warrantyClaimId?: string | null;
}

/** Edit the card's text fields (SV16 "Edit", "Change due date"); a finished job changes no more. */
export async function editJob(id: string, input: EditJobInput, actor: JobActor): Promise<JobCardView> {
  await withTransaction("service-job.edit", async (tx) => {
    const row = await lockJob(tx, id, actor);
    assertOpen(row);
    const patch: Partial<typeof serviceJobs.$inferInsert> = {};
    if (input.itemName !== undefined) patch.itemName = text(input.itemName, 200);
    if (input.serial !== undefined) patch.serial = text(input.serial, 120);
    if (input.accessories !== undefined) patch.accessories = [...new Set(input.accessories.map((a) => String(a).trim()).filter(Boolean))].slice(0, 20);
    if (input.condition !== undefined) patch.itemCondition = text(input.condition);
    if (input.complaint !== undefined) {
      const complaint = text(input.complaint);
      if (!complaint) throw new ValidationError({ complaint: ["Say what the customer says is wrong"] });
      patch.complaint = complaint;
    }
    if (input.fault !== undefined) patch.fault = text(input.fault);
    if (input.diagnosis !== undefined) patch.diagnosis = text(input.diagnosis);
    if (input.notes !== undefined) patch.notes = text(input.notes);
    if (input.address !== undefined) patch.address = text(input.address);
    if (input.isField !== undefined) patch.isField = input.isField;
    if (input.priority !== undefined) patch.priority = input.priority;
    if (input.dueAt !== undefined && input.dueAt) {
      patch.dueAt = input.dueAt;
      patch.pickupAt = input.dueAt;
      // A new promise: the breach flag starts again.
      patch.slaBreachedAt = null;
    }
    if (input.warrantyClaimId !== undefined) patch.warrantyClaimId = input.warrantyClaimId ? input.warrantyClaimId.toLowerCase() : null;
    if (patch.itemName !== undefined || patch.complaint !== undefined) patch.label = jobLabel({ itemName: patch.itemName ?? row.itemName, complaint: patch.complaint ?? row.complaint, label: row.label });
    if (Object.keys(patch).length === 0) return;
    await tx.update(serviceJobs).set(patch).where(eq(serviceJobs._id, row._id));
    await recordJobEvent(tx, row._id, "edited", input.dueAt ? `Due date changed by ${actor.operator.name}` : `Card edited by ${actor.operator.name}`, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: row._id, resourceName: row.number, changes: { after: Object.keys(patch) } as never }, { tx });
  });
  return readJobCardFor(id, actor.scope);
}

/** Assign (or clear) the technician. */
export async function assignTechnician(id: string, technicianId: string | null, actor: JobActor): Promise<JobCardView> {
  await withTransaction("service-job.assign", async (tx) => {
    const row = await lockJob(tx, id, actor);
    assertOpen(row);
    let name = "nobody";
    if (technicianId) {
      const [tech] = await tx.select({ id: staff.id, name: staff.name }).from(staff).where(eq(staff.id, technicianId.toLowerCase())).limit(1);
      if (!tech) throw new ValidationError({ technicianId: ["No such team member"] });
      name = tech.name;
    }
    if ((row.technicianId ?? null) === (technicianId ? technicianId.toLowerCase() : null)) return;
    await tx.update(serviceJobs).set({ technicianId: technicianId ? technicianId.toLowerCase() : null }).where(eq(serviceJobs._id, row._id));
    await recordJobEvent(tx, row._id, "assigned", `Assigned to ${name}`, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: row._id, resourceName: row.number, changes: { after: { technicianId } } as never }, { tx });
  });
  return readJobCardFor(id, actor.scope);
}

export interface MoveJobInput {
  to: ServiceJobStage;
  /** Received or diagnosing to in progress with no quote: the price was agreed ("Skip the quote"); the lines' total becomes the approved one. */
  skipQuote?: boolean;
  /** Into ready: tell the customer (default on). */
  tellCustomer?: boolean;
}

/** A plain move of the people doing the work (the board's drop, the stage buttons). Rules: job-rules.ts `canMove`. */
export async function moveJob(id: string, input: MoveJobInput, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  let notify = false;
  await withTransaction("service-job.move", async (tx) => {
    const row = await lockJob(tx, id, actor);
    if (row.stage === input.to) return;
    assertOpen(row);
    const refusal = moveRefusal(row.stage, input.to);
    if (refusal) throw new ConflictError(refusal, { from: row.stage, to: input.to });
    const patch: Partial<typeof serviceJobs.$inferInsert> = { stage: input.to, stageChangedAt: now };
    if (input.to === "in_progress" && (row.stage === "received" || row.stage === "diagnosing")) {
      if (!input.skipQuote) throw new ConflictError("Send a quote first, or skip it when the price was agreed", { from: row.stage });
      const lines = await tx.select().from(jobLines).where(eq(jobLines.jobId, row._id));
      patch.approvedTotal = totalsOf(lines).total;
    }
    if (input.to === "ready" && row.outcome === null) patch.outcome = "repaired";
    await tx.update(serviceJobs).set(patch).where(eq(serviceJobs._id, row._id));
    await recordJobEvent(tx, row._id, "stage", `Moved to ${input.to.replace("_", " ")} by ${actor.operator.name}`, actor, { stage: input.to, at: now });
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: row._id, resourceName: row.number, changes: { before: { stage: row.stage }, after: { stage: input.to } } as never }, { tx });
    notify = input.to === "ready" && input.tellCustomer !== false;
  });
  if (notify) await tellJobReady(id);
  return readJobCardFor(id, actor.scope);
}

/** Cancel a job with its reason: its holds are released and a live quote closes. Not once collected, nor after the sale was made. */
export async function cancelJob(id: string, reason: string, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  const why = text(reason, 500);
  if (!why) throw new ValidationError({ reason: ["Say why the job is cancelled"] });
  await withTransaction("service-job.cancel", async (tx) => {
    const row = await lockJob(tx, id, actor);
    if (row.stage === "cancelled") return;
    if (row.stage === "collected") throw new ConflictError(`Job ${row.number} was collected`, { stage: row.stage });
    if (row.balanceSaleId) throw new ConflictError(`Job ${row.number} was handed over: its sale is made`, { saleId: row.balanceSaleId });
    await tx.update(serviceJobs).set({ stage: "cancelled", stageChangedAt: now, cancelledAt: now, cancelledBy: actor.operator.id, cancelReason: why }).where(eq(serviceJobs._id, row._id));
    await tx.update(jobQuotes).set({ status: "expired" }).where(and(eq(jobQuotes.jobId, row._id), inArray(jobQuotes.status, ["draft", "sent", "viewed"])));
    await releaseJobHolds(tx, row._id);
    await recordJobEvent(tx, row._id, "cancelled", `Cancelled by ${actor.operator.name}: ${why}`, actor, { stage: "cancelled", at: now });
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: row._id, resourceName: row.number, changes: { before: { stage: row.stage }, after: { stage: "cancelled", reason: why } } as never }, { tx });
  });
  return readJobCardFor(id, actor.scope);
}

export interface JobDepositInput {
  amount: number;
  method: MoneyMethod;
  reference?: string | null;
  registerId?: string | null;
  registerSessionId?: string | null;
  registerSessionKey?: string | null;
  requestKey: string;
}

/**
 * A deposit for the job: a customer receipt (`recordCustomerReceipt`, the receivables' own path) left as the customer's
 * advance, named by the job (`deposit_receipt_id`). At hand over the advance pays the sale (job-handover.ts). One deposit per
 * job; the same key answers the same receipt.
 */
export async function takeJobDeposit(id: string, input: JobDepositInput, actor: JobActor): Promise<JobCardView> {
  const job = await readJobCardFor(id, actor.scope);
  if (isFinished(job.stage)) throw new ConflictError(`Job ${job.number} is ${job.stage}`, { stage: job.stage });
  if (!(input.amount > 0)) throw new ValidationError({ amount: ["A deposit is more than nothing"] });
  const key = `job:${actor.operator.id}:${input.requestKey}`;
  // The same take again answers the job (the receipt's request key is the same); another deposit is refused.
  if (job.deposit.receiptId) {
    throw new ConflictError("This job already has a deposit", { receiptId: job.deposit.receiptId });
  }
  const receiptActor: ReceiptActor = {
    userId: actor.operator.id,
    name: actor.operator.name,
    scope: actor.scope,
    permissions: actor.operator.isOwner ? ALL_PERMISSIONS : actor.operator.permissions,
    audit: actor.audit,
  };
  const receipt = await recordCustomerReceipt(
    {
      customerId: job.customer.id,
      locationId: job.locationId,
      method: input.method,
      amount: input.amount,
      reference: input.reference ?? null,
      note: `Deposit for job ${job.number}`,
      allocations: [],
      autoAllocate: false,
      till: input.registerId ? { registerId: input.registerId, registerSessionId: input.registerSessionId ?? null, registerSessionKey: input.registerSessionKey ?? null } : null,
      requestKey: key,
    },
    receiptActor,
  );
  if (receipt.unallocatedAmount <= 0 || receipt.allocations.length > 0) throw new ConflictError("The payment went to the customer's dues, not a deposit");
  const linked = await withTransaction("service-job.deposit", async (tx) => {
    const row = await lockJob(tx, id, actor);
    if (row.depositReceiptId) return row.depositReceiptId === receipt.id;
    await tx.update(serviceJobs).set({ depositAmount: receipt.amount, depositReceiptId: receipt.id }).where(eq(serviceJobs._id, row._id));
    await recordJobEvent(tx, row._id, "payment", `Deposit of ${receipt.amount} taken (${receipt.number})`, actor, { meta: { receiptId: receipt.id, amount: receipt.amount } });
    await audit(actor.audit, { action: "PAYMENT", resource: "serviceJob" as never, resourceId: row._id, resourceName: row.number, changes: { after: { deposit: receipt.amount, receipt: receipt.number } } as never }, { tx });
    return true;
  });
  if (!linked) throw new ConflictError(`The job has another deposit: the money is kept as the customer's advance on ${receipt.number}`, { receiptId: receipt.id });
  await postCustomerReceiptSafely(receipt.id).catch(() => undefined);
  return readJobCardFor(id, actor.scope);
}

