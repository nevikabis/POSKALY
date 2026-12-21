import { and, asc, desc, eq, gte, inArray, lte, notInArray, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  laundryCustomerAddresses,
  laundryDeliveries,
  laundryErrandAttempts,
  laundryErrands,
  laundryGarments,
  laundryRiders,
  serviceJobs,
  type JobSignatureJson,
  type LaundryErrandKind,
  type LaundryErrandProof,
  type LaundryErrandStatus,
  type LaundryFailReason,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { dayEnd, dayStart, isDay, resolveTimeZone, businessDay } from "../../dates/business-time";
import { nextDocumentNumber, prepareDocumentNumber } from "../../numbering";
import type { JobActor } from "../../service-jobs/job-actor";
import { recordJobEvent } from "../../service-jobs/job-events";
import { handOverJob, settleJob } from "../../service-jobs/job-handover";
import { intakeJob, lockJob } from "../../service-jobs/job-store";
import { getSettingsLean } from "../../settings/settings-store";
import { assertJobOpen, clean, idOrNotFound, idOrNull, mayDo, moneyOrNull, textOrNull } from "../laundry-access";
import { readLaundrySettings } from "../laundry-settings";
import { syncMinimumLine } from "../garments/garments";
import { deliverGarmentsInTx } from "../garments/garment-handover";
import { errandMoves, isFailReason, isLate, newOtp, otpHash, otpMatches, runOrder, statusAfterAssign, windowProblems } from "./delivery-rules";
import { readRiderRow, riderOfStaff, riderViews } from "./riders";
import { doorCodeCanSend, sendDoorCode, type DoorCodeChannel } from "./door-code";
import { recordCollected, riderCashOf, takeCodReceipt, type RiderCashView } from "./rider-cash";
import { savedRunOrder } from "./run-orders";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Pickup ও delivery"): a laundry's pickups and drop-offs (`LD-…`, numbered inside
 * the request's transaction).
 *
 * - A request names the job (a pickup without one opens a job card for the customer: "Laundry pickup"), an address from the
 *   customer's address book (its words copied onto the run), a time window (delivery-rules.ts) and optionally the rider.
 *   Its charge (the shop's pickup or delivery charge unless typed) goes onto the job's charge line (delivery-charges.ts,
 *   kept in step as the minimum's top-up is: a cancelled run takes its charge off). A retry with the same key answers the
 *   same run.
 * - A drop-off carries a four-digit code for the customer (answered once when made, and again by `resendErrandOtp`; the run
 *   keeps only its hash). At the door the rider takes the code or the customer's signature.
 * - A drop-off of every garment still in the shop (no garments named) is the job's hand over (job-handover.ts
 *   `handOverJob`): the same guard (each garment ready, QC passed), the job's one sale, the final delivery, the garments'
 *   tags retired; then the run is done. A drop-off of named garments is a partial delivery in the run's own transaction
 *   (garment-handover.ts `deliverGarmentsInTx`), tags retired with it. A pickup is done with the number of garments taken.
 * - A failed try at the door keeps its reason (`laundry_errand_attempts`, append-only); the run is tried again by giving it
 *   a rider and a window (`updateErrand`), or cancelled.
 *
 * Who: the dispatcher (`jobs.update`) makes, changes and cancels runs and may act for a rider; a rider (`laundry.rider`)
 * sees their own run list and acts on their own runs. Another branch's run is not found.
 */

export const ERRAND_NUMBER_KIND = "laundry-errand";
export const ERRAND_NUMBER_PREFIX = "LD-";

export interface ErrandAttemptView {
  id: string;
  outcome: "done" | "failed";
  reason: LaundryFailReason | null;
  note: string | null;
  at: Date;
}

export interface ErrandView {
  id: string;
  number: string;
  kind: LaundryErrandKind;
  jobId: string;
  jobNumber: string;
  customerId: string;
  customerName: string;
  locationId: string;
  addressId: string | null;
  address: string;
  phone: string | null;
  windowStart: Date;
  windowEnd: Date;
  riderId: string | null;
  riderName: string | null;
  status: LaundryErrandStatus;
  charge: number;
  garmentIds: string[];
  garmentNumbers: string[];
  /** A drop-off has a code for the door. */
  otpSet: boolean;
  /** BT L3 (D-787): the channel the code went out on (null: not sent, shown to staff once), when, and whether its one resend was used. */
  codeSentVia: DoorCodeChannel | null;
  codeSentAt: Date | null;
  codeResent: boolean;
  /** BT L3 (D-787): the rider collects the job's balance in cash at the door; what was collected. */
  cashOnDelivery: boolean;
  cashCollected: string | null;
  proof: LaundryErrandProof | null;
  receiverName: string | null;
  garmentCount: number | null;
  attempts: number;
  failReason: LaundryFailReason | null;
  deliveryId: string | null;
  doneAt: Date | null;
  note: string | null;
  cancelReason: string | null;
  late: boolean;
  history: ErrandAttemptView[];
  createdAt: Date;
}

type ErrandRow = typeof laundryErrands.$inferSelect;

async function errandViews(rows: readonly ErrandRow[], executor: Executor = getDb(), now: Date = new Date()): Promise<ErrandView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const jobIds = [...new Set(rows.map((row) => row.jobId))];
  const customerIds = [...new Set(rows.map((row) => row.customerId))];
  const riderIds = [...new Set(rows.map((row) => row.riderId).filter((id): id is string => Boolean(id)))];
  const garmentIds = [...new Set(rows.flatMap((row) => row.garmentIds ?? []))];
  const [jobs, people, riderRows, attempts, garments] = await Promise.all([
    executor.select({ id: serviceJobs._id, number: serviceJobs.number }).from(serviceJobs).where(inArray(serviceJobs._id, jobIds)),
    executor.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, customerIds)),
    riderIds.length ? executor.select().from(laundryRiders).where(inArray(laundryRiders._id, riderIds)) : Promise.resolve([]),
    executor.select().from(laundryErrandAttempts).where(inArray(laundryErrandAttempts.errandId, ids)).orderBy(asc(laundryErrandAttempts.at)),
    garmentIds.length ? executor.select({ id: laundryGarments._id, number: laundryGarments.number }).from(laundryGarments).where(inArray(laundryGarments._id, garmentIds)) : Promise.resolve([]),
  ]);
  const riders = await riderViews(riderRows, executor);
  const jobNumber = new Map(jobs.map((job) => [job.id, job.number]));
  const customerName = new Map(people.map((person) => [person.id, person.name]));
  const riderName = new Map(riders.map((rider) => [rider.id, rider.name]));
  const garmentNumber = new Map(garments.map((garment) => [garment.id, garment.number]));
  return rows.map((row) => ({
    id: row._id,
    number: row.number,
    kind: row.kind,
    jobId: row.jobId,
    jobNumber: jobNumber.get(row.jobId) ?? "",
    customerId: row.customerId,
    customerName: customerName.get(row.customerId) ?? "",
    locationId: row.locationId,
    addressId: row.addressId ?? null,
    address: row.address,
    phone: row.phone ?? null,
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    riderId: row.riderId ?? null,
    riderName: row.riderId ? (riderName.get(row.riderId) ?? null) : null,
    status: row.status,
    charge: Number(row.charge),
    garmentIds: [...(row.garmentIds ?? [])],
    garmentNumbers: (row.garmentIds ?? []).map((id) => garmentNumber.get(id) ?? "").filter(Boolean).sort(),
    otpSet: row.otpHash !== null,
    codeSentVia: (row.otpSentVia as DoorCodeChannel | null) ?? null,
    codeSentAt: row.otpSentAt ?? null,
    codeResent: row.otpResentAt !== null,
    cashOnDelivery: row.cashOnDelivery,
    cashCollected: row.cashCollected === null ? null : Number(row.cashCollected).toFixed(4),
    proof: row.proof ?? null,
    receiverName: row.receiverName ?? null,
    garmentCount: row.garmentCount ?? null,
    attempts: row.attempts,
    failReason: row.failReason ?? null,
    deliveryId: row.deliveryId ?? null,
    doneAt: row.doneAt ?? null,
    note: row.note ?? null,
    cancelReason: row.cancelReason ?? null,
    late: isLate(row, now),
    history: attempts
      .filter((attempt) => attempt.errandId === row._id)
      .map((attempt) => ({ id: attempt._id, outcome: attempt.outcome, reason: attempt.reason ?? null, note: attempt.note ?? null, at: attempt.at })),
    createdAt: row.createdAt,
  }));
}

async function lockErrand(tx: Tx, id: string, actor: JobActor): Promise<ErrandRow> {
  const [row] = await tx.select().from(laundryErrands).where(eq(laundryErrands._id, idOrNotFound(id, "Pickup or delivery"))).for("update").limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Pickup or delivery");
  return row;
}

/** The dispatcher, or the run's own rider. */
async function assertMayRide(row: ErrandRow, actor: JobActor, executor: Executor): Promise<void> {
  if (mayDo(actor, "jobs.update")) return;
  if (mayDo(actor, "laundry.rider") && row.riderId) {
    const rider = await riderOfStaff(actor.operator.id, executor);
    if (rider && rider._id === row.riderId) return;
  }
  throw new AuthorizationError("Only the run's rider, or someone who updates jobs, may do this");
}

function assertDispatcher(actor: JobActor): void {
  if (!mayDo(actor, "jobs.update")) throw new AuthorizationError("Booking and changing pickups and deliveries needs access to update jobs");
}

function dateOf(value: unknown, field: string): Date {
  const date = value instanceof Date ? value : new Date(String(value ?? ""));
  if (Number.isNaN(date.getTime())) throw new ValidationError({ [field]: ["A date and time"] });
  return date;
}

function addressWords(address: typeof laundryCustomerAddresses.$inferSelect): string {
  return [`${address.label}: ${address.address}`, address.area, address.landmark ? `near ${address.landmark}` : null].filter(Boolean).join(", ").slice(0, 700);
}

async function readErrandView(id: string, executor: Executor = getDb()): Promise<ErrandView> {
  const [row] = await executor.select().from(laundryErrands).where(eq(laundryErrands._id, id)).limit(1);
  if (!row) throw new NotFoundError("Pickup or delivery");
  return (await errandViews([row], executor))[0]!;
}

// ── Request ─────────────────────────────────────────────────────────────────────

export interface ErrandInput {
  kind: LaundryErrandKind;
  /** The job; a pickup without one opens a job card for `customerId`. */
  jobId?: string | null;
  customerId?: string | null;
  locationId?: string | null;
  addressId: string;
  windowStart: string | Date;
  windowEnd: string | Date;
  riderId?: string | null;
  /** Default: the shop's pickup or delivery charge. */
  charge?: number | string | null;
  /** A drop-off: the garments (none: every garment still in the shop, and the job's hand over). */
  garmentIds?: string[];
  note?: string | null;
  /** BT L3 (D-787): a whole-job drop-off whose rider collects the balance in cash. */
  cashOnDelivery?: boolean;
  requestKey: string;
}

export interface ErrandResult {
  errand: ErrandView;
  /**
   * A drop-off's code for the customer, answered once (null on a retry and for a pickup). BT L3 (D-787): null too when it went
   * to the customer by SMS or WhatsApp, or will when the rider leaves; shown here only when no channel can carry it.
   */
  otp: string | null;
  /** BT L3 (D-787): the channel the code went out on at booking. */
  codeSentVia: DoorCodeChannel | null;
  replayed: boolean;
}

export async function requestErrand(input: ErrandInput, actor: JobActor, now: Date = new Date()): Promise<ErrandResult> {
  assertDispatcher(actor);
  const requestKey = clean(input.requestKey).slice(0, 180);
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  if (input.kind !== "pickup" && input.kind !== "delivery") throw new ValidationError({ kind: ["Pickup or delivery"] });
  const windowStart = dateOf(input.windowStart, "windowStart");
  const windowEnd = dateOf(input.windowEnd, "windowEnd");
  const problems = windowProblems(windowStart, windowEnd, now);
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const typedCharge = input.charge === undefined || input.charge === null || input.charge === "" ? null : moneyOrNull(input.charge);
  if (input.charge !== undefined && input.charge !== null && input.charge !== "" && typedCharge === null) throw new ValidationError({ charge: ["An amount of at least 0"] });
  const addressId = idOrNotFound(input.addressId, "Address");
  const riderId = idOrNull(input.riderId, "riderId");
  const garmentIds = [...new Set((input.garmentIds ?? []).map((id) => idOrNotFound(id, "Garment")))];
  if (input.kind === "pickup" && garmentIds.length > 0) throw new ValidationError({ garmentIds: ["A pickup brings garments in: take them in on the job when they arrive"] });
  const cashOnDelivery = input.cashOnDelivery === true;
  if (cashOnDelivery && (input.kind !== "delivery" || garmentIds.length > 0)) throw new ValidationError({ cashOnDelivery: ["Cash on delivery is a drop-off of the whole job (its hand over makes the sale)"] });

  const db = getDb();
  const [earlier] = await db.select().from(laundryErrands).where(and(eq(laundryErrands.createdBy, actor.operator.id), eq(laundryErrands.requestKey, requestKey))).limit(1);
  if (earlier) {
    if (!canAccessLocation(actor.scope, earlier.locationId)) throw new NotFoundError("Pickup or delivery");
    return { errand: (await errandViews([earlier]))[0]!, otp: null, codeSentVia: null, replayed: true };
  }

  // A pickup for a customer without a job: the job card first (its own key, so a retry opens it once).
  let jobId = input.jobId ? idOrNotFound(input.jobId, "Job") : null;
  if (!jobId) {
    if (input.kind === "delivery") throw new ValidationError({ jobId: ["A delivery takes a job's garments: choose the job"] });
    if (!mayDo(actor, "jobs.create")) throw new AuthorizationError("Opening a job for a pickup needs access to create jobs");
    const customerId = idOrNotFound(input.customerId, "Customer");
    const locationId = idOrNotFound(input.locationId, "Branch");
    const [address] = await db.select().from(laundryCustomerAddresses).where(and(eq(laundryCustomerAddresses._id, addressId), eq(laundryCustomerAddresses.customerId, customerId))).limit(1);
    const opened = await intakeJob({ locationId, customerId, itemName: "Laundry pickup", complaint: `Pickup from ${address ? addressWords(address) : "the customer's address"}`.slice(0, 1000), requestKey: `errand:${requestKey}` }, actor, now);
    jobId = opened.job.id;
  }

  const settings = await readLaundrySettings();
  const otp = input.kind === "delivery" ? newOtp() : null;
  await prepareDocumentNumber({ kind: ERRAND_NUMBER_KIND, prefix: ERRAND_NUMBER_PREFIX, seedFrom: { column: laundryErrands.number } });
  const errandId = await withTransaction("laundry.errand.request", async (tx) => {
    const job = await lockJob(tx, jobId!, actor);
    assertJobOpen(job);
    const [address] = await tx.select().from(laundryCustomerAddresses).where(and(eq(laundryCustomerAddresses._id, addressId), eq(laundryCustomerAddresses.customerId, job.customerId))).limit(1);
    if (!address || address.status !== "active") throw new ValidationError({ addressId: ["Not one of this customer's addresses"] });
    if (riderId) {
      const rider = await readRiderRow(riderId, actor, tx).catch(() => null);
      if (!rider || rider.status !== "active") throw new ValidationError({ riderId: ["Not an active rider"] });
      if (rider.locationId && rider.locationId !== job.locationId) throw new ValidationError({ riderId: ["This rider rides for another branch"] });
    }
    if (garmentIds.length > 0) {
      const rows = await tx.select({ id: laundryGarments._id, status: laundryGarments.status }).from(laundryGarments).where(and(eq(laundryGarments.jobId, job._id), inArray(laundryGarments._id, garmentIds)));
      if (rows.length !== garmentIds.length) throw new ValidationError({ garmentIds: ["Not every garment is on this job"] });
      if (rows.some((row) => row.status === "delivered" || row.status === "void" || row.status === "lost")) throw new ValidationError({ garmentIds: ["A garment named has already left the shop"] });
    }
    const [customer] = await tx.select({ phone: customers.phone }).from(customers).where(eq(customers._id, job.customerId)).limit(1);
    const number = await nextDocumentNumber({ kind: ERRAND_NUMBER_KIND, prefix: ERRAND_NUMBER_PREFIX, seedFrom: { column: laundryErrands.number }, tx });
    const charge = typedCharge ?? (input.kind === "pickup" ? settings.pickupCharge : settings.deliveryCharge);
    const [row] = await tx
      .insert(laundryErrands)
      .values({
        number,
        kind: input.kind,
        jobId: job._id,
        customerId: job.customerId,
        locationId: job.locationId,
        addressId: address._id,
        address: addressWords(address),
        phone: address.phone ?? customer?.phone ?? null,
        windowStart,
        windowEnd,
        riderId,
        status: statusAfterAssign(riderId),
        charge,
        garmentIds,
        cashOnDelivery,
        note: textOrNull(input.note, 500),
        createdBy: actor.operator.id,
        requestKey,
      })
      .returning({ id: laundryErrands._id });
    if (otp) await tx.update(laundryErrands).set({ otpHash: otpHash(row!.id, otp), otpSetAt: now }).where(eq(laundryErrands._id, row!.id));
    // The charge line follows (and the minimum after it).
    await syncMinimumLine(tx, job, actor);
    await recordJobEvent(tx, job._id, "note", `${input.kind === "pickup" ? "Pickup" : "Delivery"} ${number} booked for ${windowStart.toISOString().slice(0, 16).replace("T", " ")}`, actor, { meta: { errandId: row!.id } });
    await audit(actor.audit, { action: "CREATE", resource: "laundryErrand", resourceId: row!.id, resourceName: number, changes: { after: { kind: input.kind, job: job.number, charge, riderId } } }, { tx });
    return row!.id;
  });
  // BT L3 (D-787): the code to the customer (after the commit, never queued): now, or when the rider leaves. Shown to staff once
  // only when no channel can carry it.
  let shown = otp;
  let codeSentVia: DoorCodeChannel | null = null;
  if (otp) {
    if (settings.codeSendAt === "booking") {
      codeSentVia = await sendAndNote(errandId, otp, now);
      if (codeSentVia) shown = null;
    } else if (await doorCodeCanSend((await readErrandView(errandId)).customerId)) {
      shown = null;
    }
  }
  return { errand: await readErrandView(errandId), otp: shown, codeSentVia, replayed: false };
}

/** Sends a run's code (door-code.ts) and notes the channel on the run; never the code. */
async function sendAndNote(errandId: string, code: string, now: Date): Promise<DoorCodeChannel | null> {
  const [row] = await getDb().select().from(laundryErrands).where(eq(laundryErrands._id, errandId)).limit(1);
  if (!row) return null;
  const sent = await sendDoorCode({
    errandId: row._id,
    number: row.number,
    customerId: row.customerId,
    locationId: row.locationId,
    phone: row.phone ?? null,
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    code,
    generation: String(row.otpSetAt?.getTime() ?? now.getTime()),
  });
  if (sent.sentVia) await getDb().update(laundryErrands).set({ otpSentVia: sent.sentVia, otpSentAt: new Date(), updatedAt: new Date() }).where(eq(laundryErrands._id, row._id));
  return sent.sentVia;
}

// ── Change, assign, try again ───────────────────────────────────────────────────

export interface ErrandUpdateInput {
  riderId?: string | null;
  windowStart?: string | Date;
  windowEnd?: string | Date;
  charge?: number | string | null;
  note?: string | null;
}

/** Give a run a rider or take it away, move its window, change its charge or note. A failed run tried again comes here. */
export async function updateErrand(id: string, input: ErrandUpdateInput, actor: JobActor, now: Date = new Date()): Promise<ErrandView> {
  assertDispatcher(actor);
  const riderId = input.riderId === undefined ? undefined : idOrNull(input.riderId, "riderId");
  const charge = input.charge === undefined ? undefined : input.charge === null || input.charge === "" ? 0 : moneyOrNull(input.charge);
  if (charge === null) throw new ValidationError({ charge: ["An amount of at least 0"] });
  const errandId = await withTransaction("laundry.errand.update", async (tx) => {
    const errand = await lockErrand(tx, id, actor);
    if (!errandMoves(errand.status).assign) throw new ConflictError(`${errand.number} is ${errand.status}: it changes no more`);
    const job = await lockJob(tx, errand.jobId, actor);
    const patch: Partial<typeof laundryErrands.$inferInsert> = { updatedAt: now };
    if (input.windowStart !== undefined || input.windowEnd !== undefined) {
      const start = input.windowStart !== undefined ? dateOf(input.windowStart, "windowStart") : errand.windowStart;
      const end = input.windowEnd !== undefined ? dateOf(input.windowEnd, "windowEnd") : errand.windowEnd;
      const problems = windowProblems(start, end, now);
      if (Object.keys(problems).length > 0) throw new ValidationError(problems);
      patch.windowStart = start;
      patch.windowEnd = end;
    }
    if (riderId !== undefined) {
      if (riderId) {
        const rider = await readRiderRow(riderId, actor, tx).catch(() => null);
        if (!rider || rider.status !== "active") throw new ValidationError({ riderId: ["Not an active rider"] });
        if (rider.locationId && rider.locationId !== errand.locationId) throw new ValidationError({ riderId: ["This rider rides for another branch"] });
      }
      patch.riderId = riderId;
    }
    // A failed run tried again, or a rider given or taken: assigned with a rider, requested without.
    if (riderId !== undefined || errand.status === "failed" || patch.windowStart) patch.status = statusAfterAssign(riderId === undefined ? (errand.riderId ?? null) : riderId);
    if (patch.status && errand.status === "failed") patch.failReason = null;
    if (charge !== undefined) patch.charge = charge;
    if (input.note !== undefined) patch.note = textOrNull(input.note, 500);
    await tx.update(laundryErrands).set(patch).where(eq(laundryErrands._id, errand._id));
    if (charge !== undefined) await syncMinimumLine(tx, job, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "laundryErrand", resourceId: errand._id, resourceName: errand.number, changes: { after: { riderId: patch.riderId, status: patch.status, charge: patch.charge, windowStart: patch.windowStart } } }, { tx });
    return errand._id;
  });
  return readErrandView(errandId);
}

/**
 * The rider is on the way. BT L3 (D-787): a drop-off whose code goes when the rider leaves (Settings → Laundry) gets a new code
 * now, sent to the customer after the commit (once: a second "on the way" sends nothing). A code no channel could carry is not
 * shown to the rider: the dispatcher's one resend shows it, or the rider takes a signature.
 */
export async function markErrandOut(id: string, actor: JobActor, now: Date = new Date()): Promise<ErrandView> {
  const { codeSendAt } = await readLaundrySettings();
  let code: string | null = null;
  const errandId = await withTransaction("laundry.errand.out", async (tx) => {
    code = null;
    const errand = await lockErrand(tx, id, actor);
    await assertMayRide(errand, actor, tx);
    if (errand.status === "out") return errand._id;
    if (!errandMoves(errand.status).out) throw new ConflictError(`${errand.number} is ${errand.status}: give it a rider first`);
    const patch: Partial<typeof laundryErrands.$inferInsert> = { status: "out", updatedAt: now };
    if (errand.kind === "delivery" && codeSendAt === "out" && !errand.otpSentAt) {
      code = newOtp();
      patch.otpHash = otpHash(errand._id, code);
      patch.otpSetAt = now;
    }
    await tx.update(laundryErrands).set(patch).where(eq(laundryErrands._id, errand._id));
    return errand._id;
  });
  const leaving: string | null = code;
  if (leaving) await sendAndNote(errandId, leaving, now);
  return readErrandView(errandId);
}

/**
 * A new code for a drop-off's door (the old one stops working). BT L3 (D-787): once per run, on request: sent to the customer by
 * SMS or WhatsApp after the commit; answered here (shown to staff once) only when no channel could carry it.
 */
export async function resendErrandOtp(id: string, actor: JobActor, now: Date = new Date()): Promise<{ errand: ErrandView; otp: string | null; codeSentVia: DoorCodeChannel | null }> {
  assertDispatcher(actor);
  const otp = newOtp();
  const errandId = await withTransaction("laundry.errand.otp", async (tx) => {
    const errand = await lockErrand(tx, id, actor);
    if (errand.kind !== "delivery") throw new ConflictError("Only a delivery has a code for the door");
    if (!errandMoves(errand.status).assign && errand.status !== "out") throw new ConflictError(`${errand.number} is ${errand.status}`);
    if (errand.otpResentAt) throw new ConflictError(`${errand.number}'s code was sent again once already: take a signature at the door`);
    await tx.update(laundryErrands).set({ otpHash: otpHash(errand._id, otp), otpSetAt: now, otpResentAt: now, otpSentVia: null, otpSentAt: null, updatedAt: now }).where(eq(laundryErrands._id, errand._id));
    return errand._id;
  });
  const codeSentVia = await sendAndNote(errandId, otp, now);
  return { errand: await readErrandView(errandId), otp: codeSentVia ? null : otp, codeSentVia };
}

// ── At the door ─────────────────────────────────────────────────────────────────

export interface ErrandCompleteInput {
  /** A drop-off: the code the customer reads out, or a signature. */
  otp?: string | null;
  signature?: JobSignatureJson | null;
  receiverName?: string | null;
  /** A pickup: how many garments were taken. */
  garmentCount?: number | null;
  note?: string | null;
  /** BT L3 (D-787): a cash-on-delivery run: the rider took the job's balance in cash. */
  collectCash?: boolean | null;
}

/**
 * Done at the door. A drop-off checks the code or takes the signature, then hands the garments over (the whole job through
 * the job's hand over; named garments as a partial delivery); a pickup notes how many garments came. Done twice: the same
 * run.
 */
export async function completeErrand(id: string, input: ErrandCompleteInput, actor: JobActor, now: Date = new Date()): Promise<ErrandView> {
  const db = getDb();
  const [found] = await db.select().from(laundryErrands).where(eq(laundryErrands._id, idOrNotFound(id, "Pickup or delivery"))).limit(1);
  if (!found || !canAccessLocation(actor.scope, found.locationId)) throw new NotFoundError("Pickup or delivery");
  await assertMayRide(found, actor, db);
  if (found.status === "done") return readErrandView(found._id);
  if (!errandMoves(found.status).complete) throw new ConflictError(`${found.number} is ${found.status}`);
  const receiverName = textOrNull(input.receiverName, 160) ?? input.signature?.signerName ?? null;
  const signature = input.signature?.png ? input.signature : null;

  if (found.kind === "pickup") {
    const count = input.garmentCount === null || input.garmentCount === undefined ? null : Number(input.garmentCount);
    if (count === null || !Number.isInteger(count) || count < 1 || count > 1000) throw new ValidationError({ garmentCount: ["How many garments were taken"] });
    await withTransaction("laundry.errand.pickup", async (tx) => {
      const errand = await lockErrand(tx, found._id, actor);
      if (errand.status === "done") return;
      await tx
        .update(laundryErrands)
        .set({ status: "done", doneAt: now, garmentCount: count, proof: signature ? "signature" : null, signature, receiverName, note: input.note !== undefined ? textOrNull(input.note, 500) : errand.note, updatedAt: now })
        .where(eq(laundryErrands._id, errand._id));
      await tx.insert(laundryErrandAttempts).values({ errandId: errand._id, riderId: errand.riderId, outcome: "done", note: textOrNull(input.note, 500), at: now, by: actor.operator.id });
      await recordJobEvent(tx, errand.jobId, "note", `Pickup ${errand.number}: ${count} garment${count === 1 ? "" : "s"} collected`, actor, { at: now, meta: { errandId: errand._id } });
    });
    return readErrandView(found._id);
  }

  // A drop-off: the code or the signature first.
  let proof: LaundryErrandProof;
  if (input.otp !== undefined && input.otp !== null && input.otp !== "") {
    if (!otpMatches(found._id, input.otp, found.otpHash)) throw new ValidationError({ otp: ["The code does not match: ask the customer again, or take a signature"] });
    proof = "otp";
  } else if (signature) {
    proof = "signature";
  } else {
    throw new ValidationError({ otp: ["Ask the customer for the code, or for a signature"] });
  }

  if (found.garmentIds.length === 0) {
    // BT L3 (D-787): cash on delivery: the rider says the balance was taken before anything leaves.
    if (found.cashOnDelivery) {
      if (input.collectCash !== true) throw new ValidationError({ collectCash: ["Collect the job's balance in cash, then confirm"] });
      if (!found.riderId) throw new ValidationError({ collectCash: ["Cash on delivery needs the run's rider"] });
    }
    // Every garment still in the shop: the job's own hand over (its guard, its one sale, the final delivery, the tags).
    const handed = await handOverJob(found.jobId, { signature, note: input.note ?? `Delivered by ${found.number}` }, actor, now);
    // The balance in cash: a receipt on the hand over's sale (once per run, by its key), then the job is collected.
    let cod: { receiptId: string | null; amount: number } | null = null;
    if (found.cashOnDelivery && handed.sale) {
      cod = await takeCodReceipt({ errandId: found._id, saleId: handed.sale.id, customerId: found.customerId, locationId: found.locationId }, actor);
      if (cod.amount > 0) await settleJob(found.jobId, actor, now);
    }
    await withTransaction("laundry.errand.handover", async (tx) => {
      const errand = await lockErrand(tx, found._id, actor);
      if (errand.status === "done") return;
      const [delivery] = await tx.select({ id: laundryDeliveries._id }).from(laundryDeliveries).where(eq(laundryDeliveries.jobId, errand.jobId)).orderBy(desc(laundryDeliveries.deliveredAt)).limit(1);
      if (cod && errand.riderId) {
        await recordCollected(tx, { riderId: errand.riderId, locationId: errand.locationId, errandId: errand._id, saleId: handed.sale?.id ?? null, receiptId: cod.receiptId, amount: cod.amount, by: actor.operator.id, now });
        await tx.update(laundryErrands).set({ cashCollected: Math.round(cod.amount * 10_000) / 10_000 }).where(eq(laundryErrands._id, errand._id));
      }
      await finishDropOff(tx, errand, { proof, signature, receiverName, deliveryId: delivery?.id ?? null, note: input.note ?? null, now }, actor);
    });
    return readErrandView(found._id);
  }

  const { qcRequired } = await readLaundrySettings();
  await withTransaction("laundry.errand.deliver", async (tx) => {
    const errand = await lockErrand(tx, found._id, actor);
    if (errand.status === "done") return;
    const job = await lockJob(tx, errand.jobId, actor);
    const deliveryId = await deliverGarmentsInTx(tx, job, errand.garmentIds, { receiverName, signature, note: input.note ?? `Delivered by ${errand.number}`, requestKey: `errand:${errand._id}`, qcRequired, now }, actor);
    await finishDropOff(tx, errand, { proof, signature, receiverName, deliveryId, note: input.note ?? null, now }, actor);
  });
  return readErrandView(found._id);
}

async function finishDropOff(
  tx: Tx,
  errand: ErrandRow,
  input: { proof: LaundryErrandProof; signature: JobSignatureJson | null; receiverName: string | null; deliveryId: string | null; note: string | null; now: Date },
  actor: JobActor,
): Promise<void> {
  await tx
    .update(laundryErrands)
    .set({ status: "done", doneAt: input.now, proof: input.proof, signature: input.signature, receiverName: input.receiverName, deliveryId: input.deliveryId, updatedAt: input.now })
    .where(eq(laundryErrands._id, errand._id));
  await tx.insert(laundryErrandAttempts).values({ errandId: errand._id, riderId: errand.riderId, outcome: "done", note: textOrNull(input.note, 500), at: input.now, by: actor.operator.id });
  await recordJobEvent(tx, errand.jobId, "note", `Delivery ${errand.number} done (${input.proof === "otp" ? "code" : "signature"})`, actor, { at: input.now, meta: { errandId: errand._id, deliveryId: input.deliveryId } });
  await audit(actor.audit, { action: "UPDATE", resource: "laundryErrand", resourceId: errand._id, resourceName: errand.number, changes: { after: { status: "done", proof: input.proof } } }, { tx });
}

/** A try at the door that did not work: the reason kept, the run waits to be tried again or cancelled. */
export async function failErrand(id: string, input: { reason: LaundryFailReason; note?: string | null }, actor: JobActor, now: Date = new Date()): Promise<ErrandView> {
  if (!isFailReason(input.reason)) throw new ValidationError({ reason: ["Not home, wrong address, refused, unreachable, not ready, weather or other"] });
  if (input.reason === "other" && !clean(input.note)) throw new ValidationError({ note: ["Say what happened"] });
  const errandId = await withTransaction("laundry.errand.fail", async (tx) => {
    const errand = await lockErrand(tx, id, actor);
    await assertMayRide(errand, actor, tx);
    if (errand.status === "failed") return errand._id;
    if (!errandMoves(errand.status).fail) throw new ConflictError(`${errand.number} is ${errand.status}`);
    await tx.update(laundryErrands).set({ status: "failed", attempts: errand.attempts + 1, failReason: input.reason, updatedAt: now }).where(eq(laundryErrands._id, errand._id));
    await tx.insert(laundryErrandAttempts).values({ errandId: errand._id, riderId: errand.riderId, outcome: "failed", reason: input.reason, note: textOrNull(input.note, 500), at: now, by: actor.operator.id });
    await recordJobEvent(tx, errand.jobId, "note", `${errand.kind === "pickup" ? "Pickup" : "Delivery"} ${errand.number} failed: ${input.reason.replace("_", " ")}${input.note ? ` (${clean(input.note).slice(0, 200)})` : ""}`, actor, { at: now, meta: { errandId: errand._id } });
    return errand._id;
  });
  return readErrandView(errandId);
}

/** Cancel a run not done: its charge comes off the job's charge line. */
export async function cancelErrand(id: string, reason: string, actor: JobActor, now: Date = new Date()): Promise<ErrandView> {
  assertDispatcher(actor);
  const why = clean(reason).slice(0, 300);
  if (!why) throw new ValidationError({ reason: ["Say why"] });
  const errandId = await withTransaction("laundry.errand.cancel", async (tx) => {
    const errand = await lockErrand(tx, id, actor);
    if (errand.status === "cancelled") return errand._id;
    if (!errandMoves(errand.status).cancel) throw new ConflictError(`${errand.number} is ${errand.status}`);
    const job = await lockJob(tx, errand.jobId, actor);
    await tx.update(laundryErrands).set({ status: "cancelled", cancelReason: why, updatedAt: now }).where(eq(laundryErrands._id, errand._id));
    await syncMinimumLine(tx, job, actor);
    await recordJobEvent(tx, errand.jobId, "note", `${errand.kind === "pickup" ? "Pickup" : "Delivery"} ${errand.number} cancelled: ${why}`, actor, { at: now, meta: { errandId: errand._id } });
    await audit(actor.audit, { action: "UPDATE", resource: "laundryErrand", resourceId: errand._id, resourceName: errand.number, changes: { after: { status: "cancelled", reason: why } } }, { tx });
    return errand._id;
  });
  return readErrandView(errandId);
}

// ── Reads ───────────────────────────────────────────────────────────────────────

export async function readErrand(id: string, actor: JobActor): Promise<ErrandView> {
  const [row] = await getDb().select().from(laundryErrands).where(eq(laundryErrands._id, idOrNotFound(id, "Pickup or delivery"))).limit(1);
  if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Pickup or delivery");
  return (await errandViews([row]))[0]!;
}

async function shopTimeZone(): Promise<string> {
  const settings = await getSettingsLean();
  return resolveTimeZone((settings as { general?: { timezone?: unknown } }).general?.timezone);
}

/** The window of a business day (the shop's time zone). */
async function dayWindow(day: string | null | undefined, now: Date): Promise<{ day: string; from: Date; to: Date }> {
  const zone = await shopTimeZone();
  const which = day && isDay(day) ? day : businessDay(now, zone);
  return { day: which, from: dayStart(which, zone), to: dayEnd(which, zone) };
}

export interface ErrandQuery {
  status?: LaundryErrandStatus;
  kind?: LaundryErrandKind;
  locationId?: string;
  riderId?: string;
  jobId?: string;
  /** A business day: the runs whose window touches it. */
  day?: string;
  /** The runs still to do (requested, assigned, out, failed). */
  open?: boolean;
  limit?: number;
}

export async function listErrands(query: ErrandQuery, actor: JobActor, now: Date = new Date()): Promise<ErrandView[]> {
  const conditions: SQL[] = [];
  if (query.status) conditions.push(eq(laundryErrands.status, query.status));
  if (query.open) conditions.push(notInArray(laundryErrands.status, ["done", "cancelled"]));
  if (query.kind) conditions.push(eq(laundryErrands.kind, query.kind));
  if (query.locationId) conditions.push(eq(laundryErrands.locationId, idOrNotFound(query.locationId, "Branch")));
  if (query.riderId) conditions.push(eq(laundryErrands.riderId, idOrNotFound(query.riderId, "Rider")));
  if (query.jobId) conditions.push(eq(laundryErrands.jobId, idOrNotFound(query.jobId, "Job")));
  if (query.day) {
    const window = await dayWindow(query.day, now);
    conditions.push(lte(laundryErrands.windowStart, window.to), gte(laundryErrands.windowEnd, window.from));
  }
  const rows = await getDb()
    .select()
    .from(laundryErrands)
    .where(conditions.length ? and(...conditions) : undefined)
    .orderBy(asc(laundryErrands.windowStart), asc(laundryErrands.number))
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 200));
  return errandViews(rows.filter((row) => canAccessLocation(actor.scope, row.locationId)), getDb(), now);
}

export interface RunListView {
  riderId: string;
  riderName: string;
  day: string;
  errands: ErrandView[];
  counts: { todo: number; done: number; failed: number };
  /** BT L3 (D-787): the order was set by hand for this day (move up or down), not by window. */
  ordered: boolean;
  /** BT L3 (D-787): the cash the rider holds, its age and the shop's warning. */
  cash: RiderCashView;
}

/** A rider's runs on a day, in order (default: the actor's own, today). */
export async function riderRunList(query: { riderId?: string | null; day?: string | null }, actor: JobActor, now: Date = new Date()): Promise<RunListView> {
  let riderId = query.riderId ? idOrNotFound(query.riderId, "Rider") : null;
  if (!riderId) {
    const mine = await riderOfStaff(actor.operator.id);
    if (!mine) throw new NotFoundError("You are not a rider: add yourself in Laundry › Riders");
    riderId = mine._id;
  } else if (!mayDo(actor, "jobs.update")) {
    const mine = await riderOfStaff(actor.operator.id);
    if (!mine || mine._id !== riderId) throw new AuthorizationError("A rider sees their own runs");
  }
  const rider = await readRiderRow(riderId, actor);
  const [view] = await riderViews([rider]);
  const window = await dayWindow(query.day, now);
  const rows = await getDb()
    .select()
    .from(laundryErrands)
    .where(and(eq(laundryErrands.riderId, rider._id), lte(laundryErrands.windowStart, window.to), gte(laundryErrands.windowEnd, window.from), sql`${laundryErrands.status} <> 'cancelled'`))
    .orderBy(asc(laundryErrands.windowStart))
    .limit(200);
  const saved = await savedRunOrder(rider._id, window.day);
  const errands = runOrder(await errandViews(rows.filter((row) => canAccessLocation(actor.scope, row.locationId)), getDb(), now), saved);
  return {
    riderId: rider._id,
    riderName: view?.name ?? "",
    day: window.day,
    ordered: saved.length > 0,
    cash: await riderCashOf(rider._id, actor, now),
    errands,
    counts: {
      todo: errands.filter((errand) => errand.status === "assigned" || errand.status === "out").length,
      done: errands.filter((errand) => errand.status === "done").length,
      failed: errands.filter((errand) => errand.status === "failed").length,
    },
  };
}
