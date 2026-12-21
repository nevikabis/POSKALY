import "server-only";

import { and, asc, eq, gte, inArray, lte } from "drizzle-orm";
import { ApiError, AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { isDay } from "@/lib/dates/business-time";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { ATTENDANCE_WAIVER_KINDS, type AttendanceWaiverKind } from "@/lib/hr/hr-values";
import { employeesInScope } from "@/lib/hr/leave-requests";
import { isValidId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employees, hrAttendanceWaivers, payRunLines, payRuns } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * Forgiven days (docs/HRM2_PLAN.md Q13, §4.4): a manager (`hr.manage_attendance`)
 * forgives a day someone came late, left early or was absent, with a reason.
 *
 * - The time entries never change (P12): the day still shows late or absent
 *   on the timesheet and in the reports, marked forgiven.
 * - Pay reads them through the attendance rules for pay (lib/hr/payable-time.ts),
 *   only while the late rule is switched on: a forgiven day is left out of the
 *   late and early deductions and of the absence deduction.
 * - A day an approved pay run paid is never forgiven or taken back, as its
 *   hours are locked (P16): a correction goes on the next run as a line.
 * - One per person, day and kind; forgiving it again answers the one there.
 * - The activity log names the person, the day and the reason, never an amount.
 */

export const WAIVER_REASON_MAX = 500;

export const WAIVER_LOCKED_MESSAGE = "This day is in an approved pay run: it cannot be forgiven or taken back now";

export interface AttendanceWaiverView {
  id: string;
  employeeId: string;
  day: string;
  kind: AttendanceWaiverKind;
  reason: string;
  by: string | null;
  at: string;
}

/** What the timesheet shows of forgiven days: the period's, and the approved runs that lock days of it. */
export interface TimesheetWaivers {
  items: AttendanceWaiverView[];
  locked: Array<{ from: string; to: string; number: string }>;
}

const viewOf = (row: typeof hrAttendanceWaivers.$inferSelect): AttendanceWaiverView => ({
  id: row._id,
  employeeId: row.employeeId,
  day: row.day,
  kind: row.kind,
  reason: row.reason,
  by: row.byName ?? null,
  at: row.createdAt.toISOString(),
});

const KIND_WORDS: Record<AttendanceWaiverKind, string> = { late: "coming late", early: "leaving early", absent: "being absent" };

/** The key a forgiven day is found by in `waivedDaysFor`. */
export const waiverKey = (employeeId: string, day: string, kind: AttendanceWaiverKind) => `${employeeId}|${day}|${kind}`;

/** Every forgiven day of these people from `from` to `to`, as `waiverKey`s. */
export async function waivedDaysFor(executor: Executor, employeeIds: readonly string[], from: string, to: string): Promise<Set<string>> {
  const ids = [...new Set(employeeIds.filter(isValidId))];
  if (ids.length === 0) return new Set();
  const rows = await executor
    .select({ employeeId: hrAttendanceWaivers.employeeId, day: hrAttendanceWaivers.day, kind: hrAttendanceWaivers.kind })
    .from(hrAttendanceWaivers)
    .where(and(inArray(hrAttendanceWaivers.employeeId, ids), gte(hrAttendanceWaivers.day, from), lte(hrAttendanceWaivers.day, to)));
  return new Set(rows.map((row) => waiverKey(row.employeeId, row.day, row.kind)));
}

/** The approved runs that paid someone in `from`–`to`: their days cannot be forgiven. */
async function lockedRuns(executor: Executor, employeeId: string, from: string, to: string) {
  return executor
    .select({ from: payRuns.periodStart, to: payRuns.periodEnd, number: payRuns.number })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        eq(payRunLines.employeeId, employeeId),
        eq(payRunLines.active, true),
        inArray(payRuns.status, ["approved", "part_paid", "paid"]),
        lte(payRuns.periodStart, to),
        gte(payRuns.periodEnd, from),
      ),
    )
    .orderBy(asc(payRuns.periodStart));
}

/** One person's forgiven days in a period, for their timesheet. */
export async function timesheetWaivers(executor: Executor, employeeId: string, from: string, to: string): Promise<TimesheetWaivers> {
  const [rows, locked] = await Promise.all([
    executor
      .select()
      .from(hrAttendanceWaivers)
      .where(and(eq(hrAttendanceWaivers.employeeId, employeeId), gte(hrAttendanceWaivers.day, from), lte(hrAttendanceWaivers.day, to)))
      .orderBy(asc(hrAttendanceWaivers.day), asc(hrAttendanceWaivers.kind)),
    lockedRuns(executor, employeeId, from, to),
  ]);
  return { items: rows.map(viewOf), locked };
}

function lockedError(number: string): ApiError {
  const error = new ApiError(WAIVER_LOCKED_MESSAGE, 409, "WAIVER_LOCKED");
  error.details = { payRun: number };
  return error;
}

function assertCanWaive(actor: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(actor, "hr.manage_attendance")) throw new AuthorizationError("You cannot forgive attendance");
}

async function personInScope(actor: Pick<HrActor, "scope">, employeeId: string) {
  if (!isValidId(employeeId)) throw new NotFoundError("Employee");
  const [person] = await getDb()
    .select({ _id: employees._id, name: employees.name, code: employees.code, hireDate: employees.hireDate, endDate: employees.endDate })
    .from(employees)
    .where(and(eq(employees._id, employeeId), employeesInScope(actor.scope)))
    .limit(1);
  if (!person) throw new NotFoundError("Employee");
  return person;
}

export interface WaiveInput {
  employeeId: string;
  day: string;
  kind: AttendanceWaiverKind;
  reason: string;
}

/** Forgives a day (Q13): the reason is required; a day an approved pay run paid is refused (409 `WAIVER_LOCKED`). */
export async function waiveAttendanceDay(actor: HrActor, input: WaiveInput): Promise<AttendanceWaiverView> {
  assertCanWaive(actor);
  if (!isDay(input.day)) throw new ValidationError({ day: ["Choose the day"] });
  if (!(ATTENDANCE_WAIVER_KINDS as readonly string[]).includes(input.kind)) throw new ValidationError({ kind: ["Choose what is forgiven"] });
  const reason = String(input.reason ?? "").trim().slice(0, WAIVER_REASON_MAX);
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  const person = await personInScope(actor, input.employeeId);
  if (input.day < person.hireDate || (person.endDate && input.day > person.endDate)) throw new ValidationError({ day: ["They did not work here that day"] });
  const db = getDb();
  const [lock] = await lockedRuns(db, person._id, input.day, input.day);
  if (lock) throw lockedError(lock.number);

  const [inserted] = await db
    .insert(hrAttendanceWaivers)
    .values({ employeeId: person._id, day: input.day, kind: input.kind, reason, byUserId: actor.id, byName: actor.name })
    .onConflictDoNothing()
    .returning();
  if (!inserted) {
    const [existing] = await db
      .select()
      .from(hrAttendanceWaivers)
      .where(and(eq(hrAttendanceWaivers.employeeId, person._id), eq(hrAttendanceWaivers.day, input.day), eq(hrAttendanceWaivers.kind, input.kind)))
      .limit(1);
    return viewOf(existing!);
  }
  await audit(actor.audit, {
    action: "CREATE",
    resource: "attendanceWaiver",
    resourceId: inserted._id,
    resourceName: `${person.name} (${person.code})`,
    changes: { summary: `Forgave ${person.name} ${KIND_WORDS[input.kind]} on ${input.day}: ${reason}`, after: { employee: person.code, day: input.day, kind: input.kind, reason } },
  });
  return viewOf(inserted);
}

/** Takes a forgiven day back; not on a day an approved pay run paid. */
export async function removeAttendanceWaiver(actor: HrActor, id: string): Promise<void> {
  assertCanWaive(actor);
  if (!isValidId(id)) throw new NotFoundError("Forgiven day");
  const db = getDb();
  const [row] = await db.select().from(hrAttendanceWaivers).where(eq(hrAttendanceWaivers._id, id)).limit(1);
  if (!row) throw new NotFoundError("Forgiven day");
  const person = await personInScope(actor, row.employeeId);
  const [lock] = await lockedRuns(db, person._id, row.day, row.day);
  if (lock) throw lockedError(lock.number);
  const [removed] = await db.delete(hrAttendanceWaivers).where(eq(hrAttendanceWaivers._id, id)).returning({ id: hrAttendanceWaivers._id });
  if (!removed) return;
  await audit(actor.audit, {
    action: "DELETE",
    resource: "attendanceWaiver",
    resourceId: row._id,
    resourceName: `${person.name} (${person.code})`,
    changes: { summary: `Took back forgiving ${person.name} ${KIND_WORDS[row.kind]} on ${row.day}`, before: { employee: person.code, day: row.day, kind: row.kind } },
  });
}
