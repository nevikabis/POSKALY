import { and, asc, eq, gt, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { installmentContracts, installmentScheduleLines } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { localClock } from "@/lib/port-shims/jobs";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { INSTALLMENTS_FEATURE, systemInstallmentActor } from "./installment-gate";
import { addPeriods, daysBetween, lateFeeFor, liveLines, money, owedOn } from "./installment-rules";
import { REMINDER_OFFSETS, sendReminder, stepsOn, type ReminderStep } from "./installment-messages";
import {
  INSTALLMENT_CHARGE_EVENT,
  appendEvent,
  emitInstallmentEvent,
  installmentClock,
  lineMoneyOf,
  liveLineRows,
  lockContract,
  postAfterCommit,
  queuePostings,
  readInstallmentSettings,
  refreshContract,
  type PostingAsk,
} from "./installment-support";

/**
 * CG3 W3-T1 (G7.5, F4): the daily work of installments, per tenant (the `installments.daily` job, fanned out hourly by
 * `registerInstallmentJobs`; each tenant's run works from the hour IN14 names, "late fee time of day", and every step is
 * claimed once by a key, so a second run the same day changes nothing).
 *
 * 1. Late fees: a line past its due date by more than the grace days gets one late fee, never past the contract's cap
 *    (`late_fee:<line>`), posted Dr installment receivable / Cr installment fee income.
 * 2. Statuses: current → late the day after a due date (`installment.overdue`), late → defaulted after the settings' days.
 * 3. `installment.due` on a line's due day (`due:<line>`).
 * 4. Reminders −3, 0, +3, +7 days (IN14's switches and channels; Messages I1–I4), each once per line and step
 *    (`reminder:<line>:<step>`), with a pay link when online payments are on. A customer who asked for no reminders gets none.
 *
 * Collected late payments, a reschedule or a payoff move the status back through the money services themselves.
 */

const BATCH = 200;

export interface DailyResult {
  skipped?: "off" | "before_hour";
  contracts: number;
  lateFees: number;
  overdue: number;
  defaulted: number;
  due: number;
  reminders: number;
}

function reminderStepFor(dueOn: string, today: string, owed: number): ReminderStep | null {
  const days = daysBetween(dueOn, today);
  if (!(owed > 0)) return null;
  if (days >= REMINDER_OFFSETS.before && days < REMINDER_OFFSETS.day) return "before";
  if (days === REMINDER_OFFSETS.day) return "day";
  if (days >= REMINDER_OFFSETS.late3 && days < REMINDER_OFFSETS.late7) return "late3";
  if (days >= REMINDER_OFFSETS.late7 && days < REMINDER_OFFSETS.late7 * 2) return "late7";
  return null;
}

export async function runInstallmentsDaily(now: Date = new Date(), timezone?: string): Promise<DailyResult> {
  const result: DailyResult = { contracts: 0, lateFees: 0, overdue: 0, defaulted: 0, due: 0, reminders: 0 };
  if (!(await tenantHasFeature(INSTALLMENTS_FEATURE))) return { ...result, skipped: "off" };
  const clock = await installmentClock(now);
  const settings = await readInstallmentSettings();
  if (localClock(now, timezone ?? clock.timezone).hour < settings.lateFeeHour) return { ...result, skipped: "before_hour" };
  const actor = systemInstallmentActor("Installments");
  const steps = new Set(stepsOn(settings));
  const horizon = addPeriods(clock.today, "daily", 3);
  let after = "";
  for (;;) {
    const batch = await getDb()
      .select({ id: installmentContracts._id })
      .from(installmentContracts)
      .where(and(inArray(installmentContracts.status, ["current", "late", "defaulted"]), gt(installmentContracts._id, after)))
      .orderBy(asc(installmentContracts._id))
      .limit(BATCH);
    if (batch.length === 0) break;
    after = batch[batch.length - 1]!.id;
    for (const { id } of batch) {
      result.contracts += 1;
      const reminders: Array<{ lineId: string; step: ReminderStep; amount: number; dueOn: string }> = [];
      let postings: PostingAsk[] = [];
      const contract = await withTransaction("installments.daily", async (tx) => {
        const locked = await lockContract(tx, id);
        if (!["current", "late", "defaulted"].includes(locked.status)) return null;
        const rows = await liveLineRows(tx, locked._id, locked.scheduleVersion);
        const asks: PostingAsk[] = [];
        let charged = locked.lateFeesCharged;
        for (const row of rows) {
          const line = lineMoneyOf(row);
          const fee = lateFeeFor(line, { today: clock.today, graceDays: locked.terms.graceDays, lateFeeAmount: locked.terms.lateFeeAmount, lateFeeCap: locked.terms.lateFeeCap, chargedSoFar: charged }, clock.currency);
          if (fee > 0) {
            const event = await appendEvent(tx, { contractId: locked._id, lineId: row._id, kind: "late_fee", amount: fee, key: `late_fee:${row._id}`, by: actor, at: now, data: { number: row.number, daysLate: daysBetween(row.dueOn, clock.today) } });
            if (event) {
              await tx.update(installmentScheduleLines).set({ lateFee: money(row.lateFee + fee, clock.currency), lateFeeChargedAt: now }).where(eq(installmentScheduleLines._id, row._id));
              charged = money(charged + fee, clock.currency);
              asks.push({ event: INSTALLMENT_CHARGE_EVENT, id: event });
              result.lateFees += 1;
            }
          }
          const owed = owedOn(line, clock.currency).total;
          if (row.dueOn === clock.today && owed > 0) {
            const claimed = await appendEvent(tx, { contractId: locked._id, lineId: row._id, kind: "due", key: `due:${row._id}`, by: actor, at: now, data: { number: row.number, amount: owed } });
            if (claimed) {
              await emitInstallmentEvent(tx, "installment.due", locked, { lineId: row._id, number: row.number, amount: owed, dueOn: row.dueOn });
              result.due += 1;
            }
          }
          if (row.dueOn <= horizon) {
            const step = reminderStepFor(row.dueOn, clock.today, owed);
            if (step && steps.has(step)) {
              const claimed = await appendEvent(tx, { contractId: locked._id, lineId: row._id, kind: "reminder", key: `reminder:${row._id}:${step}`, by: actor, at: now, data: { step, number: row.number, amount: owed, channels: settings.channels } });
              if (claimed) reminders.push({ lineId: row._id, step, amount: owed, dueOn: row.dueOn });
            }
          }
        }
        const summary = await refreshContract(tx, locked, clock, settings.defaultAfterDays, { lateFeesCharged: charged });
        if (summary.changed && summary.status === "late") {
          result.overdue += 1;
          await appendEvent(tx, { contractId: locked._id, kind: "late", by: actor, at: now, data: { daysLate: summary.daysLate } });
          await emitInstallmentEvent(tx, "installment.overdue", locked, { daysLate: summary.daysLate, balance: summary.balance });
        }
        if (summary.changed && summary.status === "defaulted") {
          result.defaulted += 1;
          await appendEvent(tx, { contractId: locked._id, kind: "defaulted", by: actor, at: now, data: { daysLate: summary.daysLate } });
          await emitInstallmentEvent(tx, "installment.overdue", locked, { daysLate: summary.daysLate, balance: summary.balance, defaulted: true });
        }
        postings = asks;
        await queuePostings(tx, asks);
        return locked;
      });
      await postAfterCommit(postings);
      if (!contract) continue;
      for (const reminder of reminders) {
        // BT port wave 4: no pay link in the reminder (posmic online payments are not ported).
        const link = null;
        if (await sendReminder({ contract, lineId: reminder.lineId, step: reminder.step, amount: reminder.amount, dueOn: reminder.dueOn, link, channels: settings.channels })) result.reminders += 1;
      }
    }
  }
  return result;
}

/** The lines due on a day, open or part paid (the Android collector's list and tests read it). */
export async function linesDueOn(day: string) {
  const rows = await getDb()
    .select()
    .from(installmentScheduleLines)
    .where(and(eq(installmentScheduleLines.dueOn, day), inArray(installmentScheduleLines.status, ["open", "part_paid"])));
  return liveLines(rows.map(lineMoneyOf));
}
