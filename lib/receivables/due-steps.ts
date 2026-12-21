import "server-only";

import { and, eq, gte, inArray } from "drizzle-orm";
import { dayStart } from "@/lib/dates/business-time";
import { createCustomerTask } from "@/lib/customers/customer-tasks";
import type { NotificationTranslator } from "@/lib/notifications/notification-text";
import { db } from "@/lib/pg/client";
import { customers, customerTasks } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import type { CustomerDueStep, NotificationSettings } from "@/lib/settings/sections/notifications";

/**
 * The due reminder's steps (docs/CRM_PLAN.md P24–P27), for the daily
 * `customerDues` run (lib/notifications/scheduled-events.ts):
 *
 * - Each cycle of `customerDueRepeatDays`, a customer late with their dues is
 *   sent the words of the last step they have reached (counted from the due
 *   day of their oldest overdue due), once. Step 1 keeps today's dedupe key,
 *   `customer_due_reminder:<customer>:<cycle>`; steps 2 and 3 add `:s2` and
 *   `:s3`, so reaching a later step in the middle of a cycle sends its words
 *   that day. With the one step a business has until it saves others, every
 *   reminder is what it was.
 * - Nobody is chased who is ticked "no due reminders" on their page (P25), or
 *   who owes less than `customerDueMinAmount`: no reminder and no task.
 * - Past the last step, if the owner asked for it (P26), a follow-up task
 *   for the manager of the customer's branch, through `createCustomerTask`
 *   (source `due`, the customer as its source): once for a debt. A task
 *   already made for them since the debt's oldest due day, done or not,
 *   counts, so finishing it never brings a new one the next morning.
 */

const DAY_MS = 86_400_000;

/** Whole days from `fromDay` to `toDay` (business days, "YYYY-MM-DD"). */
export function daysBetween(fromDay: string, toDay: string): number {
  return Math.round((Date.parse(`${toDay}T00:00:00Z`) - Date.parse(`${fromDay}T00:00:00Z`)) / DAY_MS);
}

/** The last step a customer this many days late has reached, with its place (0-based); null before the first. */
export function dueStepReached(steps: readonly CustomerDueStep[], daysLate: number): { step: CustomerDueStep; index: number } | null {
  for (let index = steps.length - 1; index >= 0; index -= 1) {
    if (daysLate >= steps[index]!.afterDays) return { step: steps[index]!, index };
  }
  return null;
}

/** A reminder's dedupe key: step 1's is today's, unchanged; steps 2 and 3 end in `:s2`, `:s3`. */
export function dueReminderKey(customerId: string, cycle: number, index: number): string {
  const base = `customer_due_reminder:${customerId}:${cycle}`;
  return index === 0 ? base : `${base}:s${index + 1}`;
}

/** Whether a due of `amount` is reminded of at all under the business's smallest due (P25). */
export function dueLargeEnough(config: Pick<NotificationSettings, "customerDueMinAmount">, amount: number): boolean {
  return amount > 0 && amount >= config.customerDueMinAmount;
}

/** Of `ids`, the customers not chased: ticked "no due reminders" (P25), or archived (who get no reminder today either). */
export async function customersNotChased(ids: readonly string[]): Promise<Set<string>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Set();
  const rows = await db
    .select({ _id: customers._id, dueRemindersOff: customers.dueRemindersOff, isActive: customers.isActive })
    .from(customers)
    .where(inArray(customers._id, unique));
  return new Set(rows.filter((row) => row.dueRemindersOff === true || row.isActive === false).map((row) => row._id));
}

export interface DueFollowUp {
  customerId: string;
  name: string;
  /** What they owe, already formatted. */
  amount: string;
  daysLate: number;
  /** The due day of their oldest overdue due: the debt the task is for. */
  oldestDueDay: string;
  today: string;
  timezone: string;
  /** The business's default language: the task is the staff's, not the customer's. */
  t: NotificationTranslator;
}

/**
 * The follow-up task past the last step (P26), unless one was made for this
 * debt already (see the file's note). True when a task was made now.
 */
export async function makeDueFollowUpTask(input: DueFollowUp): Promise<boolean> {
  const [earlier] = await db
    .select({ _id: customerTasks._id })
    .from(customerTasks)
    .where(
      and(
        eq(customerTasks.source, "due"),
        eq(customerTasks.sourceId, input.customerId),
        gte(customerTasks.createdAt, dayStart(input.oldestDueDay, input.timezone)),
      ),
    )
    .limit(1);
  if (earlier) return false;
  const result = await withTransaction("customerDues.followUp", (tx) =>
    createCustomerTask(tx, {
      customerId: input.customerId,
      title: input.t("customers.dueReminders.taskTitle", "Call {name} about their due: {amount}, {days} days late", {
        name: input.name,
        amount: input.amount,
        days: input.daysLate,
      }),
      dueOn: input.today,
      source: "due",
      sourceId: input.customerId,
    }),
  );
  return result?.created === true;
}
