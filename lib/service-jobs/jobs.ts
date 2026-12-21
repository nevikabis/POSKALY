import { and, desc, eq, inArray, lt, ne, notInArray, or, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/pg/client";
import { customers, sales, serviceJobs, users as staff, type ServiceJobStage } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { ApiError, AuthorizationError, ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { nextDocumentNumber } from "@/lib/numbering";

/**
 * Android v1 W13.T5 (needs-server jobs-module): service jobs, the work a shop takes in for a customer
 * and hands back at pickup (`service_jobs`; not the pg-boss `packages/jobs`).
 *
 * A job moves forward only: received, in progress, ready, collected. Its money is ordinary sales and
 * nothing here takes or moves money:
 *
 * - The deposit (part of the price, all of it, or nothing yet) is a sale made first through the
 *   existing POST /api/v1/pos/sales with `deposit`; the job only records its id (`depositSaleId`), its
 *   price is that sale's total and its customer the sale's. The balance is collected on that same sale
 *   (POST /api/v1/till/sales/:id/balance, `collectBalance`), never here. createSale is not changed.
 * - A job taken in without a sale carries its price; the sale made at pickup is recorded on it
 *   (`balanceSaleId`), and must be completed with nothing due.
 *
 * One sale pays for one job at most (the table's partial unique keys), and a job is collected only once
 * nothing is owed. A job is the creator's by its Idempotency-Key, and a create retried with another key
 * after a lost answer finds the job by its deposit sale, so a paid deposit never makes two jobs.
 *
 * Who: the routes check the permission keys (`jobs.view`, `jobs.create`, `jobs.update`) and pass the
 * person at the till with their branch scope; a job outside the scope is not found. There is no
 * business-module switch. Tenancy is RLS's.
 */

export const SERVICE_JOB_NUMBER_KIND = "service-job";
export const SERVICE_JOB_NUMBER_PREFIX = "J-";

// CG3 W3-T5: the stages grew from four to eight (db/jobs.ts). The till's PATCH still moves forward only; cancelling needs a reason
// and goes through job-store.ts (`cancelJob`), the quote's answer through job-quotes.ts.
const STAGE_ORDER: Readonly<Record<ServiceJobStage, number>> = {
  received: 0,
  diagnosing: 1,
  awaiting_approval: 2,
  waiting_parts: 3,
  in_progress: 4,
  ready: 5,
  collected: 6,
  cancelled: 7,
};

/** A sale's statuses that pay nothing toward a job (the goods and the money went back). */
const UNPAID_SALE_STATUSES: readonly string[] = ["voided", "returned"];

const LABEL_MAX = 200;
const NOTES_MAX = 1000;

export type ServiceJobRow = typeof serviceJobs.$inferSelect;

/** The person at the till, as a job's creator and reader. */
export interface ServiceJobActor {
  id: string;
  kind: "member" | "operator";
  scope: LocationScope;
}

export interface ServiceJobSaleView {
  id: string;
  number: string;
  total: number;
  paid: number;
  due: number;
  status: string;
}

export interface ServiceJobView {
  id: string;
  number: string;
  locationId: string;
  stage: ServiceJobStage;
  customer: { id: string; name: string; phone: string | null };
  label: string;
  price: number;
  pickupAt: Date;
  notes: string | null;
  depositSaleId: string | null;
  balanceSaleId: string | null;
  /** The deposit sale, else the balance sale, else null. */
  sale: ServiceJobSaleView | null;
  paid: number;
  balance: number;
  createdBy: { id: string; name: string };
  stageChangedAt: Date;
  collectedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface CreateServiceJobInput {
  locationId: string;
  customerId?: string | null;
  label: string;
  price?: number | null;
  pickupAt: Date;
  notes?: string | null;
  depositSaleId?: string | null;
  /** The creator's Idempotency-Key. */
  requestKey: string;
}

export interface UpdateServiceJobInput {
  stage?: ServiceJobStage;
  label?: string;
  price?: number;
  pickupAt?: Date;
  notes?: string | null;
  balanceSaleId?: string;
}

/** Money compared at the column's four decimals. */
function sameAmount(left: number, right: number): boolean {
  return Math.round(left * 10_000) === Math.round(right * 10_000);
}

/** Money rounded to the column's four decimals (a difference of two numerics read as numbers). */
function money4(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

const idOf = (value: string): string => String(value).trim().toLowerCase();

function labelOf(value: unknown, field = "label"): string {
  const label = String(value ?? "").trim();
  if (!label) throw new ValidationError({ [field]: ["Say what the work is"] });
  if (label.length > LABEL_MAX) throw new ValidationError({ [field]: [`At most ${LABEL_MAX} characters`] });
  return label;
}

function notesOf(value: unknown): string | null {
  const notes = String(value ?? "").trim();
  if (notes.length > NOTES_MAX) throw new ValidationError({ notes: [`At most ${NOTES_MAX} characters`] });
  return notes || null;
}

function priceOf(value: unknown): number {
  const price = Number(value);
  if (!Number.isFinite(price) || price < 0) throw new ValidationError({ price: ["The price is an amount of at least 0"] });
  return money4(price);
}

function instantOf(value: unknown, field: string): Date {
  const date = value instanceof Date ? value : new Date(String(value));
  if (Number.isNaN(date.getTime())) throw new ValidationError({ [field]: ["Not a time"] });
  return date;
}

// ── Reads ────────────────────────────────────────────────────────────────────

const depositSale = alias(sales, "deposit_sale");
const balanceSale = alias(sales, "balance_sale");

function selectJobs(executor: Executor) {
  return executor
    .select({
      job: serviceJobs,
      customerName: customers.name,
      customerPhone: customers.phone,
      creatorName: staff.name,
      deposit: {
        id: depositSale._id,
        number: depositSale.number,
        total: depositSale.total,
        paid: depositSale.paidAmount,
        due: depositSale.due,
        status: depositSale.status,
      },
      balance: {
        id: balanceSale._id,
        number: balanceSale.number,
        total: balanceSale.total,
        paid: balanceSale.paidAmount,
        due: balanceSale.due,
        status: balanceSale.status,
      },
    })
    .from(serviceJobs)
    .innerJoin(customers, eq(customers._id, serviceJobs.customerId))
    .innerJoin(staff, eq(staff.id, serviceJobs.createdBy))
    .leftJoin(depositSale, eq(depositSale._id, serviceJobs.depositSaleId))
    .leftJoin(balanceSale, eq(balanceSale._id, serviceJobs.balanceSaleId));
}

type SaleRead = { id: string; number: string; total: number; paid: number; due: number; status: string } | null;

/** A row of `selectJobs`: the job, its customer, its creator, and its sales (null when it has none). */
interface JobReadRow {
  job: ServiceJobRow;
  customerName: string;
  customerPhone: string | null;
  creatorName: string;
  deposit: SaleRead;
  balance: SaleRead;
}

/** Whether a sale still pays for its job (it was not voided or returned). */
function pays(sale: { status: string } | null): boolean {
  return sale !== null && !UNPAID_SALE_STATUSES.includes(sale.status);
}

/**
 * What a job has had paid and still owes, by its sale. Pure.
 * - With a deposit sale: what that sale has had paid and still owes; a voided one pays nothing.
 * - With a balance sale: the price, paid in full (the sale had nothing due when it was recorded).
 * - Without a sale: nothing paid, the price owed.
 */
export function jobMoney(job: Pick<ServiceJobRow, "price" | "depositSaleId" | "balanceSaleId">, sale: { paid: number; due: number; status: string } | null): { paid: number; balance: number } {
  if (job.depositSaleId) return pays(sale) ? { paid: sale!.paid, balance: sale!.due } : { paid: 0, balance: job.price };
  if (job.balanceSaleId) return pays(sale) ? { paid: job.price, balance: 0 } : { paid: 0, balance: job.price };
  return { paid: 0, balance: job.price };
}

function viewOf(row: JobReadRow): ServiceJobView {
  const job = row.job;
  const sale: SaleRead = row.deposit ?? row.balance ?? null;
  const money = jobMoney(job, sale);
  return {
    id: job._id,
    number: job.number,
    locationId: job.locationId,
    stage: job.stage,
    customer: { id: job.customerId, name: row.customerName, phone: row.customerPhone ?? null },
    label: job.label,
    price: job.price,
    pickupAt: job.pickupAt,
    notes: job.notes ?? null,
    depositSaleId: job.depositSaleId ?? null,
    balanceSaleId: job.balanceSaleId ?? null,
    sale: sale ? { id: sale.id, number: sale.number, total: sale.total, paid: sale.paid, due: sale.due, status: sale.status } : null,
    paid: money.paid,
    balance: money.balance,
    createdBy: { id: job.createdBy, name: row.creatorName },
    stageChangedAt: job.stageChangedAt,
    collectedAt: job.collectedAt ?? null,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

/** One job as the till reads it, or null (another tenant's is never found: RLS). */
export async function readServiceJob(id: string, executor: Executor = getDb()): Promise<ServiceJobView | null> {
  if (!isValidId(id)) return null;
  const [row] = (await selectJobs(executor).where(eq(serviceJobs._id, idOf(id))).limit(1)) as JobReadRow[];
  return row ? viewOf(row) : null;
}

/** One job inside the caller's branch scope; 404 otherwise. */
export async function readServiceJobFor(id: string, scope: LocationScope): Promise<ServiceJobView> {
  const job = await readServiceJob(id);
  if (!job || !canAccessLocation(scope, job.locationId)) throw new NotFoundError("Job");
  return job;
}

export interface ListServiceJobsParams {
  scope: LocationScope;
  locationId?: string | null;
  stage?: ServiceJobStage | null;
  /** Only the jobs not yet collected. */
  open?: boolean;
  customerId?: string | null;
  limit: number;
  /** The last id of the previous page: the jobs after it, newest first. */
  afterId?: string | null;
}

/** The jobs at the caller's branches, newest first (ids are time-sortable), `limit` of them and the cursor of the last while more follow. */
export async function listServiceJobs(params: ListServiceJobsParams): Promise<{ jobs: ServiceJobView[]; next: string | null }> {
  const conditions: SQL[] = [];
  if (params.scope.locationIds !== null) {
    if (params.scope.locationIds.length === 0) return { jobs: [], next: null };
    conditions.push(inArray(serviceJobs.locationId, [...params.scope.locationIds]));
  }
  if (params.locationId) conditions.push(eq(serviceJobs.locationId, idOf(params.locationId)));
  if (params.stage) conditions.push(eq(serviceJobs.stage, params.stage));
  if (params.open) conditions.push(notInArray(serviceJobs.stage, ["collected", "cancelled"]));
  if (params.customerId) conditions.push(eq(serviceJobs.customerId, idOf(params.customerId)));
  if (params.afterId) conditions.push(lt(serviceJobs._id, idOf(params.afterId)));
  const limit = Math.max(1, Math.min(200, Math.trunc(params.limit)));
  const rows = (await selectJobs(getDb())
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(serviceJobs._id))
    .limit(limit + 1)) as JobReadRow[];
  const page = rows.slice(0, limit).map(viewOf);
  const last = page[page.length - 1];
  return { jobs: page, next: rows.length > limit && last ? last.id : null };
}

// ── Writes ───────────────────────────────────────────────────────────────────

/** What a job needs to know of a sale that would pay for it. */
async function saleFacts(tx: Tx, saleId: string) {
  const [sale] = await tx
    .select({
      _id: sales._id,
      number: sales.number,
      locationId: sales.locationId,
      customerId: sales.customerId,
      total: sales.total,
      due: sales.due,
      dueKind: sales.dueKind,
      status: sales.status,
    })
    .from(sales)
    .where(eq(sales._id, saleId))
    .limit(1);
  return sale ?? null;
}

/** The job a sale already pays for, other than `exceptJobId`. */
async function jobPaidBy(executor: Executor, saleId: string, exceptJobId: string | null = null) {
  const bySale = or(eq(serviceJobs.depositSaleId, saleId), eq(serviceJobs.balanceSaleId, saleId))!;
  const [row] = await executor
    .select({ _id: serviceJobs._id, number: serviceJobs.number, locationId: serviceJobs.locationId, depositSaleId: serviceJobs.depositSaleId })
    .from(serviceJobs)
    .where(exceptJobId ? and(bySale, ne(serviceJobs._id, exceptJobId)) : bySale)
    .limit(1);
  return row ?? null;
}

async function jobByKey(executor: Executor, createdBy: string, requestKey: string) {
  const [row] = await executor
    .select({ _id: serviceJobs._id })
    .from(serviceJobs)
    .where(and(eq(serviceJobs.createdBy, createdBy), eq(serviceJobs.requestKey, requestKey)))
    .limit(1);
  return row?._id ?? null;
}

/**
 * Take a job in, received, numbered inside its transaction. With `depositSaleId` the sale was made
 * first: completed, at this branch, not on credit, no other job's; the job's price is its total and its
 * customer the sale's. Without one, the price and the customer are required. The same key answers the
 * same job (`replayed`); so does a retry with another key that names the same deposit sale.
 */
export async function createServiceJob(input: CreateServiceJobInput, actor: ServiceJobActor, now: Date = new Date()): Promise<{ job: ServiceJobView; replayed: boolean }> {
  const requestKey = String(input.requestKey ?? "").trim();
  if (!requestKey) throw new ValidationError({ "idempotency-key": ["An Idempotency-Key header is required"] });
  if (!isValidId(input.locationId)) throw new ValidationError({ locationId: ["Choose the branch that takes the job in"] });
  const locationId = idOf(input.locationId);
  if (!canAccessLocation(actor.scope, locationId)) throw new AuthorizationError("You do not work at this branch");
  const label = labelOf(input.label);
  const pickupAt = instantOf(input.pickupAt, "pickupAt");
  const notes = notesOf(input.notes);
  const depositSaleId = input.depositSaleId ? idOf(input.depositSaleId) : null;
  if (depositSaleId && !isValidId(depositSaleId)) throw new ValidationError({ depositSaleId: ["No such sale"] });
  const namedCustomer = input.customerId ? idOf(input.customerId) : null;
  if (namedCustomer && !isValidId(namedCustomer)) throw new ValidationError({ customerId: ["No such customer"] });
  const namedPrice = input.price === undefined || input.price === null ? null : priceOf(input.price);

  // The answer already given: the same key, or the same deposit sale after a lost answer.
  const replay = async (): Promise<{ job: ServiceJobView; replayed: true } | null> => {
    const byKey = await jobByKey(getDb(), actor.id, requestKey);
    const bySale = !byKey && depositSaleId ? await jobPaidBy(getDb(), depositSaleId) : null;
    const id = byKey ?? (bySale && bySale.depositSaleId === depositSaleId ? bySale._id : null);
    if (!id) return null;
    const job = await readServiceJob(id);
    if (!job) return null;
    // Answered only where the caller may see it, and only as the job it asked for.
    if (job.locationId !== locationId || !canAccessLocation(actor.scope, job.locationId)) {
      throw new ConflictError(byKey ? "This Idempotency-Key already took a job in at another branch" : `That sale already pays for job ${job.number}`);
    }
    return { job, replayed: true };
  };
  const earlier = await replay();
  if (earlier) return earlier;

  let jobId: string | null = null;
  try {
    jobId = await withTransaction("service-job.create", async (tx) => {
      let customerId = namedCustomer;
      let price = namedPrice;
      if (depositSaleId) {
        const sale = await saleFacts(tx, depositSaleId);
        if (!sale) throw new ValidationError({ depositSaleId: ["No such sale"] });
        if (sale.locationId !== locationId) throw new ValidationError({ depositSaleId: ["That sale was made at another branch"] });
        if (sale.status !== "completed") throw new ValidationError({ depositSaleId: ["A voided or returned sale cannot pay for a job"] });
        if (sale.dueKind === "credit") throw new ValidationError({ depositSaleId: ["A sale on credit cannot be a job's deposit: its due is a customer's receipt"] });
        const taken = await jobPaidBy(tx, depositSaleId);
        if (taken) throw new ConflictError(`That sale already pays for job ${taken.number}`, { jobId: taken._id });
        if (sale.customerId) {
          if (customerId && customerId !== sale.customerId) throw new ValidationError({ customerId: ["The job's customer is its sale's"] });
          customerId = sale.customerId;
        }
        if (price !== null && !sameAmount(price, sale.total)) throw new ValidationError({ price: ["A job with a sale costs the sale's total"] });
        price = sale.total;
      }
      if (!customerId) throw new ValidationError({ customerId: ["Choose a customer: a job needs someone to call when it is ready"] });
      if (price === null) throw new ValidationError({ price: ["Give the job's price"] });
      const [customer] = await tx.select({ _id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
      if (!customer) throw new ValidationError({ customerId: ["No such customer"] });

      const number = await nextDocumentNumber({ kind: SERVICE_JOB_NUMBER_KIND, prefix: SERVICE_JOB_NUMBER_PREFIX, seedFrom: { column: serviceJobs.number }, tx });
      const [row] = await tx
        .insert(serviceJobs)
        .values({
          number,
          locationId,
          customerId,
          label,
          stage: "received",
          price,
          pickupAt,
          notes,
          depositSaleId,
          balanceSaleId: null,
          createdBy: actor.id,
          actorKind: actor.kind,
          requestKey,
          stageChangedAt: now,
        })
        .returning({ _id: serviceJobs._id });
      return row!._id;
    });
  } catch (error) {
    // Two creates at once with the same key or the same sale: the one that lost answers the winner's job.
    if (isUniqueViolation(error)) {
      const winner = await replay();
      if (winner) return winner;
    }
    throw error;
  }
  const job = jobId ? await readServiceJob(jobId) : null;
  if (!job) throw new NotFoundError("Job");
  return { job, replayed: false };
}

/**
 * Move a job forward or change its work, price, pickup or notes, under a lock on its row. The stage
 * never goes back; a job is collected only when nothing is owed (its deposit sale's due, else its
 * balance sale, else a price of 0); a collected job changes no more. Answers the job as it stands.
 */
export async function updateServiceJob(id: string, input: UpdateServiceJobInput, actor: ServiceJobActor, now: Date = new Date()): Promise<ServiceJobView> {
  if (!isValidId(id)) throw new NotFoundError("Job");
  const jobId = idOf(id);
  await withTransaction("service-job.update", async (tx) => {
    const [row] = await tx.select().from(serviceJobs).where(eq(serviceJobs._id, jobId)).for("update").limit(1);
    if (!row || !canAccessLocation(actor.scope, row.locationId)) throw new NotFoundError("Job");

    const changesFields = input.label !== undefined || input.price !== undefined || input.pickupAt !== undefined || input.notes !== undefined || input.balanceSaleId !== undefined;
    if (row.stage === "collected" || row.stage === "cancelled") {
      // The same stage again changes nothing; anything else is refused.
      if (changesFields || (input.stage !== undefined && input.stage !== row.stage)) {
        throw new ApiError(`Job ${row.number} was ${row.stage}: it changes no more`, 409, "JOB_CLOSED");
      }
      return;
    }
    if (input.stage === "cancelled") throw new ValidationError({ stage: ["Cancel a job with its reason, in the back office"] });
    if (input.stage !== undefined && STAGE_ORDER[input.stage] < STAGE_ORDER[row.stage]) {
      const refusal = new ApiError(`Job ${row.number} is ${row.stage.replace("_", " ")}: a job moves forward only`, 409, "JOB_STAGE_BACKWARD");
      refusal.details = { stage: row.stage };
      throw refusal;
    }

    const patch: Partial<typeof serviceJobs.$inferInsert> = {};
    if (input.label !== undefined) patch.label = labelOf(input.label);
    if (input.pickupAt !== undefined) patch.pickupAt = instantOf(input.pickupAt, "pickupAt");
    if (input.notes !== undefined) patch.notes = notesOf(input.notes);
    let price = row.price;
    if (input.price !== undefined) {
      const next = priceOf(input.price);
      if ((row.depositSaleId || row.balanceSaleId) && !sameAmount(next, row.price)) {
        throw new ValidationError({ price: ["The price of a job with a sale is that sale's"] });
      }
      if (!sameAmount(next, row.price)) patch.price = next;
      price = next;
    }

    let balanceSaleId = row.balanceSaleId ?? null;
    if (input.balanceSaleId !== undefined) {
      const saleId = idOf(input.balanceSaleId);
      if (row.depositSaleId) throw new ValidationError({ balanceSaleId: ["This job's balance is collected on its deposit sale"] });
      if (balanceSaleId && balanceSaleId !== saleId) throw new ConflictError(`Job ${row.number} is already paid by another sale`);
      if (balanceSaleId !== saleId) {
        const sale = isValidId(saleId) ? await saleFacts(tx, saleId) : null;
        if (!sale) throw new ValidationError({ balanceSaleId: ["No such sale"] });
        if (sale.locationId !== row.locationId) throw new ValidationError({ balanceSaleId: ["That sale was made at another branch"] });
        if (sale.status !== "completed") throw new ValidationError({ balanceSaleId: ["A voided or returned sale cannot pay for a job"] });
        if (sale.due > 0) throw new ValidationError({ balanceSaleId: ["That sale still owes money: a job is paid by a sale with nothing due"] });
        if (sale.customerId && sale.customerId !== row.customerId) throw new ValidationError({ balanceSaleId: ["That sale is another customer's"] });
        const taken = await jobPaidBy(tx, saleId, row._id);
        if (taken) throw new ConflictError(`That sale already pays for job ${taken.number}`, { jobId: taken._id });
        patch.balanceSaleId = saleId;
        balanceSaleId = saleId;
      }
    }

    if (input.stage !== undefined && input.stage !== row.stage) {
      if (input.stage === "collected") {
        const owed = await owedOn(tx, { price, depositSaleId: row.depositSaleId, balanceSaleId });
        if (owed > 0) {
          const refusal = new ApiError(`Collect the balance of job ${row.number} first`, 409, "JOB_BALANCE_DUE");
          refusal.details = { balance: owed };
          throw refusal;
        }
        patch.collectedAt = now;
      }
      patch.stage = input.stage;
      patch.stageChangedAt = now;
    }

    if (Object.keys(patch).length === 0) return;
    await tx.update(serviceJobs).set(patch).where(eq(serviceJobs._id, row._id));
  });
  const job = await readServiceJob(jobId);
  if (!job) throw new NotFoundError("Job");
  return job;
}

/** What a job still owes now, read inside the transaction that would collect it. */
async function owedOn(tx: Tx, job: Pick<ServiceJobRow, "price" | "depositSaleId" | "balanceSaleId">): Promise<number> {
  const saleId = job.depositSaleId ?? job.balanceSaleId;
  const sale = saleId ? await saleFacts(tx, saleId) : null;
  return jobMoney(job, sale ? { paid: 0, due: sale.due, status: sale.status } : null).balance;
}
