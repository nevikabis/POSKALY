import "server-only";

import { and, asc, count, desc, eq, gte, inArray, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf, type LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { businessDay, isDay, resolveTimeZone } from "@/lib/dates/business-time";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { createCustomerTask, type CustomerTaskRow } from "@/lib/customers/customer-tasks";
import { isValidId } from "@/lib/ids";
import type { CustomerTaskSource, CustomerTaskStatus } from "@/lib/marketing/marketing-values";
import { staffRecipients } from "@/lib/notifications/dispatch";
import { getDb } from "@/lib/pg/client";
import { customers, customerTasks, locations, users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * Customers → Follow-ups, the customer's own list and the dashboard's "My
 * tasks" (docs/CRM_PLAN.md P48, X2-D): reading follow-up tasks, making one by
 * hand, and finishing or cancelling one. Tasks are only ever made through
 * `createCustomerTask` (lib/customers/customer-tasks.ts).
 *
 * Who may do what (P48):
 * - `customers.view`: one's own tasks: see them, make one for oneself, mark
 *   one done or cancel it.
 * - `customers.edit`: also everyone's tasks at one's branches (and those one
 *   gave), and giving a task to someone else.
 *
 * A task at a branch the viewer does not work at is not theirs to see unless
 * it is given to them or they gave it.
 */

export const CUSTOMER_TASK_FILTERS = ["open", "overdue", "done", "cancelled", "all"] as const;
export type CustomerTaskFilter = (typeof CUSTOMER_TASK_FILTERS)[number];

export interface TaskViewer {
  userId: string;
  permissions: readonly string[];
  scope: LocationScope;
}

export interface CustomerTaskView {
  id: string;
  customerId: string;
  customerName: string;
  customerPhone: string | null;
  title: string;
  note: string | null;
  dueOn: string;
  status: CustomerTaskStatus;
  source: CustomerTaskSource;
  assignedTo: string;
  assigneeName: string;
  locationId: string | null;
  locationName: string | null;
  createdBy: string | null;
  createdByName: string | null;
  doneAt: string | null;
  createdAt: string;
  updatedAt: string;
  /** Whether the viewer may mark it done or cancel it. */
  canClose: boolean;
}

export interface CustomerTaskListQuery {
  /** `mine`: given to the viewer; `everyone`: every task they may see (`customers.edit`). */
  who: "mine" | "everyone";
  status: CustomerTaskFilter;
  /** Due on or after this business day. */
  from?: string;
  /** Due on or before this business day. */
  to?: string;
  locationId?: string;
  customerId?: string;
  page: number;
  limit: number;
}

export interface CustomerTaskCounts {
  open: number;
  overdue: number;
  dueToday: number;
  /** Done in the last 30 days. */
  doneRecently: number;
}

export interface CustomerTaskList {
  items: CustomerTaskView[];
  total: number;
  counts: CustomerTaskCounts;
}

/** The viewer, from the signed-in session. */
export function taskViewerOf(user: Parameters<typeof scopeOf>[0] & { id: string; permissions: readonly string[] }): TaskViewer {
  return { userId: user.id, permissions: user.permissions, scope: scopeOf(user) };
}

/** Today on the business's calendar: what "due today" and "late" are measured against. */
export async function taskToday(now = new Date()): Promise<string> {
  const settings = await getSettingsLean();
  return businessDay(now, resolveTimeZone(settings.general?.timezone));
}

/** Whether the viewer may see everyone's tasks and give one to someone else. */
export function canAssignTasks(permissions: readonly string[]): boolean {
  return hasPermission(permissions, "customers.edit");
}

const assignee = alias(users, "task_assignee");
const creator = alias(users, "task_creator");

const VIEW_COLUMNS = {
  task: customerTasks,
  customerName: customers.name,
  customerPhone: customers.phone,
  assigneeName: assignee.name,
  locationName: locations.name,
  createdByName: creator.name,
};

type ViewRow = {
  task: CustomerTaskRow;
  customerName: string;
  customerPhone: string | null;
  assigneeName: string | null;
  locationName: string | null;
  createdByName: string | null;
};

function viewQuery() {
  return getDb()
    .select(VIEW_COLUMNS)
    .from(customerTasks)
    .innerJoin(customers, eq(customers._id, customerTasks.customerId))
    .leftJoin(assignee, eq(assignee.id, customerTasks.assignedTo))
    .leftJoin(locations, eq(locations._id, customerTasks.locationId))
    .leftJoin(creator, eq(creator.id, customerTasks.createdBy));
}

const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

function toView(row: ViewRow, viewer: TaskViewer): CustomerTaskView {
  const { task } = row;
  return {
    id: task._id,
    customerId: task.customerId,
    customerName: row.customerName,
    customerPhone: row.customerPhone ?? null,
    title: task.title,
    note: task.note ?? null,
    dueOn: task.dueOn,
    status: task.status,
    source: task.source,
    assignedTo: task.assignedTo,
    assigneeName: row.assigneeName ?? "",
    locationId: task.locationId ?? null,
    locationName: row.locationName ?? null,
    createdBy: task.createdBy ?? null,
    createdByName: row.createdByName ?? null,
    doneAt: iso(task.doneAt),
    createdAt: iso(task.createdAt) ?? "",
    updatedAt: iso(task.updatedAt) ?? "",
    canClose: task.status === "open" && mayClose(task, viewer),
  };
}

/** The tasks the viewer may see at all: their own, those they gave, and (with `customers.edit`) those at their branches. */
function visibleTo(viewer: TaskViewer, who: "mine" | "everyone"): SQL | undefined {
  const own = eq(customerTasks.assignedTo, viewer.userId);
  if (who === "mine" || !canAssignTasks(viewer.permissions)) return own;
  const branches = viewer.scope.locationIds;
  if (branches === null) return undefined;
  return or(own, eq(customerTasks.createdBy, viewer.userId), branches.length > 0 ? inArray(customerTasks.locationId, [...branches]) : undefined);
}

function mayClose(task: Pick<CustomerTaskRow, "assignedTo" | "createdBy" | "locationId">, viewer: TaskViewer): boolean {
  if (task.assignedTo === viewer.userId) return true;
  if (!canAssignTasks(viewer.permissions)) return false;
  const branches = viewer.scope.locationIds;
  return branches === null || task.createdBy === viewer.userId || (task.locationId !== null && branches.includes(task.locationId));
}

function statusCondition(status: CustomerTaskFilter, today: string): SQL | undefined {
  switch (status) {
    case "open":
      return eq(customerTasks.status, "open");
    case "overdue":
      return and(eq(customerTasks.status, "open"), lt(customerTasks.dueOn, today));
    case "done":
    case "cancelled":
      return eq(customerTasks.status, status);
    default:
      return undefined;
  }
}

/** The list for the Follow-ups page and the customer's page, with the figures above it. */
export async function listCustomerTasks(viewer: TaskViewer, query: CustomerTaskListQuery, today: string): Promise<CustomerTaskList> {
  if (query.who === "everyone" && !canAssignTasks(viewer.permissions)) {
    throw new AuthorizationError("Only someone who may change customers sees everyone's follow-ups");
  }
  if (query.locationId && !isValidId(query.locationId)) throw new ValidationError({ locationId: ["Choose a branch"] });
  if (query.customerId && !isValidId(query.customerId)) throw new ValidationError({ customerId: ["Choose a customer"] });
  if ((query.from && !isDay(query.from)) || (query.to && !isDay(query.to))) throw new ValidationError({ date: ["Give the days as YYYY-MM-DD"] });

  const scope = and(
    visibleTo(viewer, query.who),
    query.locationId ? eq(customerTasks.locationId, query.locationId) : undefined,
    query.customerId ? eq(customerTasks.customerId, query.customerId) : undefined,
  );
  const where = and(
    scope,
    statusCondition(query.status, today),
    query.from ? gte(customerTasks.dueOn, query.from) : undefined,
    query.to ? lte(customerTasks.dueOn, query.to) : undefined,
  );
  // Open work soonest first; finished work latest first.
  const order =
    query.status === "done" || query.status === "cancelled"
      ? [desc(customerTasks.updatedAt), desc(customerTasks._id)]
      : [desc(sql`(${customerTasks.status} = 'open')`), asc(customerTasks.dueOn), desc(customerTasks.createdAt), desc(customerTasks._id)];

  const db = getDb();
  const [rows, [{ total }], counts] = await Promise.all([
    viewQuery()
      .where(where)
      .orderBy(...order)
      .limit(query.limit)
      .offset((query.page - 1) * query.limit),
    db.select({ total: count() }).from(customerTasks).where(where),
    taskCounts(scope, today),
  ]);
  return { items: rows.map((row) => toView(row, viewer)), total, counts };
}

async function taskCounts(scope: SQL | undefined, today: string): Promise<CustomerTaskCounts> {
  const [row] = await getDb()
    .select({
      open: sql<number>`count(*) filter (where ${customerTasks.status} = 'open')`.mapWith(Number),
      overdue: sql<number>`count(*) filter (where ${customerTasks.status} = 'open' and ${customerTasks.dueOn} < ${today})`.mapWith(Number),
      dueToday: sql<number>`count(*) filter (where ${customerTasks.status} = 'open' and ${customerTasks.dueOn} = ${today})`.mapWith(Number),
      doneRecently: sql<number>`count(*) filter (where ${customerTasks.status} = 'done' and ${customerTasks.doneAt} >= now() - interval '30 days')`.mapWith(
        Number,
      ),
    })
    .from(customerTasks)
    .where(scope);
  return { open: row?.open ?? 0, overdue: row?.overdue ?? 0, dueToday: row?.dueToday ?? 0, doneRecently: row?.doneRecently ?? 0 };
}

/** The dashboard's "My tasks": the viewer's open tasks, soonest first, and how many are late or due today. */
export async function myOpenTasks(userId: string, today: string, limit = 5): Promise<{ rows: CustomerTaskView[]; open: number; overdue: number; dueToday: number }> {
  const viewer: TaskViewer = { userId, permissions: [], scope: { locationIds: [], registerIds: [] } };
  const mine = and(eq(customerTasks.assignedTo, userId), eq(customerTasks.status, "open"));
  const [rows, counts] = await Promise.all([
    viewQuery()
      .where(mine)
      .orderBy(asc(customerTasks.dueOn), desc(customerTasks.createdAt), desc(customerTasks._id))
      .limit(limit),
    taskCounts(eq(customerTasks.assignedTo, userId), today),
  ]);
  return { rows: rows.map((row) => toView(row, viewer)), open: counts.open, overdue: counts.overdue, dueToday: counts.dueToday };
}

export interface NewTaskInput {
  customerId: string;
  title: string;
  note?: string | null;
  dueOn: string;
  /** Absent: the viewer. Someone else needs `customers.edit`. */
  assignedTo?: string | null;
}

/** A task made by hand on the customer's page (`manual`), signed by the viewer. */
export async function createManualTask(viewer: TaskViewer, input: NewTaskInput, auditContext: AuditContext): Promise<CustomerTaskView> {
  const assignedTo = input.assignedTo || viewer.userId;
  if (assignedTo !== viewer.userId && !canAssignTasks(viewer.permissions)) {
    throw new AuthorizationError("Only someone who may change customers gives a follow-up to someone else");
  }
  const result = await withTransaction("customerTask.create", (tx) =>
    createCustomerTask(tx, {
      customerId: input.customerId,
      title: input.title,
      note: input.note,
      dueOn: input.dueOn,
      assignedTo,
      source: "manual",
      actor: { userId: viewer.userId, audit: auditContext },
    }),
  );
  if (!result) throw new ValidationError({ assignedTo: ["Nobody at the customer's branch can take this task"] });
  return (await findTask(result.task._id, viewer))!;
}

async function findTask(id: string, viewer: TaskViewer): Promise<CustomerTaskView | null> {
  const [row] = await viewQuery().where(eq(customerTasks._id, id)).limit(1);
  return row ? toView(row, viewer) : null;
}

/**
 * Marks an open task done or cancels it: the one it is given to, or someone
 * with `customers.edit` at its branch. A task already closed is a 409.
 */
export async function closeCustomerTask(
  viewer: TaskViewer,
  taskId: string,
  status: Exclude<CustomerTaskStatus, "open">,
  auditContext: AuditContext,
): Promise<CustomerTaskView> {
  if (!isValidId(taskId)) throw new NotFoundError("Follow-up");
  const db = getDb();
  const [task] = await db.select().from(customerTasks).where(eq(customerTasks._id, taskId)).limit(1);
  if (!task) throw new NotFoundError("Follow-up");
  if (!mayClose(task, viewer)) {
    if (task.assignedTo !== viewer.userId && !canAssignTasks(viewer.permissions)) throw new NotFoundError("Follow-up");
    throw new AuthorizationError("This follow-up is at a branch you do not work at");
  }
  const now = new Date();
  const [updated] = await db
    .update(customerTasks)
    .set({ status, doneAt: status === "done" ? now : null, updatedAt: now })
    .where(and(eq(customerTasks._id, taskId), eq(customerTasks.status, "open")))
    .returning();
  if (!updated) throw new ConflictError(task.status === "done" ? "This follow-up is already done" : "This follow-up was already closed");

  await audit(auditContext, {
    action: "UPDATE",
    resource: "customerTask",
    resourceId: updated._id,
    resourceName: updated.title,
    changes: {
      before: { status: task.status },
      after: { status: updated.status },
      fields: ["status"],
      summary: status === "done" ? `Follow-up task "${updated.title}" marked done` : `Follow-up task "${updated.title}" cancelled`,
    },
    metadata: { customerId: updated.customerId },
  });
  return (await findTask(updated._id, viewer))!;
}

/**
 * Who a task for this customer can be given to: everyone active who sees
 * customers and works at the customer's branch (`createCustomerTask` takes
 * no one else), the viewer first.
 */
export async function taskAssignees(viewer: TaskViewer, customerId: string): Promise<Array<{ id: string; name: string; isSelf: boolean }>> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer");
  const [customer] = await getDb()
    .select({ locationId: customers.createdLocationId })
    .from(customers)
    .where(eq(customers._id, customerId))
    .limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const people = await staffRecipients({ permission: "customers.view", locationId: customer.locationId ?? null });
  const options = people.flatMap((person) =>
    person.userId ? [{ id: person.userId, name: person.name || person.email || "—", isSelf: person.userId === viewer.userId }] : [],
  );
  if (!canAssignTasks(viewer.permissions)) return options.filter((option) => option.isSelf);
  return [...options.filter((option) => option.isSelf), ...options.filter((option) => !option.isSelf)];
}
