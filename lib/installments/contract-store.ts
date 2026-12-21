import { and, asc, count, desc, eq, gte, ilike, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  customers,
  installmentApplications,
  installmentContracts,
  installmentDocuments,
  installmentEvents,
  installmentGuarantors,
  installmentPayments,
  installmentPlans,
  installmentScheduleLines,
  locations,
  users as staff,
  type InstallmentCallOutcome,
  type InstallmentContractChannel,
  type InstallmentContractRow,
  type InstallmentContractStatus,
  type InstallmentGoodsLineJson,
  type InstallmentPlanRow,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { likeContains } from "@/lib/api/validate";
import { audit } from "@/lib/audit";
import { releaseHolderInTransaction, reserveStock } from "@/lib/inventory/stock-ledger-reservations";
import { findUploadedFile } from "@/lib/port-shims/uploads";
import { newId } from "@/lib/ids";
import {
  INSTALLMENT_KEYS,
  assertInstallmentBranch,
  assertInstallmentsOnPlan,
  mayInstallment,
  requireId,
  requireInstallmentKey,
  type InstallmentActor,
} from "./installment-gate";
import { addPeriods, byDue, daysBetween, isDay, lineDisplayState, liveLines, owedOn, planSchedule, reversalRefusal, sumMoney, type LineMoney } from "./installment-rules";
import { REMINDER_OFFSETS, stepsOn } from "./installment-messages";
import { termsOf } from "./plan-store";
import {
  INSTALLMENT_CHARGE_EVENT,
  appendEvent,
  contractLines,
  installmentClock,
  lineMoneyOf,
  nextInstallmentNumber,
  readInstallmentSettings,
  refreshContract,
  type InstallmentClock,
  type PostingAsk,
} from "./installment-support";

/**
 * CG3 W3-T1 (G7.2–G7.5; IN1, IN2, IN11; F1 step 4, F2 step 5): installment contracts, made and read.
 *
 * - `createContractInTx` makes a contract and its schedule inside the caller's transaction: from an approved application
 *   (`awaiting_deposit`, the goods held by a stock reservation until the down payment) or from a till sale (`current` at
 *   once, the sale is its sale). Its terms are the plan's, copied.
 * - `activateContractInTx` runs when the down payment is taken (the contract's sale is made then, F1 step 6): the sale is
 *   attached, the fee is charged (Q2 = A: disclosed up front, income when charged), the goods are released when the plan
 *   says so, and the contract is `current`.
 * - Reads: the list (IN1 tabs, search, filters), one contract (IN2: strip, schedule, payments, details, documents, history
 *   with the planned entries), the collections board (IN11), a customer's contracts.
 *
 * Stock: the goods leave with the contract's sale, through the sale's single writer; from approval to the down payment a
 * reservation holds them (holder `installment_contract`), released just before the sale moves them. With the release rule
 * `on_payoff` the sale still moves them (revenue and the receivable are booked at the contract, Q2 = A); the contract keeps
 * `goods_released_at` empty until it is paid off, and the receipt and IN2 say "Held until paid off".
 */

export const CONTRACT_HOLDER_KIND = "installment_contract";
export const contractHolder = (contractId: string) => ({ holderKind: CONTRACT_HOLDER_KIND as never, holderId: contractId });

export interface NewContract {
  plan: InstallmentPlanRow;
  customerId: string;
  locationId: string;
  goods: InstallmentGoodsLineJson[];
  goodsTotal: number;
  downPayment: number;
  firstDueOn: string;
  channel: InstallmentContractChannel;
  applicationId?: string | null;
  signatureFileId?: string | null;
  signedOnPaper?: boolean;
  approvedBy?: string | null;
}

export async function createContractInTx(tx: Tx, input: NewContract, actor: InstallmentActor, clock: InstallmentClock): Promise<InstallmentContractRow> {
  const settings = await readInstallmentSettings(tx);
  const terms = termsOf(input.plan);
  const schedule = planSchedule({ goodsTotal: input.goodsTotal, downPayment: input.downPayment, terms, firstDueOn: input.firstDueOn, currency: clock.currency, feeOnFirstLine: input.channel === "till" });
  const id = newId();
  const number = await nextInstallmentNumber("contract", settings.contractPrefix, { column: installmentContracts.number });
  const [contract] = await tx
    .insert(installmentContracts)
    .values({
      _id: id,
      number,
      status: "awaiting_deposit",
      channel: input.channel,
      customerId: input.customerId,
      locationId: input.locationId,
      planId: input.plan._id,
      applicationId: input.applicationId ?? null,
      goods: input.goods,
      goodsTotal: schedule.goodsTotal,
      downPayment: schedule.downPayment,
      financed: schedule.financed,
      feeTotal: schedule.feeTotal,
      securityDeposit: terms.securityDeposit,
      terms,
      firstDueOn: input.firstDueOn,
      balance: sumMoney(schedule.lines.map((line) => line.principal + line.fee), clock.currency),
      nextDueOn: schedule.lines[0]?.dueOn ?? null,
      signatureFileId: input.signatureFileId ?? null,
      signedOnPaper: input.signedOnPaper === true,
      approvedBy: input.approvedBy ?? null,
      approvedAt: input.approvedBy ? clock.now : null,
      createdBy: actor.userId,
    })
    .returning();
  await tx.insert(installmentScheduleLines).values(
    schedule.lines.map((line) => ({ _id: newId(), contractId: id, scheduleVersion: 1, number: line.number, dueOn: line.dueOn, principal: line.principal, fee: line.fee, lateFee: 0 })),
  );
  await appendEvent(tx, {
    contractId: id,
    applicationId: input.applicationId ?? null,
    kind: "contract_created",
    by: actor,
    at: clock.now,
    data: { number, goodsTotal: schedule.goodsTotal, downPayment: schedule.downPayment, financed: schedule.financed, fee: schedule.feeTotal, payments: schedule.lines.length, frequency: terms.frequency, channel: input.channel },
  });
  return contract!;
}

/** Holds the goods from approval to the down payment (allowed short: an approval never waits on a delivery). */
export async function holdContractGoods(tx: Tx, contract: Pick<InstallmentContractRow, "_id" | "locationId" | "goods">): Promise<void> {
  const lines = contract.goods.map((line) => ({ productId: line.productId, variantId: line.variantId, locationId: contract.locationId, qty: line.qty }));
  if (lines.length === 0) return;
  await reserveStock(lines, { ...contractHolder(contract._id), channel: "backoffice", allowShort: true, tx });
}

export async function releaseContractGoods(tx: Tx, contractId: string): Promise<number> {
  return releaseHolderInTransaction(contractHolder(contractId), tx);
}

/**
 * The contract's sale exists: attach it, charge the fee, release the goods when the plan says so, `current`. Returns the
 * postings to hand the accounting job (the fee's charge).
 */
export async function activateContractInTx(tx: Tx, contract: InstallmentContractRow, saleId: string, actor: InstallmentActor, clock: InstallmentClock): Promise<{ contract: InstallmentContractRow; postings: PostingAsk[] }> {
  if (contract.status !== "awaiting_deposit") throw new ConflictError(`${contract.number} is ${contract.status.replace("_", " ")}: its down payment was taken already`);
  const postings: PostingAsk[] = [];
  if (contract.feeTotal > 0) {
    const feeEvent = await appendEvent(tx, { contractId: contract._id, kind: "fee_charged", amount: contract.feeTotal, key: `fee:${contract._id}`, by: actor, at: clock.now, data: { feeWhen: contract.terms.feeWhen } });
    if (feeEvent) postings.push({ event: INSTALLMENT_CHARGE_EVENT, id: feeEvent });
  }
  const releaseNow = contract.terms.release === "on_deposit";
  if (releaseNow) await appendEvent(tx, { contractId: contract._id, kind: "goods_released", by: actor, at: clock.now });
  await appendEvent(tx, { contractId: contract._id, kind: "activated", by: actor, at: clock.now, data: { saleId } });
  const settings = await readInstallmentSettings(tx);
  // `current` first (contractStatusFrom keeps `awaiting_deposit`), then the summary from the lines.
  await refreshContract(tx, contract, clock, settings.defaultAfterDays, { status: "current", saleId, activatedAt: clock.now, ...(releaseNow ? { goodsReleasedAt: clock.now } : {}) });
  const [fresh] = await tx.select().from(installmentContracts).where(eq(installmentContracts._id, contract._id)).limit(1);
  return { contract: fresh!, postings };
}

// ── Views ───────────────────────────────────────────────────────────────────────────────────────────────────────────

export type ContractTab = "all" | "awaiting_deposit" | "current" | "late" | "defaulted" | "closed";

const TAB_STATUSES: Record<Exclude<ContractTab, "all">, InstallmentContractStatus[]> = {
  awaiting_deposit: ["awaiting_deposit"],
  current: ["current"],
  late: ["late"],
  defaulted: ["defaulted"],
  closed: ["paid", "written_off", "cancelled"],
};

export interface ContractRowView {
  id: string;
  number: string;
  status: InstallmentContractStatus;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  goodsLabel: string;
  goodsCount: number;
  planId: string;
  planLabel: { count: number; frequency: string; name: string };
  locationId: string;
  locationName: string;
  goodsTotal: number;
  balance: number;
  nextDueOn: string | null;
  nextDueAmount: number;
  daysLate: number;
  paidCount: number;
  paymentCount: number;
  lateAmount: number;
  createdAt: Date;
}

function goodsLabelOf(goods: readonly InstallmentGoodsLineJson[]): string {
  return goods[0]?.name ?? "";
}

async function lineFigures(contractIds: readonly string[], versions: Map<string, number>, today: string, currency: string): Promise<Map<string, { nextAmount: number; paid: number; count: number; late: number }>> {
  const out = new Map<string, { nextAmount: number; paid: number; count: number; late: number }>();
  if (contractIds.length === 0) return out;
  const rows = await getDb().select().from(installmentScheduleLines).where(inArray(installmentScheduleLines.contractId, [...contractIds]));
  const grouped = new Map<string, LineMoney[]>();
  for (const row of rows) {
    if (row.scheduleVersion !== versions.get(row.contractId)) continue;
    grouped.set(row.contractId, [...(grouped.get(row.contractId) ?? []), lineMoneyOf(row)]);
  }
  for (const [id, lines] of grouped) {
    const live = byDue(liveLines(lines));
    const next = live.find((line) => owedOn(line, currency).total > 0);
    const late = live.filter((line) => line.dueOn < today).reduce((sum, line) => sum + owedOn(line, currency).total, 0);
    out.set(id, { nextAmount: next ? owedOn(next, currency).total : 0, paid: live.filter((line) => line.status === "paid").length, count: live.length, late: sumMoney([late], currency) });
  }
  return out;
}

export interface ContractListQuery {
  tab?: ContractTab;
  search?: string;
  planId?: string;
  locationId?: string;
  customerId?: string;
  dueFrom?: string;
  dueTo?: string;
  page?: number;
  limit?: number;
}

export async function listContracts(query: ContractListQuery, actor: InstallmentActor): Promise<{ items: ContractRowView[]; total: number; counts: Record<ContractTab, number> }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.view, "You cannot see installment contracts");
  const clock = await installmentClock();
  const scope: SQL[] = [];
  if (actor.scope.locationIds !== null) scope.push(inArray(installmentContracts.locationId, [...actor.scope.locationIds]));
  if (query.locationId) scope.push(eq(installmentContracts.locationId, requireId(query.locationId, "locationId")));
  if (query.planId) scope.push(eq(installmentContracts.planId, requireId(query.planId, "planId")));
  if (query.customerId) scope.push(eq(installmentContracts.customerId, requireId(query.customerId, "customerId")));
  if (query.dueFrom && isDay(query.dueFrom)) scope.push(gte(installmentContracts.nextDueOn, query.dueFrom));
  if (query.dueTo && isDay(query.dueTo)) scope.push(lte(installmentContracts.nextDueOn, query.dueTo));
  const term = query.search?.trim();
  if (term) {
    const like = likeContains(term);
    scope.push(or(ilike(installmentContracts.number, like), ilike(customers.name, like), ilike(customers.phone, like))!);
  }
  const tab = query.tab ?? "all";
  const where = [...scope, ...(tab === "all" ? [] : [inArray(installmentContracts.status, TAB_STATUSES[tab])])];
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 200);
  const page = Math.max(query.page ?? 1, 1);
  const base = getDb()
    .select({ contract: installmentContracts, customerName: customers.name, customerPhone: customers.phone, locationName: locations.name, planName: installmentPlans.name })
    .from(installmentContracts)
    .innerJoin(customers, eq(customers._id, installmentContracts.customerId))
    .innerJoin(locations, eq(locations._id, installmentContracts.locationId))
    .innerJoin(installmentPlans, eq(installmentPlans._id, installmentContracts.planId));
  const [rows, byStatus] = await Promise.all([
    base
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(installmentContracts.daysLate), asc(installmentContracts.nextDueOn), desc(installmentContracts.createdAt))
      .limit(limit)
      .offset((page - 1) * limit),
    getDb()
      .select({ status: installmentContracts.status, n: count() })
      .from(installmentContracts)
      .innerJoin(customers, eq(customers._id, installmentContracts.customerId))
      .where(scope.length ? and(...scope) : undefined)
      .groupBy(installmentContracts.status),
  ]);
  const counts: Record<ContractTab, number> = { all: 0, awaiting_deposit: 0, current: 0, late: 0, defaulted: 0, closed: 0 };
  for (const row of byStatus) {
    const n = Number(row.n);
    counts.all += n;
    for (const [key, statuses] of Object.entries(TAB_STATUSES)) if (statuses.includes(row.status)) counts[key as ContractTab] += n;
  }
  const figures = await lineFigures(
    rows.map((row) => row.contract._id),
    new Map(rows.map((row) => [row.contract._id, row.contract.scheduleVersion])),
    clock.today,
    clock.currency,
  );
  const items = rows.map(({ contract, customerName, customerPhone, locationName, planName }) => {
    const figure = figures.get(contract._id);
    return {
      id: contract._id,
      number: contract.number,
      status: contract.status,
      customerId: contract.customerId,
      customerName,
      customerPhone: customerPhone ?? null,
      goodsLabel: goodsLabelOf(contract.goods),
      goodsCount: contract.goods.reduce((sum, line) => sum + line.qty, 0),
      planId: contract.planId,
      planLabel: { count: contract.terms.paymentCount, frequency: contract.terms.frequency, name: planName },
      locationId: contract.locationId,
      locationName,
      goodsTotal: contract.goodsTotal,
      balance: contract.balance,
      nextDueOn: contract.nextDueOn ?? null,
      nextDueAmount: figure?.nextAmount ?? 0,
      daysLate: contract.daysLate,
      paidCount: figure?.paid ?? 0,
      paymentCount: figure?.count ?? contract.terms.paymentCount,
      lateAmount: figure?.late ?? 0,
      createdAt: contract.createdAt,
    };
  });
  return { items, total: tab === "all" ? counts.all : counts[tab], counts };
}

export interface LineView {
  id: string;
  number: number;
  scheduleVersion: number;
  dueOn: string;
  principal: number;
  fee: number;
  lateFee: number;
  amount: number;
  paid: number;
  waived: number;
  balance: number;
  state: ReturnType<typeof lineDisplayState>;
  daysLate: number;
  paidAt: Date | null;
  superseded: boolean;
  next: boolean;
}

export function lineViews(rows: ReadonlyArray<Parameters<typeof lineMoneyOf>[0]>, currentVersion: number, today: string, currency: string): LineView[] {
  const sorted = [...rows].sort((a, b) => (a.scheduleVersion === b.scheduleVersion ? (a.dueOn === b.dueOn ? a.number - b.number : a.dueOn < b.dueOn ? -1 : 1) : a.scheduleVersion - b.scheduleVersion));
  const live = sorted.filter((row) => row.scheduleVersion === currentVersion).map(lineMoneyOf);
  const next = byDue(liveLines(live)).find((line) => owedOn(line, currency).total > 0)?.id ?? null;
  return sorted.map((row) => {
    const line = lineMoneyOf(row);
    const owed = owedOn(line, currency);
    const state = lineDisplayState(line, today, currency);
    return {
      id: row._id,
      number: row.number,
      scheduleVersion: row.scheduleVersion,
      dueOn: row.dueOn,
      principal: row.principal,
      fee: row.fee,
      lateFee: row.lateFee,
      amount: sumMoney([row.principal, row.fee, row.lateFee], currency),
      paid: sumMoney([row.paidPrincipal, row.paidFee, row.paidLateFee], currency),
      waived: sumMoney([row.waivedFee, row.waivedLateFee], currency),
      balance: owed.total,
      state,
      daysLate: state === "late" ? daysBetween(row.dueOn, today) : 0,
      paidAt: row.paidAt ?? null,
      superseded: row.status === "superseded",
      next: row._id === next,
    };
  });
}

export async function readContractRow(id: string, actor: Pick<InstallmentActor, "scope">): Promise<InstallmentContractRow> {
  const [row] = await getDb().select().from(installmentContracts).where(eq(installmentContracts._id, requireId(id, "id"))).limit(1);
  if (!row) throw new NotFoundError("Contract");
  assertInstallmentBranch(actor, row.locationId);
  return row;
}

export async function readContract(id: string, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.view, "You cannot see installment contracts");
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const db = getDb();
  const [customerRows, lineRows, payments, documents, guarantors, events, [plan], [location], settings] = await Promise.all([
    db.select({ id: customers._id, name: customers.name, phone: customers.phone, email: customers.email, createdAt: customers.createdAt }).from(customers).where(eq(customers._id, contract.customerId)).limit(1),
    contractLines(db, contract._id),
    db.select().from(installmentPayments).where(eq(installmentPayments.contractId, contract._id)).orderBy(desc(installmentPayments.paidAt)),
    db.select().from(installmentDocuments).where(and(eq(installmentDocuments.contractId, contract._id), sql`${installmentDocuments.removedAt} is null`)).orderBy(asc(installmentDocuments.createdAt)),
    db.select().from(installmentGuarantors).where(eq(installmentGuarantors.contractId, contract._id)).limit(1),
    db.select().from(installmentEvents).where(eq(installmentEvents.contractId, contract._id)).orderBy(desc(installmentEvents.at)).limit(200),
    db.select({ name: installmentPlans.name }).from(installmentPlans).where(eq(installmentPlans._id, contract.planId)).limit(1),
    db.select({ name: locations.name }).from(locations).where(eq(locations._id, contract.locationId)).limit(1),
    readInstallmentSettings(db),
  ]);
  const approver = contract.approvedBy ? (await db.select({ name: staff.name }).from(staff).where(eq(staff.id, contract.approvedBy)).limit(1))[0]?.name ?? null : null;
  const lines = lineViews(lineRows, contract.scheduleVersion, clock.today, clock.currency);
  const live = lines.filter((line) => !line.superseded && line.state !== "written_off");
  const next = live.find((line) => line.next) ?? null;
  const late = live.filter((line) => line.state === "late");
  const lateAmount = sumMoney(late.map((line) => line.balance), clock.currency);
  const paidLines = live.filter((line) => line.state === "paid").length;
  const planned: Array<{ kind: "reminder" | "payment"; on: string; number: number; amount: number }> = [];
  if (next && ["current", "late", "defaulted"].includes(contract.status)) {
    planned.push({ kind: "payment", on: next.dueOn, number: next.number, amount: next.balance });
    // The reminder steps the settings switch on, on the days the daily job sends them: before and on the day; the late ones
    // (3 and 7 days after) only once the line is past its due day, since a payment on time sends none.
    for (const step of stepsOn(settings)) {
      if ((step === "late3" || step === "late7") && next.dueOn >= clock.today) continue;
      const reminderDay = addPeriods(next.dueOn, "daily", REMINDER_OFFSETS[step]);
      if (reminderDay > clock.today) planned.push({ kind: "reminder", on: reminderDay, number: next.number, amount: next.balance });
    }
    planned.sort((a, b) => a.on.localeCompare(b.on));
  }
  const can = {
    collect: mayInstallment(actor, INSTALLMENT_KEYS.collect) && contract.status !== "cancelled",
    reschedule: mayInstallment(actor, INSTALLMENT_KEYS.reschedule) && ["current", "late", "defaulted"].includes(contract.status),
    writeOff: mayInstallment(actor, INSTALLMENT_KEYS.writeOff) && ["current", "late", "defaulted"].includes(contract.status),
    cancel: mayInstallment(actor, INSTALLMENT_KEYS.approve) && contract.status === "awaiting_deposit",
    addDocument: mayInstallment(actor, INSTALLMENT_KEYS.sell),
    // P3A (D-669): reverse a recorded payment (each payment's `reversible` says which one).
    reversePayment: mayInstallment(actor, INSTALLMENT_KEYS.writeOff),
  };
  const lineFacts = new Map(lineRows.map((row) => [row._id, { scheduleVersion: row.scheduleVersion, status: row.status }]));
  return {
    contract: {
      id: contract._id,
      number: contract.number,
      status: contract.status,
      channel: contract.channel,
      customer: customerRows[0] ? { id: customerRows[0].id, name: customerRows[0].name, phone: customerRows[0].phone ?? null, email: customerRows[0].email ?? null, since: customerRows[0].createdAt } : null,
      locationId: contract.locationId,
      locationName: location?.name ?? "",
      planId: contract.planId,
      planName: plan?.name ?? contract.terms.planName,
      applicationId: contract.applicationId ?? null,
      saleId: contract.saleId ?? null,
      goods: contract.goods,
      goodsTotal: contract.goodsTotal,
      downPayment: contract.downPayment,
      financed: contract.financed,
      feeTotal: contract.feeTotal,
      securityDeposit: contract.securityDeposit,
      depositHeld: contract.depositHeld,
      terms: contract.terms,
      firstDueOn: contract.firstDueOn,
      balance: contract.balance,
      paidTotal: contract.paidTotal,
      lateAmount,
      daysLate: contract.daysLate,
      nextDueOn: next?.dueOn ?? null,
      nextDueAmount: next?.balance ?? 0,
      paidCount: paidLines,
      paymentCount: live.length,
      lateCount: late.length,
      goodsReleased: contract.goodsReleasedAt !== null && contract.goodsReleasedAt !== undefined,
      goodsReleasedAt: contract.goodsReleasedAt ?? null,
      signatureFileId: contract.signatureFileId ?? null,
      signedOnPaper: contract.signedOnPaper,
      approvedBy: approver,
      approvedAt: contract.approvedAt ?? null,
      activatedAt: contract.activatedAt ?? null,
      paidAt: contract.paidAt ?? null,
      defaultedAt: contract.defaultedAt ?? null,
      writtenOffAt: contract.writtenOffAt ?? null,
      cancelledAt: contract.cancelledAt ?? null,
      closeReason: contract.closeReason ?? null,
      version: contract.version,
      createdAt: contract.createdAt,
    },
    lines,
    payments: payments.map((payment) => ({
      id: payment._id,
      number: payment.number,
      kind: payment.kind,
      amount: payment.amount,
      method: payment.method,
      reference: payment.reference ?? null,
      paidOn: payment.paidOn,
      paidAt: payment.paidAt,
      channel: payment.channel,
      allocation: payment.allocation,
      lateFeePart: payment.lateFeePart,
      feePart: payment.feePart,
      principalPart: payment.principalPart,
      byName: payment.createdByName ?? null,
      saleId: payment.saleId ?? null,
      // P3A (D-669): a reversed payment stays on the list, marked; `reversible` is the reversal's own rule (the latest one standing).
      reversed: payment.reversedAt !== null && payment.reversedAt !== undefined,
      reversedAt: payment.reversedAt ?? null,
      reversedByName: payment.reversedByName ?? null,
      reversalReason: payment.reversalReason ?? null,
      reversible: reversalRefusal(payment, contract, payments, lineFacts) === null,
    })),
    documents: documents.map((doc) => ({ id: doc._id, slot: doc.slot, label: doc.label, fileId: doc.fileId, addedAt: doc.createdAt })),
    guarantor: guarantors[0]
      ? { fullName: guarantors[0].fullName, phone: guarantors[0].phone ?? null, relation: guarantors[0].relation, idNumber: guarantors[0].idNumber ?? null, address: guarantors[0].address ?? null, idFileId: guarantors[0].idFileId ?? null, signatureFileId: guarantors[0].signatureFileId ?? null }
      : null,
    history: events.map((event) => ({ id: event._id, kind: event.kind, at: event.at, amount: event.amount ?? null, note: event.note ?? null, data: event.data, byName: event.byName ?? null, lineId: event.lineId ?? null })),
    planned,
    can,
    currency: clock.currency,
  };
}

// ── Cancel, documents, collections' notes (IN2 ⋯, IN11) ────────────────────────────────────────────────────────────

/** A contract still waiting for its down payment is cancelled (nothing was sold: its goods' hold is released). */
export async function cancelContract(id: string, input: { reason: string }, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot cancel installment contracts");
  const reason = String(input.reason ?? "").trim();
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  await withTransaction("installments.contract.cancel", async (tx) => {
    const locked = await tx.select().from(installmentContracts).where(eq(installmentContracts._id, contract._id)).limit(1).for("update");
    const current = locked[0]!;
    if (current.status !== "awaiting_deposit") throw new ConflictError(`${current.number} is ${current.status.replace("_", " ")}: only a contract waiting for its down payment is cancelled`);
    await tx
      .update(installmentContracts)
      .set({ status: "cancelled", cancelledAt: clock.now, closeReason: reason.slice(0, 500), balance: 0, nextDueOn: null, version: current.version + 1 })
      .where(eq(installmentContracts._id, current._id));
    await releaseContractGoods(tx, current._id);
    await appendEvent(tx, { contractId: current._id, kind: "cancelled", note: reason, by: actor, at: clock.now });
    await audit(actor.audit, { action: "UPDATE", resource: "installmentContract" as never, resourceId: current._id, resourceName: current.number, changes: { summary: `Installment contract ${current.number} cancelled: ${reason}` } }, { tx });
  });
  return readContract(contract._id, actor);
}

export async function addContractDocument(id: string, input: { slot: string; label: string; fileId: string }, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.sell, "You cannot add documents to installment contracts");
  const contract = await readContractRow(id, actor);
  const fileId = requireId(input.fileId, "fileId");
  if (!(await findUploadedFile(fileId))) throw new ValidationError({ fileId: ["Upload the file first"] });
  const slot = String(input.slot ?? "other").trim().toLowerCase().slice(0, 40) || "other";
  const label = String(input.label ?? "").trim().slice(0, 80) || slot;
  await withTransaction("installments.contract.document", async (tx) => {
    await tx.insert(installmentDocuments).values({ _id: newId(), contractId: contract._id, slot, label, fileId, addedBy: actor.userId });
    await appendEvent(tx, { contractId: contract._id, kind: "document_added", by: actor, data: { slot, label } });
  });
  return readContract(contract._id, actor);
}

export interface CallLogInput {
  outcome: InstallmentCallOutcome;
  note?: string | null;
  /** "Promised to pay": the day and the amount. */
  promisedOn?: string | null;
  promisedAmount?: number | null;
}

/** IN11 "Log a call": a history entry; a promise is its own entry (the card's tag reads the newest). */
export async function logCall(id: string, input: CallLogInput, actor: InstallmentActor): Promise<{ ok: true }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.collect, "You cannot log calls on installment contracts");
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  if (input.outcome === "promised" && !(isDay(input.promisedOn) && input.promisedOn! >= clock.today)) throw new ValidationError({ promisedOn: ["The day they promised, today or later"] });
  await withTransaction("installments.contract.call", async (tx) => {
    await appendEvent(tx, { contractId: contract._id, kind: "call", note: input.note?.trim() || null, by: actor, at: clock.now, data: { outcome: input.outcome } });
    if (input.outcome === "promised") {
      await appendEvent(tx, { contractId: contract._id, kind: "promise", by: actor, at: clock.now, data: { on: input.promisedOn, amount: input.promisedAmount ?? null } });
    }
  });
  return { ok: true };
}

export async function addNote(id: string, input: { note: string }, actor: InstallmentActor): Promise<{ ok: true }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.view, "You cannot see installment contracts");
  const contract = await readContractRow(id, actor);
  const note = String(input.note ?? "").trim();
  if (!note) throw new ValidationError({ note: ["Write the note"] });
  await withTransaction("installments.contract.note", (tx) => appendEvent(tx, { contractId: contract._id, kind: "note", note, by: actor }));
  return { ok: true };
}

// ── Collections (IN11) ──────────────────────────────────────────────────────────────────────────────────────────────

export type CollectionLane = "due_this_week" | "late_1_7" | "late_8_30" | "late_31_90" | "defaulted";

export function laneOf(contract: { status: InstallmentContractStatus; daysLate: number }): CollectionLane {
  if (contract.status === "defaulted") return "defaulted";
  if (contract.daysLate <= 0) return "due_this_week";
  if (contract.daysLate <= 7) return "late_1_7";
  if (contract.daysLate <= 30) return "late_8_30";
  return "late_31_90";
}

export async function listCollections(query: { search?: string; locationId?: string; planId?: string; hasPromise?: boolean }, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.collect, "You cannot see collections");
  const clock = await installmentClock();
  const weekEnd = addPeriods(clock.today, "daily", 7);
  const where: SQL[] = [or(inArray(installmentContracts.status, ["late", "defaulted"]), and(eq(installmentContracts.status, "current"), lte(installmentContracts.nextDueOn, weekEnd)))!];
  if (actor.scope.locationIds !== null) where.push(inArray(installmentContracts.locationId, [...actor.scope.locationIds]));
  if (query.locationId) where.push(eq(installmentContracts.locationId, requireId(query.locationId, "locationId")));
  if (query.planId) where.push(eq(installmentContracts.planId, requireId(query.planId, "planId")));
  if (query.search?.trim()) {
    const like = likeContains(query.search.trim());
    where.push(or(ilike(installmentContracts.number, like), ilike(customers.name, like), ilike(customers.phone, like))!);
  }
  const rows = await getDb()
    .select({ contract: installmentContracts, customerName: customers.name, customerPhone: customers.phone })
    .from(installmentContracts)
    .innerJoin(customers, eq(customers._id, installmentContracts.customerId))
    .where(and(...where))
    .orderBy(desc(installmentContracts.daysLate), asc(installmentContracts.nextDueOn))
    .limit(500);
  const ids = rows.map((row) => row.contract._id);
  const contacts = ids.length
    ? await getDb()
        .select()
        .from(installmentEvents)
        .where(and(inArray(installmentEvents.contractId, ids), inArray(installmentEvents.kind, ["call", "promise"])))
        .orderBy(desc(installmentEvents.at))
    : [];
  const figures = await lineFigures(ids, new Map(rows.map((row) => [row.contract._id, row.contract.scheduleVersion])), clock.today, clock.currency);
  const items = rows
    .map(({ contract, customerName, customerPhone }) => {
      const calls = contacts.filter((event) => event.contractId === contract._id && event.kind === "call");
      const promise = contacts.find((event) => event.contractId === contract._id && event.kind === "promise");
      const promiseOn = typeof promise?.data?.on === "string" ? (promise.data.on as string) : null;
      const noAnswers = calls.filter((event) => event.data?.outcome === "no_answer" && event.at > (promise?.at ?? new Date(0))).length;
      const figure = figures.get(contract._id);
      return {
        id: contract._id,
        number: contract.number,
        status: contract.status,
        lane: laneOf(contract),
        customerId: contract.customerId,
        customerName,
        customerPhone: customerPhone ?? null,
        daysLate: contract.daysLate,
        lateAmount: figure?.late ?? 0,
        balance: contract.balance,
        nextDueOn: contract.nextDueOn ?? null,
        paidCount: figure?.paid ?? 0,
        paymentCount: figure?.count ?? contract.terms.paymentCount,
        lastContact: calls[0] ? { outcome: String(calls[0].data?.outcome ?? ""), at: calls[0].at } : null,
        promise: promiseOn && promiseOn >= clock.today ? { on: promiseOn, amount: typeof promise?.data?.amount === "number" ? (promise.data.amount as number) : null } : null,
        noAnswers,
      };
    })
    .filter((item) => !query.hasPromise || item.promise !== null);
  const lanes: Record<CollectionLane, { count: number; lateTotal: number }> = {
    due_this_week: { count: 0, lateTotal: 0 },
    late_1_7: { count: 0, lateTotal: 0 },
    late_8_30: { count: 0, lateTotal: 0 },
    late_31_90: { count: 0, lateTotal: 0 },
    defaulted: { count: 0, lateTotal: 0 },
  };
  for (const item of items) {
    lanes[item.lane].count += 1;
    lanes[item.lane].lateTotal = sumMoney([lanes[item.lane].lateTotal, item.lateAmount], clock.currency);
  }
  return { items, lanes, currency: clock.currency };
}

/** The open counts the sidebar badges show (IN-DG "Where these live"): applications waiting, late contracts. */
export async function installmentBadges(actor: InstallmentActor): Promise<{ applicationsWaiting: number; lateContracts: number }> {
  await assertInstallmentsOnPlan();
  const scope = actor.scope.locationIds !== null ? [inArray(installmentContracts.locationId, [...actor.scope.locationIds])] : [];
  const [late] = await getDb()
    .select({ n: count() })
    .from(installmentContracts)
    .where(and(inArray(installmentContracts.status, ["late", "defaulted"]), ...scope));
  const appScope = actor.scope.locationIds !== null ? [inArray(installmentApplications.locationId, [...actor.scope.locationIds])] : [];
  const [waiting] = mayInstallment(actor, INSTALLMENT_KEYS.approve)
    ? await getDb()
        .select({ n: count() })
        .from(installmentApplications)
        .where(and(eq(installmentApplications.status, "submitted"), ...appScope))
    : [{ n: 0 }];
  return { applicationsWaiting: Number(waiting?.n ?? 0), lateContracts: Number(late?.n ?? 0) };
}
