import "server-only";

import { and, asc, eq, sql } from "drizzle-orm";
import { audit, createSystemAuditContext } from "@/lib/audit";
import { businessDay } from "@/lib/dates/business-time";
import { getDb } from "@/lib/pg/client";
import { expenses, ledgerAccounts } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { expenseRecordOf, recurringColumns, settlementColumns, type ExpenseRecord } from "@/lib/accounting/books-records";
import { CashShortError, checkCashCovers } from "@/lib/accounting/cash-guard";
import { postExpenseSafely } from "@/lib/accounting/post-events";
import { cashBranchOf } from "@/lib/accounting/money-accounts";
import { dayStartOf, isDuplicateKey } from "@/lib/accounting/money-docs";
import { anchorDayOf, dueDayFor, nextOccurrenceDay, type RecurringInterval } from "@/lib/expenses/recurring-schedule";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";

/**
 * Recurring expenses: the copies a template owes (main-app's job, on
 * business days).
 *
 * Rent, salaries and hosting arrive on a schedule, and re-typing them every
 * month is how a shop's costs quietly stop being recorded. A template is an
 * expense with `recurring.enabled`; this creates the next copy when it falls
 * due and moves the template's clock forward.
 *
 * **Catches up rather than skipping.** A shop whose cron was down for two
 * months gets both months, each dated when it was actually due. Whether a
 * template dated in the past owes its past is decided when it is switched on
 * (`nextDueDay`), not here. One copy per template per day: the check skips
 * the work on a re-run, the unique index holds when two runs overlap.
 *
 * **A copy is a bill owed** (Money review gap 2, the owner): the schedule
 * records that the cost fell due, not that the money left — nobody saw the
 * drawer. Settling it later dates the payment the day it happened; the
 * template's paid-from account is offered first (`suggestedAccountId`).
 * A template with `autoPay` marks each copy paid from its paid-from account
 * instead (never a later payment's), through the cash guard (G2) like any
 * payment: when the books say the cash cannot cover it, or the account is
 * gone, the copy is still made, unpaid, and the run's notification says so.
 * A branch's cash it is paid from sits at that cash's branch as Settings →
 * Accounting says when the copy is made (G1).
 *
 * Every copy takes its number in its own transaction (gap 4: a failed save
 * does not burn one) and writes an audit row by the system: the template,
 * the copy, paid or not, and why.
 */
export async function runRecurringExpenses(
  now = new Date(),
  { limit = 100, maxPerTemplate = 12 }: { limit?: number; maxPerTemplate?: number } = {},
): Promise<{ templates: number; created: number; copies: RecurringCopy[] }> {
  const db = getDb();
  const { timezone } = await accountingContext();
  const today = businessDay(now, timezone);
  const templates = (
    await db
      .select()
      .from(expenses)
      .where(and(eq(expenses.recurringEnabled, true), eq(expenses.status, "active")))
      // Most overdue first: `limit` is a per-run ceiling, and without an order the
      // same hundred would come back every run while the rest never caught up.
      // (A template without a next day first, as MongoDB sorted a missing one.)
      .orderBy(sql`${expenses.recurringNextDueDay} asc nulls first`, asc(expenses._id))
      .limit(limit)
  ).map(expenseRecordOf);

  let created = 0;
  const copies: RecurringCopy[] = [];
  const auditContext = createSystemAuditContext();
  for (const template of templates) {
    const interval = (template.recurring?.interval ?? "monthly") as RecurringInterval;
    // The day the business set up, carried through every step: taking it from the
    // previous copy would let one February pull a rent on the 31st down to the 28th for good.
    const anchorDay = anchorDayOf(template.day);
    const endsDay = template.recurring?.endsDay ?? null;
    let due = dueDayFor(template);
    let made = 0;
    // Read once per template, and only when a copy is owed and paid automatically.
    let paidAccount: PayingAccount | null | undefined;
    const payingAccount = async () => {
      if (paidAccount === undefined) {
        const [row] = template.paidAccountId
          ? await db
              .select({
                _id: ledgerAccounts._id,
                code: ledgerAccounts.code,
                name: ledgerAccounts.name,
                subtype: ledgerAccounts.subtype,
                systemKey: ledgerAccounts.systemKey,
                isActive: ledgerAccounts.isActive,
              })
              .from(ledgerAccounts)
              .where(eq(ledgerAccounts._id, template.paidAccountId))
              .limit(1)
          : [];
        paidAccount = row ?? null;
      }
      return paidAccount;
    };
    // A branch's cash sits at its own branch on the journal (G1), read once per template.
    let paidLocationId: string | null | undefined;
    const paidLocation = async (account: PayingAccount) => {
      if (paidLocationId === undefined) paidLocationId = await cashBranchOf(account);
      return paidLocationId;
    };
    // Gap 2: the account a copy left unpaid offers first when it is marked paid.
    const suggestedAccountId = template.paidAccountId ?? template.settlement?.accountId ?? null;

    while (due <= today && (!endsDay || due <= endsDay) && made < maxPerTemplate) {
      const [exists] = await db
        .select({ id: expenses._id })
        .from(expenses)
        .where(and(eq(expenses.recurringTemplateId, template._id), eq(expenses.day, due)))
        .limit(1);
      if (!exists) {
        try {
          const { account: payFrom, unpaidReason } = await howCopyIsPaid(template, payingAccount);
          const cashBranch = payFrom ? await paidLocation(payFrom) : null;
          const day = due;
          const copy = await withTransaction("expense.recurring_copy", async (tx) => {
            // Gap 4: the number inside the copy's own save.
            const number = await nextDocumentNumberFor("expense", {
              seedFrom: { column: expenses.number },
              locationId: template.locationId,
              tx,
            });
            const [row] = await tx
              .insert(expenses)
              .values({
                number,
                day,
                date: dayStartOf(day, timezone, today),
                locationId: template.locationId,
                categoryAccountId: template.categoryAccountId,
                amount: template.amount,
                // G13: the template's input tax, copy for copy.
                taxAmount: template.taxAmount ?? 0,
                tax: template.tax ?? null,
                currency: template.currency,
                description: template.description,
                payee: template.payee ?? null,
                paidAccountId: payFrom?._id ?? null,
                paidLocationId: cashBranch ?? null,
                reference: null,
                receipt: null,
                ...settlementColumns(null),
                settlementSequence: 0,
                // The copy is not itself a template, or every month would start its own series.
                ...recurringColumns({
                  enabled: false,
                  interval,
                  nextDueDay: null,
                  endsDay: null,
                  templateId: template._id,
                  suggestedAccountId: !payFrom && suggestedAccountId ? suggestedAccountId : null,
                }),
                note: template.note ?? null,
                revision: 0,
                version: 0,
                status: "active",
                createdByUserId: template.createdBy.userId ?? null,
                createdByName: template.createdBy.name ?? null,
              })
              .returning();
            return expenseRecordOf(row!);
          });
          // accounting: expense (a copy posts as any expense: paid from its account, or accounts payable)
          await postExpenseSafely(copy._id);
          created += 1;
          await audit(auditContext, {
            action: "CREATE",
            resource: "expense",
            resourceId: copy._id,
            resourceName: copy.number,
            changes: {
              summary: payFrom
                ? `Repeating expense ${template.number} recorded ${copy.number} for ${due}: ${copy.amount} ${copy.currency}, paid from ${payFrom.code} ${payFrom.name}`
                : `Repeating expense ${template.number} recorded ${copy.number} for ${due}: ${copy.amount} ${copy.currency}, not paid yet (${unpaidReason})`,
              after: { amount: copy.amount, day: due, paid: Boolean(payFrom) },
            },
            metadata: {
              actor: "system/recurring",
              templateId: template._id,
              copyId: copy._id,
              paid: Boolean(payFrom),
              why: payFrom ? "auto_pay" : unpaidReason,
              ...(payFrom ? { accountId: payFrom._id } : {}),
            },
          });
          copies.push({
            id: copy._id,
            number: copy.number,
            amount: template.amount,
            currency: template.currency,
            description: template.description ?? "",
            locationId: template.locationId,
            paid: Boolean(payFrom),
            unpaidReason: payFrom ? null : unpaidReason,
          });
        } catch (error) {
          // Another run made this copy between the check and the insert.
          if (!isDuplicateKey(error)) throw error;
        }
      }
      due = nextOccurrenceDay(due, interval, anchorDay);
      made += 1;
    }

    // Move the clock forward even when nothing was created, so a template whose copies
    // exist is not re-examined on every run; a series past its end switches off.
    const ended = Boolean(endsDay && due > endsDay);
    await db
      .update(expenses)
      .set({ recurringNextDueDay: due, ...(ended ? { recurringEnabled: false } : {}) })
      .where(eq(expenses._id, template._id));
  }
  return { templates: templates.length, created, copies };
}

/**
 * Why a copy was left a bill owed (Money review gap 2): its template does not
 * pay copies (`not_auto_pay`), has no paid-from account (`no_account`), that
 * account is gone or switched off (`account_unavailable`), or the books say
 * the cash cannot cover it (`cash_short`).
 */
export type RecurringUnpaidReason = "not_auto_pay" | "no_account" | "account_unavailable" | "cash_short";

type PayingAccount = { _id: string; code: string; name: string; subtype: string; systemKey: string | null; isActive: boolean };

/** Whether a copy is paid, and from which account; otherwise why not. */
async function howCopyIsPaid(
  template: Pick<ExpenseRecord, "recurring" | "paidAccountId" | "amount" | "currency">,
  payingAccount: () => Promise<PayingAccount | null>,
): Promise<{ account: PayingAccount; unpaidReason: null } | { account: null; unpaidReason: RecurringUnpaidReason }> {
  if (!template.recurring?.autoPay) return { account: null, unpaidReason: "not_auto_pay" };
  if (!template.paidAccountId) return { account: null, unpaidReason: "no_account" };
  const account = await payingAccount();
  if (!account || account.isActive === false) return { account: null, unpaidReason: "account_unavailable" };
  try {
    // Nobody may record it anyway here: no person is asking.
    await checkCashCovers(account, template.amount, { permissions: [], currency: template.currency });
  } catch (error) {
    if (error instanceof CashShortError) return { account: null, unpaidReason: "cash_short" };
    throw error;
  }
  return { account, unpaidReason: null };
}

/** N1: what a run wrote, for the "repeating expenses recorded" notification. */
export interface RecurringCopy {
  id: string;
  number: string;
  amount: number;
  currency: string;
  description: string;
  locationId: string | null;
  /** Gap 2: marked paid automatically, or left a bill owed (and why). */
  paid: boolean;
  unpaidReason: RecurringUnpaidReason | null;
}
