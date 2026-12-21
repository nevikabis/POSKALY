import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { isDay } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { CUSTOMER_TASK_SOURCES, type CustomerTaskSource } from "@/lib/marketing/marketing-values";
import { staffRecipients } from "@/lib/notifications/dispatch";
import { customers, customerTasks, users } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";

/**
 * Follow-up tasks with a customer (docs/CRM_PLAN.md P48, S3): the one way a
 * task is made, from the customer's page (`manual`), a low rating
 * (`feedback`, X2-C), the last due reminder (`due`, X1-A) or a quotation
 * (`quotation`, X2-D). The pages, the due-day notice and finishing a task
 * are X2-D's.
 *
 * - A task belongs to a branch: the one given (the branch a rating came
 *   from), else the customer's own (where they were first added).
 * - It is given to one person who sees customers and works at that branch.
 *   Named by nobody, it goes to the branch's manager: someone there who may
 *   both give tasks to others (`customers.edit`) and look after customers'
 *   money (`customers.manage_credit`), which sets a manager apart from a
 *   cashier or a supervisor in the preset roles. Someone tied to the branch
 *   comes first, then someone who works at every branch, the Owner last.
 * - From anything but a person, one task per (`source`, `source_id`) is open
 *   at a time: asked again, the open one is answered and nothing is made (the
 *   partial unique index `customer_tasks_open_source_key` holds it under a
 *   race too).
 * - A task made goes into the activity log, signed by whoever made it, or
 *   by the system.
 */

export const CUSTOMER_TASK_LIMITS = { title: 200, note: 2000, sourceId: 120 } as const;

export type CustomerTaskRow = typeof customerTasks.$inferSelect;

export interface CustomerTaskInput {
  customerId: string;
  title: string;
  note?: string | null;
  /** The business day it is due, "YYYY-MM-DD". */
  dueOn: string;
  /** Who does it; absent: the branch's manager. */
  assignedTo?: string | null;
  /** The branch it belongs to; absent: the customer's own. */
  locationId?: string | null;
  source: CustomerTaskSource;
  /** What made it (the feedback, the customer whose due, the quotation); needed for every source but `manual`. */
  sourceId?: string | null;
  /** Who made it; absent: posify itself (a digest, a low rating). */
  actor?: { userId: string; audit: AuditContext } | null;
}

export interface CustomerTaskResult {
  task: CustomerTaskRow;
  /** False: an open task from the same source was there already, and is the one answered. */
  created: boolean;
}

/**
 * Makes a follow-up task in `tx` (the caller's own work: a rating, a digest).
 * Answers null only when nobody at the branch can take it, which with an
 * active Owner never happens. Throws NotFoundError for no such customer and
 * ValidationError for a task that cannot be made as asked.
 */
export async function createCustomerTask(tx: Tx, input: CustomerTaskInput): Promise<CustomerTaskResult | null> {
  const clean = cleanInput(input);
  const [customer] = await tx
    .select({ _id: customers._id, name: customers.name, createdLocationId: customers.createdLocationId })
    .from(customers)
    .where(eq(customers._id, clean.customerId))
    .limit(1);
  if (!customer) throw new NotFoundError("Customer not found");
  const locationId = clean.locationId ?? customer.createdLocationId ?? null;

  if (clean.source !== "manual") {
    const open = await openTaskOf(tx, clean.source, clean.sourceId!);
    if (open) return { task: open, created: false };
  }

  const assignee = clean.assignedTo ? await eligibleAssignee(clean.assignedTo, locationId) : await branchManager(tx, locationId);
  if (!assignee) return null;

  const [task] = await tx
    .insert(customerTasks)
    .values({
      customerId: customer._id,
      title: clean.title,
      note: clean.note,
      dueOn: clean.dueOn,
      assignedTo: assignee.userId,
      locationId,
      source: clean.source,
      sourceId: clean.sourceId,
      createdBy: input.actor && isValidId(input.actor.userId) ? input.actor.userId : null,
    })
    .onConflictDoNothing({
      target: [customerTasks.source, customerTasks.sourceId],
      where: sql`${customerTasks.status} = 'open' and ${customerTasks.source} <> 'manual'`,
    })
    .returning();
  if (!task) {
    // Another request made the same source's task a moment ago.
    const open = await openTaskOf(tx, clean.source, clean.sourceId!);
    return open ? { task: open, created: false } : null;
  }

  await audit(input.actor?.audit ?? createSystemAuditContext(), {
    action: "CREATE",
    resource: "customerTask",
    resourceId: task._id,
    resourceName: task.title,
    changes: {
      after: { customerId: task.customerId, title: task.title, dueOn: task.dueOn, assignedTo: task.assignedTo, source: task.source, sourceId: task.sourceId },
      summary: `Follow-up task "${task.title}" for ${customer.name}, due ${task.dueOn}, given to ${assignee.name}`,
    },
    metadata: { customerId: task.customerId, source: task.source, ...(task.sourceId ? { sourceId: task.sourceId } : {}) },
  });
  return { task, created: true };
}

function cleanInput(input: CustomerTaskInput) {
  const problems: Record<string, string[]> = {};
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  const sourceId = typeof input.sourceId === "string" ? input.sourceId.trim() : "";
  if (!isValidId(input.customerId)) problems.customerId = ["Choose a customer"];
  if (!title) problems.title = ["Say what is to be done"];
  else if (title.length > CUSTOMER_TASK_LIMITS.title) problems.title = [`At most ${CUSTOMER_TASK_LIMITS.title} characters`];
  if (note.length > CUSTOMER_TASK_LIMITS.note) problems.note = [`At most ${CUSTOMER_TASK_LIMITS.note} characters`];
  if (!isDay(input.dueOn)) problems.dueOn = ["Give the day it is due"];
  if (!(CUSTOMER_TASK_SOURCES as readonly string[]).includes(input.source)) problems.source = ["Unknown source"];
  else if (input.source !== "manual" && !sourceId) problems.sourceId = ["A task posify makes names what made it"];
  else if (sourceId.length > CUSTOMER_TASK_LIMITS.sourceId) problems.sourceId = [`At most ${CUSTOMER_TASK_LIMITS.sourceId} characters`];
  if (input.assignedTo && !isValidId(input.assignedTo)) problems.assignedTo = ["Choose someone on the team"];
  if (input.locationId && !isValidId(input.locationId)) problems.locationId = ["Choose a branch"];
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  return {
    customerId: input.customerId,
    title,
    note: note || null,
    dueOn: input.dueOn,
    assignedTo: input.assignedTo || null,
    locationId: input.locationId || null,
    source: input.source,
    sourceId: sourceId || null,
  };
}

async function openTaskOf(tx: Tx, source: CustomerTaskSource, sourceId: string): Promise<CustomerTaskRow | null> {
  const [open] = await tx
    .select()
    .from(customerTasks)
    .where(and(eq(customerTasks.source, source), eq(customerTasks.sourceId, sourceId), eq(customerTasks.status, "open")))
    .limit(1);
  return open ?? null;
}

/** The person named, if they are active, see customers and work at the branch (anyone who sees customers, with no branch). */
async function eligibleAssignee(userId: string, locationId: string | null): Promise<{ userId: string; name: string }> {
  const people = await staffRecipients({ permission: "customers.view", locationId });
  const person = people.find((candidate) => candidate.userId === userId);
  if (!person) {
    throw new ValidationError({ assignedTo: ["They cannot take this task: it needs someone active who sees customers and works at the customer's branch"] });
  }
  return { userId, name: person.name ?? "" };
}

/** The branch's manager (see the file's note), or null when nobody qualifies. */
async function branchManager(tx: Tx, locationId: string | null): Promise<{ userId: string; name: string } | null> {
  const [people, owners] = await Promise.all([
    staffRecipients({ permission: ["customers.edit", "customers.manage_credit"], mode: "all", locationId }),
    tx.select({ id: users.id }).from(users).where(eq(users.isOwner, true)),
  ]);
  const ownerIds = new Set(owners.map((owner) => owner.id));
  const rank = (userId: string, branches: readonly string[] | null | undefined) =>
    ownerIds.has(userId) ? 2 : locationId && branches?.includes(locationId) ? 0 : branches ? 3 : 1;
  const [manager] = people
    .flatMap((person, index) => (person.userId ? [{ userId: person.userId, name: person.name ?? "", index, rank: rank(person.userId, person.branches) }] : []))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);
  return manager ? { userId: manager.userId, name: manager.name } : null;
}
