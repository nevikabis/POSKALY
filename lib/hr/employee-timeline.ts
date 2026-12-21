import "server-only";

import { and, desc, eq, lt, or, sql, type SQL } from "drizzle-orm";
import * as z from "zod";
import type { AuditAction, AuditResource } from "@/config/audit.config";
import type { SummaryValues } from "@/lib/activity-log/summary";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { getDb } from "@/lib/pg/client";
import {
  auditLogs,
  employeeAdvances,
  employeeDocuments,
  employeeNotes,
  hrLeaveRequests,
  hrShifts,
  hrShiftSwaps,
  hrTimeEntries,
  users,
} from "@/lib/pg/schema";

/**
 * An employee's timeline (docs/HRM_PLAN.md §4.13, HRM-011): the activity
 * log's entries about them, newest first. It reads what the HR services
 * already write: their file, notes, documents, hours, shifts, swaps, leave,
 * and, when they have a login, that login's entries on the Team page.
 *
 * What a viewer may not see stays out, as on the file: documents, warnings
 * and reviews take `hr.view_private`; pay lines and advances `hr.view_pay`.
 * The entries never hold pay amounts (P34), only that something changed.
 */

export const TimelineQuerySchema = z.object({
  /** The last entry already shown, "<ISO time>|<id>": the next page starts after it. */
  before: z.string().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

export interface TimelineEntry {
  id: string;
  createdAt: string;
  action: AuditAction;
  resource: AuditResource;
  resourceId: string | null;
  resourceName: string | null;
  summary: string | null;
  summaryKey: string | null;
  summaryValues: SummaryValues | null;
  fields: string[] | null;
  byName: string | null;
  success: boolean;
}

export interface Timeline {
  entries: TimelineEntry[];
  /** Pass as `before` for the page after; null at the end. */
  next: string | null;
}

/** `resource_id in (select id from <table> where <condition>)`. */
function idsOf(resource: AuditResource, select: SQL): SQL {
  return and(eq(auditLogs.resource, resource), sql`${auditLogs.resourceId} in (${select})`)!;
}

function cursorOf(value: string | undefined): { at: Date; id: string } | null {
  if (!value) return null;
  const [at, id] = value.split("|");
  const instant = at ? new Date(at) : null;
  if (!instant || Number.isNaN(instant.getTime()) || !id) return null;
  return { at: instant, id };
}

/** One page of the timeline. */
export async function employeeTimeline(actor: HrActor, employeeId: string, query: { before?: string; limit?: number } = {}): Promise<Timeline> {
  const employee = await loadVisibleEmployee(actor, employeeId);
  const id = employee.id;
  const seesPrivate = hrCan(actor, "hr.view_private");
  const seesPay = hrCan(actor, "hr.view_pay");
  const about: SQL[] = [
    and(eq(auditLogs.resource, "employee"), eq(auditLogs.resourceId, id))!,
    and(eq(auditLogs.resource, "leaveBalance"), eq(auditLogs.resourceId, id))!,
    idsOf(
      "employeeNote",
      sql`select ${employeeNotes._id} from ${employeeNotes} where ${employeeNotes.employeeId} = ${id}${seesPrivate ? sql`` : sql` and ${employeeNotes.kind} not in ('warning', 'review')`}`,
    ),
    idsOf("timeEntry", sql`select ${hrTimeEntries._id} from ${hrTimeEntries} where ${hrTimeEntries.employeeId} = ${id}`),
    and(eq(auditLogs.resource, "timesheet"), sql`${auditLogs.metadata}->>'employeeId' = ${id}`)!,
    idsOf("leaveRequest", sql`select ${hrLeaveRequests._id} from ${hrLeaveRequests} where ${hrLeaveRequests.employeeId} = ${id}`),
    idsOf("hrShift", sql`select ${hrShifts._id} from ${hrShifts} where ${hrShifts.employeeId} = ${id}`),
    idsOf(
      "shiftSwap",
      sql`select ${hrShiftSwaps._id} from ${hrShiftSwaps} where ${hrShiftSwaps.fromEmployeeId} = ${id} or ${hrShiftSwaps.toEmployeeId} = ${id}`,
    ),
  ];
  if (seesPrivate) {
    about.push(idsOf("employeeDocument", sql`select ${employeeDocuments._id} from ${employeeDocuments} where ${employeeDocuments.employeeId} = ${id}`));
  }
  if (seesPay) {
    about.push(and(eq(auditLogs.resource, "employeePay"), eq(auditLogs.resourceId, id))!);
    about.push(idsOf("employeeAdvance", sql`select ${employeeAdvances._id} from ${employeeAdvances} where ${employeeAdvances.employeeId} = ${id}`));
  }
  // Their login's own entries on the Team page (changes to the account, not what the account did).
  if (employee.userId) about.push(and(eq(auditLogs.resource, "user"), eq(auditLogs.resourceId, employee.userId))!);

  const limit = query.limit ?? 30;
  const cursor = cursorOf(query.before);
  // The cursor carries milliseconds; the column holds microseconds. Order and compare on the same grain.
  const at = sql<Date>`date_trunc('milliseconds', ${auditLogs.createdAt})`;
  const rows = await getDb()
    .select({
      id: auditLogs._id,
      createdAt: auditLogs.createdAt,
      action: auditLogs.action,
      resource: auditLogs.resource,
      resourceId: auditLogs.resourceId,
      resourceName: auditLogs.resourceName,
      summary: auditLogs.changesSummary,
      summaryKey: auditLogs.changesSummaryKey,
      summaryValues: auditLogs.changesSummaryValues,
      fields: auditLogs.changesFields,
      success: auditLogs.success,
      userEmail: auditLogs.userEmail,
      userName: users.name,
    })
    .from(auditLogs)
    .leftJoin(users, eq(users.id, auditLogs.userId))
    .where(
      and(
        or(...about),
        cursor ? or(sql`${at} < ${cursor.at}`, and(sql`${at} = ${cursor.at}`, lt(auditLogs._id, cursor.id))) : undefined,
      ),
    )
    .orderBy(desc(at), desc(auditLogs._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    entries: page.map((row) => ({
      id: row.id,
      createdAt: row.createdAt.toISOString(),
      action: row.action,
      resource: row.resource,
      resourceId: row.resourceId ?? null,
      resourceName: row.resourceName ?? null,
      summary: row.summary ?? null,
      summaryKey: row.summaryKey ?? null,
      summaryValues: row.summaryValues ?? null,
      fields: row.fields ?? null,
      byName: row.userName || row.userEmail || null,
      success: row.success !== false,
    })),
    next: rows.length > limit && last ? `${last.createdAt.toISOString()}|${last.id}` : null,
  };
}
