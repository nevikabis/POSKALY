import "server-only";

import { and, asc, eq } from "drizzle-orm";
import { dispatchNotification, staffRecipients, type DispatchResult } from "@/lib/notifications/dispatch";
import { NOTIFICATION_EVENTS } from "@/lib/notifications/notification-events";
import type { ScheduledContext } from "@/lib/notifications/scheduled-events";
import { getDb } from "@/lib/pg/client";
import { customers, customerTasks } from "@/lib/pg/schema";

/**
 * The follow-up tasks due today, each to the one it is given to, on the
 * digest's hour (docs/CRM_PLAN.md P48, X2-D): Settings → Notifications
 * "Follow-up task due" (`customerTaskDue`, off until switched on). One notice
 * per task (`task_due:<task>`), so the hourly runs after the digest hour and
 * a task made later the same day each reach the person once. A task given to
 * someone who no longer sees customers, or whose account is closed, goes to
 * no one.
 */

const MAX_TASKS = 1000;

export async function customerTaskDueNotices(ctx: ScheduledContext): Promise<Record<string, number>> {
  const channels = ctx.config.events.customerTaskDue;
  if (!channels.inApp && !channels.email && !channels.sms) return {};
  const tasks = await getDb()
    .select({ _id: customerTasks._id, title: customerTasks.title, note: customerTasks.note, assignedTo: customerTasks.assignedTo, customerId: customerTasks.customerId, customerName: customers.name })
    .from(customerTasks)
    .innerJoin(customers, eq(customers._id, customerTasks.customerId))
    .where(and(eq(customerTasks.status, "open"), eq(customerTasks.dueOn, ctx.today)))
    .orderBy(asc(customerTasks._id))
    .limit(MAX_TASKS);
  if (tasks.length === 0) return {};

  const people = new Map((await staffRecipients({ permission: "customers.view" })).map((person) => [person.userId, person]));
  let sent = 0;
  for (const task of tasks) {
    const person = people.get(task.assignedTo);
    if (!person) continue;
    const result: DispatchResult = await dispatchNotification({
      type: NOTIFICATION_EVENTS.customerTaskDue.type,
      event: "customerTaskDue",
      settings: ctx.settings,
      recipients: [person],
      link: `/customers/${task.customerId}`,
      data: { taskId: task._id, customerId: task.customerId, dueOn: ctx.today },
      dedupeKey: `task_due:${task._id}`,
      render: (t) => ({
        title: t("customers.tasks.notice.title", "Follow-up due today: {customer}", { customer: task.customerName }),
        message: task.note
          ? t("customers.tasks.notice.messageWithNote", "{title}. {note}", { title: task.title, note: task.note })
          : task.title,
        actionLabel: t("customers.tasks.notice.action", "Open the customer"),
      }),
    });
    sent += result.created + result.emails + result.texts;
  }
  return sent > 0 ? { customerTaskDue: sent } : {};
}
