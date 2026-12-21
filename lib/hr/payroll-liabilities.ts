import "server-only";

import { and, desc, eq, inArray, isNull, or, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { dayBetween } from "@/lib/accounting/books-db";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { systemAccount } from "@/lib/accounting/accounts";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { cashBranchOf, moneyAccountOptions, requireMoneyAccount, type MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { accountLabels, documentInstant, isDuplicateKey, labelOf, type AccountLabel } from "@/lib/accounting/money-docs";
import { postPayrollLiabilityPaymentSafely } from "@/lib/accounting/post-events";
import { accountBalance, ALL_BRANCHES } from "@/lib/accounting/trial-balance";
import { businessDay } from "@/lib/dates/business-time";
import { getClosedThrough } from "@/lib/accounting/journal";
import { payAccountOptions, requirePayLineAccount, type PayAccountOption } from "@/lib/hr/pay-accounts";
import { actorColumns, assertCanRunPayroll, assertCanViewPay, assertOpenPayDay, canReversePayroll, canRunPayroll, reasonOf } from "@/lib/hr/pay-runs";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { payrollLiabilityPayments } from "@/lib/pg/schema";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";

/**
 * Paying out what payroll kept back (docs/HRM_PLAN.md §4.7): the tax, the
 * pension or the insurance a pay run credited to Payroll deductions payable
 * (or to a deduction line's own liability), paid to whoever it is owed.
 *
 *   Dr Payroll deductions payable (or the line's liability) / Cr cash or bank
 *
 * Numbered PLP-, journal key `payroll_liability_payment:<id>`, never edited:
 * reversed with a reason (`accounting.reverse` too). Someone bound to some
 * branches sees the payments made from their branches' cash, and those from
 * no branch's account (a bank).
 */

const LIST_LIMIT = 200;

export interface LiabilityPaymentView {
  id: string;
  number: string;
  day: string;
  amount: number;
  account: AccountLabel;
  liability: AccountLabel;
  reference: string | null;
  note: string | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  by: string | null;
  can: { reverse: boolean };
}

export interface LiabilityPaymentList {
  items: LiabilityPaymentView[];
  /** What Payroll deductions payable holds now (the whole business's; null for someone bound to some branches). */
  owed: number | null;
  currency: string;
  canCreate: boolean;
  truncated: boolean;
}

export interface LiabilityFormOptions {
  moneyAccounts: MoneyAccountOption[];
  liabilities: PayAccountOption[];
  defaultLiabilityAccountId: string;
  today: string;
  closedThrough: string | null;
  currency: string;
  canOverdraw: boolean;
}

type Row = typeof payrollLiabilityPayments.$inferSelect;

function inScope(viewer: Pick<AccountingViewer, "scope">): SQL | undefined {
  if (viewer.scope.locationIds === null) return undefined;
  const ids = viewer.scope.locationIds.filter(isValidId);
  return or(isNull(payrollLiabilityPayments.accountLocationId), ids.length ? inArray(payrollLiabilityPayments.accountLocationId, ids) : undefined);
}

async function views(rows: Row[], viewer: Pick<AccountingViewer, "permissions">): Promise<LiabilityPaymentView[]> {
  const fallback = await systemAccount("payroll_liabilities");
  const labels = await accountLabels(rows.flatMap((row) => [row.accountId, row.liabilityAccountId ?? fallback.id]));
  const reversible = canReversePayroll(viewer);
  return rows.map((row) => ({
    id: row._id,
    number: row.number,
    day: row.day,
    amount: row.amount,
    account: labelOf(labels, row.accountId),
    liability: labelOf(labels, row.liabilityAccountId ?? fallback.id),
    reference: row.reference ?? null,
    note: row.note ?? null,
    status: row.status,
    reversedAt: row.reversedAt ? row.reversedAt.toISOString() : null,
    reversedBy: row.reversedByName ?? null,
    reversalReason: row.reversalReason ?? null,
    by: row.byName ?? null,
    can: { reverse: row.status === "posted" && reversible },
  }));
}

export async function listLiabilityPayments(query: { from?: string; to?: string }, viewer: AccountingViewer): Promise<LiabilityPaymentList> {
  assertCanViewPay(viewer);
  const { currency } = await accountingContext();
  const rows = await getDb()
    .select()
    .from(payrollLiabilityPayments)
    .where(and(inScope(viewer), dayBetween(payrollLiabilityPayments.day, query.from, query.to)))
    .orderBy(desc(payrollLiabilityPayments.day), desc(payrollLiabilityPayments.createdAt), desc(payrollLiabilityPayments._id))
    .limit(LIST_LIMIT + 1);
  const owed = viewer.scope.locationIds === null ? quantizeToCurrency(await accountBalance(ALL_BRANCHES, { systemKey: "payroll_liabilities" }), currency) : null;
  return { items: await views(rows.slice(0, LIST_LIMIT), viewer), owed, currency, canCreate: canRunPayroll(viewer), truncated: rows.length > LIST_LIMIT };
}

export async function liabilityFormOptions(viewer: AccountingViewer, now = new Date()): Promise<LiabilityFormOptions> {
  assertCanViewPay(viewer);
  const { currency, timezone } = await accountingContext();
  const [moneyAccounts, pay, closedThrough] = await Promise.all([moneyAccountOptions({ scope: viewer.scope }), payAccountOptions(), getClosedThrough()]);
  return {
    moneyAccounts,
    liabilities: pay.liability,
    defaultLiabilityAccountId: pay.defaultLiabilityAccountId,
    today: businessDay(now, timezone),
    closedThrough: closedThrough ? businessDay(closedThrough, timezone) : null,
    currency,
    canOverdraw: viewer.permissions.includes("accounting.journal"),
  };
}

export interface LiabilityPaymentInput {
  amount: number;
  day?: string | null;
  accountId: string;
  /** The liability it lowers; none is Payroll deductions payable. */
  liabilityAccountId?: string | null;
  reference?: string | null;
  note?: string | null;
  allowOverdraw?: boolean;
  requestKey?: string;
}

async function byKey(requestKey: string, viewer: Pick<AccountingViewer, "permissions">): Promise<LiabilityPaymentView | null> {
  const [row] = await getDb().select().from(payrollLiabilityPayments).where(eq(payrollLiabilityPayments.requestKey, requestKey)).limit(1);
  return row ? (await views([row], viewer))[0]! : null;
}

export async function createLiabilityPayment(input: LiabilityPaymentInput, actor: AccountingActor, now = new Date()): Promise<LiabilityPaymentView> {
  assertCanRunPayroll(actor);
  const { currency, timezone } = await accountingContext();
  if (input.requestKey) {
    const existing = await byKey(input.requestKey, actor);
    if (existing) return existing;
  }
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter the amount paid"] });
  const { day } = documentInstant(input.day, timezone, now);
  await assertOpenPayDay(day, "day", timezone);
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
  const liabilityAccountId = await requirePayLineAccount("deduction", input.liabilityAccountId, "liabilityAccountId");
  const accountLocationId = await cashBranchOf(account);
  const cash = await checkCashCovers(account, amount, { permissions: actor.permissions, currency, allowOverdraw: input.allowOverdraw });
  const number = await nextDocumentNumberFor("payrollLiabilityPayment", { seedFrom: { column: payrollLiabilityPayments.number } });
  let row: Row;
  try {
    [row] = (await getDb()
      .insert(payrollLiabilityPayments)
      .values({
        number,
        day,
        amount,
        accountId: account._id,
        accountLocationId,
        liabilityAccountId,
        reference: input.reference?.trim().slice(0, 120) || null,
        note: input.note?.trim().slice(0, 1000) || null,
        ...actorColumns("by", actor),
        requestKey: input.requestKey ?? null,
      })
      .returning()) as [Row];
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await byKey(input.requestKey, actor);
      if (winner) return winner;
    }
    throw error;
  }
  // accounting: payroll_liability_payment (Dr the liability / Cr the money account)
  await postPayrollLiabilityPaymentSafely(row._id);
  const [view] = await views([row], actor);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "payrollLiabilityPayment",
    resourceId: row._id,
    resourceName: row.number,
    changes: {
      summary: `Paid out payroll deductions held in ${view!.liability.code} ${view!.liability.name} from ${account.code} ${account.name} (${row.number})${cash ? "; paid anyway, the cash below zero" : ""}`,
      after: { day, account: account.code, liability: view!.liability.code },
    },
  });
  return view!;
}

export async function reverseLiabilityPayment(id: string, input: { reason: string }, actor: AccountingActor, now = new Date()): Promise<LiabilityPaymentView> {
  if (!canReversePayroll(actor)) throw new AuthorizationError("You cannot reverse payments of payroll deductions");
  const reason = reasonOf(input);
  const [row] = isValidId(id) ? await getDb().select().from(payrollLiabilityPayments).where(and(eq(payrollLiabilityPayments._id, id), inScope(actor))).limit(1) : [];
  if (!row) throw new NotFoundError("Payment");
  if (row.status === "reversed") return (await views([row], actor))[0]!;
  const [updated] = await getDb()
    .update(payrollLiabilityPayments)
    .set({ status: "reversed", reversedAt: now, ...actorColumns("reversedBy", actor), reversalReason: reason })
    .where(and(eq(payrollLiabilityPayments._id, row._id), eq(payrollLiabilityPayments.status, "posted")))
    .returning();
  if (!updated) throw new ConflictError("This payment was reversed meanwhile");
  // accounting: payroll_liability_payment (its mirror, dated now)
  await postPayrollLiabilityPaymentSafely(row._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payrollLiabilityPayment",
    resourceId: row._id,
    resourceName: row.number,
    changes: { before: { status: "posted" }, after: { status: "reversed" }, summary: `Reversed ${row.number}: ${reason}` },
  });
  return (await views([updated], actor))[0]!;
}
