import "server-only";

import { and, asc, desc, eq, gt, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { ApiError, NotFoundError, isUniqueViolation } from "@/lib/api/errors";
import { clockPersonById, clockPinStates, verifyClockPin, type ClockPerson } from "@/lib/hr/clock-pin";
import { notifyMissingClockOut } from "@/lib/hr/hr-notices";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { hrDay } from "@/lib/hr/hr-time";
import { branchTimeZone, branchTimeZones } from "@/lib/hr/hr-time-server";
import {
  clockStateOf,
  earlyMinutes,
  isStaleOpenEntry,
  lateMinutes,
  matchShift,
  offlineTimeProblem,
  stateAfter,
  stepsFor,
  workedMinutesOf,
  type ClockAction,
  type ClockEventResult,
  type ClockList,
  type ClockState,
  type OwnClockState,
  type UnconfirmedEntry,
} from "@/lib/hr/time-clock-rules";
import { getDb } from "@/lib/pg/client";
import { employeeLocations, employees, hrShifts, hrTimeBreaks, hrTimeEntries, locations } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * The time clock at the till (docs/HRM_PLAN.md §4.3, P9–P12).
 *
 * `recordClockEvent` is the one writer of time entries from the till (rule 5;
 * the timesheet service of W2-A is the other): a clock in opens an entry, a
 * break starts and ends inside it, a clock out closes it. Online, the person
 * proves who they are with their PIN (lib/hr/clock-pin.ts); a till that was
 * offline replays its queued events with `offlineAt` and no PIN, and the
 * entry is marked unconfirmed until that person (with their PIN) or a manager
 * confirms it. Payroll counts confirmed entries only.
 *
 * - One open entry per person (a partial unique index); each person's events
 *   take their HR file's row lock, so two tills cannot clock the same person
 *   in twice.
 * - An open entry from an earlier day, or open past Settings → HR "clock out
 *   missing after", turns `missing_out` before anything else happens and
 *   counts no hours until a manager fixes it (P12). posify never makes up a
 *   clock out.
 * - Someone clocks in only at their own branches (home, or the others on
 *   their file) unless Settings → HR allows any branch (P10); the PIN is
 *   checked first, so the refusal names their branch only to them.
 * - The same `clientRequestId` sent again answers with the first result
 *   (`in_request_key`, `out_request_key` and the breaks' keys).
 * - A clock event from the till is not written to the activity log: the
 *   entry is its own record. A change by hand is (W2-A).
 */

/** Who is working the till the event is taken at (the switched-in cashier, else the signed-in account). */
export interface ClockActor {
  id: string;
  name: string;
}

export interface RecordClockEventInput {
  employeeId: string;
  action: ClockAction;
  /** The till and its branch, as the route resolved and checked them. */
  registerId: string;
  locationId: string;
  actor: ClockActor;
  /** The till's own key for this event: sent again, the first answer comes back. */
  clientRequestId: string;
  /** Online: the person's PIN. */
  pin?: string;
  /** A replay of an event the till took offline: when it happened, on the device's clock. No PIN. */
  offlineAt?: Date;
  now?: Date;
}

/** A refusal the till words in its own language from `code` and `details`. */
function clockRefusal(message: string, status: number, code: string, details?: Record<string, unknown>): ApiError {
  const error = new ApiError(message, status, code);
  if (details) error.details = details;
  return error;
}

const ACTION_REFUSAL: Record<ClockState, Partial<Record<ClockAction, string>>> = {
  out: { break_start: "is not clocked in", break_end: "is not clocked in", clock_out: "is not clocked in" },
  in: { clock_in: "is already clocked in", break_end: "is not on a break" },
  break: { clock_in: "is already clocked in", break_start: "is already on a break" },
};

/** The branches someone may clock in at: their home and the others on their file. */
async function branchesOf(employeeId: string, homeLocationId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ locationId: employeeLocations.locationId })
    .from(employeeLocations)
    .where(eq(employeeLocations.employeeId, employeeId));
  return [homeLocationId, ...rows.map((row) => row.locationId)];
}

/** P10: refuses a branch that is not theirs, unless Settings → HR lets anyone clock in anywhere. */
async function assertClockBranch(person: ClockPerson, locationId: string, hr: HrSettings): Promise<void> {
  if (hr.clockAnyBranch) return;
  if ((await branchesOf(person._id, person.homeLocationId)).includes(locationId)) return;
  const [home] = await getDb().select({ name: locations.name }).from(locations).where(eq(locations._id, person.homeLocationId)).limit(1);
  const branch = home?.name ?? "another branch";
  throw clockRefusal(`${person.name} works at ${branch}, not here`, 422, "CLOCK_WRONG_BRANCH", { name: person.name, branch });
}

/** The published shifts at a branch an event at `at` could belong to: those within a day either side. */
async function shiftsAround(executor: Executor, employeeId: string, locationId: string, at: Date) {
  const day = 24 * 60 * 60_000;
  return executor
    .select({ id: hrShifts._id, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
    .from(hrShifts)
    .where(
      and(
        eq(hrShifts.employeeId, employeeId),
        eq(hrShifts.locationId, locationId),
        eq(hrShifts.status, "published"),
        gt(hrShifts.endsAt, new Date(at.getTime() - day)),
        lt(hrShifts.startsAt, new Date(at.getTime() + day)),
      ),
    )
    .orderBy(asc(hrShifts.startsAt));
}

async function shiftById(executor: Executor, shiftId: string | null) {
  if (!shiftId) return null;
  const [row] = await executor.select({ startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt }).from(hrShifts).where(eq(hrShifts._id, shiftId)).limit(1);
  return row ?? null;
}

async function breaksOf(executor: Executor, entryId: string) {
  return executor
    .select({
      _id: hrTimeBreaks._id,
      startsAt: hrTimeBreaks.startsAt,
      endsAt: hrTimeBreaks.endsAt,
      startRequestKey: hrTimeBreaks.startRequestKey,
      endRequestKey: hrTimeBreaks.endRequestKey,
    })
    .from(hrTimeBreaks)
    .where(eq(hrTimeBreaks.timeEntryId, entryId))
    .orderBy(asc(hrTimeBreaks.startsAt));
}

/** This person's offline entries still to confirm, newest first. */
export async function unconfirmedEntriesOf(employeeId: string, executor: Executor = getDb()): Promise<UnconfirmedEntry[]> {
  const rows = await executor
    .select({ _id: hrTimeEntries._id, day: hrTimeEntries.day, clockInAt: hrTimeEntries.clockInAt, clockOutAt: hrTimeEntries.clockOutAt })
    .from(hrTimeEntries)
    .where(and(eq(hrTimeEntries.employeeId, employeeId), eq(hrTimeEntries.unconfirmed, true)))
    .orderBy(desc(hrTimeEntries.clockInAt))
    .limit(20);
  return rows.map((row) => ({ id: row._id, day: row.day, clockInAt: row.clockInAt.toISOString(), clockOutAt: row.clockOutAt?.toISOString() ?? null }));
}

type EntryRow = typeof hrTimeEntries.$inferSelect;
type BreakRow = Awaited<ReturnType<typeof breaksOf>>[number];

async function resultFor(
  executor: Executor,
  facts: {
    person: Pick<ClockPerson, "_id" | "name" | "code">;
    action: ClockAction;
    at: Date;
    entry: Pick<EntryRow, "_id" | "clockInAt" | "clockOutAt" | "shiftId" | "unconfirmed">;
    breaks: readonly BreakRow[];
    settings: HrSettings;
    withConfirm: boolean;
  },
): Promise<ClockEventResult> {
  const { person, action, at, entry, breaks, settings } = facts;
  const shift = await shiftById(executor, entry.shiftId);
  const result: ClockEventResult = {
    employee: { id: person._id, name: person.name, code: person.code },
    action,
    at: at.toISOString(),
    state: stateAfter(action),
    entryId: entry._id,
    unconfirmed: entry.unconfirmed,
    shift: shift ? { startsAt: shift.startsAt.toISOString(), endsAt: shift.endsAt.toISOString() } : null,
    toConfirm: facts.withConfirm ? await unconfirmedEntriesOf(person._id, executor) : [],
  };
  if (action === "clock_in" && shift) result.lateMinutes = lateMinutes(shift.startsAt, entry.clockInAt, settings.graceMinutes);
  if (action === "clock_out" && entry.clockOutAt) {
    if (shift) result.earlyMinutes = earlyMinutes(shift.endsAt, entry.clockOutAt, settings.graceMinutes);
    result.workedMinutes = workedMinutesOf(entry.clockInAt, entry.clockOutAt, breaks, settings.paidBreakMinutes);
  }
  return result;
}

/**
 * The answer to an event already recorded under this key, or null: a till
 * that lost the first answer, or an offline queue replayed twice. A key
 * already used for someone else or another action is refused.
 */
async function replayOf(input: RecordClockEventInput, settings: HrSettings): Promise<ClockEventResult | null> {
  const key = input.clientRequestId;
  const db = getDb();
  let [entry] = await db
    .select()
    .from(hrTimeEntries)
    .where(or(eq(hrTimeEntries.inRequestKey, key), eq(hrTimeEntries.outRequestKey, key)))
    .limit(1);
  let action: ClockAction | null = entry ? (entry.outRequestKey === key ? "clock_out" : "clock_in") : null;
  if (!entry) {
    const [span] = await db
      .select({ timeEntryId: hrTimeBreaks.timeEntryId, startRequestKey: hrTimeBreaks.startRequestKey })
      .from(hrTimeBreaks)
      .where(or(eq(hrTimeBreaks.startRequestKey, key), eq(hrTimeBreaks.endRequestKey, key)))
      .limit(1);
    if (!span) return null;
    [entry] = await db.select().from(hrTimeEntries).where(eq(hrTimeEntries._id, span.timeEntryId)).limit(1);
    action = span.startRequestKey === key ? "break_start" : "break_end";
  }
  if (!entry || !action) return null;
  if (entry.employeeId !== input.employeeId || action !== input.action) {
    throw clockRefusal("This request key was already used for another clock event", 422, "IDEMPOTENCY_KEY_REUSED");
  }
  const person = await clockPersonById(entry.employeeId);
  if (!person) return null;
  const breaks = await breaksOf(db, entry._id);
  let at: Date;
  if (action === "clock_in") at = entry.clockInAt;
  else if (action === "clock_out") at = entry.clockOutAt ?? entry.clockInAt;
  else if (action === "break_start") at = breaks.find((span) => span.startRequestKey === key)?.startsAt ?? entry.clockInAt;
  else at = breaks.find((span) => span.endRequestKey === key)?.endsAt ?? entry.clockInAt;
  return { ...(await resultFor(db, { person, action, at, entry, breaks, settings, withConfirm: false })), replayed: true };
}

/**
 * Turns this person's stale open entry, if any, into `missing_out` (P12) and
 * marks it told: the caller tells the managers once the event commits.
 * Returns the open entry still standing (null when none) and the ids turned.
 */
async function settleOpenEntry(tx: Tx, employeeId: string, at: Date, settings: HrSettings): Promise<{ open: EntryRow | null; missing: string[] }> {
  const [open] = await tx
    .select()
    .from(hrTimeEntries)
    .where(and(eq(hrTimeEntries.employeeId, employeeId), eq(hrTimeEntries.status, "open")))
    .limit(1);
  if (!open) return { open: null, missing: [] };
  const zone = await branchTimeZone(open.locationId);
  // An offline event from before the entry opened cannot age it.
  const asOf = at.getTime() < open.clockInAt.getTime() ? open.clockInAt : at;
  if (!isStaleOpenEntry(open, asOf, hrDay(asOf, zone), settings.missingClockOutHours)) return { open, missing: [] };
  await tx
    .update(hrTimeEntries)
    .set({ status: "missing_out", missingNotifiedAt: new Date(), version: sql`${hrTimeEntries.version} + 1` })
    .where(and(eq(hrTimeEntries._id, open._id), eq(hrTimeEntries.status, "open")));
  return { open: null, missing: [open._id] };
}

/**
 * Records one clock event (see the file comment). Throws 403 for a wrong PIN
 * (the till's own lock applies), 422 `CLOCK_WRONG_BRANCH` for someone not of
 * this branch, 409 `CLOCK_STATE` for an action their state does not allow,
 * and 422 for an offline time too old, in the future or out of order: an
 * offline replay refused that way waits on the till for a person to look (P11).
 */
export async function recordClockEvent(input: RecordClockEventInput): Promise<ClockEventResult> {
  const now = input.now ?? new Date();
  const stored = await getSettingsLean();
  await assertHrOn(stored);
  const settings = normalizeHrSettings(stored.hr);

  const replay = await replayOf(input, settings);
  if (replay) return replay;

  const offline = input.offlineAt !== undefined;
  let person: ClockPerson;
  if (offline) {
    const found = await clockPersonById(input.employeeId);
    if (!found) throw new NotFoundError("Employee");
    if (found.status !== "active") throw clockRefusal(`${found.name} no longer works here`, 422, "CLOCK_ENDED", { name: found.name });
    person = found;
    const problem = offlineTimeProblem(input.offlineAt!, now);
    if (problem === "too_old") {
      throw clockRefusal("This offline clock event is more than 72 hours old: a manager adds it on the timesheet", 422, "CLOCK_OFFLINE_TOO_OLD");
    }
    if (problem === "in_future") throw clockRefusal("This offline clock event is in the future: check the POS's clock", 422, "CLOCK_OFFLINE_IN_FUTURE");
  } else {
    person = await verifyClockPin({ employeeId: input.employeeId, pin: input.pin ?? "", now });
  }
  await assertClockBranch(person, input.locationId, settings);

  const at = offline ? input.offlineAt! : now;
  const source = offline ? ("offline" as const) : ("till" as const);
  const zone = await branchTimeZone(input.locationId, stored);
  const key = input.clientRequestId;

  let missing: string[] = [];
  let outcome: { entry: EntryRow; breaks: BreakRow[] };
  try {
    outcome = await withTransaction("hr.clock-event", async (tx) => {
      // One person's events one at a time, from any till.
      await tx.select({ _id: employees._id }).from(employees).where(eq(employees._id, person._id)).for("update");
      const settled = await settleOpenEntry(tx, person._id, at, settings);
      missing = settled.missing;
      const open = settled.open;
      const openBreak = open ? ((await breaksOf(tx, open._id)).find((span) => !span.endsAt) ?? null) : null;
      const state = clockStateOf(open ? { onBreak: Boolean(openBreak) } : null);
      const steps = stepsFor(state, input.action);
      if (!steps) {
        throw clockRefusal(`${person.name} ${ACTION_REFUSAL[state][input.action] ?? "cannot do that now"}`, 409, "CLOCK_STATE", { name: person.name, state });
      }
      if ((open && at.getTime() < open.clockInAt.getTime()) || (openBreak && at.getTime() < openBreak.startsAt.getTime())) {
        throw clockRefusal("This clock event is earlier than the one it follows", 422, "CLOCK_OUT_OF_ORDER");
      }

      let entry = open;
      for (const step of steps) {
        if (step === "open_entry") {
          // A time a till took offline may fall inside an entry recorded since.
          const [overlap] = await tx
            .select({ _id: hrTimeEntries._id })
            .from(hrTimeEntries)
            .where(and(eq(hrTimeEntries.employeeId, person._id), lte(hrTimeEntries.clockInAt, at), gt(hrTimeEntries.clockOutAt, at)))
            .limit(1);
          if (overlap) throw clockRefusal(`${person.name} was already clocked in at that time`, 409, "CLOCK_OVERLAP", { name: person.name });
          const shift = matchShift(await shiftsAround(tx, person._id, input.locationId, at), at, null);
          [entry] = await tx
            .insert(hrTimeEntries)
            .values({
              employeeId: person._id,
              locationId: input.locationId,
              registerId: input.registerId,
              day: hrDay(at, zone),
              clockInAt: at,
              status: "open",
              inSource: source,
              unconfirmed: offline,
              shiftId: shift?.id ?? null,
              inByUserId: input.actor.id,
              inByName: input.actor.name,
              inRequestKey: key,
            })
            .returning();
        } else if (step === "start_break") {
          await tx.insert(hrTimeBreaks).values({ timeEntryId: entry!._id, startsAt: at, source, startRequestKey: key });
        } else if (step === "end_break") {
          // A break ended on the way out leaves the clock out its own key.
          const breakKey = input.action === "break_end" ? key : `${key}:break`;
          await tx.update(hrTimeBreaks).set({ endsAt: at, endRequestKey: breakKey }).where(and(eq(hrTimeBreaks._id, openBreak!._id), isNull(hrTimeBreaks.endsAt)));
        } else {
          const current = entry!;
          const shift = matchShift(await shiftsAround(tx, person._id, current.locationId, current.clockInAt), current.clockInAt, at);
          [entry] = await tx
            .update(hrTimeEntries)
            .set({
              clockOutAt: at,
              status: "closed",
              outSource: source,
              outByUserId: input.actor.id,
              outByName: input.actor.name,
              outRequestKey: key,
              shiftId: shift?.id ?? null,
              // Either end taken offline leaves the entry to confirm.
              unconfirmed: current.unconfirmed || offline,
              version: sql`${hrTimeEntries.version} + 1`,
            })
            .where(eq(hrTimeEntries._id, current._id))
            .returning();
        }
      }
      return { entry: entry!, breaks: await breaksOf(tx, entry!._id) };
    });
  } catch (error) {
    // The same key raced itself from two tabs: the first won; answer with it.
    if (isUniqueViolation(error)) {
      const again = await replayOf(input, settings);
      if (again) return again;
    }
    throw error;
  }

  if (missing.length > 0) await notifyMissingClockOut({ timeEntryIds: missing });
  return resultFor(getDb(), { person, action: input.action, at, entry: outcome.entry, breaks: outcome.breaks, settings, withConfirm: !offline });
}

/**
 * The person confirms their own offline entries with their PIN, at the till
 * (P11, `POST /api/hr/clock/confirm`). Only their own unconfirmed entries that
 * no pay run has locked; any other id is passed over.
 */
export async function confirmOwnOfflineEntries(params: {
  employeeId: string;
  pin: string;
  entryIds: readonly string[];
  now?: Date;
}): Promise<{ confirmed: number; toConfirm: UnconfirmedEntry[] }> {
  const now = params.now ?? new Date();
  await assertHrOn();
  const person = await verifyClockPin({ employeeId: params.employeeId, pin: params.pin, now });
  const ids = [...new Set(params.entryIds)];
  if (ids.length === 0) return { confirmed: 0, toConfirm: await unconfirmedEntriesOf(person._id) };
  const confirmed = await getDb()
    .update(hrTimeEntries)
    .set({
      unconfirmed: false,
      confirmedAt: now,
      // Confirmed by the person themselves, with their PIN.
      confirmedByUserId: person.userId,
      confirmedByName: person.name,
      version: sql`${hrTimeEntries.version} + 1`,
    })
    .where(
      and(
        eq(hrTimeEntries.employeeId, person._id),
        eq(hrTimeEntries.unconfirmed, true),
        isNull(hrTimeEntries.payRunId),
        inArray(hrTimeEntries._id, ids),
      ),
    )
    .returning({ _id: hrTimeEntries._id });
  return { confirmed: confirmed.length, toConfirm: await unconfirmedEntriesOf(person._id) };
}

/**
 * The people who may clock in at a branch and where each stands (`GET
 * /api/hr/clock`): its staff (home or another branch on their file), or
 * everyone employed when Settings → HR lets anyone clock in anywhere. An open
 * entry past "clock out missing after" shows as out; the next clock in turns
 * it `missing_out`. Names, numbers and times only: the list is shown at the
 * counter, and kept on the till for offline use.
 */
export async function clockListFor(locationId: string, now = new Date()): Promise<ClockList> {
  const stored = await getSettingsLean();
  await assertHrOn(stored);
  const settings = normalizeHrSettings(stored.hr);
  const db = getDb();
  const zone = await branchTimeZone(locationId, stored);
  const today = hrDay(now, zone);

  const branchStaff = sql`(${employees.homeLocationId} = ${locationId} or exists (select 1 from ${employeeLocations} where ${employeeLocations.employeeId} = ${employees._id} and ${employeeLocations.locationId} = ${locationId}))`;
  const people = await db
    .select({ _id: employees._id, code: employees.code, name: employees.name, userId: employees.userId, hasOwnPin: sql<boolean>`${employees.pinHash} is not null` })
    .from(employees)
    .where(and(eq(employees.status, "active"), settings.clockAnyBranch ? undefined : branchStaff))
    .orderBy(asc(employees.name), asc(employees.code))
    .limit(500);
  if (people.length === 0) return { locationId, timeZone: zone, people: [] };
  const ids = people.map((person) => person._id);

  const open = await db
    .select({ _id: hrTimeEntries._id, employeeId: hrTimeEntries.employeeId, locationId: hrTimeEntries.locationId, day: hrTimeEntries.day, clockInAt: hrTimeEntries.clockInAt })
    .from(hrTimeEntries)
    .where(and(inArray(hrTimeEntries.employeeId, ids), eq(hrTimeEntries.status, "open")));
  const zones = await branchTimeZones(open.map((entry) => entry.locationId), stored);
  const live = open.filter((entry) => !isStaleOpenEntry(entry, now, hrDay(now, zones.get(entry.locationId) ?? zone), settings.missingClockOutHours));
  const openBreaks = live.length
    ? await db
        .select({ timeEntryId: hrTimeBreaks.timeEntryId, startsAt: hrTimeBreaks.startsAt })
        .from(hrTimeBreaks)
        .where(and(inArray(hrTimeBreaks.timeEntryId, live.map((entry) => entry._id)), isNull(hrTimeBreaks.endsAt)))
    : [];
  const breakOf = new Map(openBreaks.map((span) => [span.timeEntryId, span.startsAt]));
  const openOf = new Map(live.map((entry) => [entry.employeeId, entry]));

  const shifts = await db
    .select({ employeeId: hrShifts.employeeId, startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
    .from(hrShifts)
    .where(and(inArray(hrShifts.employeeId, ids), eq(hrShifts.locationId, locationId), eq(hrShifts.status, "published"), eq(hrShifts.day, today)))
    .orderBy(asc(hrShifts.startsAt));
  const shiftOf = new Map<string, { startsAt: Date; endsAt: Date }>();
  for (const shift of shifts) if (!shiftOf.has(shift.employeeId)) shiftOf.set(shift.employeeId, shift);

  const pins = await clockPinStates(people);
  return {
    locationId,
    timeZone: zone,
    people: people.map((person) => {
      const entry = openOf.get(person._id);
      const onBreak = entry ? breakOf.get(entry._id) : undefined;
      const shift = shiftOf.get(person._id);
      return {
        id: person._id,
        name: person.name,
        code: person.code,
        state: clockStateOf(entry ? { onBreak: Boolean(onBreak) } : null),
        since: (onBreak ?? entry?.clockInAt)?.toISOString() ?? null,
        shift: shift ? { startsAt: shift.startsAt.toISOString(), endsAt: shift.endsAt.toISOString() } : null,
        hasPin: pins.get(person._id) ?? false,
      };
    }),
  };
}

/** Where a login stands on the clock at a branch: null without an HR file there. */
export async function ownClockState(userId: string, locationId: string, now = new Date()): Promise<OwnClockState | null> {
  const [file] = await getDb().select({ _id: employees._id }).from(employees).where(eq(employees.userId, userId)).limit(1);
  if (!file) return null;
  const person = (await clockListFor(locationId, now)).people.find((entry) => entry.id === file._id);
  return person ? { employeeId: person.id, name: person.name, state: person.state, shift: person.shift } : null;
}
