import { and, asc, count, desc, eq, gte, inArray, lte, or, sql, type SQL } from "drizzle-orm";
import { byBytes, containsText } from "@/lib/access/pg-helpers";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { dateFilterDays } from "@/lib/dates/date-filter";
import { businessDay, dayEnd, dayStart, resolveTimeZone } from "@/lib/dates/business-time";
import { getDb } from "@/lib/pg/client";
import {
  auditLogs,
  goodsReceipts,
  products,
  purchaseOrders,
  purchaseReturns,
  stockAdjustments,
  stockCounts,
  supplierBills,
  users,
} from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";
import {
  ACTIVITY_LOG_DEFAULT_WINDOW_DAYS,
  type ActivityLogQuery,
} from "@/lib/activity-log/query";
import type { RecordKind } from "@/lib/activity-log/resource-links";
import type { SummaryValues } from "@/lib/activity-log/summary";
import type { AuditAction, AuditResource } from "@/config/audit.config";

/**
 * The Activity Log's reads, for the page and its API routes: the endpoint and
 * the rendered page call the same function, so they cannot answer the same
 * query string differently.
 *
 * One business, one log: whoever holds `activity.view` reads all of it. The
 * rows carry no branch, so there is no branch scope to apply.
 */

/** A list row. Plain values only: it crosses the server → client boundary as is. */
export interface ActivityLogRow {
  _id: string;
  createdAt: string;
  action: AuditAction;
  resource: AuditResource;
  resourceId?: string;
  resourceName?: string;
  /**
   * Which kind of document a shared resource names: `purchase` covers orders,
   * bills, receipts and returns, `inventory` adjustments, counts and a
   * product's stock. Looked up by id, so the row can link to the right page.
   */
  recordKind?: RecordKind;
  userId?: string;
  /** The actor's name today, when the account still exists. */
  userName?: string;
  userEmail?: string;
  userRole?: string;
  /** `changes.summary`: one full sentence in English, as recorded. */
  summary?: string;
  /** The summary as a message, when its writer named one: what the list shows. */
  summaryKey?: string;
  summaryValues?: SummaryValues;
  fields?: string[];
  ip?: string;
  success: boolean;
  errorMessage?: string;
}

/** One entry in full: a row plus its before/after values and request details. */
export interface ActivityLogEntry extends ActivityLogRow {
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  userAgent?: string;
  /** The whole free-form `metadata`: method, path, request id, and whatever the event recorded. */
  metadata?: Record<string, unknown>;
}

/** A person the list can be narrowed to: the person picker's options. */
export interface ActivityLogPerson {
  userId: string;
  name: string;
  email?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const OBJECT_ID = /^[0-9a-f]{24}$/i;

/**
 * The window a query reads: picked, named, `all`, or — by default — the last 30 days.
 *
 * Days are the business's (`settings.general.timezone`): "today" for a shop in
 * Dhaka starts at its own midnight, not at 06:00 there when UTC's day turns.
 */
export function activityLogDateWindow(
  date: string | undefined,
  now: Date = new Date(),
  timeZone = "UTC",
): { from?: Date; to?: Date } {
  if (date === "all") return {};
  const days = dateFilterDays(date, businessDay(now, timeZone));
  if (days) return { from: dayStart(days.from, timeZone), to: dayEnd(days.to, timeZone) };
  return {
    from: new Date(now.getTime() - ACTIVITY_LOG_DEFAULT_WINDOW_DAYS * DAY_MS),
  };
}

/** What a query narrows the log to; an absent key narrows nothing. */
export interface ActivityLogFilter {
  from?: Date;
  to?: Date;
  action?: AuditAction;
  resource?: AuditResource;
  resourceId?: string;
  success?: boolean;
  userId?: string;
  /** Read in the summary, the record's name and the actor's email, as literal text, ignoring case. */
  search?: string;
}

/**
 * The filter for a query. Pure, so the rules are testable without a
 * database; `activityLogConditions` turns it into SQL.
 */
export function buildActivityLogFilter(
  query: Pick<
    ActivityLogQuery,
    "date" | "search" | "actor" | "action" | "resource" | "resourceId" | "outcome"
  >,
  now: Date = new Date(),
  timeZone = "UTC",
): ActivityLogFilter {
  const filter: ActivityLogFilter = {};
  const window = activityLogDateWindow(query.date, now, timeZone);
  if (window.from) filter.from = window.from;
  if (window.to) filter.to = window.to;
  if (query.action) filter.action = query.action;
  if (query.resource) filter.resource = query.resource;
  if (query.resourceId) filter.resourceId = query.resourceId;
  if (query.outcome) filter.success = query.outcome === "success";
  if (query.actor) filter.userId = query.actor;
  if (query.search) filter.search = query.search;
  return filter;
}

/** The filter as conditions on `audit_logs`. */
export function activityLogConditions(filter: ActivityLogFilter): SQL[] {
  const conditions: SQL[] = [];
  if (filter.from) conditions.push(gte(auditLogs.createdAt, filter.from));
  if (filter.to) conditions.push(lte(auditLogs.createdAt, filter.to));
  if (filter.action) conditions.push(eq(auditLogs.action, filter.action));
  if (filter.resource) conditions.push(eq(auditLogs.resource, filter.resource));
  if (filter.resourceId) conditions.push(eq(auditLogs.resourceId, filter.resourceId));
  if (filter.success !== undefined) conditions.push(eq(auditLogs.success, filter.success));
  if (filter.userId) conditions.push(eq(auditLogs.userId, filter.userId));
  if (filter.search) {
    conditions.push(
      or(
        containsText(auditLogs.changesSummary, filter.search),
        containsText(auditLogs.resourceName, filter.search),
        containsText(auditLogs.userEmail, filter.search),
      )!,
    );
  }
  return conditions;
}

interface AuditLogLeanRow {
  _id: string;
  action: AuditAction;
  resource: AuditResource;
  resourceId?: string | null;
  resourceName?: string | null;
  userId?: string | null;
  userEmail?: string | null;
  userRole?: string | null;
  success?: boolean;
  errorMessage?: string | null;
  createdAt: Date;
  summary?: string | null;
  summaryKey?: string | null;
  summaryValues?: SummaryValues | null;
  fields?: string[] | null;
  /** `metadata.ip` alone, for a list row. */
  ip?: unknown;
}

/** Everything the list shows, and not `changes.before`/`after`: only the detail loads those. */
const LIST_COLUMNS = {
  _id: auditLogs._id,
  action: auditLogs.action,
  resource: auditLogs.resource,
  resourceId: auditLogs.resourceId,
  resourceName: auditLogs.resourceName,
  userId: auditLogs.userId,
  userEmail: auditLogs.userEmail,
  userRole: auditLogs.userRole,
  success: auditLogs.success,
  errorMessage: auditLogs.errorMessage,
  createdAt: auditLogs.createdAt,
  summary: auditLogs.changesSummary,
  summaryKey: auditLogs.changesSummaryKey,
  summaryValues: auditLogs.changesSummaryValues,
  fields: auditLogs.changesFields,
  ip: sql<unknown>`${auditLogs.metadata} -> 'ip'`,
};

type IdTable =
  | typeof purchaseOrders
  | typeof supplierBills
  | typeof goodsReceipts
  | typeof purchaseReturns
  | typeof stockAdjustments
  | typeof stockCounts
  | typeof products;

/**
 * Where the documents behind a shared resource live. A row names one of them
 * by id; the table that holds the id says which page it opens.
 */
const RECORD_KIND_SOURCES: Partial<Record<AuditResource, Array<{ kind: RecordKind; table: IdTable }>>> = {
  purchase: [
    { kind: "purchaseOrder", table: purchaseOrders },
    { kind: "supplierBill", table: supplierBills },
    { kind: "goodsReceipt", table: goodsReceipts },
    { kind: "purchaseReturn", table: purchaseReturns },
  ],
  inventory: [
    { kind: "stockAdjustment", table: stockAdjustments },
    { kind: "stockCount", table: stockCounts },
    // A reorder-point change names the product itself.
    { kind: "product", table: products },
  ],
};

const kindKey = (resource: string, id: string) => `${resource}:${id}`;

/** The document kind of each shared-resource row that still exists, in one query per table. */
async function loadRecordKinds(rows: AuditLogLeanRow[]): Promise<Map<string, RecordKind>> {
  const ids = new Map<AuditResource, Set<string>>();
  for (const row of rows) {
    if (!RECORD_KIND_SOURCES[row.resource] || row.action === "DELETE") continue;
    if (!row.resourceId || !OBJECT_ID.test(row.resourceId)) continue;
    const set = ids.get(row.resource) ?? new Set<string>();
    set.add(row.resourceId);
    ids.set(row.resource, set);
  }

  const lookups: Array<Promise<Array<[string, RecordKind]>>> = [];
  for (const [resource, set] of ids) {
    const list = [...set];
    for (const source of RECORD_KIND_SOURCES[resource] ?? []) {
      lookups.push(
        getDb()
          .select({ _id: source.table._id })
          .from(source.table)
          .where(inArray(source.table._id, list))
          .then((docs) => docs.map((doc): [string, RecordKind] => [kindKey(resource, doc._id), source.kind])),
      );
    }
  }
  return new Map((await Promise.all(lookups)).flat());
}

/** Today's names of the people who acted, in one query. */
async function loadUserNames(rows: AuditLogLeanRow[]): Promise<Map<string, string>> {
  const ids = [
    ...new Set(
      rows.flatMap((row) => {
        const id = row.userId ? String(row.userId) : "";
        return OBJECT_ID.test(id) ? [id] : [];
      }),
    ),
  ];
  if (ids.length === 0) return new Map();
  const found = await getDb().select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, ids));
  return new Map(found.flatMap((user) => (user.name ? [[user.id, user.name] as [string, string]] : [])));
}

interface RowContext {
  kinds: Map<string, RecordKind>;
  names: Map<string, string>;
}

async function loadRowContext(rows: AuditLogLeanRow[]): Promise<RowContext> {
  const [kinds, names] = await Promise.all([loadRecordKinds(rows), loadUserNames(rows)]);
  return { kinds, names };
}

function toRow(row: AuditLogLeanRow, context: RowContext): ActivityLogRow {
  const userId = row.userId ? String(row.userId) : undefined;
  return {
    _id: row._id,
    createdAt: row.createdAt.toISOString(),
    action: row.action,
    resource: row.resource,
    resourceId: row.resourceId ?? undefined,
    resourceName: row.resourceName ?? undefined,
    recordKind: row.resourceId
      ? context.kinds.get(kindKey(row.resource, row.resourceId))
      : undefined,
    userId,
    userName: userId ? context.names.get(userId) : undefined,
    userEmail: row.userEmail ?? undefined,
    userRole: row.userRole ?? undefined,
    summary: row.summary ?? undefined,
    summaryKey: row.summaryKey ?? undefined,
    summaryValues: row.summaryValues ?? undefined,
    fields: row.fields ?? undefined,
    ip: typeof row.ip === "string" ? row.ip : undefined,
    success: row.success !== false,
    errorMessage: row.errorMessage ?? undefined,
  };
}

export type ActivityLogListQuery = Pick<
  ActivityLogQuery,
  "page" | "limit" | "date" | "search" | "actor" | "action" | "resource" | "resourceId" | "outcome"
>;

/** The business's clock: its timezone, and the business day `now` falls on. */
export interface ActivityLogClock {
  timeZone: string;
  today: string;
}

export async function fetchActivityLogClock(now: Date = new Date()): Promise<ActivityLogClock> {
  const settings = await getSettingsLean();
  const timeZone = resolveTimeZone(settings.general?.timezone);
  return { timeZone, today: businessDay(now, timeZone) };
}

export async function fetchActivityLogList(
  query: ActivityLogListQuery,
  now: Date = new Date(),
  timeZone?: string,
): Promise<ListResult<ActivityLogRow>> {
  const { page, limit } = query;
  const zone = timeZone ?? (await fetchActivityLogClock(now)).timeZone;
  const where = and(...activityLogConditions(buildActivityLogFilter(query, now, zone)));

  const [rows, [counted]] = await Promise.all([
    getDb()
      .select(LIST_COLUMNS)
      .from(auditLogs)
      .where(where)
      // `id` breaks the ties between rows written in the same millisecond. The
      // indexes end in it too, so this stays an index walk and not a sort.
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs._id))
      .offset((page - 1) * limit)
      .limit(limit),
    getDb().select({ count: count() }).from(auditLogs).where(where),
  ]);

  const context = await loadRowContext(rows);
  return listResult(
    rows.map((row) => toRow(row, context)),
    page,
    limit,
    counted?.count ?? 0,
  );
}

/** One entry in full, or null when it does not exist. */
export async function fetchActivityLogEntry(id: string): Promise<ActivityLogEntry | null> {
  if (!OBJECT_ID.test(id)) return null;

  const [row] = await getDb()
    .select({
      ...LIST_COLUMNS,
      before: auditLogs.changesBefore,
      after: auditLogs.changesAfter,
      metadata: auditLogs.metadata,
    })
    .from(auditLogs)
    .where(eq(auditLogs._id, id))
    .limit(1);
  if (!row) return null;

  const context = await loadRowContext([row]);
  const metadata = row.metadata ?? {};
  return {
    ...toRow(row, context),
    before: row.before ?? undefined,
    after: row.after ?? undefined,
    userAgent: typeof metadata.userAgent === "string" ? metadata.userAgent : undefined,
    metadata,
  };
}

/** The most people the person picker offers. */
const PEOPLE_LIMIT = 500;

/**
 * Everyone with an account, for the person picker, by name. A person whose
 * account was deleted is still found by the search box: their rows kept the
 * email.
 */
export async function fetchActivityLogPeople(): Promise<ActivityLogPerson[]> {
  const found = await getDb()
    .select({ id: users.id, name: users.name, email: users.email })
    .from(users)
    .orderBy(asc(byBytes(users.name)))
    .limit(PEOPLE_LIMIT);
  return found.map((user) => ({
    userId: user.id,
    name: user.name || user.email || "",
    email: user.email,
  }));
}
