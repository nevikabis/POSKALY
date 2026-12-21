import { and, asc, desc, eq, gte, ilike, inArray, lt, lte, notInArray, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  jobAttachments,
  jobLines,
  jobQuotes,
  jobTimers,
  jobVisits,
  sales,
  serviceJobs,
  users as staff,
  warrantyClaims,
  type JobAttachmentTag,
  type JobLineKind,
  type JobOutcome,
  type JobPriority,
  type JobQuoteLineJson,
  type JobQuoteState,
  type JobVisitState,
  type ServiceJobStage,
} from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { NotFoundError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { eventsOf, type JobEventView } from "./job-events";
import { getSettingsLean } from "../settings/settings-store";
import { normalizeTenderSettings } from "../settings/sections/tenders";
import { OPEN_WARRANTY_STATUSES } from "../warranty/warranty-rules";
import { jobMoney } from "./jobs";
import { isPastDue, lineTotal, needsRevisedQuote, slaChip, totalsOf, type SlaChip } from "./job-rules";
import { heldFor, partStockOf } from "./job-stock";

/**
 * CG3 W3-T5 (SV14, SV16): how the board, the table and the record read a job. Reads only; every number the screens show comes
 * from here (money as numbers, the contract writes decimal strings). A job outside the caller's branches is not found.
 */

export const JOB_HANDOVER_TENDERS = ["cash", "card", "bkash", "nagad"] as const;
export type JobHandoverTender = (typeof JOB_HANDOVER_TENDERS)[number];

export type JobStock = "reserved" | "short" | "none";

export interface JobLineView {
  id: string;
  kind: JobLineKind;
  productId: string | null;
  variantId: string | null;
  label: string;
  qty: number;
  unitPrice: number;
  total: number;
  afterApproval: boolean;
  /** Parts only: held for this job, short of stock (with how many), or a part that holds no stock. */
  stock: JobStock;
  short: number;
}

export interface JobTimerView {
  id: string;
  staffId: string;
  staffName: string;
  startedAt: Date;
  endedAt: Date | null;
  minutes: number | null;
  note: string | null;
  billed: boolean;
}

export interface JobAttachmentView {
  id: string;
  visitId: string | null;
  tag: JobAttachmentTag;
  kind: "image" | "file";
  storageKey: string;
  name: string;
  size: number;
  contentType: string | null;
  addedAt: Date;
}

export interface JobVisitView {
  id: string;
  startsAt: Date;
  endsAt: Date;
  technician: { id: string; name: string } | null;
  address: string | null;
  note: string | null;
  status: JobVisitState;
  checkedInAt: Date | null;
  checkedOutAt: Date | null;
  hasSignature: boolean;
  notifiedAt: Date | null;
}

export interface JobQuoteView {
  id: string;
  version: number;
  status: JobQuoteState;
  token: string;
  lines: JobQuoteLineJson[];
  total: number;
  validUntil: Date | null;
  depositRequired: number;
  note: string | null;
  sentVia: string[];
  sentAt: Date | null;
  viewedAt: Date | null;
  answeredAt: Date | null;
  answeredVia: string | null;
  declineReason: string | null;
  answerNote: string | null;
  signerName: string | null;
  hasSignature: boolean;
}

export interface JobListItem {
  id: string;
  number: string;
  title: string;
  stage: ServiceJobStage;
  priority: JobPriority;
  customer: { id: string; name: string; phone: string | null };
  technician: { id: string; name: string } | null;
  dueAt: Date | null;
  sla: SlaChip;
  overdue: boolean;
  quoteTotal: number;
  paid: number;
  balance: number;
  isField: boolean;
  partsReady: number;
  partsTotal: number;
  outcome: JobOutcome | null;
  quoteStatus: JobQuoteState | null;
  locationId: string;
  updatedAt: Date;
}

export interface JobCardView extends JobListItem {
  item: { name: string | null; serial: string | null; accessories: string[]; condition: string | null; productId: string | null; originSaleId: string | null };
  complaint: string | null;
  fault: string | null;
  diagnosis: string | null;
  notes: string | null;
  address: string | null;
  warrantyClaimId: string | null;
  warrantyCovered?: boolean;
  handoverTenders?: JobHandoverTender[];
  lines: JobLineView[];
  totals: { parts: number; labour: number; total: number };
  deposit: { amount: number; receiptId: string | null };
  approvedTotal: number | null;
  needsRevisedQuote: boolean;
  timers: JobTimerView[];
  runningTimer: JobTimerView | null;
  minutesLogged: number;
  visits: JobVisitView[];
  attachments: JobAttachmentView[];
  quotes: JobQuoteView[];
  history: JobEventView[];
  trackToken: string | null;
  takenInAt: Date;
  takenInBy: { id: string; name: string };
  handedOverAt: Date | null;
  handoverSale: { id: string; number: string; total: number; due: number } | null;
  cancelReason: string | null;
  cancelledAt: Date | null;
  version: number;
}

const technician = alias(staff, "job_technician");
const depositSale = alias(sales, "job_deposit_sale");
const balanceSale = alias(sales, "job_balance_sale");

function selectRows(executor: Executor) {
  return executor
    .select({
      job: serviceJobs,
      customerName: customers.name,
      customerPhone: customers.phone,
      technicianName: technician.name,
      creatorName: staff.name,
      deposit: { id: depositSale._id, number: depositSale.number, total: depositSale.total, paid: depositSale.paidAmount, due: depositSale.due, status: depositSale.status },
      balance: { id: balanceSale._id, number: balanceSale.number, total: balanceSale.total, paid: balanceSale.paidAmount, due: balanceSale.due, status: balanceSale.status },
    })
    .from(serviceJobs)
    .innerJoin(customers, eq(customers._id, serviceJobs.customerId))
    .innerJoin(staff, eq(staff.id, serviceJobs.createdBy))
    .leftJoin(technician, eq(technician.id, serviceJobs.technicianId))
    .leftJoin(depositSale, eq(depositSale._id, serviceJobs.depositSaleId))
    .leftJoin(balanceSale, eq(balanceSale._id, serviceJobs.balanceSaleId));
}

type Row = Awaited<ReturnType<typeof selectRows>>[number];

/** Paid and still owed: a card job's deposit receipt then its hand-over sale; a till job's sale (jobs.ts `jobMoney`). */
export function moneyOf(row: Pick<Row, "job" | "deposit" | "balance">): { paid: number; balance: number } {
  const job = row.job;
  const isCard = job.trackToken !== null;
  if (isCard) {
    // A card job: the hand-over sale once there is one (the deposit was applied to it as an advance, so the sale's own paid
    // and due are the truth), else the deposit receipt against the lines' total.
    if (job.balanceSaleId && row.balance?.id && row.balance.status !== "voided" && row.balance.status !== "returned") return { paid: row.balance.paid, balance: row.balance.due };
    const paid = Math.min(job.depositAmount, job.price);
    return { paid, balance: Math.max(0, Math.round((job.price - paid) * 10_000) / 10_000) };
  }
  return jobMoney(job, row.deposit?.id ? row.deposit : row.balance?.id ? row.balance : null);
}

function listItemOf(row: Row, extra: { partsReady: number; partsTotal: number; quoteStatus: JobQuoteState | null }, now: Date): JobListItem {
  const job = row.job;
  const money = moneyOf(row);
  return {
    id: job._id,
    number: job.number,
    title: job.label,
    stage: job.stage,
    priority: job.priority,
    customer: { id: job.customerId, name: row.customerName, phone: row.customerPhone ?? null },
    technician: job.technicianId && row.technicianName ? { id: job.technicianId, name: row.technicianName } : null,
    dueAt: job.dueAt ?? job.pickupAt,
    sla: slaChip({ stage: job.stage, dueAt: job.dueAt, slaHours: job.slaHours, createdAt: job.createdAt }, now),
    overdue: isPastDue({ stage: job.stage, dueAt: job.dueAt }, now),
    quoteTotal: job.price,
    paid: money.paid,
    balance: money.balance,
    isField: job.isField,
    partsReady: extra.partsReady,
    partsTotal: extra.partsTotal,
    outcome: job.outcome ?? null,
    quoteStatus: extra.quoteStatus,
    locationId: job.locationId,
    updatedAt: job.updatedAt,
  };
}

async function partsCounts(executor: Executor, jobIds: readonly string[]): Promise<Map<string, { ready: number; total: number }>> {
  const out = new Map<string, { ready: number; total: number }>();
  if (jobIds.length === 0) return out;
  const lines = await executor.select().from(jobLines).where(and(inArray(jobLines.jobId, [...jobIds]), eq(jobLines.kind, "part")));
  const held = await heldFor(executor, jobIds);
  const spent = new Map<string, Map<string, number>>();
  for (const line of lines) {
    const entry = out.get(line.jobId) ?? { ready: 0, total: 0 };
    entry.total += 1;
    const key = `${line.productId}|${line.variantId ?? ""}`;
    const left = (held.get(line.jobId)?.get(key) ?? 0) - (spent.get(line.jobId)?.get(key) ?? 0);
    if (left + 1e-9 >= line.qty) {
      entry.ready += 1;
      const perJob = spent.get(line.jobId) ?? new Map<string, number>();
      perJob.set(key, (perJob.get(key) ?? 0) + line.qty);
      spent.set(line.jobId, perJob);
    }
    out.set(line.jobId, entry);
  }
  return out;
}

async function liveQuoteStatuses(executor: Executor, jobIds: readonly string[]): Promise<Map<string, JobQuoteState>> {
  const out = new Map<string, JobQuoteState>();
  if (jobIds.length === 0) return out;
  const rows = await executor
    .select({ jobId: jobQuotes.jobId, status: jobQuotes.status, version: jobQuotes.version })
    .from(jobQuotes)
    .where(and(inArray(jobQuotes.jobId, [...jobIds]), notInArray(jobQuotes.status, ["replaced"])))
    .orderBy(asc(jobQuotes.version));
  for (const row of rows) out.set(row.jobId, row.status);
  return out;
}

export type JobTab = "open" | "ready" | "field" | "closed";

export interface ListJobCardsParams {
  scope: LocationScope;
  tab: JobTab;
  search?: string | null;
  technicianId?: string | null;
  priority?: JobPriority | null;
  due?: "overdue" | "today" | "week" | null;
  locationId?: string | null;
  customerId?: string | null;
  /** A technician's own jobs. */
  mine?: string | null;
  limit: number;
  page: number;
  now?: Date;
}

const CLOSED: ServiceJobStage[] = ["collected", "cancelled"];

function filtersOf(params: ListJobCardsParams, now: Date): SQL[] {
  const where: SQL[] = [];
  if (params.scope.locationIds !== null) where.push(inArray(serviceJobs.locationId, params.scope.locationIds.length ? [...params.scope.locationIds] : ["0".repeat(24)]));
  if (params.locationId) where.push(eq(serviceJobs.locationId, params.locationId.toLowerCase()));
  if (params.technicianId) where.push(eq(serviceJobs.technicianId, params.technicianId.toLowerCase()));
  if (params.mine) where.push(eq(serviceJobs.technicianId, params.mine));
  if (params.customerId) where.push(eq(serviceJobs.customerId, params.customerId.toLowerCase()));
  if (params.priority) where.push(eq(serviceJobs.priority, params.priority));
  const search = params.search?.trim();
  if (search) {
    const like = `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    where.push(or(ilike(serviceJobs.number, like), ilike(serviceJobs.label, like), ilike(serviceJobs.serial, like), ilike(customers.name, like), ilike(customers.phone, like))!);
  }
  if (params.due) {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    if (params.due === "overdue") where.push(and(lt(serviceJobs.dueAt, now), notInArray(serviceJobs.stage, CLOSED))!);
    if (params.due === "today") where.push(and(gte(serviceJobs.dueAt, day), lt(serviceJobs.dueAt, new Date(day.getTime() + 86_400_000)))!);
    if (params.due === "week") where.push(and(gte(serviceJobs.dueAt, day), lte(serviceJobs.dueAt, new Date(day.getTime() + 7 * 86_400_000)))!);
  }
  return where;
}

/** The board or table page: the jobs of one tab, with the counts the header line needs. */
export async function listJobCards(params: ListJobCardsParams): Promise<{ items: JobListItem[]; total: number; counts: { all: number; open: number; overdue: number; ready: number; field: number; closed: number } }> {
  const now = params.now ?? new Date();
  const db = getDb();
  const base = filtersOf(params, now);
  const tabWhere: SQL =
    params.tab === "open" ? notInArray(serviceJobs.stage, CLOSED) : params.tab === "ready" ? eq(serviceJobs.stage, "ready") : params.tab === "field" ? and(eq(serviceJobs.isField, true), notInArray(serviceJobs.stage, CLOSED))! : inArray(serviceJobs.stage, CLOSED);
  const limit = Math.max(1, Math.min(200, Math.trunc(params.limit)));
  const rows = await selectRows(db)
    .where(and(...base, tabWhere))
    .orderBy(params.tab === "closed" ? desc(serviceJobs.updatedAt) : asc(serviceJobs.dueAt), desc(serviceJobs._id))
    .limit(limit)
    .offset((Math.max(1, params.page) - 1) * limit);
  const ids = rows.map((row) => row.job._id);
  const [parts, quotes] = await Promise.all([partsCounts(db, ids), liveQuoteStatuses(db, ids)]);
  const items = rows.map((row) => listItemOf(row, { partsReady: parts.get(row.job._id)?.ready ?? 0, partsTotal: parts.get(row.job._id)?.total ?? 0, quoteStatus: quotes.get(row.job._id) ?? null }, now));

  const countOf = async (extra: SQL | undefined): Promise<number> => {
    const [row] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(serviceJobs)
      .innerJoin(customers, eq(customers._id, serviceJobs.customerId))
      .where(and(...base, ...(extra ? [extra] : [])));
    return row?.n ?? 0;
  };
  const open = notInArray(serviceJobs.stage, CLOSED);
  const [all, openN, overdue, ready, field, closed] = await Promise.all([
    countOf(undefined),
    countOf(open),
    countOf(and(open, lt(serviceJobs.dueAt, now))),
    countOf(eq(serviceJobs.stage, "ready")),
    countOf(and(open, eq(serviceJobs.isField, true))),
    countOf(inArray(serviceJobs.stage, CLOSED)),
  ]);
  const total = params.tab === "open" ? openN : params.tab === "ready" ? ready : params.tab === "field" ? field : closed;
  return { items, total, counts: { all, open: openN, overdue, ready, field, closed } };
}

function quoteViewOf(row: typeof jobQuotes.$inferSelect): JobQuoteView {
  return {
    id: row._id,
    version: row.version,
    status: row.status,
    token: row.token,
    lines: row.lines,
    total: row.total,
    validUntil: row.validUntil ?? null,
    depositRequired: row.depositRequired,
    note: row.note ?? null,
    sentVia: row.sentVia ?? [],
    sentAt: row.sentAt ?? null,
    viewedAt: row.viewedAt ?? null,
    answeredAt: row.answeredAt ?? null,
    answeredVia: row.answeredVia ?? null,
    declineReason: row.declineReason ?? null,
    answerNote: row.answerNote ?? null,
    signerName: row.signerName ?? null,
    hasSignature: !!row.signature,
  };
}

export async function openCoveredClaim(executor: Executor, id: string) {
  const [claim] = await executor.select({ id: warrantyClaims._id, number: warrantyClaims.number })
    .from(warrantyClaims)
    .where(and(eq(warrantyClaims._id, id), eq(warrantyClaims.inWarranty, true), inArray(warrantyClaims.status, OPEN_WARRANTY_STATUSES.filter((status) => status !== "rejected"))))
    .limit(1);
  return claim ?? null;
}

export async function readJobCard(id: string, executor: Executor = getDb(), now: Date = new Date()): Promise<JobCardView | null> {
  if (!isValidId(id)) return null;
  const jobId = id.toLowerCase();
  const [row] = await selectRows(executor).where(eq(serviceJobs._id, jobId)).limit(1);
  if (!row) return null;
  const job = row.job;
  const [lineRows, timerRows, attachmentRows, visitRows, quoteRows, history, claim, settings] = await Promise.all([
    executor.select().from(jobLines).where(eq(jobLines.jobId, jobId)).orderBy(asc(jobLines.position), asc(jobLines._id)),
    executor
      .select({ timer: jobTimers, name: staff.name })
      .from(jobTimers)
      .innerJoin(staff, eq(staff.id, jobTimers.staffId))
      .where(eq(jobTimers.jobId, jobId))
      .orderBy(desc(jobTimers.startedAt)),
    executor.select().from(jobAttachments).where(eq(jobAttachments.jobId, jobId)).orderBy(asc(jobAttachments.createdAt)),
    executor
      .select({ visit: jobVisits, name: staff.name })
      .from(jobVisits)
      .leftJoin(staff, eq(staff.id, jobVisits.technicianId))
      .where(eq(jobVisits.jobId, jobId))
      .orderBy(asc(jobVisits.startsAt)),
    executor.select().from(jobQuotes).where(eq(jobQuotes.jobId, jobId)).orderBy(desc(jobQuotes.version)),
    eventsOf(jobId, executor),
    job.warrantyClaimId ? openCoveredClaim(executor, job.warrantyClaimId) : null,
    job.stage === "ready" ? getSettingsLean() : null,
  ]);

  const stock = await partStockOf(executor, jobId, lineRows.filter((line) => line.kind === "part"));
  const spent = new Map<string, number>();
  const lines: JobLineView[] = lineRows.map((line) => {
    let state: JobStock = "none";
    let short = 0;
    if (line.kind === "part" && line.productId) {
      const key = `${line.productId}|${line.variantId ?? ""}`;
      if (stock.untracked.has(key)) state = "none";
      else {
        const left = (stock.held.get(key) ?? 0) - (spent.get(key) ?? 0);
        const covered = Math.min(line.qty, Math.max(0, left));
        spent.set(key, (spent.get(key) ?? 0) + covered);
        short = Math.round((line.qty - covered) * 1_000_000) / 1_000_000;
        state = short > 0 ? "short" : "reserved";
      }
    }
    return { id: line._id, kind: line.kind, productId: line.productId ?? null, variantId: line.variantId ?? null, label: line.label, qty: line.qty, unitPrice: line.unitPrice, total: lineTotal(line), afterApproval: line.afterApproval, stock: state, short };
  });
  const totals = totalsOf(lineRows);
  const timers: JobTimerView[] = timerRows.map(({ timer, name }) => ({
    id: timer._id,
    staffId: timer.staffId,
    staffName: name,
    startedAt: timer.startedAt,
    endedAt: timer.endedAt ?? null,
    minutes: timer.endedAt ? Math.max(0, Math.round((timer.endedAt.getTime() - timer.startedAt.getTime()) / 60_000)) : null,
    note: timer.note ?? null,
    billed: !!timer.billedLineId,
  }));
  const partsReady = lines.filter((line) => line.kind === "part" && line.stock !== "short").length;
  const partsTotal = lines.filter((line) => line.kind === "part").length;
  const quotes = quoteRows.map(quoteViewOf);
  const live = quotes.find((quote) => quote.status !== "replaced") ?? null;
  const base = listItemOf(row, { partsReady, partsTotal, quoteStatus: live?.status ?? null }, now);
  return {
    ...base,
    quoteTotal: job.depositSaleId || job.balanceSaleId ? job.price : totals.total || job.price,
    item: { name: job.itemName ?? null, serial: job.serial ?? null, accessories: job.accessories ?? [], condition: job.itemCondition ?? null, productId: job.productId ?? null, originSaleId: job.originSaleId ?? null },
    complaint: job.complaint ?? null,
    fault: job.fault ?? null,
    diagnosis: job.diagnosis ?? null,
    notes: job.notes ?? null,
    address: job.address ?? null,
    warrantyClaimId: job.warrantyClaimId ?? null,
    warrantyCovered: Boolean(claim),
    handoverTenders: JOB_HANDOVER_TENDERS.filter((kind) => normalizeTenderSettings(settings?.tenders).enabled.includes(kind)),
    lines,
    totals,
    deposit: { amount: job.depositAmount, receiptId: job.depositReceiptId ?? null },
    approvedTotal: job.approvedTotal ?? null,
    needsRevisedQuote: needsRevisedQuote(job.approvedTotal ?? null, totals.total),
    timers,
    runningTimer: timers.find((timer) => timer.endedAt === null) ?? null,
    minutesLogged: timers.reduce((sum, timer) => sum + (timer.minutes ?? 0), 0),
    visits: visitRows.map(({ visit, name }) => ({
      id: visit._id,
      startsAt: visit.startsAt,
      endsAt: visit.endsAt,
      technician: visit.technicianId && name ? { id: visit.technicianId, name } : null,
      address: visit.address ?? null,
      note: visit.note ?? null,
      status: visit.status,
      checkedInAt: visit.checkedInAt ?? null,
      checkedOutAt: visit.checkedOutAt ?? null,
      hasSignature: !!visit.signature,
      notifiedAt: visit.notifiedAt ?? null,
    })),
    attachments: attachmentRows.map((a) => ({ id: a._id, visitId: a.visitId ?? null, tag: a.tag, kind: a.kind, storageKey: a.storageKey, name: a.name, size: a.size, contentType: a.contentType ?? null, addedAt: a.createdAt })),
    quotes,
    history,
    trackToken: job.trackToken ?? null,
    takenInAt: job.createdAt,
    takenInBy: { id: job.createdBy, name: row.creatorName },
    handedOverAt: job.handedOverAt ?? null,
    handoverSale: job.balanceSaleId && row.balance?.id ? { id: row.balance.id, number: row.balance.number, total: row.balance.total, due: row.balance.due } : null,
    cancelReason: job.cancelReason ?? null,
    cancelledAt: job.cancelledAt ?? null,
    version: Math.floor(job.updatedAt.getTime() / 1000),
  };
}

export async function readJobCardFor(id: string, scope: LocationScope): Promise<JobCardView> {
  const job = await readJobCard(id);
  if (!job || !canAccessLocation(scope, job.locationId)) throw new NotFoundError("Job");
  return job;
}

