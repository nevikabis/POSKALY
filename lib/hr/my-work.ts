import "server-only";

import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import * as z from "zod";
import { ApiError, NotFoundError, ValidationError } from "@/lib/api/errors";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import type { LocationScope } from "@/lib/access/scope";
import { addDays } from "@/lib/dates/business-time";
import { clockPinStates } from "@/lib/hr/clock-pin";
import { daysBetween, hrDay, weekStart } from "@/lib/hr/hr-time";
import { branchTimeZone, branchTimeZones } from "@/lib/hr/hr-time-server";
import type { HrColour, PayFrequency, TimeEntrySource, TimeEntryStatus } from "@/lib/hr/hr-values";
import { cancelLeaveRequest, createLeaveRequest, employeeLeave, previewLeave, type LeaveBalanceRow, type LeaveCheck, type LeaveRequestView } from "@/lib/hr/leave-requests";
import { LeaveRequestSchema } from "@/lib/hr/leave-schemas";
import { listLeaveTypes } from "@/lib/hr/leave-types";
import { payPeriodOf, previousPayPeriod } from "@/lib/hr/my-work-rules";
import { breakMinutesOf, workedMinutesOf, type UnconfirmedEntry } from "@/lib/hr/time-clock-rules";
import { confirmOwnOfflineEntries, unconfirmedEntriesOf } from "@/lib/hr/time-clock";
import { getDb } from "@/lib/pg/client";
import { employees, hrLeaveRequests, hrShiftTemplates, hrShifts, hrTimeBreaks, hrTimeEntries, locations } from "@/lib/pg/schema";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * My work (docs/HRM_PLAN.md P32, §4.12): the signed-in person's own shifts,
 * hours and leave. Every function starts from the session's user id and finds
 * their HR file by it (`employees.user_id`, as `employeeOfUser` does); an
 * employee id a request sends is never read, so nobody reaches someone
 * else's data however they word the request. No permission is asked: it is
 * their own, while HR is on (the routes call `assertHrOn`).
 *
 * The leave a person asks for goes through W1-C's services (one writer,
 * rule 5): always pending, never approved by themselves, and only a pending
 * request of their own can be cancelled here. Confirming offline clock-ins
 * is W1-B's, with their PIN.
 */

/** Their own records are not limited by the branches their login may open. */
const OWN_RECORDS: LocationScope = { locationIds: null, registerIds: null };

/** The fields My work starts from, found by the login. */
interface MyFile {
  _id: string;
  code: string;
  name: string;
  status: "active" | "ended";
  userId: string;
  homeLocationId: string;
  payFrequency: PayFrequency;
  hasOwnPin: boolean;
}

/** The session's HR file; 404 when the login has none (it always should, P2). */
async function myFile(userId: string): Promise<MyFile> {
  const [row] = await getDb()
    .select({
      _id: employees._id,
      code: employees.code,
      name: employees.name,
      status: employees.status,
      homeLocationId: employees.homeLocationId,
      payFrequency: employees.payFrequency,
      hasOwnPin: sql<boolean>`${employees.pinHash} is not null`,
    })
    .from(employees)
    .where(eq(employees.userId, userId))
    .limit(1);
  if (!row) throw new NotFoundError("HR file");
  return { ...row, userId };
}

const isDay = (value: unknown): value is string => typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value);

/** A period asked for, or the default; refused when it is not one or is longer than 400 days. */
function periodOf(query: { from?: string; to?: string }, fallback: { from: string; to: string }): { from: string; to: string } {
  const from = query.from ?? fallback.from;
  const to = query.to ?? fallback.to;
  if (!isDay(from) || !isDay(to) || to < from) throw new ValidationError("Pick a period");
  if (daysBetween(from, to).length > 400) throw new ValidationError("Pick a period of at most 400 days");
  return { from, to };
}

export const MyPeriodQuerySchema = z.object({
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").optional(),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").optional(),
});

// ---------------------------------------------------------------------------
// Shifts

export interface MyShiftRow {
  id: string;
  day: string;
  startsAt: string;
  endsAt: string;
  breakMinutes: number;
  label: string | null;
  colour: HrColour;
  branchName: string;
  timeZone: string;
}

export interface MyShifts {
  employee: { name: string; code: string };
  from: string;
  to: string;
  today: string;
  weekStart: string;
  shifts: MyShiftRow[];
}

/** Their published shifts in a period; by default this week and next (P32). Drafts never. */
export async function myShifts(userId: string, query: { from?: string; to?: string } = {}, now = new Date()): Promise<MyShifts> {
  const me = await myFile(userId);
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const today = hrDay(now, await branchTimeZone(me.homeLocationId, settings));
  const thisWeek = weekStart(today, hr.weekStartsOn);
  const { from, to } = periodOf(query, { from: thisWeek, to: addDays(thisWeek, 13) });
  const rows = await getDb()
    .select({
      id: hrShifts._id,
      day: hrShifts.day,
      locationId: hrShifts.locationId,
      startsAt: hrShifts.startsAt,
      endsAt: hrShifts.endsAt,
      breakMinutes: hrShifts.breakMinutes,
      label: hrShifts.label,
      colour: hrShiftTemplates.colour,
      branchName: locations.name,
    })
    .from(hrShifts)
    .leftJoin(hrShiftTemplates, eq(hrShiftTemplates._id, hrShifts.templateId))
    .leftJoin(locations, eq(locations._id, hrShifts.locationId))
    .where(and(eq(hrShifts.employeeId, me._id), eq(hrShifts.status, "published"), gte(hrShifts.day, from), lte(hrShifts.day, to)))
    .orderBy(asc(hrShifts.startsAt), asc(hrShifts._id));
  const zones = await branchTimeZones(rows.map((row) => row.locationId), settings);
  return {
    employee: { name: me.name, code: me.code },
    from,
    to,
    today,
    weekStart: thisWeek,
    shifts: rows.map((row) => ({
      id: row.id,
      day: row.day,
      startsAt: row.startsAt.toISOString(),
      endsAt: row.endsAt.toISOString(),
      breakMinutes: row.breakMinutes,
      label: row.label,
      colour: row.colour ?? "gray",
      branchName: row.branchName ?? "",
      timeZone: zones.get(row.locationId) ?? "UTC",
    })),
  };
}

// ---------------------------------------------------------------------------
// Hours

export interface MyTimeEntryRow {
  id: string;
  day: string;
  branchName: string;
  timeZone: string;
  clockInAt: string;
  clockOutAt: string | null;
  status: TimeEntryStatus;
  inSource: TimeEntrySource;
  unconfirmed: boolean;
  breakMinutes: number;
  /** The clock's own count (breaks past the paid ones left out); 0 while the clock out is missing (P12). */
  workedMinutes: number;
  approved: boolean;
  /** Paid in an approved pay run: it no longer changes (P16). */
  locked: boolean;
}

export interface MyHours {
  from: string;
  to: string;
  today: string;
  weekStart: string;
  /** The pay period today is in, and the one before, for the period picker. */
  thisPeriod: { from: string; to: string };
  lastPeriod: { from: string; to: string };
  entries: MyTimeEntryRow[];
  /** Their offline clock-ins still to confirm, whatever their day. */
  toConfirm: UnconfirmedEntry[];
  /** Whether they have a PIN to confirm with. */
  hasPin: boolean;
}

/** Their time entries in a period, by default the pay period today is in (P32). */
export async function myHours(userId: string, query: { from?: string; to?: string } = {}, now = new Date()): Promise<MyHours> {
  const me = await myFile(userId);
  const settings = await getSettingsLean();
  const hr = normalizeHrSettings(settings.hr);
  const today = hrDay(now, await branchTimeZone(me.homeLocationId, settings));
  const rule = { monthlyPeriodStartDay: hr.monthlyPeriodStartDay, weeklyPeriodStart: hr.weeklyPeriodStart, weekStartsOn: hr.weekStartsOn };
  const thisPeriod = payPeriodOf(today, me.payFrequency, rule);
  const { from, to } = periodOf(query, thisPeriod);
  const db = getDb();
  const rows = await db
    .select({
      id: hrTimeEntries._id,
      day: hrTimeEntries.day,
      locationId: hrTimeEntries.locationId,
      branchName: locations.name,
      clockInAt: hrTimeEntries.clockInAt,
      clockOutAt: hrTimeEntries.clockOutAt,
      status: hrTimeEntries.status,
      inSource: hrTimeEntries.inSource,
      unconfirmed: hrTimeEntries.unconfirmed,
      approvedAt: hrTimeEntries.approvedAt,
      payRunId: hrTimeEntries.payRunId,
    })
    .from(hrTimeEntries)
    .leftJoin(locations, eq(locations._id, hrTimeEntries.locationId))
    .where(and(eq(hrTimeEntries.employeeId, me._id), gte(hrTimeEntries.day, from), lte(hrTimeEntries.day, to)))
    .orderBy(asc(hrTimeEntries.clockInAt), asc(hrTimeEntries._id));
  const breaks = rows.length
    ? await db
        .select({ timeEntryId: hrTimeBreaks.timeEntryId, startsAt: hrTimeBreaks.startsAt, endsAt: hrTimeBreaks.endsAt })
        .from(hrTimeBreaks)
        .where(inArray(hrTimeBreaks.timeEntryId, rows.map((row) => row.id)))
    : [];
  const breaksOf = new Map<string, { startsAt: Date; endsAt: Date | null }[]>();
  for (const span of breaks) breaksOf.set(span.timeEntryId, [...(breaksOf.get(span.timeEntryId) ?? []), span]);
  const zones = await branchTimeZones(rows.map((row) => row.locationId), settings);
  const pins = await clockPinStates([{ _id: me._id, userId: me.userId, hasOwnPin: me.hasOwnPin }]);

  return {
    from,
    to,
    today,
    weekStart: weekStart(today, hr.weekStartsOn),
    thisPeriod,
    lastPeriod: previousPayPeriod(today, me.payFrequency, rule),
    entries: rows.map((row) => {
      const spans = breaksOf.get(row.id) ?? [];
      const until = row.clockOutAt ?? now;
      return {
        id: row.id,
        day: row.day,
        branchName: row.branchName ?? "",
        timeZone: zones.get(row.locationId) ?? "UTC",
        clockInAt: row.clockInAt.toISOString(),
        clockOutAt: row.clockOutAt?.toISOString() ?? null,
        status: row.status,
        inSource: row.inSource,
        unconfirmed: row.unconfirmed,
        breakMinutes: breakMinutesOf(spans, until),
        workedMinutes: row.status === "missing_out" ? 0 : workedMinutesOf(row.clockInAt, until, spans, hr.paidBreakMinutes),
        approved: row.approvedAt !== null,
        locked: row.payRunId !== null,
      };
    }),
    toConfirm: await unconfirmedEntriesOf(me._id),
    hasPin: pins.get(me._id) ?? false,
  };
}

export const MyConfirmSchema = z.object({
  pin: z.string().min(1).max(16),
  entryIds: z.array(z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id")).min(1).max(50),
});

/** Confirms their own offline clock-ins with their PIN (P11), the till's check and lock. */
export async function confirmMyOfflineEntries(userId: string, input: z.infer<typeof MyConfirmSchema>): Promise<{ confirmed: number; toConfirm: UnconfirmedEntry[] }> {
  const me = await myFile(userId);
  return confirmOwnOfflineEntries({ employeeId: me._id, pin: input.pin, entryIds: input.entryIds });
}

// ---------------------------------------------------------------------------
// Leave

function ownViewer(actor: Pick<AccountingViewer, "userId" | "name">): Pick<AccountingViewer, "scope" | "permissions" | "userId" | "name"> {
  return { userId: actor.userId, name: actor.name, scope: OWN_RECORDS, permissions: [] };
}

export interface MyLeave {
  types: { id: string; name: string; colour: HrColour; paid: boolean; documentAfterDays: number | null }[];
  balances: LeaveBalanceRow | null;
  requests: LeaveRequestView[];
}

/** Their balances this leave year, every request of theirs, and the leave types they may ask for. */
export async function myLeave(actor: Pick<AccountingViewer, "userId" | "name">): Promise<MyLeave> {
  const me = await myFile(actor.userId);
  const [{ balances, requests }, types] = await Promise.all([employeeLeave(me._id, ownViewer(actor)), listLeaveTypes()]);
  return {
    types: types.map((type) => ({ id: type.id, name: type.name, colour: type.colour, paid: type.paid, documentAfterDays: type.documentAfterDays })),
    balances,
    requests,
  };
}

export const MyLeavePreviewSchema = z.object({
  leaveTypeId: z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id"),
  fromDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  toDay: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"),
  startsHalf: z.enum(["0", "1"]).optional(),
  endsHalf: z.enum(["0", "1"]).optional(),
});

/** What a request of theirs would take, and what stands in its way. */
export async function previewMyLeave(actor: Pick<AccountingViewer, "userId" | "name">, query: z.infer<typeof MyLeavePreviewSchema>): Promise<LeaveCheck> {
  const me = await myFile(actor.userId);
  return previewLeave({ ...query, employeeId: me._id }, ownViewer(actor));
}

/** A request of their own: the person, the approval and the shifts to cancel are never theirs to send. */
export const MyLeaveRequestSchema = LeaveRequestSchema.omit({ employeeId: true, approve: true, cancelShiftIds: true });

/** Asks for leave (§4.6): always pending; the branch's `hr.manage_leave` hear of it. */
export async function requestMyLeave(
  actor: AccountingActor,
  input: z.infer<typeof MyLeaveRequestSchema> & { requestKey?: string },
): Promise<LeaveRequestView> {
  const me = await myFile(actor.userId);
  return createLeaveRequest(
    {
      employeeId: me._id,
      leaveTypeId: input.leaveTypeId,
      fromDay: input.fromDay,
      toDay: input.toDay,
      startsHalf: input.startsHalf,
      endsHalf: input.endsHalf,
      reason: input.reason,
      requestKey: input.requestKey,
    },
    { ...actor, scope: OWN_RECORDS },
  );
}

export const MyLeaveCancelSchema = z.object({ version: z.number().int().min(0) });

/**
 * Cancels a pending request of their own. An approved one is the manager's to
 * cancel: the version read here is the one W1-C's cancel checks again under
 * its lock, so a request approved in between is refused as changed.
 */
export async function cancelMyLeave(actor: AccountingActor, requestId: string, input: z.infer<typeof MyLeaveCancelSchema>): Promise<LeaveRequestView> {
  const me = await myFile(actor.userId);
  const [row] = await getDb()
    .select({ status: hrLeaveRequests.status, version: hrLeaveRequests.version })
    .from(hrLeaveRequests)
    .where(and(eq(hrLeaveRequests._id, requestId), eq(hrLeaveRequests.employeeId, me._id)))
    .limit(1);
  if (!row) throw new NotFoundError("Leave request");
  if (row.status !== "pending") {
    throw new ApiError("Only a pending request can be cancelled here; ask your manager", 409, "LEAVE_NOT_PENDING");
  }
  if (row.version !== input.version) throw new ApiError("This request was changed by someone else; open it again", 409, "LEAVE_REQUEST_CHANGED");
  return cancelLeaveRequest(requestId, { version: row.version }, { ...actor, scope: OWN_RECORDS });
}
