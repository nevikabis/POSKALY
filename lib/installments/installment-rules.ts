import { currencyMinorUnitExponent, quantizeToCurrency } from "@/lib/intl/money";
import type {
  InstallmentAllocationJson,
  InstallmentCheckJson,
  InstallmentContractStatus,
  InstallmentFrequency,
  InstallmentLineStatus,
  InstallmentPaymentKind,
  InstallmentTermsJson,
} from "@/lib/pg/schema";

/**
 * CG3 W3-T1 (G7.1–G7.4; Q2 = A; D-523): the arithmetic of installments, free of the database, so the screens' previews,
 * the services and the tests run the same numbers.
 *
 * - **Schedule** (`planSchedule`): financed = goods total − down payment; the principal split into `paymentCount` payments,
 *   each rounded to whole currency units (or to the minor unit) with the last one taking the rest, or a larger last payment
 *   (`balloon`). The fee (Q2 = A: a fixed amount or a percent of the financed amount, fixed at the contract, never interest)
 *   is paid with the down payment or spread over the payments (rounded to the minor unit, the last taking the rest).
 *   Due dates follow the first one by day, week or month (a month keeps the first day, clamped to the month's end).
 * - **Allocation** (`allocatePayment`): oldest line first (by due date, then number); on each line the late fee first, then
 *   the fee, then the principal.
 * - **Late** (`lateFeeFor`, `contractStatusFrom`): a line is late the day after its due date; one late fee per line once the
 *   grace days have passed, never past the contract's cap; a contract is defaulted after the settings' days late.
 * - **Payoff** (`payoffQuote`): what is unpaid plus the late fees, less the fee not yet earned when the plan refunds it (the
 *   unpaid fee of the lines not yet due; a fee paid with the down payment is earned at the contract).
 * - **Reschedule** (`planReschedule`): the unpaid principal and fee (and the late fees, unless waived) on new lines.
 * - **Reversal** (`reversalRefusal`, P3A, D-669): which recorded payment can be reversed now, and why not.
 *
 * Every amount is worked in the currency's minor units (integers) and handed back as a number of currency units.
 */

export const DAY_MS = 86_400_000;

/** Whole days from `from` to `to` (both "YYYY-MM-DD"); negative when `to` is earlier. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
}

function pad(value: number, width = 2): string {
  return String(value).padStart(width, "0");
}

function lastDayOfMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

/** `day` moved `count` periods on: days, weeks, or months (the same day of the month, clamped to the month's last day). */
export function addPeriods(day: string, frequency: InstallmentFrequency, count: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  if (frequency === "monthly") {
    const target = new Date(Date.UTC(y, m - 1 + count, 1));
    const year = target.getUTCFullYear();
    const month = target.getUTCMonth();
    return `${pad(year, 4)}-${pad(month + 1)}-${pad(Math.min(d, lastDayOfMonth(year, month)))}`;
  }
  const date = new Date(Date.UTC(y, m - 1, d + count * (frequency === "weekly" ? 7 : 1)));
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

/** The first payment's day when none is named: one period after `today`. */
export function defaultFirstDue(today: string, frequency: InstallmentFrequency): string {
  return addPeriods(today, frequency, 1);
}

export function isDay(value: unknown): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

// ── Money in minor units ─────────────────────────────────────────────────────────────────────────────────────────────

function scaleOf(currency: string): number {
  return 10 ** currencyMinorUnitExponent(currency);
}

function toMinor(value: number, currency: string): number {
  return Math.round(quantizeToCurrency(value, currency) * scaleOf(currency));
}

function fromMinor(value: number, currency: string): number {
  return quantizeToCurrency(value / scaleOf(currency), currency);
}

export function money(value: number, currency: string): number {
  return quantizeToCurrency(Number(value) || 0, currency);
}

/** Sum of amounts, worked in minor units. */
export function sumMoney(values: readonly number[], currency: string): number {
  return fromMinor(
    values.reduce((sum, value) => sum + toMinor(value, currency), 0),
    currency,
  );
}

/**
 * `total` split into `count` parts of `unit` minor units each (floored), the last taking the rest: 18,000 / 6 = 6 × 3,000;
 * 1,000 / 3 = 333, 333, 334.
 */
function splitEvenly(totalMinor: number, count: number, unitMinor: number): number[] {
  if (count <= 1) return [totalMinor];
  const regular = Math.floor(totalMinor / count / unitMinor) * unitMinor;
  const parts = Array.from({ length: count - 1 }, () => regular);
  parts.push(totalMinor - regular * (count - 1));
  return parts;
}

// ── Plans and fees ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The plan fields the arithmetic reads (a plan row and a contract's terms both have them). */
export type ScheduleTerms = Pick<
  InstallmentTermsJson,
  "paymentCount" | "frequency" | "lastPayment" | "balloonPercent" | "rounding" | "feeKind" | "feeAmount" | "feePercent" | "feeWhen"
>;

/** The fee a contract of this financed amount is charged (Q2 = A: fixed and disclosed; a percent is of the financed amount). */
export function feeFor(terms: Pick<ScheduleTerms, "feeKind" | "feeAmount" | "feePercent">, financed: number, currency: string): number {
  if (terms.feeKind === "fixed") return money(terms.feeAmount ?? 0, currency);
  if (terms.feeKind === "percent") return money((financed * Number(terms.feePercent ?? 0)) / 100, currency);
  return 0;
}

/** The least down payment the plan takes on these goods: its percent, at least its minimum, never the whole total. */
export function minimumDown(plan: { downPercent: number; downMinimum: number }, goodsTotal: number, currency: string): number {
  const byPercent = money((goodsTotal * Number(plan.downPercent || 0)) / 100, currency);
  return money(Math.min(Math.max(byPercent, Number(plan.downMinimum || 0)), goodsTotal), currency);
}

export interface PlannedLine {
  number: number;
  dueOn: string;
  principal: number;
  fee: number;
  /** A late fee carried onto the line by a reschedule. */
  lateFee: number;
}

export interface SchedulePlan {
  goodsTotal: number;
  downPayment: number;
  financed: number;
  feeTotal: number;
  /** The fee paid with the down payment (0 when spread, or at the till where it goes on the first line). */
  feeWithDown: number;
  lines: PlannedLine[];
  /** What the customer pays in all: the goods and the fee (Q2 = A: no interest). */
  totalToPay: number;
  /** The first payment (the usual one) and the last. */
  firstPayment: number;
  lastPayment: number;
}

export interface ScheduleInput {
  goodsTotal: number;
  downPayment: number;
  terms: ScheduleTerms;
  firstDueOn: string;
  currency: string;
  /**
   * At the till the sale's tenders pay the goods only: a fee "with the down payment" goes on the first line instead
   * (the preview shows it there, so it is still disclosed before signing).
   */
  feeOnFirstLine?: boolean;
}

export class ScheduleRuleError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
    this.name = "ScheduleRuleError";
  }
}

/** Principal parts for `financed` over the terms: equal (rounded, the last takes the rest) or with a larger last one. */
export function principalParts(financed: number, terms: Pick<ScheduleTerms, "paymentCount" | "lastPayment" | "balloonPercent" | "rounding">, currency: string): number[] {
  const count = terms.paymentCount;
  const totalMinor = toMinor(financed, currency);
  const unit = terms.rounding === "whole" ? scaleOf(currency) : 1;
  if (count <= 1) return [fromMinor(totalMinor, currency)];
  let parts: number[];
  if (terms.lastPayment === "balloon" && terms.balloonPercent) {
    const balloon = Math.round((totalMinor * Number(terms.balloonPercent)) / 100 / unit) * unit;
    const regular = splitEvenly(totalMinor - balloon, count - 1, unit);
    // The rest of the regular split (its last part's extra) joins the balloon: the last one takes the rest.
    const regularBase = regular[0]!;
    const extra = regular[regular.length - 1]! - regularBase;
    parts = [...Array.from({ length: count - 1 }, () => regularBase), balloon + extra];
  } else {
    parts = splitEvenly(totalMinor, count, unit);
  }
  if (parts.some((part) => part <= 0)) throw new ScheduleRuleError("paymentCount", "The amount is too small for this many payments");
  return parts.map((part) => fromMinor(part, currency));
}

/** The whole schedule of a new contract. */
export function planSchedule(input: ScheduleInput): SchedulePlan {
  const { currency, terms } = input;
  const goodsTotal = money(input.goodsTotal, currency);
  const downPayment = money(input.downPayment, currency);
  if (!(goodsTotal > 0)) throw new ScheduleRuleError("goodsTotal", "Add the goods first");
  if (downPayment < 0 || downPayment >= goodsTotal) throw new ScheduleRuleError("downPayment", "The down payment must be less than the goods total");
  if (!isDay(input.firstDueOn)) throw new ScheduleRuleError("firstDueOn", "Choose the first payment's date");
  const financed = money(goodsTotal - downPayment, currency);
  const feeTotal = feeFor(terms, financed, currency);
  const principal = principalParts(financed, terms, currency);
  const count = principal.length;
  let fees = Array.from({ length: count }, () => 0);
  let feeWithDown = 0;
  if (feeTotal > 0) {
    if (terms.feeWhen === "spread") fees = splitEvenly(toMinor(feeTotal, currency), count, 1).map((part) => fromMinor(part, currency));
    else if (input.feeOnFirstLine) fees[0] = feeTotal;
    else feeWithDown = feeTotal;
  }
  const lines = principal.map((amount, index) => ({
    number: index + 1,
    dueOn: addPeriods(input.firstDueOn, terms.frequency, index),
    principal: amount,
    fee: fees[index] ?? 0,
    lateFee: 0,
  }));
  const lineTotal = (line: PlannedLine) => sumMoney([line.principal, line.fee], currency);
  return {
    goodsTotal,
    downPayment,
    financed,
    feeTotal,
    feeWithDown,
    lines,
    totalToPay: sumMoney([goodsTotal, feeTotal], currency),
    firstPayment: lineTotal(lines[0]!),
    lastPayment: lineTotal(lines[lines.length - 1]!),
  };
}

// ── Fit: may this plan be used for these goods ──────────────────────────────────────────────────────────────────────

export type PlanFitReason = "archived" | "total_below" | "total_above" | "down_short" | "category" | "needs_documents" | "needs_guarantor";

export interface PlanFitFacts {
  goodsTotal: number;
  downPayment: number | null;
  /** The goods' categories (null for a product without one). */
  categoryIds: ReadonlyArray<string | null>;
  /** The till cannot take documents or a guarantor (IN16): those plans need an application. */
  channel: "backoffice" | "till";
}

export interface PlanFitPlan {
  status: string;
  minTotal: number | null;
  maxTotal: number | null;
  downPercent: number;
  downMinimum: number;
  productScope: string;
  categoryIds: readonly string[];
  documents: ReadonlyArray<{ required: boolean }>;
  guarantor: string;
}

export interface PlanFit {
  fits: boolean;
  reason: PlanFitReason | null;
  /** The figures of the reason ("For totals up to {max}", "Needs {down} down: take {more} more"). */
  values: Record<string, number>;
  minimumDown: number;
}

export function planFit(plan: PlanFitPlan, facts: PlanFitFacts, currency: string): PlanFit {
  const least = minimumDown(plan, facts.goodsTotal, currency);
  const refuse = (reason: PlanFitReason, values: Record<string, number> = {}): PlanFit => ({ fits: false, reason, values, minimumDown: least });
  if (plan.status !== "active") return refuse("archived");
  if (plan.minTotal !== null && facts.goodsTotal < plan.minTotal) return refuse("total_below", { min: plan.minTotal });
  if (plan.maxTotal !== null && facts.goodsTotal > plan.maxTotal) return refuse("total_above", { max: plan.maxTotal });
  if (plan.productScope === "categories") {
    const allowed = new Set(plan.categoryIds);
    if (facts.categoryIds.some((id) => !id || !allowed.has(id))) return refuse("category");
  }
  if (facts.channel === "till") {
    if (plan.documents.some((slot) => slot.required)) return refuse("needs_documents");
    if (plan.guarantor === "required") return refuse("needs_guarantor");
  }
  if (facts.downPayment !== null && money(facts.downPayment, currency) < least) {
    return refuse("down_short", { down: least, more: money(least - facts.downPayment, currency) });
  }
  return { fits: true, reason: null, values: {}, minimumDown: least };
}

// ── Checks (IN9 step 3) ─────────────────────────────────────────────────────────────────────────────────────────────

export interface CheckPlan {
  checkCreditLimit: boolean;
  maxOpenContracts: number | null;
  maxDaysLate: number | null;
}

export interface CheckFacts {
  creditLimit: number;
  /** What the customer owes on account now (credit sales). */
  owedOnAccount: number;
  /** What their other open installment contracts still owe. */
  openInstallmentBalance: number;
  financed: number;
  /** Their open contracts, this one apart. */
  openContracts: number;
  /** The most days any of their payments was late in the last 12 months. */
  worstDaysLate: number;
  hasIdNumber: boolean;
  hasAddress: boolean;
}

/** The checks a plan asks for, each passed or flagged (a flag is never a stop: an approver sees it). */
export function runChecks(plan: CheckPlan, facts: CheckFacts, currency: string): InstallmentCheckJson[] {
  const checks: InstallmentCheckJson[] = [];
  if (plan.checkCreditLimit) {
    const free = money(facts.creditLimit - facts.owedOnAccount - facts.openInstallmentBalance, currency);
    checks.push({ key: "credit_limit", passed: facts.creditLimit > 0 && facts.financed <= free, values: { free: Math.max(free, 0), limit: money(facts.creditLimit, currency), financed: money(facts.financed, currency) } });
  }
  if (plan.maxOpenContracts !== null) {
    const open = facts.openContracts + 1;
    checks.push({ key: "open_contracts", passed: open <= plan.maxOpenContracts, values: { open, max: plan.maxOpenContracts } });
  }
  if (plan.maxDaysLate !== null) {
    checks.push({ key: "late_history", passed: facts.worstDaysLate <= plan.maxDaysLate, values: { days: facts.worstDaysLate, max: plan.maxDaysLate } });
  }
  const missing = [...(facts.hasIdNumber ? [] : ["id_number"]), ...(facts.hasAddress ? [] : ["address"])];
  checks.push({ key: "details", passed: missing.length === 0, values: { missing } });
  return checks;
}

// ── Lines: what is owed, allocation, state ──────────────────────────────────────────────────────────────────────────

export interface LineMoney {
  id: string;
  number: number;
  dueOn: string;
  principal: number;
  fee: number;
  lateFee: number;
  paidPrincipal: number;
  paidFee: number;
  paidLateFee: number;
  waivedFee: number;
  waivedLateFee: number;
  status: InstallmentLineStatus;
  lateFeeChargedAt?: Date | null;
}

/** Lines that still count: not superseded, not written off. */
export function liveLines<T extends Pick<LineMoney, "status">>(lines: readonly T[]): T[] {
  return lines.filter((line) => line.status !== "superseded" && line.status !== "written_off");
}

export interface Owed {
  lateFee: number;
  fee: number;
  principal: number;
  total: number;
}

export function owedOn(line: LineMoney, currency: string): Owed {
  if (line.status === "superseded" || line.status === "written_off" || line.status === "waived") return { lateFee: 0, fee: 0, principal: 0, total: 0 };
  const lateFee = Math.max(0, money(line.lateFee - line.paidLateFee - line.waivedLateFee, currency));
  const fee = Math.max(0, money(line.fee - line.paidFee - line.waivedFee, currency));
  const principal = Math.max(0, money(line.principal - line.paidPrincipal, currency));
  return { lateFee, fee, principal, total: sumMoney([lateFee, fee, principal], currency) };
}

export function byDue<T extends Pick<LineMoney, "dueOn" | "number">>(lines: readonly T[]): T[] {
  return [...lines].sort((a, b) => (a.dueOn === b.dueOn ? a.number - b.number : a.dueOn < b.dueOn ? -1 : 1));
}

/** What the live lines still owe in all. */
export function balanceOf(lines: readonly LineMoney[], currency: string): number {
  return sumMoney(
    liveLines(lines).map((line) => owedOn(line, currency).total),
    currency,
  );
}

export interface AllocationResult {
  allocation: InstallmentAllocationJson[];
  lateFee: number;
  fee: number;
  principal: number;
  /** What no line took (a payment above the balance; refused by the services). */
  left: number;
}

/** A payment onto the lines: oldest first; on each, the late fee, then the fee, then the principal. */
export function allocatePayment(lines: readonly LineMoney[], amount: number, currency: string): AllocationResult {
  let left = toMinor(amount, currency);
  const allocation: InstallmentAllocationJson[] = [];
  let lateTotal = 0;
  let feeTotal = 0;
  let principalTotal = 0;
  for (const line of byDue(liveLines(lines))) {
    if (left <= 0) break;
    const owed = owedOn(line, currency);
    if (!(owed.total > 0)) continue;
    const take = (part: number) => {
      const minor = Math.min(left, toMinor(part, currency));
      left -= minor;
      return minor;
    };
    const lateFee = take(owed.lateFee);
    const fee = take(owed.fee);
    const principal = take(owed.principal);
    if (lateFee + fee + principal === 0) continue;
    lateTotal += lateFee;
    feeTotal += fee;
    principalTotal += principal;
    allocation.push({
      lineId: line.id,
      number: line.number,
      lateFee: fromMinor(lateFee, currency),
      fee: fromMinor(fee, currency),
      principal: fromMinor(principal, currency),
      closes: lateFee + fee + principal === toMinor(owed.total, currency),
    });
  }
  return { allocation, lateFee: fromMinor(lateTotal, currency), fee: fromMinor(feeTotal, currency), principal: fromMinor(principalTotal, currency), left: fromMinor(left, currency) };
}

/** A line's stored status once its money is as given. */
export function lineStatusAfter(line: LineMoney, currency: string): InstallmentLineStatus {
  if (line.status === "superseded" || line.status === "written_off") return line.status;
  const owed = owedOn({ ...line, status: "open" }, currency);
  const paid = sumMoney([line.paidPrincipal, line.paidFee, line.paidLateFee], currency);
  if (owed.total > 0) return paid > 0 ? "part_paid" : "open";
  return paid > 0 ? "paid" : "waived";
}

/** The seven K2 states (IN-DG Statuses), read from the stored status and the day. */
export type LineDisplayState = "upcoming" | "due" | "part_paid" | "paid" | "late" | "waived" | "written_off";

export function lineDisplayState(line: LineMoney, today: string, currency: string): LineDisplayState | "superseded" {
  if (line.status === "superseded") return "superseded";
  if (line.status === "paid" || line.status === "waived" || line.status === "written_off") return line.status;
  const owed = owedOn(line, currency);
  if (owed.total > 0 && line.dueOn < today) return "late";
  if (line.dueOn === today) return "due";
  if (line.status === "part_paid") return "part_paid";
  return "upcoming";
}

/** Days the oldest unpaid live line is late (0 when none is). */
export function daysLateOf(lines: readonly LineMoney[], today: string, currency: string): number {
  let worst = 0;
  for (const line of liveLines(lines)) {
    if (line.dueOn >= today) continue;
    if (!(owedOn(line, currency).total > 0)) continue;
    worst = Math.max(worst, daysBetween(line.dueOn, today));
  }
  return worst;
}

/** The next unpaid live line's day (the oldest owed one, late or not). */
export function nextDueOf(lines: readonly LineMoney[], currency: string): string | null {
  for (const line of byDue(liveLines(lines))) if (owedOn(line, currency).total > 0) return line.dueOn;
  return null;
}

/**
 * The late fee a line is charged today: none before the grace days have passed, none twice, none past the contract's cap.
 */
export function lateFeeFor(
  line: LineMoney,
  facts: { today: string; graceDays: number; lateFeeAmount: number; lateFeeCap: number | null; chargedSoFar: number },
  currency: string,
): number {
  if (line.lateFeeChargedAt) return 0;
  if (line.status !== "open" && line.status !== "part_paid") return 0;
  const owed = owedOn(line, currency);
  if (!(owed.principal + owed.fee > 0)) return 0;
  if (daysBetween(line.dueOn, facts.today) <= facts.graceDays) return 0;
  const amount = money(facts.lateFeeAmount, currency);
  if (!(amount > 0)) return 0;
  const room = facts.lateFeeCap === null ? amount : money(facts.lateFeeCap - facts.chargedSoFar, currency);
  return Math.max(0, Math.min(amount, room));
}

/** A contract's status from its lines (an open one moves between current, late and defaulted; a closed one stays). */
export function contractStatusFrom(
  current: InstallmentContractStatus,
  lines: readonly LineMoney[],
  facts: { today: string; defaultAfterDays: number },
  currency: string,
): InstallmentContractStatus {
  if (current === "awaiting_deposit" || current === "paid" || current === "written_off" || current === "cancelled") return current;
  if (!(balanceOf(lines, currency) > 0)) return "paid";
  const late = daysLateOf(lines, facts.today, currency);
  if (late === 0) return "current";
  if (current === "defaulted" || late >= facts.defaultAfterDays) return "defaulted";
  return "late";
}

// ── Payoff (F6) ─────────────────────────────────────────────────────────────────────────────────────────────────────

export interface PayoffQuote {
  unpaid: number;
  lateFees: number;
  /** The unpaid fee of the lines not yet due, refunded when the plan says so. */
  unearnedFee: number;
  total: number;
  /** Per line: the fee it gives up (the rebate). */
  rebates: Array<{ lineId: string; amount: number }>;
}

export function payoffQuote(lines: readonly LineMoney[], facts: { today: string; refundUnearnedFee: boolean }, currency: string): PayoffQuote {
  let unpaid = 0;
  let lateFees = 0;
  let unearned = 0;
  const rebates: PayoffQuote["rebates"] = [];
  for (const line of liveLines(lines)) {
    const owed = owedOn(line, currency);
    unpaid += toMinor(owed.principal + owed.fee, currency);
    lateFees += toMinor(owed.lateFee, currency);
    if (facts.refundUnearnedFee && line.dueOn > facts.today && owed.fee > 0) {
      unearned += toMinor(owed.fee, currency);
      rebates.push({ lineId: line.id, amount: owed.fee });
    }
  }
  return {
    unpaid: fromMinor(unpaid, currency),
    lateFees: fromMinor(lateFees, currency),
    unearnedFee: fromMinor(unearned, currency),
    total: fromMinor(unpaid + lateFees - unearned, currency),
    rebates,
  };
}

// ── Reschedule (F5) ─────────────────────────────────────────────────────────────────────────────────────────────────

export interface RescheduleInput {
  terms: Pick<ScheduleTerms, "paymentCount" | "frequency" | "lastPayment" | "balloonPercent" | "rounding">;
  firstDueOn: string;
  waiveLateFees: boolean;
  /** A refinance's own fee, disclosed, on the first new line. */
  refinanceFee: number;
}

export interface ReschedulePlan {
  unpaidPrincipal: number;
  unpaidFee: number;
  lateFees: number;
  waived: number;
  refinanceFee: number;
  lines: PlannedLine[];
  /** The live lines the new ones replace. */
  supersedes: string[];
  newBalance: number;
}

export function planReschedule(lines: readonly LineMoney[], input: RescheduleInput, currency: string): ReschedulePlan {
  if (!isDay(input.firstDueOn)) throw new ScheduleRuleError("firstDueOn", "Choose the first payment's date");
  let principal = 0;
  let fee = 0;
  let late = 0;
  const supersedes: string[] = [];
  for (const line of liveLines(lines)) {
    const owed = owedOn(line, currency);
    if (!(owed.total > 0)) continue;
    principal += toMinor(owed.principal, currency);
    fee += toMinor(owed.fee, currency);
    late += toMinor(owed.lateFee, currency);
    supersedes.push(line.id);
  }
  if (principal + fee + late === 0) throw new ScheduleRuleError("contract", "Nothing is left to reschedule");
  const refinanceFee = money(input.refinanceFee, currency);
  const carriedLate = input.waiveLateFees ? 0 : late;
  // A balance of fees only (every payment made, a late fee left) still makes one line.
  const principalPlan = principal > 0 ? principalParts(fromMinor(principal, currency), input.terms, currency) : [0];
  const count = principalPlan.length;
  const fees = fee > 0 ? splitEvenly(fee, count, 1).map((part) => fromMinor(part, currency)) : Array.from({ length: count }, () => 0);
  const planned = principalPlan.map((amount, index) => ({
    number: index + 1,
    dueOn: addPeriods(input.firstDueOn, input.terms.frequency, index),
    principal: amount,
    fee: index === 0 ? sumMoney([fees[0] ?? 0, refinanceFee], currency) : (fees[index] ?? 0),
    lateFee: index === 0 ? fromMinor(carriedLate, currency) : 0,
  }));
  return {
    unpaidPrincipal: fromMinor(principal, currency),
    unpaidFee: fromMinor(fee, currency),
    lateFees: fromMinor(late, currency),
    waived: input.waiveLateFees ? fromMinor(late, currency) : 0,
    refinanceFee,
    lines: planned,
    supersedes,
    newBalance: fromMinor(principal + fee + carriedLate + toMinor(refinanceFee, currency), currency),
  };
}

// ── Countries (Q2 = A) ──────────────────────────────────────────────────────────────────────────────────────────────

/**
 * What a country forbids on installment sales, as the plan editor shows it (IN13 step 3: "Not allowed in Ethiopia:
 * interest, compounding fees"). Interest and compounding are never built (Q2 = A); `maxFeePercent` caps a fee against the
 * financed amount where the law names one (null: no cap known; the shop's licence conditions decide).
 */
export const COUNTRY_CHARGE_RULES: Readonly<Record<string, { prohibited: readonly string[]; maxFeePercent: number | null }>> = {
  ET: { prohibited: ["interest", "compounding_fees"], maxFeePercent: null },
};

export function chargeRulesOf(country: string | null): { country: string | null; prohibited: readonly string[]; maxFeePercent: number | null } {
  const rules = country ? COUNTRY_CHARGE_RULES[country.toUpperCase()] : undefined;
  return { country, prohibited: rules?.prohibited ?? ["interest"], maxFeePercent: rules?.maxFeePercent ?? null };
}

// ── Reversal (P3A, D-669) ─────────────────────────────────────────────────────────────────────────────────────────────

/** The payments a reversal can undo: the down payment made the contract's sale, a deposit's movements are not payments. */
export const REVERSIBLE_PAYMENT_KINDS = ["payment", "payoff", "recovery"] as const satisfies readonly InstallmentPaymentKind[];

const reversibleKind = (kind: string): boolean => (REVERSIBLE_PAYMENT_KINDS as readonly string[]).includes(kind);

/** A payment as the reversal rule reads it. */
export interface ReversiblePaymentFacts {
  _id: string;
  kind: InstallmentPaymentKind;
  number: string;
  reversedAt?: Date | null;
  createdAt: Date;
}

/**
 * Why a payment cannot be reversed now, or null when it can. Read by the reversal (inside its lock) and by the contract's view
 * (each payment's `reversible`), so the button and the service agree.
 *
 * - Only a payment, a payoff or a recovery; never twice.
 * - Only the latest one still standing: each payment's allocation was worked out on the lines as the ones before it left them,
 *   so undoing an earlier one first would put money back on lines a later payment already paid. Reverse the later ones first.
 * - Not once the lines it paid were replaced by a reschedule (the unpaid rest moved to new lines), nor once the contract was
 *   written off (a recovery after the write-off is reversed on its own).
 */
export function reversalRefusal(
  payment: ReversiblePaymentFacts & { allocation: ReadonlyArray<Pick<InstallmentAllocationJson, "lineId">> },
  contract: { number: string; status: InstallmentContractStatus; scheduleVersion: number },
  others: readonly ReversiblePaymentFacts[],
  lineVersions: ReadonlyMap<string, { scheduleVersion: number; status: string }>,
): string | null {
  if (payment.reversedAt) return `${payment.number} was reversed already`;
  if (payment.kind === "down_payment") return `${payment.number} is the down payment: it made the contract's sale, so it is not reversed on its own`;
  if (!reversibleKind(payment.kind)) return `${payment.number} moved the security deposit: only a payment, a payoff or a recovery is reversed`;
  const later = others.find(
    (other) => other._id !== payment._id && !other.reversedAt && reversibleKind(other.kind) && (other.createdAt.getTime() > payment.createdAt.getTime() || (other.createdAt.getTime() === payment.createdAt.getTime() && other._id > payment._id)),
  );
  if (later) return `${later.number} was recorded after ${payment.number}: reverse it first (each payment was applied to what the ones before it left)`;
  if (payment.kind === "recovery") return null;
  if (contract.status === "written_off") return `${contract.number} was written off after ${payment.number}: its payments before the write-off stay`;
  for (const part of payment.allocation) {
    const line = lineVersions.get(part.lineId);
    if (!line || line.scheduleVersion !== contract.scheduleVersion || line.status === "superseded") return `${contract.number} was rescheduled after ${payment.number}: the payments it paid were replaced`;
  }
  return null;
}
