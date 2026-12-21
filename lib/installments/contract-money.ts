import { and, eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  installmentContracts,
  installmentEvents,
  installmentPayments,
  installmentPlans,
  installmentScheduleLines,
  type InstallmentContractRow,
  type InstallmentLineRow,
  type InstallmentPaymentChannel,
  type InstallmentPaymentKind,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { MONEY_METHODS, type MoneyMethod } from "@/lib/accounting/money-methods";
import { documentInstant } from "@/lib/accounting/money-docs";
import { defaultMoneyAccountId, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import { ApiError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { isDuplicateKeyError } from "@/lib/accounting/books-db";
import { newId } from "@/lib/ids";
import { createSale, type SaleActor } from "@/lib/sales/create-sale";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { findUploadedFile } from "@/lib/port-shims/uploads";
import {
  INSTALLMENT_KEYS,
  assertInstallmentsLicensed,
  assertInstallmentsOnPlan,
  requireId,
  requireInstallmentKey,
  type InstallmentActor,
} from "./installment-gate";
import {
  allocatePayment,
  feeFor,
  isDay,
  lineStatusAfter,
  liveLines,
  money,
  owedOn,
  payoffQuote as quotePayoff,
  planFit,
  planReschedule,
  reversalRefusal,
  ScheduleRuleError,
  sumMoney,
  type AllocationResult,
  type PayoffQuote,
  type ReschedulePlan,
} from "./installment-rules";
import { readContract, readContractRow, releaseContractGoods } from "./contract-store";
import { downPaymentReplay, reholdIfStillWaiting } from "./down-payment-replay";
import { planViewOf, termsOf } from "./plan-store";
import {
  INSTALLMENT_CHARGE_EVENT,
  INSTALLMENT_PAYMENT_EVENT,
  appendEvent,
  contractLines,
  emitInstallmentEvent,
  installmentClock,
  lineMoneyOf,
  liveLineRows,
  lockContract,
  nextInstallmentNumber,
  postAfterCommit,
  queuePostings,
  readInstallmentSettings,
  refreshContract,
  type InstallmentClock,
  type PostingAsk,
} from "./installment-support";
import { withInstallmentTender } from "./installment-tender-kind";

/**
 * CG3 W3-T1 (G7.4–G7.7; F1 step 6, F3, F5, F6, F7): money on a contract. Every write is one transaction with its
 * idempotency key, its numbers read inside it (the contract locked), and its journal handed to the accounting job
 * after the commit (`installment_payment`, `installment_charge`).
 *
 * - **Down payment** (IN3 while waiting): the contract's sale is made (its tender `installment` books the receivable
 *   for the goods' total, Dr installment receivable / Cr revenue, Cr tax), the down payment is a payment against it
 *   (Dr the account / Cr installment receivable; the security deposit Cr installment deposits), the fee is charged
 *   (Dr installment receivable / Cr installment fee income), and the contract is current.
 * - **Payment** (IN3, IN19, a confirmed online payment): oldest line first, the late fee, the fee, then the principal.
 *   More than the balance is refused. Balance zero: paid off, held goods released, the deposit given back, reminders stop.
 *   A payment on a written-off contract is a recovery (Dr the account / Cr bad debts).
 * - **Payoff** (IN6): exactly the quote: the unearned fee refunded (when the plan says so), every line closed.
 * - **Reschedule or refinance** (IN5): the unpaid lines superseded (kept), new lines written; late fees waived or
 *   carried; a refinance fee charged. New business: refused without the licence.
 * - **Write off** (IN7): the open lines written off, the balance moved to bad debts (Dr bad debts / Cr installment
 *   receivable). Still allowed after a licence lapse.
 * - **Waive a late fee** (IN2 schedule ⋯).
 */

export interface PaymentInput {
  amount: number;
  method: MoneyMethod;
  /** The cash or bank account it went into; none: the method's account at the contract's branch (Settings → Accounting). */
  accountId?: string | null;
  reference?: string | null;
  /** The business day (today when absent; never in the future). */
  paidOn?: string | null;
  idempotencyKey: string;
}

export interface PaymentOptions {
  channel?: InstallmentPaymentChannel;
  paymentRequestId?: string | null;
  kind?: InstallmentPaymentKind;
}

export interface PaymentResult {
  paymentId: string;
  number: string;
  amount: number;
  replayed: boolean;
  status: InstallmentContractRow["status"];
  balance: number;
  paidOff: boolean;
  allocation: AllocationResult["allocation"];
}

const KEY = /^[A-Za-z0-9:_.-]{8,200}$/;

function keyOf(raw: string, actor: Pick<InstallmentActor, "userId" | "kind">): string {
  const key = String(raw ?? "").trim();
  if (!KEY.test(key)) throw new ValidationError({ idempotencyKey: ["A request key of 8 to 200 letters, digits or : _ . -"] });
  return actor.kind === "member" && actor.userId ? `${actor.userId}:${key}`.slice(0, 200) : key;
}

async function replayOf(key: string): Promise<PaymentResult | null> {
  const [row] = await getDb().select().from(installmentPayments).where(eq(installmentPayments.idempotencyKey, key)).limit(1);
  if (!row) return null;
  const [contract] = await getDb().select().from(installmentContracts).where(eq(installmentContracts._id, row.contractId)).limit(1);
  return { paymentId: row._id, number: row.number, amount: row.amount, replayed: true, status: contract!.status, balance: contract!.balance, paidOff: contract!.status === "paid", allocation: row.allocation };
}

function assertMethod(method: unknown): MoneyMethod {
  if (!(MONEY_METHODS as readonly unknown[]).includes(method)) throw new ValidationError({ method: ["Cash, card, bank transfer or a wallet"] });
  return method as MoneyMethod;
}

async function accountFor(input: Pick<PaymentInput, "accountId" | "method">, locationId: string, actor: InstallmentActor): Promise<string> {
  const method = assertMethod(input.method);
  if (input.accountId) return (await requireMoneyAccount(requireId(input.accountId, "accountId"), { scope: actor.scope }))._id;
  return defaultMoneyAccountId(method, locationId);
}

function moreThanBalance(balance: number, currency: string): ValidationError {
  return new ValidationError({ amount: [`More than the balance (${balance} ${currency})`] });
}

interface ApplyInput {
  amount: number;
  kind: InstallmentPaymentKind;
  method: MoneyMethod;
  accountId: string | null;
  reference: string | null;
  paidOn: string;
  paidAt: Date;
  channel: InstallmentPaymentChannel;
  paymentRequestId: string | null;
  idempotencyKey: string;
  postedBySale?: boolean;
  saleId?: string | null;
}

/**
 * A payment onto a locked contract, inside `tx`: the lines, the payment row, the history, the summary, the paid-off
 * close (goods released, the deposit given back). Returns the payment and the postings to hand on.
 */
export async function applyPaymentInTx(tx: Tx, contract: InstallmentContractRow, input: ApplyInput, actor: InstallmentActor, clock: InstallmentClock): Promise<{ result: PaymentResult; postings: PostingAsk[] }> {
  const settings = await readInstallmentSettings(tx);
  const amount = money(input.amount, clock.currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["An amount above 0"] });
  const postings: PostingAsk[] = [];
  const number = await nextInstallmentNumber("payment", "IP-", { column: installmentPayments.number });
  const paymentId = newId();
  const base = {
    _id: paymentId,
    number,
    contractId: contract._id,
    amount,
    method: input.method,
    accountId: input.accountId,
    reference: input.reference,
    paidOn: input.paidOn,
    paidAt: input.paidAt,
    channel: input.channel,
    paymentRequestId: input.paymentRequestId,
    saleId: input.saleId ?? null,
    postedBySale: input.postedBySale === true,
    idempotencyKey: input.idempotencyKey,
    locationId: contract.locationId,
    createdBy: actor.userId,
    createdByName: actor.name.slice(0, 120) || null,
  };

  if (contract.status === "written_off") {
    // F7 step 3: a later payment is a recovery, no line takes it.
    await tx.insert(installmentPayments).values({ ...base, kind: "recovery" });
    await appendEvent(tx, { contractId: contract._id, kind: "recovered", amount, by: actor, at: clock.now, data: { paymentId, number } });
    postings.push({ event: INSTALLMENT_PAYMENT_EVENT, id: paymentId });
    return { result: { paymentId, number, amount, replayed: false, status: contract.status, balance: 0, paidOff: false, allocation: [] }, postings };
  }
  if (contract.status === "cancelled") throw new ConflictError(`${contract.number} was cancelled: there is nothing to pay`);
  if (contract.status === "awaiting_deposit") throw new ConflictError(`${contract.number} waits for its down payment: record the down payment first`);
  if (contract.status === "paid") throw new ConflictError(`${contract.number} is paid off`);

  const rows = await liveLineRows(tx, contract._id, contract.scheduleVersion);
  const lines = rows.map(lineMoneyOf);
  const plan = allocatePayment(lines, amount, clock.currency);
  if (plan.left > 0) throw moreThanBalance(sumMoney(liveLines(lines).map((line) => owedOn(line, clock.currency).total), clock.currency), clock.currency);
  const byId = new Map(rows.map((row) => [row._id, row]));
  for (const part of plan.allocation) {
    const row = byId.get(part.lineId)!;
    const next: InstallmentLineRow = {
      ...row,
      paidLateFee: money(row.paidLateFee + part.lateFee, clock.currency),
      paidFee: money(row.paidFee + part.fee, clock.currency),
      paidPrincipal: money(row.paidPrincipal + part.principal, clock.currency),
    };
    const status = lineStatusAfter(lineMoneyOf(next), clock.currency);
    await tx
      .update(installmentScheduleLines)
      .set({ paidLateFee: next.paidLateFee, paidFee: next.paidFee, paidPrincipal: next.paidPrincipal, status, ...(status === "paid" ? { paidAt: input.paidAt } : {}) })
      .where(eq(installmentScheduleLines._id, row._id));
  }
  await tx.insert(installmentPayments).values({ ...base, kind: input.kind, allocation: plan.allocation, lateFeePart: plan.lateFee, feePart: plan.fee, principalPart: plan.principal });
  if (!input.postedBySale) postings.push({ event: INSTALLMENT_PAYMENT_EVENT, id: paymentId });
  await appendEvent(tx, { contractId: contract._id, kind: "payment", amount, by: actor, at: clock.now, data: { paymentId, number, method: input.method, channel: input.channel, allocation: plan.allocation.map((part) => ({ number: part.number, lateFee: part.lateFee, closes: part.closes })) } });
  const summary = await refreshContract(tx, contract, clock, settings.defaultAfterDays, { paidTotal: money(contract.paidTotal + amount, clock.currency) });
  let paidOff = false;
  if (summary.status === "paid" && summary.changed) {
    paidOff = true;
    await appendEvent(tx, { contractId: contract._id, kind: "paid_off", by: actor, at: clock.now });
    const extra: Partial<typeof installmentContracts.$inferInsert> = {};
    if (!contract.goodsReleasedAt) {
      extra.goodsReleasedAt = clock.now;
      await appendEvent(tx, { contractId: contract._id, kind: "goods_released", by: actor, at: clock.now });
    }
    if (contract.depositHeld > 0 && input.accountId) {
      // F3 step 5: the security deposit goes back by a payment out of the same account.
      const refundId = newId();
      await tx.insert(installmentPayments).values({
        ...base,
        _id: refundId,
        number: await nextInstallmentNumber("payment", "IP-", { column: installmentPayments.number }),
        kind: "deposit_refund",
        amount: contract.depositHeld,
        paymentRequestId: null,
        postedBySale: false,
        idempotencyKey: `${input.idempotencyKey}:deposit`.slice(0, 200),
      });
      await appendEvent(tx, { contractId: contract._id, kind: "deposit_refunded", amount: contract.depositHeld, by: actor, at: clock.now, data: { paymentId: refundId } });
      postings.push({ event: INSTALLMENT_PAYMENT_EVENT, id: refundId });
      extra.depositHeld = 0;
    }
    if (Object.keys(extra).length) await tx.update(installmentContracts).set(extra).where(eq(installmentContracts._id, contract._id));
  }
  await emitInstallmentEvent(tx, "installment.paid", contract, { amount, balance: summary.balance, paidOff, paymentId, number });
  return { result: { paymentId, number, amount, replayed: false, status: summary.status, balance: summary.balance, paidOff, allocation: plan.allocation }, postings };
}

/** IN3's "How it is applied": the server's dry run (`installments.payments.allocate`). */
export async function allocatePreview(id: string, amount: number, actor: InstallmentActor): Promise<{ allocation: AllocationResult["allocation"]; lateFee: number; fee: number; principal: number; balance: number; over: boolean; choices: { nextDue: number; allLate: number; payoff: number } }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.collect, "You cannot take installment payments");
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const lines = (await liveLineRows(getDb(), contract._id, contract.scheduleVersion)).map(lineMoneyOf);
  const live = liveLines(lines).filter((line) => owedOn(line, clock.currency).total > 0);
  const balance = sumMoney(live.map((line) => owedOn(line, clock.currency).total), clock.currency);
  const plan = allocatePayment(lines, money(amount, clock.currency), clock.currency);
  const next = live[0];
  const quote = quotePayoff(lines, { today: clock.today, refundUnearnedFee: contract.terms.refundUnearnedFee }, clock.currency);
  return {
    allocation: plan.allocation,
    lateFee: plan.lateFee,
    fee: plan.fee,
    principal: plan.principal,
    balance,
    over: plan.left > 0,
    choices: {
      nextDue: next ? owedOn(next, clock.currency).total : 0,
      allLate: sumMoney(live.filter((line) => line.dueOn < clock.today).map((line) => owedOn(line, clock.currency).total), clock.currency),
      payoff: quote.total,
    },
  };
}

/** IN3, IN19: a payment taken by staff (back office, Android). After a licence lapse still allowed (F8). */
export async function recordPayment(id: string, input: PaymentInput, actor: InstallmentActor, options: PaymentOptions = {}): Promise<PaymentResult> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.collect, "You cannot take installment payments");
  const key = keyOf(input.idempotencyKey, actor);
  const replay = await replayOf(key);
  if (replay) return replay;
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const { day, date } = documentInstant(input.paidOn ?? null, clock.timezone, clock.now, "paidOn");
  const accountId = await accountFor(input, contract.locationId, actor);
  let postings: PostingAsk[] = [];
  try {
    const result = await withTransaction("installments.payment", async (tx) => {
      const locked = await lockContract(tx, contract._id);
      const applied = await applyPaymentInTx(
        tx,
        locked,
        { amount: input.amount, kind: options.kind ?? "payment", method: assertMethod(input.method), accountId, reference: input.reference?.trim().slice(0, 120) || null, paidOn: day, paidAt: date, channel: options.channel ?? "backoffice", paymentRequestId: options.paymentRequestId ?? null, idempotencyKey: key },
        actor,
        clock,
      );
      postings = applied.postings;
      await queuePostings(tx, postings);
      await audit(actor.audit, { action: "CREATE", resource: "installmentPayment" as never, resourceId: applied.result.paymentId, resourceName: applied.result.number, changes: { summary: `Payment ${applied.result.number} of ${applied.result.amount} ${clock.currency} on ${locked.number}` } }, { tx });
      return applied.result;
    });
    await postAfterCommit(postings);
    return result;
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      const winner = await replayOf(key);
      if (winner) return winner;
    }
    throw error;
  }
}

// ── The down payment (F1 step 6) ────────────────────────────────────────────────────────────────────────────────────

export type InstallmentSaleActor = InstallmentActor & { saleActor: SaleActor };

/** What the down payment is: the down payment, the fee paid with it, the security deposit. */
export function downPaymentDue(contract: Pick<InstallmentContractRow, "downPayment" | "feeTotal" | "securityDeposit" | "terms">, currency: string): { down: number; fee: number; deposit: number; total: number } {
  const fee = contract.terms.feeWhen === "with_down" ? contract.feeTotal : 0;
  return { down: contract.downPayment, fee, deposit: contract.securityDeposit, total: sumMoney([contract.downPayment, fee, contract.securityDeposit], currency) };
}

/**
 * Records the down payment of a contract made from an application: the contract's sale (its tender `installment` for the
 * goods' total) with the down payment as a payment against it, in the sale's transaction (the tender's settle,
 * installment-tender.ts). The goods' hold is released just before the sale moves them; a sale that fails holds them again.
 */
export async function recordDownPayment(id: string, input: PaymentInput, actor: InstallmentSaleActor): Promise<PaymentResult & { saleId: string; saleNumber: string }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.collect, "You cannot take installment payments");
  const key = keyOf(input.idempotencyKey, actor);
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const replay = await replayOf(key);
  if (replay && contract.saleId) return (await downPaymentReplay(contract._id)) ?? { ...replay, saleId: contract.saleId, saleNumber: "" };
  // BT E (D-775): the same down payment under another key answers the one already taken (one payment, one sale).
  if (contract.status !== "awaiting_deposit") {
    const taken = await downPaymentReplay(contract._id);
    if (taken) return taken;
  }
  if (contract.status !== "awaiting_deposit") throw new ConflictError(`${contract.number} is ${contract.status.replace("_", " ")}: its down payment was taken already`);
  const due = downPaymentDue(contract, clock.currency);
  if (money(input.amount, clock.currency) !== due.total) throw new ValidationError({ amount: [`The down payment is ${due.total} ${clock.currency}`] });
  const { day, date } = documentInstant(input.paidOn ?? null, clock.timezone, clock.now, "paidOn");
  const accountId = await accountFor(input, contract.locationId, actor);
  await withTransaction("installments.contract.unhold", (tx) => releaseContractGoods(tx, contract._id));
  let made;
  try {
    const settings = await getSettingsLean();
    made = await createSale(
      {
        channel: "backoffice",
        locationId: contract.locationId,
        customerId: contract.customerId,
        lines: contract.goods.map((line) => ({
          productId: line.productId,
          ...(line.variantId ? { variantId: line.variantId } : {}),
          qty: line.qty,
          price: line.unitPrice,
          ...(line.lineDiscount ? { lineDiscount: line.lineDiscount } : {}),
          ...(line.serial ? { serials: [line.serial] } : {}),
        })),
        tenders: [
          {
            kind: "installment" as never,
            amount: contract.goodsTotal,
            meta: { contractId: contract._id, down: { amount: due.total, method: input.method, accountId, reference: input.reference?.trim().slice(0, 120) || null, paidOn: day, paidAt: date.toISOString(), idempotencyKey: key } },
          },
        ],
        note: contract.number,
        clientRequestId: `inst_${contract._id}`,
      },
      actor.saleActor,
      { settings: withInstallmentTender(settings), now: clock.now, trustedPrices: new Map(contract.goods.map((line, index) => [index, line.unitPrice])) },
    );
  } catch (error) {
    await reholdIfStillWaiting(contract._id).catch(() => undefined);
    // BT E (D-775): a racing request took this down payment first: answer it rather than the refusal.
    const taken = await downPaymentReplay(contract._id);
    if (taken) return taken;
    if (error instanceof ApiError && /payments (do not cover|come to more)/i.test(error.message)) {
      throw new ConflictError(`The goods of ${contract.number} no longer cost ${contract.goodsTotal}: cancel it and make a new application`);
    }
    throw error;
  }
  const tender = made.sale.tenders.find((entry) => (entry.method as string) === "installment");
  const asks = (tender?.settlement?.postings as PostingAsk[] | undefined) ?? [];
  await postAfterCommit(asks);
  const result = await replayOf(key);
  if (result) return { ...result, replayed: made.replayed, saleId: made.sale._id, saleNumber: made.sale.number };
  // BT E (D-775): the sale replayed for a request racing under another key (the HTTP 500 before): the one payment it recorded.
  const taken = await downPaymentReplay(contract._id);
  if (taken) return { ...taken, saleId: made.sale._id, saleNumber: made.sale.number };
  throw new ConflictError(`The down payment of ${contract.number} was not recorded with ${made.sale.number}: open the contract and check its payments`);
}

// ── Payoff (F6, IN6) ────────────────────────────────────────────────────────────────────────────────────────────────

export async function payoffQuote(id: string, actor: InstallmentActor): Promise<PayoffQuote & { currency: string }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.collect, "You cannot take installment payments");
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const lines = (await liveLineRows(getDb(), contract._id, contract.scheduleVersion)).map(lineMoneyOf);
  return { ...quotePayoff(lines, { today: clock.today, refundUnearnedFee: contract.terms.refundUnearnedFee }, clock.currency), currency: clock.currency };
}

/** Exactly the quote: the unearned fee refunded on its lines, then one payment that closes every line. */
export async function recordPayoff(id: string, input: PaymentInput, actor: InstallmentActor, options: PaymentOptions = {}): Promise<PaymentResult> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.collect, "You cannot take installment payments");
  const key = keyOf(input.idempotencyKey, actor);
  const replay = await replayOf(key);
  if (replay) return replay;
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const { day, date } = documentInstant(input.paidOn ?? null, clock.timezone, clock.now, "paidOn");
  const accountId = await accountFor(input, contract.locationId, actor);
  let postings: PostingAsk[] = [];
  const result = await withTransaction("installments.payoff", async (tx) => {
    const locked = await lockContract(tx, contract._id);
    const rows = await liveLineRows(tx, locked._id, locked.scheduleVersion);
    const quote = quotePayoff(rows.map(lineMoneyOf), { today: clock.today, refundUnearnedFee: locked.terms.refundUnearnedFee }, clock.currency);
    if (money(input.amount, clock.currency) !== quote.total) throw new ValidationError({ amount: [`The payoff today is ${quote.total} ${clock.currency}`] });
    const asks: PostingAsk[] = [];
    if (quote.unearnedFee > 0) {
      for (const rebate of quote.rebates) {
        const row = rows.find((line) => line._id === rebate.lineId)!;
        await tx
          .update(installmentScheduleLines)
          .set({ waivedFee: money(row.waivedFee + rebate.amount, clock.currency) })
          .where(eq(installmentScheduleLines._id, row._id));
      }
    }
    const applied = await applyPaymentInTx(tx, locked, { amount: quote.total, kind: "payoff", method: assertMethod(input.method), accountId, reference: input.reference?.trim().slice(0, 120) || null, paidOn: day, paidAt: date, channel: options.channel ?? "backoffice", paymentRequestId: options.paymentRequestId ?? null, idempotencyKey: key }, actor, clock);
    if (quote.unearnedFee > 0) {
      // P3A (D-669): the refund names its payoff and the fee each line gave up, so reversing the payoff puts them back; keyed by
      // the payoff (a payoff reversed and made again refunds again).
      const event = await appendEvent(tx, { contractId: locked._id, kind: "fee_refunded", amount: quote.unearnedFee, key: `fee_refund:${applied.result.paymentId}`, by: actor, at: clock.now, data: { paymentId: applied.result.paymentId, rebates: quote.rebates } });
      if (event) asks.push({ event: INSTALLMENT_CHARGE_EVENT, id: event });
    }
    postings = [...asks, ...applied.postings];
    await queuePostings(tx, postings);
    await audit(actor.audit, { action: "CREATE", resource: "installmentPayment" as never, resourceId: applied.result.paymentId, resourceName: applied.result.number, changes: { summary: `${locked.number} paid off early with ${quote.total} ${clock.currency}${quote.unearnedFee > 0 ? ` (${quote.unearnedFee} fee refunded)` : ""}` } }, { tx });
    return applied.result;
  });
  await postAfterCommit(postings);
  return result;
}

// ── Reschedule or refinance (F5, IN5) ───────────────────────────────────────────────────────────────────────────────

export interface RescheduleInput {
  mode: "same" | "refinance";
  /** Same plan, new dates. */
  paymentCount?: number;
  frequency?: "daily" | "weekly" | "monthly";
  firstDueOn: string;
  /** Refinance: the new plan (its terms and its fee). */
  planId?: string | null;
  waiveLateFees?: boolean;
  reason?: string;
  signatureFileId?: string | null;
  signedOnPaper?: boolean;
}

async function rescheduleFacts(contract: InstallmentContractRow, input: RescheduleInput, clock: InstallmentClock, rows: InstallmentLineRow[]) {
  if (!isDay(input.firstDueOn) || input.firstDueOn <= clock.today) throw new ValidationError({ firstDueOn: ["A date after today"] });
  let terms = contract.terms;
  let planId = contract.planId;
  let refinanceFee = 0;
  if (input.mode === "refinance") {
    const [plan] = await getDb().select().from(installmentPlans).where(eq(installmentPlans._id, requireId(input.planId, "planId"))).limit(1);
    if (!plan) throw new NotFoundError("Installment plan");
    const lines = rows.map(lineMoneyOf);
    const left = sumMoney(liveLines(lines).map((line) => owedOn(line, clock.currency).principal), clock.currency);
    const fit = planFit(planViewOf(plan), { goodsTotal: left, downPayment: null, categoryIds: [], channel: "backoffice" }, clock.currency);
    if (!fit.fits && fit.reason !== "category") throw new ValidationError({ planId: ["This plan does not fit what is left"] });
    terms = termsOf(plan);
    planId = plan._id;
    refinanceFee = feeFor(plan, left, clock.currency);
  } else {
    const count = Math.trunc(Number(input.paymentCount ?? 0));
    if (!(count >= 1 && count <= 36)) throw new ValidationError({ paymentCount: ["From 1 to 36 payments"] });
    terms = { ...terms, paymentCount: count, frequency: input.frequency ?? terms.frequency, lastPayment: "same", balloonPercent: null };
  }
  try {
    const plan = planReschedule(rows.map(lineMoneyOf), { terms, firstDueOn: input.firstDueOn, waiveLateFees: input.waiveLateFees === true, refinanceFee }, clock.currency);
    return { plan, terms, planId };
  } catch (error) {
    if (error instanceof ScheduleRuleError) throw new ValidationError({ [error.field]: [error.message] });
    throw error;
  }
}

/** `installments.reschedule.preview`: the new lines, and "Was 4 × 3,000 monthly · now 6 × 2,000 monthly". */
export async function reschedulePreview(id: string, input: RescheduleInput, actor: InstallmentActor): Promise<{ plan: ReschedulePlan; was: { count: number; amount: number; frequency: string }; now: { count: number; amount: number; frequency: string }; currency: string }> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.reschedule, "You cannot reschedule installment contracts");
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const rows = await liveLineRows(getDb(), contract._id, contract.scheduleVersion);
  const { plan, terms } = await rescheduleFacts(contract, input, clock, rows);
  const open = liveLines(rows.map(lineMoneyOf)).filter((line) => owedOn(line, clock.currency).total > 0);
  return {
    plan,
    was: { count: open.length, amount: open[0] ? owedOn(open[0], clock.currency).total : 0, frequency: contract.terms.frequency },
    now: { count: plan.lines.length, amount: plan.lines[plan.lines.length > 1 ? 1 : 0] ? sumMoney([plan.lines[plan.lines.length > 1 ? 1 : 0]!.principal, plan.lines[plan.lines.length > 1 ? 1 : 0]!.fee], clock.currency) : 0, frequency: terms.frequency },
    currency: clock.currency,
  };
}

export async function reschedule(id: string, input: RescheduleInput, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.reschedule, "You cannot reschedule installment contracts");
  await assertInstallmentsLicensed();
  const reason = String(input.reason ?? "").trim();
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const settings = await readInstallmentSettings();
  const signatureFileId = input.signatureFileId ? requireId(input.signatureFileId, "signatureFileId") : null;
  if (settings.signOnReschedule && !signatureFileId && input.signedOnPaper !== true) throw new ValidationError({ signatureFileId: ["The customer signs the new payment plan"] });
  if (signatureFileId && !(await findUploadedFile(signatureFileId))) throw new ValidationError({ signatureFileId: ["Upload the signature first"] });
  let postings: PostingAsk[] = [];
  await withTransaction("installments.reschedule", async (tx) => {
    const locked = await lockContract(tx, contract._id);
    if (!["current", "late", "defaulted"].includes(locked.status)) throw new ConflictError(`${locked.number} is ${locked.status.replace("_", " ")}: only an open contract is rescheduled`);
    const rows = await liveLineRows(tx, locked._id, locked.scheduleVersion);
    const { plan, terms, planId } = await rescheduleFacts(locked, input, clock, rows);
    const asks: PostingAsk[] = [];
    if (plan.waived > 0) {
      for (const row of rows) {
        const owed = owedOn(lineMoneyOf(row), clock.currency);
        if (owed.lateFee > 0) await tx.update(installmentScheduleLines).set({ waivedLateFee: money(row.waivedLateFee + owed.lateFee, clock.currency) }).where(eq(installmentScheduleLines._id, row._id));
      }
      const event = await appendEvent(tx, { contractId: locked._id, kind: "fee_waived", amount: plan.waived, key: `waive_late:${locked._id}:${locked.scheduleVersion}`, by: actor, at: clock.now, data: { reason } });
      if (event) asks.push({ event: INSTALLMENT_CHARGE_EVENT, id: event });
    }
    if (plan.refinanceFee > 0) {
      const event = await appendEvent(tx, { contractId: locked._id, kind: "fee_charged", amount: plan.refinanceFee, key: `refinance_fee:${locked._id}:${locked.scheduleVersion + 1}`, by: actor, at: clock.now, data: { refinance: true } });
      if (event) asks.push({ event: INSTALLMENT_CHARGE_EVENT, id: event });
    }
    // The unpaid lines are superseded (kept, behind "Show earlier schedule"); the paid ones stay paid on the old version.
    if (plan.supersedes.length) await tx.update(installmentScheduleLines).set({ status: "superseded", supersededAt: clock.now }).where(inArray(installmentScheduleLines._id, plan.supersedes));
    const version = locked.scheduleVersion + 1;
    await tx.insert(installmentScheduleLines).values(plan.lines.map((line) => ({ _id: newId(), contractId: locked._id, scheduleVersion: version, number: line.number, dueOn: line.dueOn, principal: line.principal, fee: line.fee, lateFee: line.lateFee })));
    await appendEvent(tx, {
      contractId: locked._id,
      kind: input.mode === "refinance" ? "refinanced" : "rescheduled",
      note: reason,
      by: actor,
      at: clock.now,
      data: { from: { count: plan.supersedes.length, frequency: locked.terms.frequency }, to: { count: plan.lines.length, frequency: terms.frequency, firstDueOn: input.firstDueOn }, waived: plan.waived, refinanceFee: plan.refinanceFee, signatureFileId, signedOnPaper: input.signedOnPaper === true },
    });
    await refreshContract(tx, { ...locked, scheduleVersion: version }, clock, settings.defaultAfterDays, {
      scheduleVersion: version,
      planId,
      terms,
      feeTotal: money(locked.feeTotal + plan.refinanceFee, clock.currency),
      ...(locked.status === "defaulted" ? { status: "late" as const } : {}),
    });
    postings = asks;
    await queuePostings(tx, asks);
    await audit(actor.audit, { action: "UPDATE", resource: "installmentContract" as never, resourceId: locked._id, resourceName: locked.number, changes: { summary: `${locked.number} ${input.mode === "refinance" ? "refinanced" : "rescheduled"}: ${plan.lines.length} payments from ${input.firstDueOn}` } }, { tx });
  });
  await postAfterCommit(postings);
  return readContract(contract._id, actor);
}

// ── Waive one late fee, write off (IN2 ⋯, IN7) ──────────────────────────────────────────────────────────────────────

export async function waiveLateFee(id: string, lineId: string, input: { reason?: string | null }, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.reschedule, "You cannot waive late fees");
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  const settings = await readInstallmentSettings();
  const line = requireId(lineId, "lineId");
  let postings: PostingAsk[] = [];
  await withTransaction("installments.waive", async (tx) => {
    const locked = await lockContract(tx, contract._id);
    const [row] = await tx.select().from(installmentScheduleLines).where(and(eq(installmentScheduleLines._id, line), eq(installmentScheduleLines.contractId, locked._id))).limit(1).for("update");
    if (!row || row.scheduleVersion !== locked.scheduleVersion) throw new NotFoundError("Payment");
    const owed = owedOn(lineMoneyOf(row), clock.currency);
    if (!(owed.lateFee > 0)) throw new ConflictError("This payment has no late fee to waive");
    const next = { ...row, waivedLateFee: money(row.waivedLateFee + owed.lateFee, clock.currency) };
    await tx.update(installmentScheduleLines).set({ waivedLateFee: next.waivedLateFee, status: lineStatusAfter(lineMoneyOf(next), clock.currency) }).where(eq(installmentScheduleLines._id, row._id));
    const event = await appendEvent(tx, { contractId: locked._id, lineId: row._id, kind: "fee_waived", amount: owed.lateFee, key: `waive:${row._id}:${row.lateFee}`, note: input.reason?.trim() || null, by: actor, at: clock.now, data: { number: row.number } });
    await refreshContract(tx, locked, clock, settings.defaultAfterDays);
    postings = event ? [{ event: INSTALLMENT_CHARGE_EVENT, id: event }] : [];
    await queuePostings(tx, postings);
  });
  await postAfterCommit(postings);
  return readContract(contract._id, actor);
}

/**
 * F7: the open lines written off and the balance moved to bad debts. PLT.md's write-off approval (W4-T2,
 * `accounting.write_off_approve`) is not built yet: the seam is this function, called once the approval is given.
 */
export async function writeOffContract(id: string, input: { reason: string }, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.writeOff, "You cannot write installment contracts off");
  const reason = String(input.reason ?? "").trim();
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  const contract = await readContractRow(id, actor);
  const clock = await installmentClock();
  let postings: PostingAsk[] = [];
  await withTransaction("installments.write_off", async (tx) => {
    const locked = await lockContract(tx, contract._id);
    if (!["current", "late", "defaulted"].includes(locked.status)) throw new ConflictError(`${locked.number} is ${locked.status.replace("_", " ")}: only an open contract is written off`);
    const rows = await liveLineRows(tx, locked._id, locked.scheduleVersion);
    const balance = sumMoney(rows.map((row) => owedOn(lineMoneyOf(row), clock.currency).total), clock.currency);
    const open = rows.filter((row) => row.status === "open" || row.status === "part_paid").map((row) => row._id);
    if (open.length) await tx.update(installmentScheduleLines).set({ status: "written_off" }).where(inArray(installmentScheduleLines._id, open));
    const event = balance > 0 ? await appendEvent(tx, { contractId: locked._id, kind: "written_off", amount: balance, key: `write_off:${locked._id}`, note: reason, by: actor, at: clock.now }) : null;
    await tx
      .update(installmentContracts)
      .set({ status: "written_off", writtenOffAt: clock.now, closeReason: reason.slice(0, 500), balance: 0, daysLate: 0, nextDueOn: null, version: locked.version + 1 })
      .where(eq(installmentContracts._id, locked._id));
    postings = event ? [{ event: INSTALLMENT_CHARGE_EVENT, id: event }] : [];
    await queuePostings(tx, postings);
    await audit(actor.audit, { action: "UPDATE", resource: "installmentContract" as never, resourceId: locked._id, resourceName: locked.number, changes: { summary: `${locked.number} written off: ${balance} ${clock.currency} to bad debts (${reason})` } }, { tx });
  });
  await postAfterCommit(postings);
  return readContract(contract._id, actor);
}

// ── Reverse a recorded payment (P3A, D-669) ─────────────────────────────────────────────────────────────────────────

/**
 * Reverses one recorded payment (a bounced cheque, a payment recorded on the wrong contract), with a reason, by someone holding
 * `installments.write_off` (the key that already makes money corrections on a contract: Administrator and Accountant, as
 * `accounting.reverse` for receipts). In one transaction, the contract locked:
 *
 * - the row is kept and marked reversed (`reversed_at`, by, reason);
 * - its allocation is undone line by line (late fee, fee, principal paid come off): the lines reopen, the late fees it paid are
 *   owed again, and the contract's summary is worked out again (current, late or defaulted; a paid-off contract reopens). The
 *   goods already handed over and a security deposit already given back stay as they are (they left the shop);
 * - a payoff that refunded the unearned fee puts the fee back on its lines and charges it again (`fee_charged`, Dr installment
 *   receivable / Cr installment fee income);
 * - its journal is mirrored after the commit (the `installment_payment` event plans the reversal, dated the reversal):
 *   Dr installment receivable / Cr the account (a recovery: Dr bad debts / Cr the account);
 * - the history (`payment_reversed`), the audit and the event `installment.payment_reversed`.
 *
 * Reversing a payment already reversed answers the contract as it is (a retry).
 */
export async function reversePayment(id: string, paymentId: string, input: { reason?: string | null }, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.writeOff, "You cannot reverse installment payments");
  const reason = String(input.reason ?? "").trim();
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  const contract = await readContractRow(id, actor);
  const target = requireId(paymentId, "paymentId");
  const clock = await installmentClock();
  const settings = await readInstallmentSettings();
  let postings: PostingAsk[] = [];
  await withTransaction("installments.payment.reverse", async (tx) => {
    postings = [];
    const locked = await lockContract(tx, contract._id);
    const payments = await tx.select().from(installmentPayments).where(eq(installmentPayments.contractId, locked._id));
    const payment = payments.find((row) => row._id === target);
    if (!payment) throw new NotFoundError("Payment");
    if (payment.reversedAt) return;
    const rows = await contractLines(tx, locked._id);
    const byId = new Map(rows.map((row) => [row._id, row]));
    const refusal = reversalRefusal(payment, locked, payments, byId);
    if (refusal) throw new ConflictError(refusal);

    const asks: PostingAsk[] = [];
    let feeCharged = 0;
    let reopened = false;
    if (payment.kind !== "recovery") {
      // The unearned fee a payoff refunded goes back on its lines (the refund names its payoff; one made before it did gave
      // back every line's whole `waived_fee`, the only thing that writes it).
      const rebates = new Map<string, number>();
      if (payment.kind === "payoff") {
        const refunds = await tx.select().from(installmentEvents).where(and(eq(installmentEvents.contractId, locked._id), eq(installmentEvents.kind, "fee_refunded")));
        const own = refunds.find((event) => event.data?.paymentId === payment._id) ?? refunds.find((event) => !event.data?.paymentId && event.key === `fee_refund:${locked._id}:${locked.scheduleVersion}`);
        if (own) {
          const listed = own.data?.rebates as Array<{ lineId: string; amount: number }> | undefined;
          for (const rebate of listed ?? rows.filter((row) => row.scheduleVersion === locked.scheduleVersion && row.waivedFee > 0).map((row) => ({ lineId: row._id, amount: row.waivedFee }))) {
            rebates.set(rebate.lineId, money((rebates.get(rebate.lineId) ?? 0) + Number(rebate.amount), clock.currency));
          }
          feeCharged = money(Number(own.amount ?? 0), clock.currency);
        }
      }
      const parts = new Map<string, { lateFee: number; fee: number; principal: number }>();
      for (const part of payment.allocation) {
        const sum = parts.get(part.lineId) ?? { lateFee: 0, fee: 0, principal: 0 };
        parts.set(part.lineId, { lateFee: sum.lateFee + Number(part.lateFee), fee: sum.fee + Number(part.fee), principal: sum.principal + Number(part.principal) });
      }
      for (const lineId of new Set([...parts.keys(), ...rebates.keys()])) {
        const row = byId.get(lineId)!;
        const part = parts.get(lineId) ?? { lateFee: 0, fee: 0, principal: 0 };
        const next: InstallmentLineRow = {
          ...row,
          paidLateFee: money(row.paidLateFee - part.lateFee, clock.currency),
          paidFee: money(row.paidFee - part.fee, clock.currency),
          paidPrincipal: money(row.paidPrincipal - part.principal, clock.currency),
          waivedFee: money(row.waivedFee - (rebates.get(lineId) ?? 0), clock.currency),
        };
        if (next.paidLateFee < 0 || next.paidFee < 0 || next.paidPrincipal < 0 || next.waivedFee < 0) throw new ConflictError(`${payment.number} no longer matches the payments of ${locked.number}`);
        const status = lineStatusAfter(lineMoneyOf(next), clock.currency);
        await tx
          .update(installmentScheduleLines)
          .set({ paidLateFee: next.paidLateFee, paidFee: next.paidFee, paidPrincipal: next.paidPrincipal, waivedFee: next.waivedFee, status, paidAt: status === "paid" ? row.paidAt : null })
          .where(eq(installmentScheduleLines._id, row._id));
      }
      if (feeCharged > 0) {
        const event = await appendEvent(tx, { contractId: locked._id, kind: "fee_charged", amount: feeCharged, key: `fee_refund_undone:${payment._id}`, note: `The unearned fee refunded with ${payment.number}, owed again`, by: actor, at: clock.now, data: { reversedPaymentId: payment._id } });
        if (event) asks.push({ event: INSTALLMENT_CHARGE_EVENT, id: event });
      }
      const summary = await refreshContract(tx, locked, clock, settings.defaultAfterDays, {
        paidTotal: money(locked.paidTotal - payment.amount, clock.currency),
        // A paid-off contract opens again; its status is worked out from the lines (current, late or defaulted).
        ...(locked.status === "paid" ? { status: "current" as const, paidAt: null } : {}),
      });
      reopened = locked.status === "paid" && summary.status !== "paid";
    }
    await tx
      .update(installmentPayments)
      .set({ reversedAt: clock.now, reversedBy: actor.userId, reversedByName: actor.name.slice(0, 120) || null, reversalReason: reason.slice(0, 500) })
      .where(eq(installmentPayments._id, payment._id));
    asks.push({ event: INSTALLMENT_PAYMENT_EVENT, id: payment._id });
    await appendEvent(tx, { contractId: locked._id, kind: "payment_reversed", amount: payment.amount, note: reason, by: actor, at: clock.now, data: { paymentId: payment._id, number: payment.number, kind: payment.kind, feeCharged, reopened } });
    const [after] = await tx.select({ status: installmentContracts.status, balance: installmentContracts.balance }).from(installmentContracts).where(eq(installmentContracts._id, locked._id));
    await emitInstallmentEvent(tx, "installment.payment_reversed", locked, { paymentId: payment._id, number: payment.number, amount: payment.amount, balance: after?.balance ?? locked.balance, status: after?.status ?? locked.status });
    postings = asks;
    await queuePostings(tx, asks);
    await audit(
      actor.audit,
      { action: "UPDATE", resource: "installmentPayment" as never, resourceId: payment._id, resourceName: payment.number, changes: { summary: `Payment ${payment.number} of ${payment.amount} ${clock.currency} on ${locked.number} reversed: ${reason}`, after: { reversed: true, feeCharged, reopened } } },
      { tx },
    );
  });
  await postAfterCommit(postings);
  return readContract(contract._id, actor);
}

/** The contract's own refusal of an amount the payment-link creator checks against (F3, IN4). */
export function assertAmountWithin(amount: number, balance: number, currency: string): void {
  if (money(amount, currency) > money(balance, currency)) throw moreThanBalance(balance, currency);
}
