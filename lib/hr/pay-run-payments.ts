import "server-only";

import { and, eq, inArray, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { cashBranchOf, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import { documentInstant } from "@/lib/accounting/money-docs";
import { postPayRunPaymentSafely } from "@/lib/accounting/post-events";
import {
  actorColumns,
  assertCanRunPayroll,
  assertOpenPayDay,
  canReversePayroll,
  getPayRun,
  loadPayRun,
  reasonOf,
  type PayRunView,
} from "@/lib/hr/pay-runs";
import { approvalsOnFor } from "@/lib/hr/approvals";
import { quantizeToCurrency } from "@/lib/intl/money";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { payRunLines, payRunPayments, payRuns } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * Paying a pay run (docs/HRM_PLAN.md P25, §4.7): each payment is one person's
 * net pay, in full or in part, out of cash or a bank (the cash guard holds),
 * on a day in an open period. Its journal (`pay_run_payment:<id>`):
 *
 *   Dr Salaries payable (the employee) / Cr the money account
 *
 * "Pay everyone" makes one payment per person still owed, together. A
 * payment is never edited: a mistake is reversed with a reason (the mirror
 * journal, dated now), which needs `accounting.reverse` too. A run with a
 * payment standing is never voided.
 *
 * `pay_runs.payment_seq` numbers the payments and is the compare-and-set:
 * two people paying at once never both land on what one of them read.
 */

export interface PayPayRunInput {
  /** The lines to pay; none is everyone still owed. */
  lineIds?: string[] | null;
  /** Part of one person's pay; only with one line. None pays what is due. */
  amount?: number | null;
  day?: string | null;
  accountId: string;
  reference?: string | null;
  /** Out of a cash account the books say is short: pay anyway (`accounting.journal`). */
  allowOverdraw?: boolean;
  requestKey?: string;
}

const lineStatusSql = (paid: unknown) =>
  sql`case when ${paid} <= 0.000001 then 'unpaid' when ${paid} >= ${payRunLines.net} - 0.000001 then 'paid' else 'part_paid' end`;

export async function payPayRun(id: string, input: PayPayRunInput, actor: AccountingActor, now = new Date()): Promise<PayRunView> {
  assertCanRunPayroll(actor);
  const { currency, timezone } = await accountingContext();
  const run = await loadPayRun(id, actor, timezone);
  if (input.requestKey && run.payments.some((payment) => payment.requestKey?.startsWith(`${input.requestKey}#`))) return getPayRun(id, actor);
  if (run.status !== "approved" && run.status !== "part_paid") {
    throw new ConflictError(run.status === "draft" || run.status === "in_review" ? "Approve the pay run before paying it" : run.status === "paid" ? "Everyone on this pay run is paid" : "This pay run is void");
  }
  // HRM2 (§4.2 `separatePayer`): while pay runs need a second person, whoever approved one does not pay it as well.
  const { hr } = await getSettingsLean();
  if (approvalsOnFor(hr, "pay_run") && normalizeHrSettings(hr).approvals.payRun.separatePayer && run.approvedByUserId === actor.userId) {
    throw new AuthorizationError("Whoever approved this pay run does not pay it as well; someone else pays it");
  }
  const q = (value: number) => quantizeToCurrency(value, currency);
  const due = (line: (typeof run.lines)[number]) => q(line.net - line.paid);
  const chosen = input.lineIds?.length ? run.lines.filter((line) => input.lineIds!.includes(line._id)) : run.lines.filter((line) => due(line) > 0);
  if (input.lineIds?.length && chosen.length !== new Set(input.lineIds).size) throw new NotFoundError("Pay run line");
  if (chosen.length === 0) throw new ConflictError("Nobody on this pay run is still owed");
  let payments: Array<{ lineId: string; amount: number }>;
  if (input.amount !== null && input.amount !== undefined) {
    if (chosen.length !== 1) throw new ValidationError({ amount: ["Part of the pay is paid one person at a time"] });
    const amount = q(Number(input.amount));
    if (!(amount > 0)) throw new ValidationError({ amount: ["Enter the amount paid"] });
    if (amount > due(chosen[0]!)) throw new ValidationError({ amount: [`Only ${due(chosen[0]!)} ${currency} is still owed to ${chosen[0]!.employeeName}`] });
    payments = [{ lineId: chosen[0]!._id, amount }];
  } else {
    payments = chosen.map((line) => ({ lineId: line._id, amount: due(line) })).filter((payment) => payment.amount > 0);
    if (payments.length === 0) throw new ConflictError("Nobody chosen is still owed");
  }
  const { day } = documentInstant(input.day, timezone, now);
  if (day < run.periodStart) throw new ValidationError({ day: [`The pay run starts on ${run.periodStart}: choose that day or later`] });
  await assertOpenPayDay(day, "day", timezone);
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
  const accountLocationId = await cashBranchOf(account);
  const total = q(payments.reduce((sum, payment) => sum + payment.amount, 0));
  const cash = await checkCashCovers(account, total, { permissions: actor.permissions, currency, allowOverdraw: input.allowOverdraw });
  const reference = input.reference?.trim().slice(0, 120) || null;

  const saved = await withTransaction("hr.pay_run.pay", async (tx) => {
    const [row] = await tx
      .update(payRuns)
      .set({ paymentSeq: sql`${payRuns.paymentSeq} + ${payments.length}`, paid: sql`${payRuns.paid} + ${total}` })
      .where(and(eq(payRuns._id, run._id), inArray(payRuns.status, ["approved", "part_paid"]), eq(payRuns.paymentSeq, run.paymentSeq)))
      .returning({ id: payRuns._id });
    if (!row) return null;
    const ids: string[] = [];
    for (const [index, payment] of payments.entries()) {
      const [line] = await tx
        .update(payRunLines)
        .set({ paid: sql`${payRunLines.paid} + ${payment.amount}`, status: lineStatusSql(sql`${payRunLines.paid} + ${payment.amount}`) })
        .where(and(eq(payRunLines._id, payment.lineId), eq(payRunLines.payRunId, run._id), sql`${payRunLines.paid} + ${payment.amount} <= ${payRunLines.net} + 0.000001`))
        .returning({ id: payRunLines._id });
      if (!line) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
      const [inserted] = await tx
        .insert(payRunPayments)
        .values({
          payRunId: run._id,
          payRunLineId: payment.lineId,
          seq: run.paymentSeq + index + 1,
          day,
          amount: payment.amount,
          accountId: account._id,
          accountLocationId,
          reference,
          requestKey: input.requestKey ? `${input.requestKey}#${payment.lineId}`.slice(0, 200) : null,
          ...actorColumns("by", actor),
        })
        .returning({ _id: payRunPayments._id });
      ids.push(inserted!._id);
    }
    await tx
      .update(payRuns)
      .set({ status: sql`case when exists (select 1 from pay_run_lines l where l.pay_run_id = ${payRuns._id} and l.status <> 'paid') then 'part_paid' else 'paid' end` })
      .where(eq(payRuns._id, run._id));
    return ids;
  });
  if (!saved) {
    const fresh = await loadPayRun(id, actor, timezone);
    if (input.requestKey && fresh.payments.some((payment) => payment.requestKey?.startsWith(`${input.requestKey}#`))) return getPayRun(id, actor);
    throw new ConflictError("This pay run changed meanwhile: reload it and try again");
  }
  // accounting: pay_run_payment (Dr salaries_payable / Cr the money account), one each
  for (const paymentId of saved) await postPayRunPaymentSafely(paymentId);
  const names = payments.map((payment) => run.lines.find((line) => line._id === payment.lineId)?.employeeName ?? "");
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payRunPayment",
    resourceId: run._id,
    resourceName: run.number,
    changes: {
      summary: `Paid ${names.length === 1 ? names[0] : `${names.length} people`} on pay run ${run.number} from ${account.code} ${account.name}${cash ? "; paid anyway, the cash below zero" : ""}`,
      after: { payments: saved.length, day, account: account.code },
    },
  });
  return getPayRun(id, actor);
}

export async function reversePayRunPayment(id: string, paymentId: string, input: { reason: string }, actor: AccountingActor, now = new Date()): Promise<PayRunView> {
  if (!canReversePayroll(actor)) throw new AuthorizationError("You cannot reverse pay run payments");
  const reason = reasonOf(input);
  const { timezone } = await accountingContext();
  const run = await loadPayRun(id, actor, timezone);
  const payment = run.payments.find((entry) => entry._id === paymentId);
  if (!payment) throw new NotFoundError("Payment");
  if (payment.status === "reversed") return getPayRun(id, actor);
  const undone = await withTransaction("hr.pay_run.payment.reverse", async (tx) => {
    const [row] = await tx
      .update(payRunPayments)
      .set({ status: "reversed", reversedAt: now, ...actorColumns("reversedBy", actor), reversalReason: reason })
      .where(and(eq(payRunPayments._id, payment._id), eq(payRunPayments.payRunId, run._id), eq(payRunPayments.status, "posted")))
      .returning({ id: payRunPayments._id });
    if (!row) return false;
    await tx
      .update(payRunLines)
      .set({ paid: sql`${payRunLines.paid} - ${payment.amount}`, status: lineStatusSql(sql`${payRunLines.paid} - ${payment.amount}`) })
      .where(eq(payRunLines._id, payment.payRunLineId));
    await tx
      .update(payRuns)
      .set({
        paid: sql`${payRuns.paid} - ${payment.amount}`,
        // A payment written meanwhile read the old figures: its compare-and-set fails and it is tried again.
        paymentSeq: sql`${payRuns.paymentSeq} + 1`,
        status: sql`case when ${payRuns.paid} - ${payment.amount} <= 0.000001 then 'approved' else 'part_paid' end`,
      })
      .where(eq(payRuns._id, run._id));
    return true;
  });
  if (!undone) throw new ConflictError("This payment was reversed meanwhile");
  // accounting: pay_run_payment (its mirror, dated now)
  await postPayRunPaymentSafely(payment._id);
  const line = run.lines.find((entry) => entry._id === payment.payRunLineId);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "payRunPayment",
    resourceId: run._id,
    resourceName: run.number,
    changes: {
      before: { payment: payment.seq, status: "posted" },
      after: { payment: payment.seq, status: "reversed" },
      summary: `Reversed payment ${payment.seq} of pay run ${run.number}${line ? ` (${line.employeeName})` : ""}: ${reason}`,
    },
  });
  return getPayRun(id, actor);
}
