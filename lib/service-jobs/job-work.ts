import { and, asc, eq, isNull, sql } from "drizzle-orm";
import { jobAttachments, jobLines, jobTimers, jobVisits, products, productVariants, serviceJobs, users as staff, type JobAttachmentTag, type JobLineKind } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { isValidId } from "@/lib/ids";
import { type JobActor } from "./job-actor";
import { recordJobEvent } from "./job-events";
import { queueModuleNotice } from "@/lib/port-shims/lane-notices";
import { sendJobMessage } from "./job-messages";
import { isFinished, lockJob } from "./job-store";
import { money4, qty6, totalsOf } from "./job-rules";
import { readJobCardFor, type JobCardView } from "./job-read";
import { syncJobHolds } from "./job-stock";
import { lineHoldsGarments } from "@/lib/laundry/garments/garments";

/**
 * CG3 W3-T5 (F8.2, F8.5, F9; SV16 Work, Visits and Photos tabs, SV20): the work on a job: parts and labour lines, timers,
 * attachments and field visits. Parts are held on stock (job-stock.ts) while the job is open and leave it once, at hand over.
 * A job with no sale keeps its `price` equal to the lines' total; a line added after the customer approved a quote is marked,
 * and a total above the approved one needs a revised quote before hand over (job-rules.ts `needsRevisedQuote`).
 */

export interface JobLineInput {
  kind: JobLineKind;
  /** A part's product (required); a labour line's service product (optional). */
  productId?: string | null;
  variantId?: string | null;
  /** Labour text, or a part's name when it is not the product's. */
  label?: string | null;
  /** Parts: units. Labour: hours. */
  qty: number;
  /** Default: the product's price. */
  unitPrice?: number | null;
}

function checkQty(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) throw new ValidationError({ qty: ["A quantity above 0"] });
  return qty6(n);
}

async function keepTotals(tx: Tx, jobId: string): Promise<void> {
  const lines = await tx.select().from(jobLines).where(eq(jobLines.jobId, jobId));
  const [job] = await tx.select({ depositSaleId: serviceJobs.depositSaleId, balanceSaleId: serviceJobs.balanceSaleId }).from(serviceJobs).where(eq(serviceJobs._id, jobId)).limit(1);
  // A till job's price is its sale's; a card job's is its lines' total.
  if (job && !job.depositSaleId && !job.balanceSaleId) await tx.update(serviceJobs).set({ price: totalsOf(lines).total }).where(eq(serviceJobs._id, jobId));
}

async function lineFacts(tx: Tx, input: JobLineInput): Promise<{ productId: string | null; variantId: string | null; label: string; unitPrice: number }> {
  const productId = input.productId ? input.productId.toLowerCase() : null;
  const variantId = input.variantId ? input.variantId.toLowerCase() : null;
  let label = String(input.label ?? "").trim();
  let price: number | null = input.unitPrice === undefined || input.unitPrice === null ? null : Number(input.unitPrice);
  if (price !== null && (!Number.isFinite(price) || price < 0)) throw new ValidationError({ unitPrice: ["A price of at least 0"] });
  if (input.kind === "part" && !productId) throw new ValidationError({ productId: ["Choose the part"] });
  if (productId) {
    const [product] = await tx.select({ id: products._id, name: products.name, sku: products.sku, price: products.price }).from(products).where(eq(products._id, productId)).limit(1);
    if (!product) throw new ValidationError({ productId: ["No such product"] });
    let sku = product.sku;
    let productPrice = product.price;
    if (variantId) {
      const [variant] = await tx.select({ sku: productVariants.sku, price: productVariants.price }).from(productVariants).where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId))).limit(1);
      if (!variant) throw new ValidationError({ variantId: ["No such variant"] });
      sku = variant.sku ?? sku;
      productPrice = variant.price;
    }
    if (!label) label = sku ? `${product.name} (${sku})` : product.name;
    if (price === null) price = productPrice;
  }
  if (!label) throw new ValidationError({ label: ["Say what the work is"] });
  if (price === null) throw new ValidationError({ unitPrice: ["Give the price"] });
  return { productId, variantId, label: label.slice(0, 200), unitPrice: money4(price) };
}

export async function addJobLine(id: string, input: JobLineInput, actor: JobActor): Promise<JobCardView> {
  const quantity = checkQty(input.qty);
  await withTransaction("service-job.line.add", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (isFinished(job.stage) || job.balanceSaleId) throw new ConflictError(`Job ${job.number} is ${job.stage}: its lines change no more`);
    const facts = await lineFacts(tx, input);
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${jobLines.position}), -1) + 1` }).from(jobLines).where(eq(jobLines.jobId, job._id));
    await tx.insert(jobLines).values({ jobId: job._id, kind: input.kind, ...facts, qty: quantity, position: Number(next), afterApproval: job.approvedTotal !== null, addedBy: actor.operator.id });
    await keepTotals(tx, job._id);
    if (input.kind === "part") await syncJobHolds(tx, job._id);
    await recordJobEvent(tx, job._id, "line", `${input.kind === "part" ? "Part" : "Labour"} added: ${facts.label}`, actor);
    await audit(actor.audit, { action: "UPDATE", resource: "serviceJob" as never, resourceId: job._id, resourceName: job.number, changes: { after: { line: facts.label, qty: quantity, unitPrice: facts.unitPrice } } as never }, { tx });
  });
  return readJobCardFor(id, actor.scope);
}

export async function updateJobLine(id: string, lineId: string, input: { qty?: number; unitPrice?: number; label?: string }, actor: JobActor): Promise<JobCardView> {
  await withTransaction("service-job.line.update", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (isFinished(job.stage) || job.balanceSaleId) throw new ConflictError(`Job ${job.number} is ${job.stage}: its lines change no more`);
    if (!isValidId(lineId)) throw new NotFoundError("Line");
    const [line] = await tx.select().from(jobLines).where(and(eq(jobLines._id, lineId.toLowerCase()), eq(jobLines.jobId, job._id))).limit(1);
    if (!line) throw new NotFoundError("Line");
    const patch: Partial<typeof jobLines.$inferInsert> = {};
    if (input.qty !== undefined) patch.qty = checkQty(input.qty);
    if (input.unitPrice !== undefined) {
      const price = Number(input.unitPrice);
      if (!Number.isFinite(price) || price < 0) throw new ValidationError({ unitPrice: ["A price of at least 0"] });
      patch.unitPrice = money4(price);
    }
    if (input.label !== undefined && input.label.trim()) patch.label = input.label.trim().slice(0, 200);
    if (Object.keys(patch).length === 0) return;
    await tx.update(jobLines).set(patch).where(eq(jobLines._id, line._id));
    await keepTotals(tx, job._id);
    if (line.kind === "part") await syncJobHolds(tx, job._id);
    await recordJobEvent(tx, job._id, "line", `Line changed: ${patch.label ?? line.label}`, actor);
  });
  return readJobCardFor(id, actor.scope);
}

/** Take a line off while the job is open (the quote a customer saw keeps its own copy of the lines). */
export async function removeJobLine(id: string, lineId: string, actor: JobActor): Promise<JobCardView> {
  await withTransaction("service-job.line.remove", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (isFinished(job.stage) || job.balanceSaleId) throw new ConflictError(`Job ${job.number} is ${job.stage}: its lines change no more`);
    if (!isValidId(lineId)) throw new NotFoundError("Line");
    // BT L Laundry (D-780): a line that bills a garment stays while the garment does (void the garment first).
    const garment = await lineHoldsGarments(tx, lineId.toLowerCase());
    if (garment) throw new ConflictError(`Garment ${garment} is on this line: void the garment first`, { garment });
    const [line] = await tx.delete(jobLines).where(and(eq(jobLines._id, lineId.toLowerCase()), eq(jobLines.jobId, job._id))).returning();
    if (!line) throw new NotFoundError("Line");
    await keepTotals(tx, job._id);
    if (line.kind === "part") await syncJobHolds(tx, job._id);
    await recordJobEvent(tx, job._id, "line", `Line removed: ${line.label}`, actor);
  });
  return readJobCardFor(id, actor.scope);
}

// ── Timers ─────────────────────────────────────────────────────────────────────

export async function startJobTimer(id: string, note: string | null, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  await withTransaction("service-job.timer.start", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (isFinished(job.stage)) throw new ConflictError(`Job ${job.number} is ${job.stage}`);
    const [running] = await tx.select().from(jobTimers).where(and(eq(jobTimers.staffId, actor.operator.id), isNull(jobTimers.endedAt))).limit(1);
    if (running) {
      if (running.jobId === job._id) return;
      throw new ConflictError("You already have a timer running on another job: stop it first", { jobId: running.jobId });
    }
    await tx.insert(jobTimers).values({ jobId: job._id, staffId: actor.operator.id, startedAt: now, note: note?.trim().slice(0, 300) || null });
  });
  return readJobCardFor(id, actor.scope);
}

export async function stopJobTimer(id: string, timerId: string, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  await withTransaction("service-job.timer.stop", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (!isValidId(timerId)) throw new NotFoundError("Timer");
    const [timer] = await tx.select().from(jobTimers).where(and(eq(jobTimers._id, timerId.toLowerCase()), eq(jobTimers.jobId, job._id))).for("update").limit(1);
    if (!timer) throw new NotFoundError("Timer");
    if (timer.endedAt) return;
    if (timer.staffId !== actor.operator.id && !actor.operator.isOwner && !actor.operator.permissions.includes("jobs.manage")) throw new ConflictError("Only the person who started a timer stops it");
    await tx.update(jobTimers).set({ endedAt: now }).where(eq(jobTimers._id, timer._id));
  });
  return readJobCardFor(id, actor.scope);
}

/** "Add as labour": the finished, unbilled time becomes one labour line at the given hourly rate (SV16 Time card foot). */
export async function billJobTime(id: string, rate: number, label: string | null, actor: JobActor): Promise<JobCardView> {
  const hourly = Number(rate);
  if (!Number.isFinite(hourly) || hourly < 0) throw new ValidationError({ rate: ["An hourly rate of at least 0"] });
  await withTransaction("service-job.timer.bill", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (isFinished(job.stage) || job.balanceSaleId) throw new ConflictError(`Job ${job.number} is ${job.stage}: its lines change no more`);
    const timers = await tx.select().from(jobTimers).where(and(eq(jobTimers.jobId, job._id), isNull(jobTimers.billedLineId))).orderBy(asc(jobTimers.startedAt));
    const done = timers.filter((timer) => timer.endedAt);
    const ms = done.reduce((sum, timer) => sum + (timer.endedAt!.getTime() - timer.startedAt.getTime()), 0);
    if (done.length === 0 || ms <= 0) throw new ConflictError("There is no finished time to bill");
    const hours = qty6(ms / 3_600_000);
    const [{ next }] = await tx.select({ next: sql<number>`coalesce(max(${jobLines.position}), -1) + 1` }).from(jobLines).where(eq(jobLines.jobId, job._id));
    const [line] = await tx
      .insert(jobLines)
      .values({ jobId: job._id, kind: "labour", label: (label?.trim() || "Labour").slice(0, 200), qty: hours, unitPrice: money4(hourly), position: Number(next), afterApproval: job.approvedTotal !== null, addedBy: actor.operator.id })
      .returning({ id: jobLines._id });
    for (const timer of done) await tx.update(jobTimers).set({ billedLineId: line!.id }).where(eq(jobTimers._id, timer._id));
    await keepTotals(tx, job._id);
    await recordJobEvent(tx, job._id, "line", `Time billed: ${hours} h`, actor);
  });
  return readJobCardFor(id, actor.scope);
}

// ── Attachments ────────────────────────────────────────────────────────────────

export interface JobAttachmentInput {
  tag: JobAttachmentTag;
  storageKey: string;
  name: string;
  size: number;
  contentType?: string | null;
  visitId?: string | null;
}

/** Record a file the page already uploaded (storage presign, `core/storage`); the job only keeps its key. */
export async function addJobAttachment(id: string, input: JobAttachmentInput, actor: JobActor): Promise<JobCardView> {
  await withTransaction("service-job.attachment", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (job.stage === "cancelled") throw new ConflictError(`Job ${job.number} is cancelled`);
    if (!input.storageKey.trim()) throw new ValidationError({ storageKey: ["Upload the file first"] });
    await tx.insert(jobAttachments).values({
      jobId: job._id,
      visitId: input.visitId ? input.visitId.toLowerCase() : null,
      tag: input.tag,
      kind: (input.contentType ?? "").startsWith("image/") ? "image" : "file",
      storageKey: input.storageKey.trim(),
      name: input.name.trim().slice(0, 200) || "file",
      contentType: input.contentType ?? null,
      size: Math.max(0, Math.trunc(input.size || 0)),
      addedBy: actor.operator.id,
    });
  });
  return readJobCardFor(id, actor.scope);
}

// ── Visits ─────────────────────────────────────────────────────────────────────

export interface PlanVisitInput {
  startsAt: Date;
  endsAt: Date;
  technicianId?: string | null;
  address?: string | null;
  note?: string | null;
  tellCustomer?: boolean;
}

/** Technician availability for the plan-a-visit select: "Free" or the busy windows that day (SV20). */
export async function technicianBusy(technicianId: string, from: Date, to: Date, exceptVisitId?: string): Promise<Array<{ startsAt: Date; endsAt: Date; jobId: string }>> {
  const { getDb } = await import("@/lib/pg/client");
  const rows = await getDb()
    .select({ startsAt: jobVisits.startsAt, endsAt: jobVisits.endsAt, jobId: jobVisits.jobId, id: jobVisits._id })
    .from(jobVisits)
    .where(and(eq(jobVisits.technicianId, technicianId.toLowerCase()), sql`${jobVisits.status} in ('planned', 'on_site')`, sql`${jobVisits.startsAt} < ${to} and ${jobVisits.endsAt} > ${from}`));
  return rows.filter((row) => row.id !== exceptVisitId).map(({ startsAt, endsAt, jobId }) => ({ startsAt, endsAt, jobId }));
}

export async function planVisit(id: string, input: PlanVisitInput, actor: JobActor): Promise<{ job: JobCardView; clash: boolean }> {
  if (!(input.endsAt.getTime() > input.startsAt.getTime())) throw new ValidationError({ endsAt: ["The visit ends after it starts"] });
  let visitId = "";
  let clash = false;
  await withTransaction("service-job.visit.plan", async (tx) => {
    const job = await lockJob(tx, id, actor);
    if (isFinished(job.stage)) throw new ConflictError(`Job ${job.number} is ${job.stage}`);
    const technicianId = input.technicianId ? input.technicianId.toLowerCase() : (job.technicianId ?? null);
    if (technicianId) {
      const [tech] = await tx.select({ id: staff.id }).from(staff).where(eq(staff.id, technicianId)).limit(1);
      if (!tech) throw new ValidationError({ technicianId: ["No such team member"] });
      // Another visit at the same time is allowed and shown as a warning (SV20).
      const [other] = await tx
        .select({ id: jobVisits._id })
        .from(jobVisits)
        .where(and(eq(jobVisits.technicianId, technicianId), sql`${jobVisits.status} in ('planned', 'on_site')`, sql`${jobVisits.startsAt} < ${input.endsAt} and ${jobVisits.endsAt} > ${input.startsAt}`))
        .limit(1);
      clash = !!other;
    }
    const address = String(input.address ?? job.address ?? "").trim() || null;
    const [visit] = await tx
      .insert(jobVisits)
      .values({ jobId: job._id, startsAt: input.startsAt, endsAt: input.endsAt, technicianId, address, note: input.note?.trim().slice(0, 1000) || null, createdBy: actor.operator.id, notifiedAt: input.tellCustomer ? new Date() : null })
      .returning({ id: jobVisits._id });
    visitId = visit!.id;
    if (!job.isField || (address && !job.address)) await tx.update(serviceJobs).set({ isField: true, ...(address && !job.address ? { address } : {}) }).where(eq(serviceJobs._id, job._id));
    await recordJobEvent(tx, job._id, "visit", `Visit planned for ${input.startsAt.toISOString().slice(0, 16).replace("T", " ")} UTC`, actor);
  });
  // P3D (D-672): "Tell the customer": the visit's text and email now (the catalogue's `job_visit_planned` words), WhatsApp and
  // Telegram queued; `notified_at` marks the visit as one the customer knows of, so its cancellation is told too.
  if (input.tellCustomer) {
    await sendJobMessage({ jobId: id.toLowerCase(), kind: "visit", visitId }).catch(() => undefined);
    await queueModuleNotice({ notice: "job_visit_planned", id: visitId });
  }
  return { job: await readJobCardFor(id, actor.scope), clash };
}

async function lockVisit(tx: Tx, jobId: string, visitId: string) {
  if (!isValidId(visitId)) throw new NotFoundError("Visit");
  const [visit] = await tx.select().from(jobVisits).where(and(eq(jobVisits._id, visitId.toLowerCase()), eq(jobVisits.jobId, jobId))).for("update").limit(1);
  if (!visit) throw new NotFoundError("Visit");
  return visit;
}

/** Check in on site (F9.2). Location is kept only when the technician sent it (the shop allows it, the person agreed). */
export async function checkInVisit(id: string, visitId: string, location: { lat: number; lng: number } | null, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  await withTransaction("service-job.visit.in", async (tx) => {
    const job = await lockJob(tx, id, actor);
    const visit = await lockVisit(tx, job._id, visitId);
    if (visit.status === "on_site") return;
    if (visit.status !== "planned" && visit.status !== "missed") throw new ConflictError(`This visit is ${visit.status}`);
    await tx.update(jobVisits).set({ status: "on_site", checkedInAt: now, checkInLat: location ? String(location.lat) : null, checkInLng: location ? String(location.lng) : null }).where(eq(jobVisits._id, visit._id));
    await recordJobEvent(tx, job._id, "visit", `${actor.operator.name} checked in on site`, actor, { at: now });
  });
  return readJobCardFor(id, actor.scope);
}

export async function checkOutVisit(id: string, visitId: string, signature: { png: string; signerName?: string; signedAt: string } | null, actor: JobActor, now: Date = new Date()): Promise<JobCardView> {
  await withTransaction("service-job.visit.out", async (tx) => {
    const job = await lockJob(tx, id, actor);
    const visit = await lockVisit(tx, job._id, visitId);
    if (visit.status === "done") return;
    if (visit.status !== "on_site") throw new ConflictError("Check in before you check out");
    await tx.update(jobVisits).set({ status: "done", checkedOutAt: now, ...(signature ? { signature } : {}) }).where(eq(jobVisits._id, visit._id));
    await recordJobEvent(tx, job._id, "visit", `${actor.operator.name} finished the visit`, actor, { at: now });
  });
  return readJobCardFor(id, actor.scope);
}

/** Cancels a planned (or missed) visit. P3D (D-672): a customer who was told of it is told it is off (`job_visit_cancelled`, every channel). */
export async function cancelVisit(id: string, visitId: string, actor: JobActor): Promise<JobCardView> {
  let tell = null as string | null;
  await withTransaction("service-job.visit.cancel", async (tx) => {
    const job = await lockJob(tx, id, actor);
    const visit = await lockVisit(tx, job._id, visitId);
    if (visit.status === "cancelled") return;
    if (visit.status !== "planned" && visit.status !== "missed") throw new ConflictError(`This visit is ${visit.status}`);
    await tx.update(jobVisits).set({ status: "cancelled" }).where(eq(jobVisits._id, visit._id));
    await recordJobEvent(tx, job._id, "visit", "Visit cancelled", actor);
    // A missed visit's window is past: nothing to call off for the customer.
    if (visit.notifiedAt && visit.status === "planned") tell = visit._id;
  });
  if (tell) await queueModuleNotice({ notice: "job_visit_cancelled", id: tell });
  return readJobCardFor(id, actor.scope);
}

