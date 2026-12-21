import { and, desc, eq, isNull, ne } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  laundryComplaints,
  laundryGarments,
  laundryGarmentStages,
  LAUNDRY_COMPLAINT_KINDS,
  LAUNDRY_LIABILITIES,
  LAUNDRY_SETTLEMENTS,
  type LaundryComplaintKind,
  type LaundryComplaintStatus,
  type LaundryLiability,
  type LaundrySettlement,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { ALL_PERMISSIONS } from "@/config/permissions.config";
import { createExpense } from "../../expenses/expenses";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import type { JobActor } from "../../service-jobs/job-actor";
import { recordJobEvent } from "../../service-jobs/job-events";
import { issueStoreCredit } from "../../store-credit/store-credit";
import { clean, idOrNotFound, idOrNull, LAUNDRY_CLAIMS_PERMISSION, moneyOrNull, requireKey, textOrNull } from "../laundry-access";
import { checkSettlement } from "../garments/garment-rules";

/**
 * BT L Laundry (D-780, 11-laundry.md "হারানো/ভুল garment ও ক্ষতিপূরণ"): a complaint about one garment (`LC-…`, numbered
 * inside its transaction): lost, handed to the wrong customer (the garment they got instead), damaged, or other, with what
 * the customer says it was worth. Settled once by someone holding `laundry.claims`:
 *
 *   liability   shop, shared, customer or none (customer or none: nothing is paid);
 *   payout      cash or bank: an expense of the category and money account chosen (`createExpense`, its own number and
 *               journal posted after the commit: Dr the category / Cr the money account; needs `accounting.expenses`);
 *   store credit goodwill store credit to the garment's owner (`issueStoreCredit`: Dr goodwill_expense / Cr
 *               store_credit_payable, posted after the commit).
 *
 * The money document is made first under a key of the complaint's (`laundry-complaint:<id>`), so a retry finds it and pays
 * once; the complaint then records it. A lost garment settled is `lost` (it no longer holds the job's hand over back). A
 * complaint rejected pays nothing. Nothing is deleted.
 */

export const COMPLAINT_NUMBER_KIND = "laundry-complaint";
export const COMPLAINT_NUMBER_PREFIX = "LC-";

export interface ComplaintView {
  id: string;
  number: string;
  garmentId: string;
  garmentNumber: string;
  garmentKind: string;
  jobId: string;
  customerId: string;
  customerName: string;
  locationId: string;
  kind: LaundryComplaintKind;
  description: string;
  otherGarmentId: string | null;
  declaredValue: number | null;
  status: LaundryComplaintStatus;
  liability: LaundryLiability | null;
  compensation: number;
  settlement: LaundrySettlement | null;
  expenseId: string | null;
  storeCreditId: string | null;
  decisionNote: string | null;
  decidedAt: Date | null;
  createdAt: Date;
}

async function complaintViews(rows: Array<typeof laundryComplaints.$inferSelect>): Promise<ComplaintView[]> {
  if (rows.length === 0) return [];
  const db = getDb();
  const out: ComplaintView[] = [];
  for (const row of rows) {
    const [garment] = await db.select({ number: laundryGarments.number, kind: laundryGarments.kind }).from(laundryGarments).where(eq(laundryGarments._id, row.garmentId)).limit(1);
    const [customer] = await db.select({ name: customers.name }).from(customers).where(eq(customers._id, row.customerId)).limit(1);
    out.push({
      id: row._id,
      number: row.number,
      garmentId: row.garmentId,
      garmentNumber: garment?.number ?? "",
      garmentKind: garment?.kind ?? "",
      jobId: row.jobId,
      customerId: row.customerId,
      customerName: customer?.name ?? "",
      locationId: row.locationId,
      kind: row.kind,
      description: row.description,
      otherGarmentId: row.otherGarmentId ?? null,
      declaredValue: row.declaredValue === null ? null : Number(row.declaredValue),
      status: row.status,
      liability: row.liability ?? null,
      compensation: Number(row.compensation),
      settlement: row.settlement ?? null,
      expenseId: row.expenseId ?? null,
      storeCreditId: row.storeCreditId ?? null,
      decisionNote: row.decisionNote ?? null,
      decidedAt: row.decidedAt ?? null,
      createdAt: row.createdAt,
    });
  }
  return out;
}

async function lockComplaint(tx: Tx, id: string, actor: JobActor) {
  const [row] = await tx.select().from(laundryComplaints).where(eq(laundryComplaints._id, idOrNotFound(id, "Complaint"))).for("update").limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Complaint");
  return row;
}

export interface ComplaintInput {
  garmentId: string;
  kind: LaundryComplaintKind;
  description: string;
  otherGarmentId?: string | null;
  declaredValue?: number | null;
  requestKey: string;
}

export async function openComplaint(input: ComplaintInput, actor: JobActor): Promise<{ complaint: ComplaintView; replayed: boolean }> {
  requireKey(actor, "jobs.update", "Recording a complaint needs access to update jobs");
  const requestKey = clean(input.requestKey).slice(0, 200);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  if (!(LAUNDRY_COMPLAINT_KINDS as readonly string[]).includes(input.kind)) throw new ValidationError({ kind: ["Lost, wrong garment, damaged or other"] });
  const description = clean(input.description).slice(0, 1000);
  if (!description) throw new ValidationError({ description: ["Say what happened"] });
  const declared = input.declaredValue === undefined || input.declaredValue === null ? null : moneyOrNull(input.declaredValue);
  if (input.declaredValue !== undefined && input.declaredValue !== null && declared === null) throw new ValidationError({ declaredValue: ["An amount of at least 0"] });
  const garmentId = idOrNotFound(input.garmentId, "Garment");
  const otherGarmentId = idOrNull(input.otherGarmentId, "otherGarmentId");
  if (input.kind === "wrong_garment" && otherGarmentId === garmentId) throw new ValidationError({ otherGarmentId: ["The garment given instead is another one"] });
  const db = getDb();
  const [earlier] = await db.select().from(laundryComplaints).where(and(eq(laundryComplaints.createdBy, actor.operator.id), eq(laundryComplaints.requestKey, requestKey))).limit(1);
  if (earlier) return { complaint: (await complaintViews([earlier]))[0]!, replayed: true };
  await prepareDocumentNumber({ kind: COMPLAINT_NUMBER_KIND, prefix: COMPLAINT_NUMBER_PREFIX, seedFrom: { column: laundryComplaints.number } });
  const id = await withTransaction("laundry.complaint.open", async (tx) => {
    const [garment] = await tx.select().from(laundryGarments).where(eq(laundryGarments._id, garmentId)).for("update").limit(1);
    if (!garment || !canAccessLocation(actor.scope, garment.locationId)) throw new NotFoundError("Garment");
    if (garment.status === "void") throw new ConflictError(`${garment.number} is void`);
    if (otherGarmentId) {
      const [other] = await tx.select({ id: laundryGarments._id }).from(laundryGarments).where(eq(laundryGarments._id, otherGarmentId)).limit(1);
      if (!other) throw new ValidationError({ otherGarmentId: ["No such garment"] });
    }
    const number = await nextDocumentNumber({ kind: COMPLAINT_NUMBER_KIND, prefix: COMPLAINT_NUMBER_PREFIX, seedFrom: { column: laundryComplaints.number }, tx });
    const [row] = await tx
      .insert(laundryComplaints)
      .values({
        number,
        garmentId: garment._id,
        jobId: garment.jobId,
        customerId: garment.customerId,
        locationId: garment.locationId,
        kind: input.kind,
        description,
        otherGarmentId: input.kind === "wrong_garment" ? otherGarmentId : null,
        declaredValue: declared,
        createdBy: actor.operator.id,
        requestKey,
      })
      .returning({ id: laundryComplaints._id });
    await recordJobEvent(tx, garment.jobId, "note", `Complaint ${number} (${input.kind.replace("_", " ")}) on ${garment.number}: ${description}`.slice(0, 500), actor);
    await audit(actor.audit, { action: "CREATE", resource: "laundryComplaint", resourceId: row!.id, resourceName: number, changes: { after: { garment: garment.number, kind: input.kind, declaredValue: declared } } as never }, { tx });
    return row!.id;
  });
  const [row] = await db.select().from(laundryComplaints).where(eq(laundryComplaints._id, id)).limit(1);
  return { complaint: (await complaintViews([row!]))[0]!, replayed: false };
}

export interface SettleInput {
  liability: LaundryLiability;
  compensation: number;
  settlement: LaundrySettlement;
  /** A payout: the expense category and the money account it is paid from. */
  categoryAccountId?: string | null;
  paidAccountId?: string | null;
  note?: string | null;
}

/** Decide the complaint: who is liable, what is paid and how. The money document first, then the complaint records it. */
export async function settleComplaint(id: string, input: SettleInput, actor: JobActor): Promise<ComplaintView> {
  requireKey(actor, LAUNDRY_CLAIMS_PERMISSION, "Settling a complaint needs the laundry claims key");
  if (!(LAUNDRY_LIABILITIES as readonly string[]).includes(input.liability)) throw new ValidationError({ liability: ["Shop, shared, customer or none"] });
  if (!(LAUNDRY_SETTLEMENTS as readonly string[]).includes(input.settlement)) throw new ValidationError({ settlement: ["Cash, store credit or nothing"] });
  const compensation = moneyOrNull(input.compensation);
  if (compensation === null) throw new ValidationError({ compensation: ["An amount of at least 0"] });
  const refusal = checkSettlement({ liability: input.liability, compensation, settlement: input.settlement });
  if (refusal) throw new ValidationError({ compensation: [refusal] });
  const db = getDb();
  const [complaint] = await db.select().from(laundryComplaints).where(eq(laundryComplaints._id, idOrNotFound(id, "Complaint"))).limit(1);
  if (!complaint || !canAccessLocation(actor.scope, complaint.locationId)) throw new NotFoundError("Complaint");
  if (complaint.status !== "open") return (await complaintViews([complaint]))[0]!;
  const [garment] = await db.select({ number: laundryGarments.number }).from(laundryGarments).where(eq(laundryGarments._id, complaint.garmentId)).limit(1);
  const key = `laundry-complaint:${complaint._id}`;
  const note = textOrNull(input.note, 500);

  let expenseId: string | null = null;
  let storeCreditId: string | null = null;
  if (compensation > 0 && input.settlement === "payout") {
    const categoryAccountId = idOrNull(input.categoryAccountId, "categoryAccountId");
    const paidAccountId = idOrNull(input.paidAccountId, "paidAccountId");
    if (!categoryAccountId) throw new ValidationError({ categoryAccountId: ["Choose the expense category"] });
    if (!paidAccountId) throw new ValidationError({ paidAccountId: ["Choose the cash or bank account it is paid from"] });
    const [customer] = await db.select({ name: customers.name }).from(customers).where(eq(customers._id, complaint.customerId)).limit(1);
    const expense = await createExpense(
      {
        day: new Date().toISOString().slice(0, 10),
        locationId: complaint.locationId,
        categoryAccountId,
        amount: compensation,
        description: `Laundry compensation ${complaint.number}: ${garment?.number ?? ""} (${complaint.kind.replace("_", " ")})`.slice(0, 200),
        payee: customer?.name ?? null,
        paidAccountId,
        reference: complaint.number,
        note,
        requestKey: key,
      },
      {
        userId: actor.operator.id,
        name: actor.operator.name,
        scope: actor.scope,
        permissions: actor.operator.isOwner ? [...ALL_PERMISSIONS] : actor.operator.permissions,
        audit: actor.audit,
      },
    );
    expenseId = expense.id;
  } else if (compensation > 0 && input.settlement === "store_credit") {
    const credit = await issueStoreCredit({
      customerId: complaint.customerId,
      amount: compensation,
      source: "goodwill",
      locationId: complaint.locationId,
      note: `Laundry compensation ${complaint.number}${note ? `: ${note}` : ""}`,
      actor: { id: actor.operator.id, name: actor.operator.name },
      idempotencyKey: key,
    });
    storeCreditId = credit.id;
  }

  await withTransaction("laundry.complaint.settle", async (tx) => {
    const row = await lockComplaint(tx, complaint._id, actor);
    if (row.status !== "open") return;
    const now = new Date();
    await tx
      .update(laundryComplaints)
      .set({ status: "settled", liability: input.liability, compensation, settlement: input.settlement, expenseId, storeCreditId, decisionNote: note, decidedAt: now, decidedBy: actor.operator.id, updatedAt: now })
      .where(eq(laundryComplaints._id, row._id));
    if (row.kind === "lost") {
      // Lost, wherever it was (a garment shown handed over went to someone else): its open department closes with it.
      await tx.update(laundryGarmentStages).set({ outAt: now, outBy: actor.operator.id, updatedAt: now }).where(and(eq(laundryGarmentStages.garmentId, row.garmentId), isNull(laundryGarmentStages.outAt)));
      await tx
        .update(laundryGarments)
        .set({ status: "lost", department: null, deliveredAt: null, updatedAt: now })
        .where(and(eq(laundryGarments._id, row.garmentId), ne(laundryGarments.status, "void")));
    }
    const paid = compensation > 0 ? `, ${compensation} as ${input.settlement === "payout" ? "cash" : "store credit"}` : "";
    await recordJobEvent(tx, row.jobId, "note", `Complaint ${row.number} settled: ${input.liability} liable${paid}`, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "laundryComplaint", resourceId: row._id, resourceName: row.number, changes: { after: { liability: input.liability, compensation, settlement: input.settlement, expenseId, storeCreditId } } as never }, { tx });
  });
  const [after] = await db.select().from(laundryComplaints).where(eq(laundryComplaints._id, complaint._id)).limit(1);
  return (await complaintViews([after!]))[0]!;
}

export async function rejectComplaint(id: string, reason: string, actor: JobActor): Promise<ComplaintView> {
  requireKey(actor, LAUNDRY_CLAIMS_PERMISSION, "Rejecting a complaint needs the laundry claims key");
  const why = clean(reason).slice(0, 500);
  if (!why) throw new ValidationError({ reason: ["Say why"] });
  const complaintId = await withTransaction("laundry.complaint.reject", async (tx) => {
    const row = await lockComplaint(tx, id, actor);
    if (row.status !== "open") throw new ConflictError(`Complaint ${row.number} is ${row.status}`);
    const now = new Date();
    await tx.update(laundryComplaints).set({ status: "rejected", decisionNote: why, decidedAt: now, decidedBy: actor.operator.id, updatedAt: now }).where(eq(laundryComplaints._id, row._id));
    await recordJobEvent(tx, row.jobId, "note", `Complaint ${row.number} rejected: ${why}`.slice(0, 500), actor);
    return row._id;
  });
  const [row] = await getDb().select().from(laundryComplaints).where(eq(laundryComplaints._id, complaintId)).limit(1);
  return (await complaintViews([row!]))[0]!;
}

export async function readComplaint(id: string, actor: JobActor): Promise<ComplaintView> {
  const [row] = await getDb().select().from(laundryComplaints).where(eq(laundryComplaints._id, idOrNotFound(id, "Complaint"))).limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Complaint");
  return (await complaintViews([row]))[0]!;
}

export async function listComplaints(query: { status?: LaundryComplaintStatus; garmentId?: string; jobId?: string; limit?: number }, actor: JobActor): Promise<ComplaintView[]> {
  const conditions = [];
  if (query.status) conditions.push(eq(laundryComplaints.status, query.status));
  if (query.garmentId) conditions.push(eq(laundryComplaints.garmentId, idOrNotFound(query.garmentId, "Garment")));
  if (query.jobId) conditions.push(eq(laundryComplaints.jobId, idOrNotFound(query.jobId, "Job")));
  const rows = await getDb()
    .select()
    .from(laundryComplaints)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(desc(laundryComplaints._id))
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 200));
  return complaintViews(rows.filter((row) => canAccessLocation(actor.scope, row.locationId)));
}
