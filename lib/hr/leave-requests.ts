import "server-only";

import { and, asc, desc, eq, exists, gte, ilike, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { ApiError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { likeContains } from "@/lib/api/validate";
import type { AccountingViewer } from "@/lib/accounting/accounting-actor";
import { audit } from "@/lib/audit";
import {
  announceApprovalStarted,
  approvalsOnFor,
  approvalStateFor,
  closeOpenApprovals,
  decideApproval,
  pendingStepOf,
  startApproval,
  type ApprovalStarted,
  type ApprovalState,
  type MarkSteps,
} from "@/lib/hr/approvals";
import { addDays, businessDay, monthDays } from "@/lib/dates/business-time";
import { dateFilterDays } from "@/lib/dates/date-filter";
import { holidayDaysFor, holidaysBetween } from "@/lib/hr/holidays";
import { notifyLeaveDecided, notifyLeaveRequested, notifyShiftChanged } from "@/lib/hr/hr-notices";
import { branchTimeZones, businessTimeZone } from "@/lib/hr/hr-time-server";
import type { HrColour, LeaveRequestStatus } from "@/lib/hr/hr-values";
import {
  emptyFigures,
  ensureLeaveGrants,
  leavePeople,
  leavePerson,
  leaveYearRuleOf,
  ledgerFigures,
  lockEmployees,
  postLeaveEntry,
  stillToAccrue,
  todayOf,
  yearSums,
  type LeavePerson,
  type LeaveYearFigures,
} from "@/lib/hr/leave-ledger";
import {
  countLeaveDays,
  employedOn,
  isLimited,
  leaveProblems,
  leaveYearOf,
  type LeaveProblem,
  type LeaveYear,
} from "@/lib/hr/leave-rules";
import type { LeaveAdjustInput, LeaveDecisionInput, LeaveRequestInput } from "@/lib/hr/leave-schemas";
import type { LeaveActor } from "@/lib/hr/leave-types";
import { isValidId, newId } from "@/lib/ids";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrLeaveLedger, hrLeaveRequests, hrLeaveTypes, hrShifts, locations, payRunLines, payRuns } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Leave requests (docs/HRM_PLAN.md P20–P22, §4.6): a manager enters one for
 * someone (an employee asks for their own from My work, W2-C), and someone
 * holding `hr.manage_leave` approves, refuses or cancels it.
 *
 * A request takes the person's working days only, holidays left out. It is
 * refused when it shares a day with another of theirs, falls in two leave
 * years, falls outside their employment, takes more than their balance (for a
 * type that may not go below zero), or touches a pay run already approved
 * (P16: what was paid stays as paid). Approving posts `taken`, cancelling an
 * approved request posts `cancel`, both through `postLeaveEntry` in the same
 * transaction as the status, so a balance is always its ledger's sum.
 *
 * Shifts in the leave (P21) are listed with the request; the approval can
 * cancel them in the same transaction, and their employees hear of it.
 *
 * A viewer kept to some branches sees and acts on the people whose home or
 * other branch is one of theirs.
 */

type Viewer = Pick<AccountingViewer, "scope" | "permissions" | "userId" | "name">;

/** The people a viewer may see: everyone, or those with a home or other branch in their scope. */
export function employeesInScope(scope: Viewer["scope"]): SQL | undefined {
  const ids = scope.locationIds;
  if (ids === null) return undefined;
  if (ids.length === 0) return sql`false`;
  return or(
    inArray(employees.homeLocationId, [...ids]),
    exists(
      getDb()
        .select({ one: sql`1` })
        .from(employeeLocations)
        .where(and(eq(employeeLocations.employeeId, employees._id), inArray(employeeLocations.locationId, [...ids]))),
    ),
  );
}

/** People at a branch: home there, or working there too. */
function employeesAt(locationId: string): SQL {
  return or(
    eq(employees.homeLocationId, locationId),
    exists(
      getDb()
        .select({ one: sql`1` })
        .from(employeeLocations)
        .where(and(eq(employeeLocations.employeeId, employees._id), eq(employeeLocations.locationId, locationId))),
    ),
  )!;
}

interface ScopedEmployee extends LeavePerson {
  name: string;
  code: string;
  status: "active" | "ended";
}

/** One person the viewer may see; 404 otherwise, so another branch's people are not even confirmed to exist. */
async function scopedEmployee(executor: Executor, employeeId: string, scope: Viewer["scope"]): Promise<ScopedEmployee> {
  if (!isValidId(employeeId)) throw new NotFoundError("Employee");
  const [row] = await executor
    .select({
      _id: employees._id,
      name: employees.name,
      code: employees.code,
      status: employees.status,
      homeLocationId: employees.homeLocationId,
      workDays: employees.workDays,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
    })
    .from(employees)
    .where(and(eq(employees._id, employeeId), employeesInScope(scope)))
    .limit(1);
  if (!row) throw new NotFoundError("Employee");
  return row;
}

async function leaveTypeRow(executor: Executor, id: string) {
  if (!isValidId(id)) throw new NotFoundError("Leave type");
  const [row] = await executor.select().from(hrLeaveTypes).where(eq(hrLeaveTypes._id, id)).limit(1);
  if (!row) throw new NotFoundError("Leave type");
  return row;
}

/** The number of an approved pay run that paid any of the person's days from `from` to `to`, or null (P16, P21). */
export async function payRunLockFor(executor: Executor, employeeId: string, from: string, to: string): Promise<string | null> {
  const [row] = await executor
    .select({ number: payRuns.number })
    .from(payRunLines)
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        eq(payRunLines.employeeId, employeeId),
        eq(payRunLines.active, true),
        inArray(payRuns.status, ["approved", "part_paid", "paid"]),
        // A bonus run (HRM2 E2) pays no days, so it locks none.
        eq(payRuns.kind, "regular"),
        lte(payRuns.periodStart, to),
        gte(payRuns.periodEnd, from),
      ),
    )
    .limit(1);
  return row?.number ?? null;
}

/** A shift that falls in a leave (P21): listed with the request, and cancellable from it. */
export interface LeaveShift {
  id: string;
  day: string;
  startsAt: string;
  endsAt: string;
  status: "draft" | "published";
  locationId: string;
  locationName: string | null;
  /** The branch's clock, to show the times on. */
  timeZone: string;
}

/** The person's shifts, not cancelled, that start on a day of the leave. */
export async function leaveShiftsFor(executor: Executor, employeeId: string, from: string, to: string): Promise<LeaveShift[]> {
  const rows = await executor
    .select({
      id: hrShifts._id,
      day: hrShifts.day,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      status: hrShifts.status,
      locationId: hrShifts.locationId,
      locationName: locations.name,
    })
    .from(hrShifts)
    .leftJoin(locations, eq(locations._id, hrShifts.locationId))
    .where(and(eq(hrShifts.employeeId, employeeId), gte(hrShifts.day, from), lte(hrShifts.day, to), ne(hrShifts.status, "cancelled")))
    .orderBy(asc(hrShifts.startsAt));
  const zones = await branchTimeZones(rows.map((row) => row.locationId));
  return rows.map((row) => ({
    ...row,
    timeZone: zones.get(row.locationId) ?? "UTC",
    status: row.status as "draft" | "published",
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
  }));
}

/** What a request would take and what stands in its way: what the preview shows and what create and approve refuse on. */
export interface LeaveCheck {
  days: number;
  year: LeaveYear;
  /** Unlimited types keep no balance: null. */
  balance: number | null;
  /** Grants and accruals still to come in the year by the leave's last day. */
  toAccrue: number;
  /** The balance after the leave, with what is still to come. */
  after: number | null;
  problems: LeaveProblem[];
  shifts: LeaveShift[];
}

interface CheckInput {
  employee: LeavePerson;
  leaveTypeId: string;
  fromDay: string;
  toDay: string;
  startsHalf: boolean;
  endsHalf: boolean;
  /** A request looked at again: left out of the overlap check. */
  requestId?: string;
}

async function checkLeave(executor: Executor, input: CheckInput, settings: Awaited<ReturnType<typeof getSettingsLean>>): Promise<LeaveCheck> {
  if (input.toDay < input.fromDay) throw new ValidationError({ toDay: ["The last day is before the first"] });
  const type = await leaveTypeRow(executor, input.leaveTypeId);
  const rule = leaveYearRuleOf(settings);
  const year = leaveYearOf(input.fromDay, rule, input.employee.hireDate);
  const holidays = await holidayDaysFor(executor, input.employee.homeLocationId, input.fromDay, input.toDay);
  const days = countLeaveDays({ ...input, from: input.fromDay, to: input.toDay, workDays: input.employee.workDays, holidays });

  const [overlap] = await executor
    .select({ count: sql<number>`count(*)::int` })
    .from(hrLeaveRequests)
    .where(
      and(
        eq(hrLeaveRequests.employeeId, input.employee._id),
        inArray(hrLeaveRequests.status, ["pending", "approved"]),
        lte(hrLeaveRequests.fromDay, input.toDay),
        gte(hrLeaveRequests.toDay, input.fromDay),
        input.requestId ? ne(hrLeaveRequests._id, input.requestId) : undefined,
      ),
    );

  const typeRule = {
    id: type._id,
    yearlyDays: type.yearlyDays,
    accrual: type.accrual,
    carryOverMaxDays: type.carryOverMaxDays,
    allowNegative: type.allowNegative,
  };
  const limited = isLimited(type);
  let balance: number | null = null;
  let toAccrue = 0;
  if (limited) {
    const sums = await yearSums(executor, [input.employee._id], [year.start]);
    balance = sums.get(`${input.employee._id}|${type._id}|${year.start}`) ?? 0;
    toAccrue = await stillToAccrue(executor, input.employee, typeRule, year, input.toDay);
  }
  const available = (balance ?? 0) + toAccrue;
  const problems = leaveProblems({
    days,
    type: { ...typeRule, documentAfterDays: type.documentAfterDays, isActive: type.isActive },
    available,
    overlapping: overlap?.count ?? 0,
    employedThroughout: employedOn(input.fromDay, input.employee) && employedOn(input.toDay, input.employee),
    crossesYear: input.toDay > year.end,
    lockedBy: await payRunLockFor(executor, input.employee._id, input.fromDay, input.toDay),
  });
  return {
    days,
    year,
    balance,
    toAccrue,
    after: limited ? available - days : null,
    problems,
    shifts: await leaveShiftsFor(executor, input.employee._id, input.fromDay, input.toDay),
  };
}

/** Refuses a check with a blocking problem: 409 with the problems for the screen to word. */
function assertNoBlocking(check: LeaveCheck): void {
  const blocking = check.problems.filter((problem) => problem.blocking);
  if (blocking.length === 0) return;
  const error = new ApiError(LEAVE_PROBLEM_MESSAGES[blocking[0]!.kind], 409, "LEAVE_REFUSED");
  error.details = { problems: blocking };
  throw error;
}

/** The English for each blocking problem: the API's message; the screens word them from `kind`. */
const LEAVE_PROBLEM_MESSAGES: Record<LeaveProblem["kind"], string> = {
  noWorkingDays: "Those days are not working days for them",
  overlap: "They already have leave on one of those days",
  notEnough: "That is more leave than they have left",
  belowZero: "That takes their balance below zero",
  documentNeeded: "A document is asked for leave this long",
  notEmployed: "They are not employed on all of those days",
  crossesYear: "The leave falls in two leave years; enter one request for each",
  payRunLocked: "A pay run already approved covers those days",
  inactiveType: "That leave type is switched off",
};

/** What a request would take, for the request dialog (GET /api/hr/leave/preview). */
export async function previewLeave(
  query: { employeeId: string; leaveTypeId: string; fromDay: string; toDay: string; startsHalf?: "0" | "1"; endsHalf?: "0" | "1"; requestId?: string },
  viewer: Viewer,
): Promise<LeaveCheck> {
  const settings = await getSettingsLean();
  const employee = await scopedEmployee(getDb(), query.employeeId, viewer.scope);
  await ensureLeaveGrants(employee._id, { day: query.fromDay, settings });
  return checkLeave(
    getDb(),
    {
      employee,
      leaveTypeId: query.leaveTypeId,
      fromDay: query.fromDay,
      toDay: query.toDay,
      startsHalf: query.startsHalf === "1",
      endsHalf: query.endsHalf === "1",
      requestId: query.requestId,
    },
    settings,
  );
}

/** A request as the lists and the dialogs show it. */
export interface LeaveRequestView {
  id: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  locationId: string;
  locationName: string | null;
  leaveTypeId: string;
  leaveTypeName: string;
  colour: HrColour;
  paid: boolean;
  fromDay: string;
  toDay: string;
  startsHalf: boolean;
  endsHalf: boolean;
  days: number;
  reason: string | null;
  status: LeaveRequestStatus;
  requestedByName: string | null;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionNote: string | null;
  createdAt: string;
  version: number;
  /** HRM2 (§4.3): the approval step it waits at and how many it has; null when it took no chain. */
  approvalStep: number | null;
  approvalSteps: number | null;
}

const REQUEST_VIEW = {
  id: hrLeaveRequests._id,
  employeeId: hrLeaveRequests.employeeId,
  employeeName: employees.name,
  employeeCode: employees.code,
  locationId: employees.homeLocationId,
  locationName: locations.name,
  leaveTypeId: hrLeaveRequests.leaveTypeId,
  leaveTypeName: hrLeaveTypes.name,
  colour: hrLeaveTypes.colour,
  paid: hrLeaveTypes.paid,
  fromDay: hrLeaveRequests.fromDay,
  toDay: hrLeaveRequests.toDay,
  startsHalf: hrLeaveRequests.startsHalf,
  endsHalf: hrLeaveRequests.endsHalf,
  days: hrLeaveRequests.days,
  reason: hrLeaveRequests.reason,
  status: hrLeaveRequests.status,
  requestedByName: hrLeaveRequests.requestedByName,
  decidedByName: hrLeaveRequests.decidedByName,
  decidedAt: hrLeaveRequests.decidedAt,
  decisionNote: hrLeaveRequests.decisionNote,
  createdAt: hrLeaveRequests.createdAt,
  version: hrLeaveRequests.version,
  approvalStep: hrLeaveRequests.approvalStep,
  approvalSteps: hrLeaveRequests.approvalSteps,
};

function requestQuery(executor: Executor, where: SQL | undefined) {
  return executor
    .select(REQUEST_VIEW)
    .from(hrLeaveRequests)
    .innerJoin(employees, eq(employees._id, hrLeaveRequests.employeeId))
    .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
    .leftJoin(locations, eq(locations._id, employees.homeLocationId))
    .where(where);
}

function toView(row: Awaited<ReturnType<typeof requestQuery>>[number]): LeaveRequestView {
  return { ...row, decidedAt: row.decidedAt?.toISOString() ?? null, createdAt: row.createdAt.toISOString() };
}

/** The most requests a list shows: the newest first. */
const LIST_LIMIT = 500;

/** Leave requests, newest leave first, by status, type, branch, person, the days they cover and a search on name or number. */
export async function listLeaveRequests(
  query: { status?: LeaveRequestStatus; type?: string; location?: string; employee?: string; date?: string; search?: string },
  viewer: Viewer,
): Promise<LeaveRequestView[]> {
  const today = businessDay(new Date(), await businessTimeZone());
  const range = dateFilterDays(query.date, today);
  const search = query.search?.trim();
  const rows = await requestQuery(
    getDb(),
    and(
      employeesInScope(viewer.scope),
      query.status ? eq(hrLeaveRequests.status, query.status) : undefined,
      query.type ? eq(hrLeaveRequests.leaveTypeId, query.type) : undefined,
      query.location ? employeesAt(query.location) : undefined,
      query.employee ? eq(hrLeaveRequests.employeeId, query.employee) : undefined,
      range ? and(lte(hrLeaveRequests.fromDay, range.to), gte(hrLeaveRequests.toDay, range.from)) : undefined,
      search ? or(ilike(employees.name, likeContains(search)), ilike(employees.code, likeContains(search))) : undefined,
    ),
  )
    .orderBy(desc(hrLeaveRequests.fromDay), desc(hrLeaveRequests.createdAt))
    .limit(LIST_LIMIT);
  return rows.map(toView);
}

async function requestRow(executor: Executor, id: string, scope: Viewer["scope"]): Promise<LeaveRequestView> {
  if (!isValidId(id)) throw new NotFoundError("Leave request");
  const [row] = await requestQuery(executor, and(eq(hrLeaveRequests._id, id), employeesInScope(scope))).limit(1);
  if (!row) throw new NotFoundError("Leave request");
  return toView(row);
}

/**
 * One request with its shifts and, while pending, what stands in its way now;
 * HRM2: where its approval stands for the viewer, when it took a chain.
 */
export async function getLeaveRequest(
  id: string,
  viewer: Viewer,
): Promise<{ request: LeaveRequestView; check: LeaveCheck | null; shifts: LeaveShift[]; approval: ApprovalState | null }> {
  const request = await requestRow(getDb(), id, viewer.scope);
  const shifts = request.status === "cancelled" || request.status === "rejected" ? [] : await leaveShiftsFor(getDb(), request.employeeId, request.fromDay, request.toDay);
  const approval = request.approvalSteps ? await approvalStateFor("leave", request.id, viewer) : null;
  if (request.status !== "pending") return { request, check: null, shifts, approval };
  const settings = await getSettingsLean();
  await ensureLeaveGrants(request.employeeId, { day: request.fromDay, settings });
  const employee = await leavePerson(getDb(), request.employeeId);
  const check = await checkLeave(getDb(), { ...request, employee: employee!, requestId: request.id }, settings);
  return { request, check, shifts, approval };
}

/** What the activity log keeps of a request: who, which leave, which days, its status. Never a document. */
function requestSnapshot(request: Pick<LeaveRequestView, "employeeCode" | "employeeName" | "leaveTypeName" | "fromDay" | "toDay" | "days" | "status">) {
  return {
    employee: `${request.employeeCode} ${request.employeeName}`,
    leaveType: request.leaveTypeName,
    from: request.fromDay,
    to: request.toDay,
    days: request.days,
    status: request.status,
  };
}

/**
 * Cancels the given shifts of the person in the leave, in the caller's
 * transaction; ids that are not theirs or not in the leave are refused.
 * Returns the published ones, whose employees are told after the commit.
 */
async function cancelLeaveShifts(tx: Tx, ids: readonly string[], request: Pick<LeaveRequestView, "employeeId" | "fromDay" | "toDay">): Promise<{ id: string }[]> {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return [];
  const shifts = await leaveShiftsFor(tx, request.employeeId, request.fromDay, request.toDay);
  const inLeave = new Set(shifts.map((shift) => shift.id));
  if (wanted.some((id) => !inLeave.has(id))) throw new ValidationError({ cancelShiftIds: ["A shift to cancel is not in this leave"] });
  const cancelled = await tx
    .update(hrShifts)
    .set({ status: "cancelled", version: sql`${hrShifts.version} + 1`, updatedAt: new Date() })
    .where(and(inArray(hrShifts._id, wanted), ne(hrShifts.status, "cancelled")))
    .returning({ id: hrShifts._id });
  // A draft was never seen by its employee: only a published shift is news.
  const published = new Set(shifts.filter((shift) => shift.status === "published").map((shift) => shift.id));
  return cancelled.filter((row) => published.has(row.id));
}

/** Posts the leave taken and marks the request approved, in the caller's transaction. */
async function approveInTx(tx: Tx, request: LeaveRequestView, check: LeaveCheck, actor: LeaveActor, note: string | null, version: number) {
  const [updated] = await tx
    .update(hrLeaveRequests)
    .set({
      status: "approved",
      decidedByUserId: actor.userId,
      decidedByName: actor.name,
      decidedAt: new Date(),
      decisionNote: note,
      version: sql`${hrLeaveRequests.version} + 1`,
      updatedAt: new Date(),
    })
    .where(and(eq(hrLeaveRequests._id, request.id), eq(hrLeaveRequests.status, "pending"), eq(hrLeaveRequests.version, version)))
    .returning({ _id: hrLeaveRequests._id });
  if (!updated) throw staleError();
  await postLeaveEntry(tx, {
    employeeId: request.employeeId,
    leaveTypeId: request.leaveTypeId,
    leaveYear: check.year.start,
    days: -check.days,
    kind: "taken",
    entryKey: `taken:${request.id}`,
    requestId: request.id,
    byUserId: actor.userId,
    byName: actor.name,
  });
}

function staleError(): ApiError {
  return new ApiError("This request was changed by someone else; open it again", 409, "LEAVE_REQUEST_CHANGED");
}

/** Tells people after the commit; a notice that fails never undoes the decision. */
async function tell(work: () => Promise<void>): Promise<void> {
  try {
    await work();
  } catch {
    // hr-notices never throws; this only keeps a future bug there from failing the request.
  }
}

async function auditShiftsCancelled(actor: LeaveActor, shiftIds: readonly string[], request: LeaveRequestView): Promise<void> {
  for (const id of shiftIds) {
    await audit(actor.audit, {
      action: "STATUS_CHANGE",
      resource: "hrShift",
      resourceId: id,
      resourceName: `${request.employeeCode} ${request.employeeName}`,
      changes: { after: { status: "cancelled", leaveRequest: request.id }, summary: `Shift cancelled for leave ${request.fromDay} to ${request.toDay}` },
    });
  }
}

/**
 * A request entered for someone by a manager: pending, or approved at once
 * when `approve` is set (the route lets only `hr.manage_leave` send it).
 * The same request key gives back the request it made the first time.
 */
export async function createLeaveRequest(input: LeaveRequestInput & { requestKey?: string }, actor: LeaveActor): Promise<LeaveRequestView> {
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  // HRM2 (§4.3): while leave goes through its chain, the request starts it; entered and approved at once, HR decides it.
  const chain = approvalsOnFor(hr, "leave");
  const employee = await scopedEmployee(getDb(), input.employeeId, actor.scope);
  if (input.requestKey) {
    const [again] = await getDb().select({ _id: hrLeaveRequests._id }).from(hrLeaveRequests).where(eq(hrLeaveRequests.requestKey, input.requestKey)).limit(1);
    if (again) return requestRow(getDb(), again._id, actor.scope);
  }
  if (chain && input.approve) {
    const [file] = await getDb().select({ userId: employees.userId }).from(employees).where(eq(employees._id, employee._id)).limit(1);
    if (file?.userId === actor.userId) throw new ApiError("Nobody approves their own leave", 403, "APPROVAL_OWN");
  }
  const outcome = await withTransaction("hr.leave-request.create", async (tx) => {
    await lockEmployees(tx, [employee._id]);
    await ensureLeaveGrants(employee._id, { day: input.fromDay, settings, tx });
    const check = await checkLeave(tx, { ...input, employee }, settings);
    assertNoBlocking(check);
    const [created] = await tx
      .insert(hrLeaveRequests)
      .values({
        employeeId: employee._id,
        leaveTypeId: input.leaveTypeId,
        fromDay: input.fromDay,
        toDay: input.toDay,
        startsHalf: input.startsHalf,
        endsHalf: input.endsHalf,
        days: check.days,
        reason: input.reason || null,
        requestedByUserId: actor.userId,
        requestedByName: actor.name,
        requestKey: input.requestKey ?? null,
      })
      .returning({ _id: hrLeaveRequests._id });
    let started: ApprovalStarted | null = null;
    if (chain) {
      started = await startApproval(
        tx,
        { kind: "leave", id: created!._id, employeeId: employee._id, days: check.days, leaveTypeId: input.leaveTypeId },
        { hr, requesterUserId: actor.userId, decidedBy: input.approve ? { userId: actor.userId, name: actor.name } : undefined },
      );
      await setLeaveApprovalStep(tx, created!._id, started.current || started.steps.length, started.steps.length);
    }
    const request = await requestRow(tx, created!._id, actor.scope);
    let cancelled: { id: string }[] = [];
    if (input.approve) {
      await approveInTx(tx, request, check, actor, null, request.version);
      cancelled = await cancelLeaveShifts(tx, input.cancelShiftIds ?? [], request);
    }
    return { request: await requestRow(tx, created!._id, actor.scope), cancelled, started };
  });
  const { request, started } = outcome;
  await audit(actor.audit, {
    action: "CREATE",
    resource: "leaveRequest",
    resourceId: request.id,
    resourceName: `${request.employeeCode} ${request.employeeName}`,
    changes: { after: requestSnapshot(request), summary: `Leave ${request.status === "approved" ? "entered and approved" : "requested"}: ${request.leaveTypeName}, ${request.fromDay} to ${request.toDay}` },
  });
  await auditShiftsCancelled(actor, outcome.cancelled.map((row) => row.id), request);
  // The chain tells whoever decides its first step; without one, the branch's leave managers hear as before.
  if (started) await announceApprovalStarted(actor, started, `${request.employeeCode} ${request.employeeName}`);
  if (request.status === "approved") await tell(() => notifyLeaveDecided({ requestId: request.id, decision: "approved" }));
  else if (!started) await tell(() => notifyLeaveRequested({ requestId: request.id }));
  for (const shift of outcome.cancelled) await tell(() => notifyShiftChanged({ shiftId: shift.id, change: "cancelled" }));
  return request;
}

/** Where a request's chain stands, for the lists (approvals.ts moves it on; only this file writes the request). */
export async function setLeaveApprovalStep(tx: Tx, requestId: string, step: number, steps: number): Promise<void> {
  await tx.update(hrLeaveRequests).set({ approvalStep: step, approvalSteps: steps, updatedAt: new Date() }).where(eq(hrLeaveRequests._id, requestId));
}

/** HRM2: the pending step a request waits at while leave goes through its chain; null decides it in one step, as before. */
async function liveLeaveStep(id: string): Promise<{ stepId: string } | null> {
  if (!approvalsOnFor((await getSettingsLean()).hr, "leave")) return null;
  const step = await pendingStepOf("leave", id);
  return step ? { stepId: step._id } : null;
}

/**
 * Approves a pending request (P21): checked again, its days taken, the shifts
 * chosen cancelled. HRM2 (§4.3): while leave goes through its chain, this
 * decides the step it waits at, for whoever may decide it; with the switch
 * off it approves in one step as before, closing any steps left open.
 */
export async function approveLeaveRequest(id: string, input: LeaveDecisionInput, actor: LeaveActor): Promise<LeaveRequestView> {
  const live = await liveLeaveStep(id);
  if (live) {
    const current = await requestRow(getDb(), id, actor.scope);
    if (current.version !== input.version) throw staleError();
    await decideApproval(live.stepId, { decision: "approve", note: input.note, cancelShiftIds: input.cancelShiftIds }, actor);
    return requestRow(getDb(), id, actor.scope);
  }
  return approveLeave(id, { note: input.note || null, cancelShiftIds: input.cancelShiftIds ?? [], version: input.version }, actor, (tx) => closeOpenApprovals(tx, "leave", id, "skipped").then(() => undefined));
}

/** The last step of a leave chain approved (lib/hr/approvals.ts): the leave approved, the steps marked in the same transaction. */
export async function finishLeaveApproval(id: string, input: { note: string | null; cancelShiftIds: string[] }, actor: LeaveActor, markSteps: MarkSteps): Promise<LeaveRequestView> {
  return approveLeave(id, { ...input, version: null }, actor, markSteps);
}

async function approveLeave(id: string, input: { note: string | null; cancelShiftIds: string[]; version: number | null }, actor: LeaveActor, inTx: MarkSteps): Promise<LeaveRequestView> {
  const settings = await getSettingsLean();
  const current = await requestRow(getDb(), id, actor.scope);
  const outcome = await withTransaction("hr.leave-request.approve", async (tx) => {
    await lockEmployees(tx, [current.employeeId]);
    const request = await requestRow(tx, id, actor.scope);
    if (request.status !== "pending") throw new ApiError("Only a pending request can be approved", 409, "LEAVE_NOT_PENDING");
    if (input.version !== null && request.version !== input.version) throw staleError();
    await ensureLeaveGrants(request.employeeId, { day: request.fromDay, settings, tx });
    const employee = (await leavePerson(tx, request.employeeId))!;
    const check = await checkLeave(tx, { ...request, employee, requestId: request.id }, settings);
    assertNoBlocking(check);
    await approveInTx(tx, request, check, actor, input.note || null, request.version);
    const cancelled = await cancelLeaveShifts(tx, input.cancelShiftIds, request);
    await inTx(tx);
    if (request.approvalSteps) await setLeaveApprovalStep(tx, id, request.approvalSteps, request.approvalSteps);
    return { request: await requestRow(tx, id, actor.scope), cancelled };
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "leaveRequest",
    resourceId: id,
    resourceName: `${current.employeeCode} ${current.employeeName}`,
    changes: { before: { status: current.status }, after: requestSnapshot(outcome.request), summary: `Leave approved: ${current.leaveTypeName}, ${current.fromDay} to ${current.toDay}` },
  });
  await auditShiftsCancelled(actor, outcome.cancelled.map((row) => row.id), outcome.request);
  await tell(() => notifyLeaveDecided({ requestId: id, decision: "approved" }));
  for (const shift of outcome.cancelled) await tell(() => notifyShiftChanged({ shiftId: shift.id, change: "cancelled" }));
  return outcome.request;
}

/**
 * Refuses a pending request; nothing is posted. HRM2: while leave goes
 * through its chain, whoever may decide the step it waits at refuses it.
 */
export async function rejectLeaveRequest(id: string, input: LeaveDecisionInput, actor: LeaveActor): Promise<LeaveRequestView> {
  const live = await liveLeaveStep(id);
  if (live) {
    const current = await requestRow(getDb(), id, actor.scope);
    if (current.version !== input.version) throw staleError();
    await decideApproval(live.stepId, { decision: "reject", note: input.note }, actor);
    return requestRow(getDb(), id, actor.scope);
  }
  return rejectLeave(id, { note: input.note || null, version: input.version }, actor, (tx) => closeOpenApprovals(tx, "leave", id, "skipped").then(() => undefined));
}

/** A leave chain's step refused (lib/hr/approvals.ts): the request refused, the steps marked in the same transaction. */
export async function finishLeaveRejection(id: string, input: { note: string | null }, actor: LeaveActor, markSteps: MarkSteps): Promise<LeaveRequestView> {
  return rejectLeave(id, { ...input, version: null }, actor, markSteps);
}

async function rejectLeave(id: string, input: { note: string | null; version: number | null }, actor: LeaveActor, inTx: MarkSteps): Promise<LeaveRequestView> {
  const current = await requestRow(getDb(), id, actor.scope);
  if (current.status !== "pending") throw new ApiError("Only a pending request can be refused", 409, "LEAVE_NOT_PENDING");
  await withTransaction("hr.leave-request.reject", async (tx) => {
    const [updated] = await tx
      .update(hrLeaveRequests)
      .set({
        status: "rejected",
        decidedByUserId: actor.userId,
        decidedByName: actor.name,
        decidedAt: new Date(),
        decisionNote: input.note || null,
        version: sql`${hrLeaveRequests.version} + 1`,
        updatedAt: new Date(),
      })
      .where(and(eq(hrLeaveRequests._id, id), eq(hrLeaveRequests.status, "pending"), eq(hrLeaveRequests.version, input.version ?? current.version)))
      .returning({ _id: hrLeaveRequests._id });
    if (!updated) throw staleError();
    await inTx(tx);
  });
  const request = await requestRow(getDb(), id, actor.scope);
  await audit(actor.audit, {
    action: "REJECTION",
    resource: "leaveRequest",
    resourceId: id,
    resourceName: `${request.employeeCode} ${request.employeeName}`,
    changes: { before: { status: current.status }, after: requestSnapshot(request), summary: `Leave refused: ${request.leaveTypeName}, ${request.fromDay} to ${request.toDay}` },
  });
  await tell(() => notifyLeaveDecided({ requestId: id, decision: "rejected" }));
  return request;
}

/**
 * Cancels a pending or approved request. An approved one gives its days back
 * (`cancel` in the ledger), unless an approved pay run already covers them.
 */
export async function cancelLeaveRequest(id: string, input: LeaveDecisionInput, actor: LeaveActor): Promise<LeaveRequestView> {
  const current = await requestRow(getDb(), id, actor.scope);
  const request = await withTransaction("hr.leave-request.cancel", async (tx) => {
    await lockEmployees(tx, [current.employeeId]);
    const row = await requestRow(tx, id, actor.scope);
    if (row.status !== "pending" && row.status !== "approved") throw new ApiError("This request is already closed", 409, "LEAVE_CLOSED");
    if (row.version !== input.version) throw staleError();
    if (row.status === "approved") {
      const locked = await payRunLockFor(tx, row.employeeId, row.fromDay, row.toDay);
      if (locked) {
        const error = new ApiError(LEAVE_PROBLEM_MESSAGES.payRunLocked, 409, "LEAVE_REFUSED");
        error.details = { problems: [{ kind: "payRunLocked", blocking: true, params: { number: locked } }] };
        throw error;
      }
      const [taken] = await tx
        .select({ leaveYear: hrLeaveLedger.leaveYear, days: hrLeaveLedger.days })
        .from(hrLeaveLedger)
        .where(eq(hrLeaveLedger.entryKey, `taken:${row.id}`))
        .limit(1);
      if (taken) {
        await postLeaveEntry(tx, {
          employeeId: row.employeeId,
          leaveTypeId: row.leaveTypeId,
          leaveYear: taken.leaveYear,
          days: -taken.days,
          kind: "cancel",
          entryKey: `cancel:${row.id}`,
          requestId: row.id,
          note: input.note || null,
          byUserId: actor.userId,
          byName: actor.name,
        });
      }
    }
    await tx
      .update(hrLeaveRequests)
      .set({
        status: "cancelled",
        decidedByUserId: actor.userId,
        decidedByName: actor.name,
        decidedAt: new Date(),
        decisionNote: input.note || null,
        version: sql`${hrLeaveRequests.version} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(hrLeaveRequests._id, id));
    // HRM2: a withdrawn request's open approval steps go with it.
    await closeOpenApprovals(tx, "leave", id, "cancelled");
    return requestRow(tx, id, actor.scope);
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "leaveRequest",
    resourceId: id,
    resourceName: `${request.employeeCode} ${request.employeeName}`,
    changes: { before: { status: current.status }, after: requestSnapshot(request), summary: `Leave cancelled: ${request.leaveTypeName}, ${request.fromDay} to ${request.toDay}` },
  });
  await tell(() => notifyLeaveDecided({ requestId: id, decision: "cancelled" }));
  return request;
}

/** A balance changed by hand (§6.3 W1-C item 4), with the reason: an `adjust` line in the leave year chosen. */
export async function adjustLeaveBalance(input: LeaveAdjustInput & { requestKey?: string }, actor: LeaveActor): Promise<{ balance: number; leaveYear: string }> {
  const settings = await getSettingsLean();
  const employee = await scopedEmployee(getDb(), input.employeeId, actor.scope);
  const type = await leaveTypeRow(getDb(), input.leaveTypeId);
  const [today] = (await todayOf([employee], new Date(), settings)).values();
  const year = leaveYearOf(input.day ?? today!, leaveYearRuleOf(settings), employee.hireDate);
  const entryKey = `adjust:${input.requestKey ?? newId()}`;
  const balance = await withTransaction("hr.leave-balance.adjust", async (tx) => {
    await lockEmployees(tx, [employee._id]);
    await ensureLeaveGrants(employee._id, { day: year.start, settings, tx });
    const before = (await yearSums(tx, [employee._id], [year.start])).get(`${employee._id}|${type._id}|${year.start}`) ?? 0;
    const after = before + input.days;
    if (isLimited(type) && !type.allowNegative && after < 0) {
      throw new ApiError("That takes the balance below zero, which this leave type does not allow", 409, "LEAVE_BELOW_ZERO");
    }
    await postLeaveEntry(tx, {
      employeeId: employee._id,
      leaveTypeId: type._id,
      leaveYear: year.start,
      days: input.days,
      kind: "adjust",
      entryKey,
      note: input.reason,
      byUserId: actor.userId,
      byName: actor.name,
    });
    return (await yearSums(tx, [employee._id], [year.start])).get(`${employee._id}|${type._id}|${year.start}`) ?? 0;
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "leaveBalance",
    resourceId: employee._id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      after: { leaveType: type.name, leaveYear: year.start, days: input.days, balance, reason: input.reason },
      summary: `Leave balance adjusted: ${type.name} ${input.days > 0 ? "+" : ""}${input.days} days (${input.reason})`,
    },
  });
  return { balance, leaveYear: year.start };
}

/** A person's balance of one type in their current leave year, with the days asked for and not decided yet. */
export interface LeaveBalanceCell extends LeaveYearFigures {
  leaveTypeId: string;
  limited: boolean;
  pending: number;
}

export interface LeaveBalanceRow {
  employeeId: string;
  employeeName: string;
  employeeCode: string;
  locationName: string | null;
  status: "active" | "ended";
  year: LeaveYear;
  types: LeaveBalanceCell[];
}

/**
 * Every person's balances in the leave year of `day` (their today when left
 * out), per leave type: posted first (`ensureLeaveGrants`), so the figures
 * are right whether or not the daily job ran.
 */
export async function leaveBalances(query: { location?: string; employee?: string; day?: string }, viewer: Viewer): Promise<LeaveBalanceRow[]> {
  const settings = await getSettingsLean();
  const people = await getDb()
    .select({ _id: employees._id, name: employees.name, code: employees.code, status: employees.status, homeLocationId: employees.homeLocationId, locationName: locations.name })
    .from(employees)
    .leftJoin(locations, eq(locations._id, employees.homeLocationId))
    .where(
      and(
        employeesInScope(viewer.scope),
        query.employee ? eq(employees._id, query.employee) : eq(employees.status, "active"),
        query.location ? employeesAt(query.location) : undefined,
      ),
    )
    .orderBy(asc(employees.name), asc(employees.code));
  if (people.length === 0) return [];
  const ids = people.map((person) => person._id);
  await ensureLeaveGrants(ids, { day: query.day, settings });

  const rule = leaveYearRuleOf(settings);
  const persons = new Map((await leavePeople(getDb(), ids)).map((person) => [person._id, person]));
  const todays = await todayOf(people, new Date(), settings);
  const years = new Map(people.map((person) => [person._id, leaveYearOf(query.day ?? todays.get(person._id)!, rule, persons.get(person._id)!.hireDate)]));
  const figures = await ledgerFigures(
    getDb(),
    people.map((person) => ({ employeeId: person._id, leaveYear: years.get(person._id)!.start })),
  );
  const types = await getDb().select().from(hrLeaveTypes).where(eq(hrLeaveTypes.isActive, true)).orderBy(asc(hrLeaveTypes.position), asc(hrLeaveTypes.createdAt));

  const pendingRows = await getDb()
    .select({ employeeId: hrLeaveRequests.employeeId, leaveTypeId: hrLeaveRequests.leaveTypeId, fromDay: hrLeaveRequests.fromDay, days: hrLeaveRequests.days })
    .from(hrLeaveRequests)
    .where(and(inArray(hrLeaveRequests.employeeId, ids), eq(hrLeaveRequests.status, "pending")));
  const pending = new Map<string, number>();
  for (const row of pendingRows) {
    const year = years.get(row.employeeId)!;
    if (row.fromDay < year.start || row.fromDay > year.end) continue;
    const key = `${row.employeeId}|${row.leaveTypeId}`;
    pending.set(key, (pending.get(key) ?? 0) + row.days);
  }

  return people.map((person) => ({
    employeeId: person._id,
    employeeName: person.name,
    employeeCode: person.code,
    locationName: person.locationName,
    status: person.status,
    year: years.get(person._id)!,
    types: types.map((type) => ({
      ...(figures.get(person._id)?.get(type._id) ?? emptyFigures()),
      leaveTypeId: type._id,
      limited: isLimited(type),
      pending: pending.get(`${person._id}|${type._id}`) ?? 0,
    })),
  }));
}

/** One person's leave, for their file's Leave tab: the year's balances and every request. */
export async function employeeLeave(employeeId: string, viewer: Viewer): Promise<{ balances: LeaveBalanceRow | null; requests: LeaveRequestView[] }> {
  await scopedEmployee(getDb(), employeeId, viewer.scope);
  const [balances] = await leaveBalances({ employee: employeeId }, viewer);
  const requests = await listLeaveRequests({ employee: employeeId }, viewer);
  return { balances: balances ?? null, requests };
}

/** The leave calendar of a month (§4.6): who is away which day, at one branch or every branch the viewer sees, and the holidays. */
export interface LeaveCalendar {
  month: string;
  days: string[];
  holidays: { day: string; name: string; locationId: string | null }[];
  people: {
    employeeId: string;
    employeeName: string;
    employeeCode: string;
    requests: Pick<LeaveRequestView, "id" | "leaveTypeId" | "leaveTypeName" | "colour" | "fromDay" | "toDay" | "startsHalf" | "endsHalf" | "status" | "days">[];
  }[];
}

export async function leaveCalendar(query: { month: string; location?: string }, viewer: Viewer): Promise<LeaveCalendar> {
  const { first, last } = monthDays(query.month);
  const days: string[] = [];
  for (let day = first; day <= last; day = addDays(day, 1)) days.push(day);
  const rows = await requestQuery(
    getDb(),
    and(
      employeesInScope(viewer.scope),
      query.location ? employeesAt(query.location) : undefined,
      inArray(hrLeaveRequests.status, ["pending", "approved"]),
      lte(hrLeaveRequests.fromDay, last),
      gte(hrLeaveRequests.toDay, first),
    ),
  ).orderBy(asc(employees.name), asc(hrLeaveRequests.fromDay));
  const people = new Map<string, LeaveCalendar["people"][number]>();
  for (const row of rows.map(toView)) {
    const person = people.get(row.employeeId) ?? { employeeId: row.employeeId, employeeName: row.employeeName, employeeCode: row.employeeCode, requests: [] };
    person.requests.push({
      id: row.id,
      leaveTypeId: row.leaveTypeId,
      leaveTypeName: row.leaveTypeName,
      colour: row.colour,
      fromDay: row.fromDay,
      toDay: row.toDay,
      startsHalf: row.startsHalf,
      endsHalf: row.endsHalf,
      status: row.status,
      days: row.days,
    });
    people.set(row.employeeId, person);
  }
  const scopeIds = viewer.scope.locationIds;
  const holidays = (await holidaysBetween(getDb(), first, last)).filter((holiday) =>
    holiday.locationId === null
      ? true
      : query.location
        ? holiday.locationId === query.location
        : scopeIds === null || scopeIds.includes(holiday.locationId),
  );
  return { month: query.month, days, holidays: holidays.map(({ day, name, locationId }) => ({ day, name, locationId })), people: [...people.values()] };
}

/** What the Leave page needs to start: the types, the branches the viewer sees, and the people they may enter leave for. */
export async function leaveSetup(viewer: Viewer) {
  const branchWhere = viewer.scope.locationIds === null ? eq(locations.isActive, true) : and(eq(locations.isActive, true), inArray(locations._id, [...viewer.scope.locationIds]));
  const [types, branches, people] = await Promise.all([
    getDb().select().from(hrLeaveTypes).orderBy(asc(hrLeaveTypes.position), asc(hrLeaveTypes.createdAt)),
    getDb().select({ id: locations._id, name: locations.name }).from(locations).where(branchWhere).orderBy(asc(locations.name)),
    getDb()
      .select({ id: employees._id, name: employees.name, code: employees.code, homeLocationId: employees.homeLocationId, status: employees.status })
      .from(employees)
      .where(and(employeesInScope(viewer.scope), eq(employees.status, "active")))
      .orderBy(asc(employees.name)),
  ]);
  return {
    types: types.map((type) => ({
      id: type._id,
      name: type.name,
      paid: type.paid,
      yearlyDays: type.yearlyDays,
      accrual: type.accrual,
      carryOverMaxDays: type.carryOverMaxDays,
      allowNegative: type.allowNegative,
      documentAfterDays: type.documentAfterDays,
      colour: type.colour,
      position: type.position,
      isActive: type.isActive,
    })),
    branches,
    employees: people,
    wholeBusiness: viewer.scope.locationIds === null,
  };
}
