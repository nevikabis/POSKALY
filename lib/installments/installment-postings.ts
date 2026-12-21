import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { installmentContracts, installmentEvents, installmentPayments } from "@/lib/pg/schema";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { JournalSourceKind } from "@/lib/accounting/journal-sources";
import { journalKey, type AccountRef, type JournalLineInput } from "@/lib/accounting/journal-lines";
import type { EventPlan } from "@/lib/accounting/post-events";
import type { JournalDraft, PostingContext } from "@/lib/accounting/postings";
import { quantizeToCurrency } from "@/lib/intl/money";
import { isValidId } from "@/lib/ids";
import { INSTALLMENT_CHARGE_EVENT, INSTALLMENT_PAYMENT_EVENT } from "./installment-support";

/**
 * CG3 W3-T1 (G7.7; Q2 = A; D-523): what installments post, registered as two accounting events by
 * `core/accounting/post-events.ts` (W3-J wiring: `registerAccountingEvent("installment_payment", installmentPaymentPlan)`
 * and `registerAccountingEvent("installment_charge", installmentChargePlan)`), and found again by the reconcile through the
 * same planners. Every journal's key comes from its document, so a replay posts nothing twice.
 *
 * The contract's sale posts the goods (tender `installment` → the installment receivable; postings.ts wiring line):
 *   Dr installment receivable (customer) / Cr sales revenue, Cr output tax payable; Dr cost of goods / Cr inventory.
 *
 *   installment_payment:<id>   a payment row, dated its day, at the contract's branch:
 *     payment, payoff        Dr the account it went into           / Cr installment receivable (customer)
 *     down_payment           Dr the account                         / Cr installment receivable (down + fee with it),
 *                                                                      Cr installment deposits (the security deposit)
 *     deposit                Dr the account                         / Cr installment deposits
 *     deposit_refund         Dr installment deposits                / Cr the account it came out of
 *     recovery               Dr the account                         / Cr bad debts (a written-off contract paid after all)
 *     (a down payment taken as the till sale's own tenders is the sale's journal: none here)
 *     a payment, payoff or recovery reversed (P3A, D-669): its journal mirrored, dated `reversed_at`
 *                            (`reversal:installment_payment:<id>`: Dr installment receivable or bad debts / Cr the account)
 *   installment_charge:<event id>   a charge on the contract:
 *     fee_charged, late_fee  Dr installment receivable (customer)   / Cr installment fee income (Q2 = A: a disclosed fee,
 *                                                                      income when charged; no interest, no financing part)
 *     fee_waived, fee_refunded  Dr installment fee income           / Cr installment receivable
 *     written_off            Dr bad debts                           / Cr installment receivable
 *
 * New system accounts (W3-J vocab lines): `installment_receivable` (asset, receivable), `installment_fee_income`
 * (income), `installment_deposits` (liability, customer balance). New journal sources: `installment_payment`,
 * `installment_charge`.
 */

const sys = (key: string): AccountRef => ({ systemKey: key as SystemAccountKey });
const RECEIVABLE = sys("installment_receivable");
const FEE_INCOME = sys("installment_fee_income");
const DEPOSITS = sys("installment_deposits");
const BAD_DEBTS = sys("bad_debts");

export const installmentPaymentKey = (id: string) => journalKey(INSTALLMENT_PAYMENT_EVENT, id);
export const installmentChargeKey = (id: string) => journalKey(INSTALLMENT_CHARGE_EVENT, id);

function line(account: AccountRef, side: "debit" | "credit", amount: number, extra: Omit<JournalLineInput, "account" | "debit" | "credit"> = {}): JournalLineInput {
  return { account, [side]: amount, ...extra };
}

function nonZero(lines: JournalLineInput[]): JournalLineInput[] {
  return lines.filter((entry) => Number(entry.debit ?? 0) !== 0 || Number(entry.credit ?? 0) !== 0);
}

export async function installmentPaymentPlan(id: string, ctx: PostingContext): Promise<EventPlan> {
  const [row] = isValidId(id) ? await getDb().select().from(installmentPayments).where(eq(installmentPayments._id, id)).limit(1) : [];
  if (!row || row.postedBySale || !row.accountId) return { journals: [] };
  const [contract] = await getDb().select({ number: installmentContracts.number, customerId: installmentContracts.customerId }).from(installmentContracts).where(eq(installmentContracts._id, row.contractId)).limit(1);
  if (!contract) return { journals: [] };
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const amount = q(row.amount);
  const locationId = row.locationId;
  const party = { partyType: "customer" as const, partyId: contract.customerId };
  const money: AccountRef = { accountId: row.accountId };
  let lines: JournalLineInput[];
  switch (row.kind) {
    case "down_payment": {
      const toReceivable = q(row.principalPart + row.feePart + row.lateFeePart);
      lines = [line(money, "debit", amount, { locationId }), line(RECEIVABLE, "credit", toReceivable, { locationId, memo: "down payment", ...party }), line(DEPOSITS, "credit", q(amount - toReceivable), { locationId, memo: "security deposit", ...party })];
      break;
    }
    case "deposit":
      lines = [line(money, "debit", amount, { locationId }), line(DEPOSITS, "credit", amount, { locationId, memo: "security deposit", ...party })];
      break;
    case "deposit_refund":
      lines = [line(DEPOSITS, "debit", amount, { locationId, memo: "security deposit returned", ...party }), line(money, "credit", amount, { locationId })];
      break;
    case "recovery":
      lines = [line(money, "debit", amount, { locationId }), line(BAD_DEBTS, "credit", amount, { locationId, memo: `recovered on ${contract.number}` })];
      break;
    default:
      lines = [line(money, "debit", amount, { locationId }), line(RECEIVABLE, "credit", amount, { locationId, memo: row.kind === "payoff" ? "payoff" : "installment", ...party })];
  }
  const key = installmentPaymentKey(row._id);
  return {
    journals: [
      {
        key,
        date: row.paidAt,
        source: { kind: INSTALLMENT_PAYMENT_EVENT as JournalSourceKind, id: row._id, ref: row.number },
        memo: `${contract.number}: ${row.kind.replace("_", " ")} ${row.number}`,
        locationId,
        lines: nonZero(lines),
      },
    ],
    // P3A (D-669): a reversed payment keeps its journal and gets its mirror, dated when it was reversed.
    reversals: row.reversedAt ? [{ ofKey: key, date: row.reversedAt, memo: `Reversal of ${row.number} on ${contract.number}${row.reversalReason ? `: ${row.reversalReason}` : ""}` }] : [],
  };
}

export async function installmentChargePlan(id: string, ctx: PostingContext): Promise<{ journals: Array<JournalDraft | null> }> {
  const [event] = isValidId(id) ? await getDb().select().from(installmentEvents).where(eq(installmentEvents._id, id)).limit(1) : [];
  if (!event?.contractId || event.amount === null || event.amount === undefined) return { journals: [] };
  const [contract] = await getDb().select({ number: installmentContracts.number, customerId: installmentContracts.customerId, locationId: installmentContracts.locationId }).from(installmentContracts).where(eq(installmentContracts._id, event.contractId)).limit(1);
  if (!contract) return { journals: [] };
  const amount = quantizeToCurrency(event.amount, ctx.currency);
  const locationId = contract.locationId;
  const party = { partyType: "customer" as const, partyId: contract.customerId };
  let lines: JournalLineInput[];
  switch (event.kind) {
    case "fee_charged":
    case "late_fee":
      lines = [line(RECEIVABLE, "debit", amount, { locationId, memo: event.kind === "late_fee" ? "late fee" : "fee", ...party }), line(FEE_INCOME, "credit", amount, { locationId })];
      break;
    case "fee_waived":
    case "fee_refunded":
      lines = [line(FEE_INCOME, "debit", amount, { locationId }), line(RECEIVABLE, "credit", amount, { locationId, memo: event.kind === "fee_waived" ? "late fee waived" : "fee refunded", ...party })];
      break;
    case "written_off":
      lines = [line(BAD_DEBTS, "debit", amount, { locationId, memo: `written off ${contract.number}` }), line(RECEIVABLE, "credit", amount, { locationId, memo: "written off", ...party })];
      break;
    default:
      return { journals: [] };
  }
  return {
    journals: [
      {
        key: installmentChargeKey(event._id),
        date: event.at,
        source: { kind: INSTALLMENT_CHARGE_EVENT as JournalSourceKind, id: event._id, ref: contract.number },
        memo: `${contract.number}: ${event.kind.replace("_", " ")}`,
        locationId,
        lines: nonZero(lines),
      },
    ],
  };
}
