import "server-only";

import { and, asc, eq, gt, inArray, isNotNull, or, sql } from "drizzle-orm";
import * as z from "zod";
import { auditStaffUpdated } from "@/lib/access/audit-staff";
import { setStaffAccessEnd } from "@/lib/access/staff-access";
import { staffActorOf } from "@/lib/access/staff-rules";
import { requireStaffMember, updateStaffMember } from "@/lib/access/team-users";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { ApiError, AuthorizationError, ConflictError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { decideAccessLimitChange } from "@/lib/auth/access-gates";
import { signInTimeZone } from "@/lib/auth/access-gates-server";
import { minutesOf, wallClockInstant } from "@/lib/auth/sign-in-hours";
import { isDay } from "@/lib/dates/business-time";
import { clearChecklist, copyChecklist } from "@/lib/hr/checklists";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import type { EmployeeRecord } from "@/lib/hr/employee-view";
import {
  END_NOTE_MAX,
  END_REASON_MAX,
  accessEndFor,
  encashProblems,
  endDateProblem,
  leaveAgainstEnd,
  leaveDayValue,
  rehireDateProblem,
  statusForEnd,
  type EncashChoice,
  type EncashOption,
} from "@/lib/hr/employment-rules";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import { notifyShiftChanged, notifySwapDecided } from "@/lib/hr/hr-notices";
import { hrDay } from "@/lib/hr/hr-time";
import { branchTimeZone, branchTimeZones } from "@/lib/hr/hr-time-server";
import { ensureLeaveGrants, ledgerFigures, leaveYearRuleOf, lockEmployees, postLeaveEntry } from "@/lib/hr/leave-ledger";
import { cancelLeaveRequest } from "@/lib/hr/leave-requests";
import { isLimited, leaveYearOf } from "@/lib/hr/leave-rules";
import { payPeriodOf } from "@/lib/hr/pay-calc";
import { payLockedThrough } from "@/lib/hr/pay-rates";
import { countedDays, rateOn } from "@/lib/hr/pay-rules";
import { settleStatutoryOnEnd, undoStatutoryOnRehire } from "@/lib/hr/statutory";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import {
  employeeAdvances,
  employeeOneOffItems,
  employeePayRates,
  employees,
  hrLeaveLedger,
  hrLeaveRequests,
  hrLeaveTypes,
  hrShifts,
  hrShiftSwaps,
  hrTimeEntries,
  locations,
  users,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { userLocationIdsSql } from "@/lib/access/user-records";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Ending someone's employment and hiring them again (docs/HRM_PLAN.md P33).
 *
 * "End employment" takes the last working day, a reason and a note, then:
 *
 * - their published shifts after that day are cancelled (they hear of each),
 *   drafts after it deleted, and shift swaps of theirs still open cancelled;
 * - their leave requests that start after it are cancelled through the leave
 *   service, so an approved one gives its days back in the ledger; one that
 *   runs across the day is listed for the manager;
 * - the leaving checklist is copied onto the file;
 * - leave paid out becomes a pending one-off line ("Leave paid out") the next
 *   pay run takes, and an `encash` line in the leave ledger, at once, so the
 *   balance shows the days gone;
 * - their login stops at the end of the day through today's access end date
 *   (lib/access/staff-access.ts), or is suspended when that moment is already
 *   past, when the person ending it holds `staff.suspend` and may change
 *   that login; otherwise the answer says the login is still on;
 * - their final pay needs nothing here: the pay run counts the days employed
 *   up to the end date (lib/hr/pay-calc.ts `employedIn`).
 *
 * Until the end date has passed they are still employed, so they can clock in
 * on their last days; the hr-attendance job turns them "Left" the day after
 * (`closeEndedEmployments`).
 *
 * "Hire again" clears the end, takes a new start date after it, starts both
 * checklists again, and removes the login's access end date. The activity log
 * keeps the history.
 */

const MANAGE = "hr.manage_employees";
const ENCASH_NAME = "Leave paid out";

export const EndPreviewQuerySchema = z.object({ endDate: z.string().refine(isDay, "Pick a date") });

export const EndEmploymentSchema = z.object({
  endDate: z.string().refine(isDay, "Pick a date"),
  reason: z.string().trim().min(1, "Say why their employment ends").max(END_REASON_MAX),
  note: z.string().trim().max(END_NOTE_MAX).nullish(),
  version: z.number().int().min(0),
  /** Stop their login at the end of the day (the default when there is one). */
  endAccess: z.boolean().default(true),
  encash: z
    .array(z.object({ leaveTypeId: z.string().min(1), days: z.number().positive().max(1000), amount: z.number().positive().max(1_000_000_000) }))
    .max(20)
    .default([]),
  /** HRM2 §4.10: opened from probation's "Did not pass": the file's probation becomes failed with the end. */
  probationFailed: z.boolean().optional(),
});
export type EndEmploymentInput = z.infer<typeof EndEmploymentSchema>;

export const RehireSchema = z.object({
  /** The new first day; needed once they have left. Left out while they are still serving their notice. */
  hireDate: z.string().refine(isDay, "Pick a date").optional(),
  note: z.string().trim().max(END_NOTE_MAX).nullish(),
  version: z.number().int().min(0),
});
export type RehireInput = z.infer<typeof RehireSchema>;

// ---------------------------------------------------------------------------
// The preview

export interface EndShiftRow {
  id: string;
  day: string;
  startsAt: string;
  endsAt: string;
  status: "draft" | "published";
  branchName: string;
  timeZone: string;
}

export interface EndLeaveRow {
  id: string;
  typeName: string;
  fromDay: string;
  toDay: string;
  days: number;
  status: "pending" | "approved";
  /** After the end: cancelled. Across it: left to the manager. */
  against: "after" | "across";
}

export interface EndBalanceRow extends EncashOption {
  typeName: string;
  paid: boolean;
  /** A day of their pay under the rate of their last day (0 with no rate). */
  dayValue: number;
}

export type AccessPlan =
  | { action: "end_at"; at: string; timeZone: string }
  | { action: "suspend" }
  | { action: "none"; reason: "no_login" | "owner" | "self" | "no_permission" | "beyond_keys" | "suspended" };

export interface EmploymentEndPreview {
  employee: { id: string; code: string; name: string; status: "active" | "ended"; hireDate: string; endDate: string | null; version: number };
  endDate: string;
  today: string;
  problem: "before_hire" | "already_left" | null;
  shifts: EndShiftRow[];
  leave: EndLeaveRow[];
  openSwaps: number;
  /** Clock entries on days after the end: they stay, for the manager to look at. */
  laterTimeEntries: number;
  /** An approved pay run already paid days after the end: its number and last day. */
  paidThrough: string | null;
  access: AccessPlan;
  /** With `hr.view_pay` only. */
  advances: Array<{ id: string; number: string; outstanding: number }> | null;
  balances: EndBalanceRow[] | null;
  leaveYear: string | null;
  canEncash: boolean;
  offboardingSteps: number;
  currency: string;
}

function assertManage(actor: HrActor): void {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("You cannot change HR files");
}

async function homeToday(employee: Pick<EmployeeRecord, "homeLocationId">, now: Date): Promise<string> {
  return hrDay(now, await branchTimeZone(employee.homeLocationId));
}

async function laterShifts(employeeId: string, endDate: string): Promise<EndShiftRow[]> {
  const rows = await getDb()
    .select({
      id: hrShifts._id,
      day: hrShifts.day,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      status: hrShifts.status,
      locationId: hrShifts.locationId,
      branchName: locations.name,
    })
    .from(hrShifts)
    .innerJoin(locations, eq(locations._id, hrShifts.locationId))
    .where(and(eq(hrShifts.employeeId, employeeId), gt(hrShifts.day, endDate), inArray(hrShifts.status, ["draft", "published"])))
    .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));
  const zones = await branchTimeZones([...new Set(rows.map((row) => row.locationId))]);
  return rows.map((row) => ({
    id: row.id,
    day: row.day,
    startsAt: row.startsAt.toISOString(),
    endsAt: row.endsAt.toISOString(),
    status: row.status as "draft" | "published",
    branchName: row.branchName,
    timeZone: zones.get(row.locationId) ?? "UTC",
  }));
}

async function laterLeave(employeeId: string, endDate: string): Promise<Array<EndLeaveRow & { version: number; leaveTypeId: string }>> {
  const rows = await getDb()
    .select({
      id: hrLeaveRequests._id,
      typeName: hrLeaveTypes.name,
      leaveTypeId: hrLeaveRequests.leaveTypeId,
      fromDay: hrLeaveRequests.fromDay,
      toDay: hrLeaveRequests.toDay,
      days: hrLeaveRequests.days,
      status: hrLeaveRequests.status,
      version: hrLeaveRequests.version,
    })
    .from(hrLeaveRequests)
    .innerJoin(hrLeaveTypes, eq(hrLeaveTypes._id, hrLeaveRequests.leaveTypeId))
    .where(and(eq(hrLeaveRequests.employeeId, employeeId), gt(hrLeaveRequests.toDay, endDate), inArray(hrLeaveRequests.status, ["pending", "approved"])))
    .orderBy(asc(hrLeaveRequests.fromDay));
  return rows.map((row) => {
    const against = leaveAgainstEnd(row, endDate);
    return { ...row, status: row.status as "pending" | "approved", against: against === "before" ? "across" : against };
  });
}

/** Where their login stands, and what ending the employment does to it. */
async function accessPlan(actor: HrActor, employee: EmployeeRecord, endDate: string, now: Date): Promise<AccessPlan> {
  const login = employee.login;
  if (!employee.userId || !login) return { action: "none", reason: "no_login" };
  if (login.isOwner) return { action: "none", reason: "owner" };
  if (login.id === actor.id) return { action: "none", reason: "self" };
  if (login.status === "suspended") return { action: "none", reason: "suspended" };
  if (!hrCan(actor, "staff.suspend")) return { action: "none", reason: "no_permission" };
  const [member] = await getDb().select({ locationIds: userLocationIdsSql() }).from(users).where(eq(users.id, login.id)).limit(1);
  const target = await requireStaffMember(staffActorOf(actor), login.id).catch(() => null);
  if (!target) return { action: "none", reason: "no_permission" };
  const decision = decideAccessLimitChange({ id: actor.id, isOwner: actor.isOwner, permissions: actor.permissions }, target);
  if (!decision.allowed) return { action: "none", reason: "beyond_keys" };
  const timeZone = await signInTimeZone(member?.locationIds ?? []);
  const end = accessEndFor(endDate);
  const at = wallClockInstant(end.date, minutesOf(end.time), timeZone);
  return at.getTime() > now.getTime() ? { action: "end_at", at: at.toISOString(), timeZone } : { action: "suspend" };
}

/** What is left of each limited leave type in the leave year of the end date, the later approved leave given back. */
async function encashOptions(employee: EmployeeRecord, endDate: string, later: ReadonlyArray<{ id: string; status: string; against: string }>) {
  const settings = await getSettingsLean();
  const year = leaveYearOf(endDate, leaveYearRuleOf(settings), employee.hireDate);
  await ensureLeaveGrants(employee.id, { day: endDate, settings });
  const [types, figures] = await Promise.all([
    getDb().select().from(hrLeaveTypes).where(eq(hrLeaveTypes.isActive, true)).orderBy(asc(hrLeaveTypes.position), asc(hrLeaveTypes.name)),
    ledgerFigures(getDb(), [{ employeeId: employee.id, leaveYear: year.start }]),
  ]);
  const givenBack = new Map<string, number>();
  const cancelled = later.filter((request) => request.status === "approved" && request.against === "after").map((request) => `taken:${request.id}`);
  if (cancelled.length > 0) {
    const taken = await getDb()
      .select({ leaveTypeId: hrLeaveLedger.leaveTypeId, days: hrLeaveLedger.days })
      .from(hrLeaveLedger)
      .where(and(inArray(hrLeaveLedger.entryKey, cancelled), eq(hrLeaveLedger.leaveYear, year.start)));
    for (const line of taken) givenBack.set(line.leaveTypeId, (givenBack.get(line.leaveTypeId) ?? 0) - line.days);
  }
  const mine = figures.get(employee.id);
  const options = types
    .filter((type) => isLimited(type))
    .map((type) => ({
      leaveTypeId: type._id,
      typeName: type.name,
      paid: type.paid,
      balance: Math.max(0, (mine?.get(type._id)?.balance ?? 0) + (givenBack.get(type._id) ?? 0)),
    }))
    .filter((option) => option.balance > 0);
  return { options, year: year.start };
}

/** A day of their pay, under the rate of the end date. */
async function dayValueOn(employee: EmployeeRecord, endDate: string, currency: string): Promise<number> {
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const rates = await getDb()
    .select({ effectiveFrom: employeePayRates.effectiveFrom, payType: employeePayRates.payType, amount: employeePayRates.amount })
    .from(employeePayRates)
    .where(eq(employeePayRates.employeeId, employee.id));
  const period = payPeriodOf(employee.payFrequency, endDate, hr);
  const periodDays = period ? countedDays(period.from, period.to, hr.prorateBy, employee.workDays) : 30;
  const value = leaveDayValue(rateOn(rates, endDate), { periodDays, weeklyHours: hr.weeklyHours, workDaysPerWeek: employee.workDays.length });
  return quantizeToCurrency(value, currency);
}

/** What ending their employment on `endDate` would do (the dialog's second step). */
export async function previewEmploymentEnd(actor: HrActor, employeeId: string, endDate: string, now = new Date()): Promise<EmploymentEndPreview> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  const [today, { currency }] = await Promise.all([homeToday(employee, now), accountingContext()]);
  const seesPay = hrCan(actor, "hr.view_pay");
  const [shifts, leave, swaps, later, paidThrough, access, offboarding] = await Promise.all([
    laterShifts(employee.id, endDate),
    laterLeave(employee.id, endDate),
    getDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(hrShiftSwaps)
      .where(and(or(eq(hrShiftSwaps.fromEmployeeId, employee.id), eq(hrShiftSwaps.toEmployeeId, employee.id)), inArray(hrShiftSwaps.status, ["pending", "accepted"]))),
    getDb()
      .select({ count: sql<number>`count(*)::int` })
      .from(hrTimeEntries)
      .where(and(eq(hrTimeEntries.employeeId, employee.id), gt(hrTimeEntries.day, endDate))),
    payLockedThrough(employee.id),
    accessPlan(actor, employee, endDate, now),
    getSettingsLean().then((settings) => normalizeHrSettings(settings.hr).offboardingChecklist.length),
  ]);
  let advances: EmploymentEndPreview["advances"] = null;
  let balances: EmploymentEndPreview["balances"] = null;
  let leaveYear: string | null = null;
  if (seesPay) {
    const rows = await getDb()
      .select({ id: employeeAdvances._id, number: employeeAdvances.number, amount: employeeAdvances.amount, recovered: employeeAdvances.recovered, writtenOff: employeeAdvances.writtenOff })
      .from(employeeAdvances)
      .where(and(eq(employeeAdvances.employeeId, employee.id), eq(employeeAdvances.status, "open")))
      .orderBy(asc(employeeAdvances.day));
    advances = rows
      .map((row) => ({ id: row.id, number: row.number, outstanding: quantizeToCurrency(row.amount - row.recovered - row.writtenOff, currency) }))
      .filter((row) => row.outstanding > 0);
    const dayValue = await dayValueOn(employee, endDate, currency);
    const { options, year } = await encashOptions(employee, endDate, leave);
    balances = options.map((option) => ({ ...option, dayValue }));
    leaveYear = year;
  }
  return {
    employee: { id: employee.id, code: employee.code, name: employee.name, status: employee.status, hireDate: employee.hireDate, endDate: employee.endDate, version: employee.version },
    endDate,
    today,
    problem: endDateProblem({ endDate, hireDate: employee.hireDate, currentEndDate: employee.endDate, status: employee.status }),
    shifts,
    leave: leave.map(({ version: _version, leaveTypeId: _type, ...row }) => row),
    openSwaps: swaps[0]?.count ?? 0,
    laterTimeEntries: later[0]?.count ?? 0,
    paidThrough: paidThrough && paidThrough > endDate ? paidThrough : null,
    access,
    advances,
    balances,
    leaveYear,
    canEncash: hrCan(actor, "hr.run_payroll") && (balances?.length ?? 0) > 0,
    offboardingSteps: offboarding,
    currency,
  };
}

// ---------------------------------------------------------------------------
// Ending

export interface EmploymentEndResult {
  status: "active" | "ended";
  endDate: string;
  shiftsCancelled: number;
  draftsDeleted: number;
  swapsCancelled: number;
  leaveCancelled: number;
  /** Requests the leave service refused to cancel (a pay run covers them, or they changed meanwhile). */
  leaveLeft: Array<{ id: string; message: string }>;
  /** Requests across the end date, left for the manager to change. */
  leaveAcross: number;
  encashed: Array<{ leaveTypeId: string; days: number; oneOffId: string }>;
  access: { action: "end_at" | "suspend" | "none"; at?: string; reason?: string };
}

function refuse(message: string, code: string, details?: Record<string, unknown>): ApiError {
  const error = new ApiError(message, 409, code);
  if (details) error.details = details;
  return error;
}

/**
 * Ends someone's employment on `endDate` (their last working day), with
 * everything P33 lists. Refused when they have already left, the file changed
 * meanwhile, or a payout asks for more leave than they have.
 */
export async function endEmployment(actor: HrActor, employeeId: string, input: EndEmploymentInput, now = new Date()): Promise<EmploymentEndResult> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (employee.version !== input.version) throw new ConflictError("This HR file changed meanwhile: reload it and try again");
  const problem = endDateProblem({ endDate: input.endDate, hireDate: employee.hireDate, currentEndDate: employee.endDate, status: employee.status });
  if (problem === "before_hire") throw new ValidationError({ endDate: ["The last day is before they started"] });
  if (problem === "already_left") throw refuse("They have left already: hire them again first", "EMPLOYMENT_ENDED");

  const settings = await getSettingsLean();
  const { currency } = await accountingContext();
  const today = await homeToday(employee, now);
  const later = await laterLeave(employee.id, input.endDate);

  // The payouts are checked against the balance before anything changes.
  const encash: EncashChoice[] = input.encash.map((choice) => ({ ...choice, amount: quantizeToCurrency(choice.amount, currency) }));
  let leaveYear: string | null = null;
  let typeNames = new Map<string, string>();
  if (encash.length > 0) {
    if (!hrCan(actor, "hr.run_payroll")) throw new AuthorizationError("Paying leave out takes the permission to run payroll");
    const { options, year } = await encashOptions(employee, input.endDate, later);
    const problems = encashProblems(encash, options);
    if (problems.length > 0) {
      throw new ValidationError({ encash: problems.map((entry) => `${entry.leaveTypeId}: ${entry.problem}`) });
    }
    leaveYear = year;
    typeNames = new Map(options.map((option) => [option.leaveTypeId, option.typeName]));
  }

  const status = statusForEnd(input.endDate, today);
  // HRM2 §4.10: "Did not pass" on probation opens this; the probation ends failed with the employment.
  const failProbation = input.probationFailed === true && hrFeatureOn(settings.hr, "probation");
  const changed = await withTransaction("hr.employment.end", async (tx) => {
    const [row] = await tx
      .update(employees)
      .set({
        status,
        endDate: input.endDate,
        endReason: input.reason,
        endNote: input.note || null,
        ...(failProbation
          ? { probationStatus: sql`case when ${employees.probationStatus} in ('on_probation', 'extended') then 'failed' else ${employees.probationStatus} end` }
          : {}),
        version: sql`${employees.version} + 1`,
        updatedAt: now,
      })
      .where(and(eq(employees._id, employee.id), eq(employees.version, input.version), eq(employees.status, "active")))
      .returning({ _id: employees._id, probationStatus: employees.probationStatus });
    if (!row) throw new ConflictError("This HR file changed meanwhile: reload it and try again");

    // Shifts after the last day: a draft nobody saw is deleted, a published one cancelled.
    const drafts = await tx
      .delete(hrShifts)
      .where(and(eq(hrShifts.employeeId, employee.id), gt(hrShifts.day, input.endDate), eq(hrShifts.status, "draft")))
      .returning({ _id: hrShifts._id });
    const cancelledShifts = await tx
      .update(hrShifts)
      .set({ status: "cancelled", version: sql`${hrShifts.version} + 1`, updatedAt: now })
      .where(and(eq(hrShifts.employeeId, employee.id), gt(hrShifts.day, input.endDate), eq(hrShifts.status, "published")))
      .returning({ _id: hrShifts._id });
    const swaps = await tx
      .update(hrShiftSwaps)
      .set({ status: "cancelled", decidedByUserId: actor.id, decidedByName: actor.name, decidedAt: now, updatedAt: now })
      .where(
        and(
          or(eq(hrShiftSwaps.fromEmployeeId, employee.id), eq(hrShiftSwaps.toEmployeeId, employee.id)),
          inArray(hrShiftSwaps.status, ["pending", "accepted"]),
        ),
      )
      .returning({ _id: hrShiftSwaps._id });
    await copyChecklist(tx, employee.id, "offboarding", settings);
    return {
      cancelledShifts: cancelledShifts.map((shift) => shift._id),
      swaps: swaps.map((swap) => swap._id),
      draftsDeleted: drafts.length,
      probationFailed: failProbation && row.probationStatus === "failed",
    };
  });

  // The leave service cancels each later request: an approved one gives its days back.
  const leaveActor = { userId: actor.id, name: actor.name, scope: actor.scope, permissions: actor.permissions, audit: actor.audit };
  let leaveCancelled = 0;
  const leaveLeft: EmploymentEndResult["leaveLeft"] = [];
  for (const request of later.filter((entry) => entry.against === "after")) {
    try {
      await cancelLeaveRequest(request.id, { version: request.version, note: `Employment ended on ${input.endDate}` }, leaveActor);
      leaveCancelled += 1;
    } catch (error) {
      leaveLeft.push({ id: request.id, message: error instanceof Error ? error.message : "Not cancelled" });
    }
  }

  // Leave paid out: a pending one-off line for the next pay run, and the days off the balance now.
  const encashed: EmploymentEndResult["encashed"] = [];
  if (encash.length > 0 && leaveYear) {
    const year = leaveYear;
    await withTransaction("hr.employment.encash", async (tx) => {
      await lockEmployees(tx, [employee.id]);
      for (const choice of encash) {
        const oneOffId = await encashOne(tx, actor, employee.id, choice, typeNames.get(choice.leaveTypeId) ?? "", year, input.endDate);
        encashed.push({ leaveTypeId: choice.leaveTypeId, days: choice.days, oneOffId });
      }
    });
  }

  // HRM2 (W1-E): the provident fund and gratuity, settled by their rules.
  const statutory = await settleStatutoryOnEnd(actor, employee.id, input.endDate);

  // The login: stopped at the end of the day, or suspended when that is past.
  const access = input.endAccess ? await stopLogin(actor, employee, input.endDate, now) : { action: "none" as const, reason: "kept" };

  for (const shiftId of changed.cancelledShifts) await notifyShiftChanged({ shiftId, change: "cancelled" });
  for (const swapId of changed.swaps) await notifySwapDecided({ swapId });

  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "employee",
    resourceId: employee.id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      before: { status: employee.status, endDate: employee.endDate },
      after: {
        status,
        endDate: input.endDate,
        endReason: input.reason,
        shiftsCancelled: changed.cancelledShifts.length,
        leaveCancelled,
        // Days only: what they come to is pay data (P34).
        leavePaidOut: encashed.map((entry) => ({ leaveType: typeNames.get(entry.leaveTypeId) ?? entry.leaveTypeId, days: entry.days })),
        // Whether, never how much (P34); nothing while both are switched off.
        ...(statutory.pfPayoutId || statutory.fundRecorded ? { providentFundPaidOut: true } : {}),
        ...(statutory.gratuityId ? { gratuityPaidOut: true } : {}),
        login: access.action,
        ...(changed.probationFailed ? { probationStatus: "failed" } : {}),
      },
      fields: ["status", "endDate", "endReason", ...(changed.probationFailed ? ["probationStatus"] : [])],
      summary: `Ended the employment of ${employee.code} ${employee.name}: last day ${input.endDate} (${input.reason})${
        changed.probationFailed ? "; did not pass probation" : ""
      }`,
    },
  });

  return {
    status,
    endDate: input.endDate,
    shiftsCancelled: changed.cancelledShifts.length,
    draftsDeleted: changed.draftsDeleted,
    swapsCancelled: changed.swaps.length,
    leaveCancelled,
    leaveLeft,
    leaveAcross: later.filter((entry) => entry.against === "across").length,
    encashed,
    access,
  };
}

/** One payout: the one-off line and its ledger line, in the caller's transaction. */
async function encashOne(tx: Tx, actor: HrActor, employeeId: string, choice: EncashChoice, typeName: string, leaveYear: string, endDate: string): Promise<string> {
  const [type] = await tx.select().from(hrLeaveTypes).where(eq(hrLeaveTypes._id, choice.leaveTypeId)).limit(1);
  if (!type) throw new ValidationError({ encash: ["That leave type no longer exists"] });
  const [balance] = await tx
    .select({ days: sql<string>`coalesce(sum(${hrLeaveLedger.days}), 0)` })
    .from(hrLeaveLedger)
    .where(and(eq(hrLeaveLedger.employeeId, employeeId), eq(hrLeaveLedger.leaveTypeId, type._id), eq(hrLeaveLedger.leaveYear, leaveYear)));
  if (Number(balance?.days ?? 0) + 1e-9 < choice.days) {
    throw refuse(`Only ${Number(balance?.days ?? 0)} days of ${type.name} are left: reload and try again`, "LEAVE_BELOW_ZERO");
  }
  const [item] = await tx
    .insert(employeeOneOffItems)
    .values({
      employeeId,
      section: "earning",
      name: `${ENCASH_NAME}: ${typeName || type.name} (${choice.days} d)`.slice(0, 80),
      amount: choice.amount,
      note: `Employment ended on ${endDate}`,
      createdByUserId: actor.id,
      createdByName: actor.name,
    })
    .returning({ _id: employeeOneOffItems._id });
  await postLeaveEntry(tx, {
    employeeId,
    leaveTypeId: type._id,
    leaveYear,
    days: -choice.days,
    kind: "encash",
    entryKey: `encash:${item!._id}`,
    note: `Paid out on leaving (${endDate})`,
    byUserId: actor.id,
    byName: actor.name,
  });
  return item!._id;
}

async function stopLogin(actor: HrActor, employee: EmployeeRecord, endDate: string, now: Date): Promise<EmploymentEndResult["access"]> {
  const plan = await accessPlan(actor, employee, endDate, now);
  if (plan.action === "none") return { action: "none", reason: plan.reason };
  const staffActor = staffActorOf(actor);
  try {
    if (plan.action === "end_at") {
      await setStaffAccessEnd(staffActor, employee.login!.id, accessEndFor(endDate), actor.audit, now);
      return { action: "end_at", at: plan.at };
    }
    const { before, after } = await updateStaffMember(staffActor, employee.login!.id, { status: "suspended" });
    await auditStaffUpdated(actor.audit, before, after);
    return { action: "suspend" };
  } catch (error) {
    // The employment has ended either way; the answer says the login is still on.
    return { action: "none", reason: error instanceof Error ? error.message : "not_changed" };
  }
}

/** A pending payout taken back (before a pay run paid it): the line cancelled and the days back in the balance. */
export async function cancelLeavePayout(actor: HrActor, employeeId: string, oneOffId: string): Promise<void> {
  if (!hrCan(actor, "hr.run_payroll")) throw new AuthorizationError("Taking a payout back takes the permission to run payroll");
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (!isValidId(oneOffId)) throw new ValidationError("That payout does not exist");
  const days = await withTransaction("hr.employment.encash-cancel", async (tx) => {
    await lockEmployees(tx, [employee.id]);
    const [line] = await tx
      .select({ _id: hrLeaveLedger._id, leaveTypeId: hrLeaveLedger.leaveTypeId, leaveYear: hrLeaveLedger.leaveYear, days: hrLeaveLedger.days })
      .from(hrLeaveLedger)
      .where(and(eq(hrLeaveLedger.entryKey, `encash:${oneOffId}`), eq(hrLeaveLedger.employeeId, employee.id)))
      .limit(1);
    const [item] = await tx
      .update(employeeOneOffItems)
      .set({ status: "cancelled" })
      .where(and(eq(employeeOneOffItems._id, oneOffId), eq(employeeOneOffItems.employeeId, employee.id), eq(employeeOneOffItems.status, "pending")))
      .returning({ _id: employeeOneOffItems._id });
    if (!item || !line) throw refuse("This payout is on a pay run already, or was taken back", "PAYOUT_CLOSED");
    await postLeaveEntry(tx, {
      employeeId: employee.id,
      leaveTypeId: line.leaveTypeId,
      leaveYear: line.leaveYear,
      days: -line.days,
      kind: "encash",
      entryKey: `encash:cancel:${oneOffId}`,
      note: "Payout taken back",
      byUserId: actor.id,
      byName: actor.name,
    });
    return -line.days;
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "employee",
    resourceId: employee.id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: { after: { leavePayoutTakenBack: days }, fields: ["leavePayout"], summary: `Took back a leave payout of ${days} days from ${employee.code} ${employee.name}` },
  });
}

/** The payouts made when they left that no pay run has taken yet (the card lists them). */
export async function pendingLeavePayouts(actor: HrActor, employeeId: string): Promise<Array<{ id: string; name: string; amount: number; createdAt: string }> | null> {
  if (!hrCan(actor, "hr.view_pay")) return null;
  const employee = await loadVisibleEmployee(actor, employeeId);
  const rows = await getDb()
    .select({ id: employeeOneOffItems._id, name: employeeOneOffItems.name, amount: employeeOneOffItems.amount, createdAt: employeeOneOffItems.createdAt })
    .from(employeeOneOffItems)
    .innerJoin(hrLeaveLedger, eq(hrLeaveLedger.entryKey, sql`'encash:' || ${employeeOneOffItems._id}`))
    .where(and(eq(employeeOneOffItems.employeeId, employee.id), eq(employeeOneOffItems.status, "pending")))
    .orderBy(asc(employeeOneOffItems.createdAt));
  return rows.map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
}

// ---------------------------------------------------------------------------
// Hiring again

export interface RehireResult {
  status: "active";
  hireDate: string;
  /** What became of the login's access end date. */
  access: "cleared" | "none" | "kept";
  loginSuspended: boolean;
}

/**
 * Clears the end: a person still serving their notice simply stays; one who
 * has left starts again on a new first day after the old last one. Both
 * checklists start again. Cancelled shifts and leave stay cancelled.
 */
export async function rehireEmployee(actor: HrActor, employeeId: string, input: RehireInput, now = new Date()): Promise<RehireResult> {
  assertManage(actor);
  const employee = await loadVisibleEmployee(actor, employeeId);
  if (employee.version !== input.version) throw new ConflictError("This HR file changed meanwhile: reload it and try again");
  if (!employee.endDate) throw refuse("Their employment has not ended", "EMPLOYMENT_ACTIVE");
  const left = employee.status === "ended";
  if (left && !input.hireDate) throw new ValidationError({ hireDate: ["Pick their new first day"] });
  const hireDate = left ? input.hireDate! : employee.hireDate;
  if (left && rehireDateProblem({ hireDate, endDate: employee.endDate })) {
    throw new ValidationError({ hireDate: ["Their new first day comes after the day they left"] });
  }
  const settings = await getSettingsLean();
  await withTransaction("hr.employment.rehire", async (tx) => {
    const [row] = await tx
      .update(employees)
      .set({ status: "active", hireDate, endDate: null, endReason: null, endNote: null, version: sql`${employees.version} + 1`, updatedAt: now })
      .where(and(eq(employees._id, employee.id), eq(employees.version, input.version)))
      .returning({ _id: employees._id });
    if (!row) throw new ConflictError("This HR file changed meanwhile: reload it and try again");
    await clearChecklist(tx, employee.id, "offboarding");
    // HRM2 (W1-E): the provident fund and gratuity settled on leaving, undone.
    await undoStatutoryOnRehire(tx, actor, employee.id);
    if (left) {
      await clearChecklist(tx, employee.id, "onboarding");
      await copyChecklist(tx, employee.id, "onboarding", settings);
    }
  });

  let access: RehireResult["access"] = "none";
  if (employee.login && !employee.login.isOwner) {
    const [login] = await getDb().select({ accessEndsAt: users.accessEndsAt }).from(users).where(eq(users.id, employee.login.id)).limit(1);
    if (login?.accessEndsAt) {
      access = "kept";
      if (hrCan(actor, "staff.suspend") && employee.login.id !== actor.id) {
        try {
          await setStaffAccessEnd(staffActorOf(actor), employee.login.id, null, actor.audit, now);
          access = "cleared";
        } catch {
          access = "kept";
        }
      }
    }
  }

  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "employee",
    resourceId: employee.id,
    resourceName: `${employee.code} ${employee.name}`,
    changes: {
      before: { status: employee.status, hireDate: employee.hireDate, endDate: employee.endDate, endReason: employee.endReason },
      after: { status: "active", hireDate, endDate: null },
      fields: ["status", "hireDate", "endDate"],
      summary: left
        ? `Hired ${employee.code} ${employee.name} again from ${hireDate} (left on ${employee.endDate})${input.note ? `: ${input.note}` : ""}`
        : `Withdrew the end of ${employee.code} ${employee.name}'s employment (was ${employee.endDate})${input.note ? `: ${input.note}` : ""}`,
    },
  });
  return { status: "active", hireDate, access, loginSuspended: employee.login?.status === "suspended" };
}

// ---------------------------------------------------------------------------
// The day after

/**
 * Turns "Left" everyone whose last day has passed on their home branch's
 * clock. The hr-attendance job calls it every hour; returns how many.
 */
export async function closeEndedEmployments(now = new Date()): Promise<number> {
  const leaving = await getDb()
    .select({ _id: employees._id, endDate: employees.endDate, homeLocationId: employees.homeLocationId })
    .from(employees)
    .where(and(eq(employees.status, "active"), isNotNull(employees.endDate)));
  if (leaving.length === 0) return 0;
  const zones = await branchTimeZones([...new Set(leaving.map((row) => row.homeLocationId))]);
  const due = leaving.filter((row) => row.endDate! < hrDay(now, zones.get(row.homeLocationId) ?? "UTC")).map((row) => row._id);
  if (due.length === 0) return 0;
  const closed = await getDb()
    .update(employees)
    .set({ status: "ended", version: sql`${employees.version} + 1`, updatedAt: now })
    .where(and(inArray(employees._id, due), eq(employees.status, "active"), isNotNull(employees.endDate)))
    .returning({ _id: employees._id });
  return closed.length;
}
