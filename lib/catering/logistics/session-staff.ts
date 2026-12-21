import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cateringSessionStaff, CATERING_STAFF_ROLES, type CateringStaffRole, type CateringStaffStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { ConflictError, isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { tenantHasModule } from "@/lib/port-shims/entitlements";
import { newId } from "@/lib/ids";
import type { CateringActor } from "../catering-actor";
import { shiftHours } from "./equipment-rules";
import { eventFor, failIf, idOrNotFound, isId, isOpenEvent, LOGISTICS_READERS, LOGISTICS_WRITERS, num, problemsBag, requireCatering, round4, round6, rowsOf, sessionFor, textOrNull } from "./logistics-access";

/**
 * BT Catering lane C4 (D-808; 19-catering.md §২ row 13): who works an event's session.
 *
 * With the HRM module on, a row names a roster shift of HR (`hr_shifts`: the employee, the day and hours; one row per shift and
 * session): its hours come from the shift (span less break) unless typed. Otherwise (or for hired hands) a row is a name, a
 * role and a head count ("Waiters", 12). Each row carries its labour cost (typed: all its people), which session-costs.ts
 * writes to the event's project once the session was served. A row is released, never deleted (releaseSessionLogistics
 * releases a cancelled or moved session's rows). Every write is audited (`cateringEquipment`, the lane's one resource).
 */

const AUDIT_RESOURCE = "cateringEquipment" as const;
export const HRM_MODULE = "hrm";

export interface SessionStaffView {
  id: string;
  eventId: string;
  sessionId: string;
  shiftId: string | null;
  employeeId: string | null;
  staffId: string | null;
  name: string;
  role: CateringStaffRole;
  headcount: number;
  hours: number | null;
  cost: number;
  status: CateringStaffStatus;
  note: string | null;
  shiftStartsAt: string | null;
  shiftEndsAt: string | null;
}

type StaffRow = typeof cateringSessionStaff.$inferSelect;

export async function staffViews(executor: Executor, rows: StaffRow[]): Promise<SessionStaffView[]> {
  const shiftIds = rows.map((row) => row.shiftId).filter((id): id is string => Boolean(id));
  const shifts = new Map<string, { startsAt: string | null; endsAt: string | null }>();
  if (shiftIds.length) {
    const found = await rowsOf(executor, sql`select id, starts_at, ends_at from hr_shifts where id in (${sql.join(shiftIds.map((id) => sql`${id}`), sql`, `)})`);
    for (const shift of found) shifts.set(String(shift.id), { startsAt: shift.starts_at ? new Date(shift.starts_at as string).toISOString() : null, endsAt: shift.ends_at ? new Date(shift.ends_at as string).toISOString() : null });
  }
  return rows.map((row) => ({
    id: String(row._id),
    eventId: String(row.eventId),
    sessionId: String(row.sessionId),
    shiftId: row.shiftId ? String(row.shiftId) : null,
    employeeId: row.employeeId ? String(row.employeeId) : null,
    staffId: row.staffId ? String(row.staffId) : null,
    name: row.name,
    role: row.role,
    headcount: row.headcount,
    hours: row.hours === null ? null : num(row.hours),
    cost: num(row.cost),
    status: row.status,
    note: row.note ?? null,
    shiftStartsAt: row.shiftId ? (shifts.get(String(row.shiftId))?.startsAt ?? null) : null,
    shiftEndsAt: row.shiftId ? (shifts.get(String(row.shiftId))?.endsAt ?? null) : null,
  }));
}

export async function staffOfSessions(executor: Executor, sessionIds: readonly string[]): Promise<SessionStaffView[]> {
  if (sessionIds.length === 0) return [];
  const rows = await executor.select().from(cateringSessionStaff).where(inArray(cateringSessionStaff.sessionId, [...sessionIds])).orderBy(asc(cateringSessionStaff.createdAt));
  return staffViews(executor, rows);
}

export interface StaffInput {
  shiftId?: string | null;
  staffId?: string | null;
  name?: string | null;
  role?: CateringStaffRole | null;
  headcount?: number | null;
  hours?: number | null;
  cost?: number | null;
  note?: string | null;
}

function checkNumbers(input: StaffInput, add: (field: string, message: string) => void): void {
  if (input.role !== undefined && input.role !== null && !(CATERING_STAFF_ROLES as readonly string[]).includes(input.role)) add("role", "Pick a role");
  if (input.headcount !== undefined && input.headcount !== null && (!Number.isInteger(input.headcount) || input.headcount < 1 || input.headcount > 1000)) add("headcount", "A whole number from 1 to 1000");
  if (input.hours !== undefined && input.hours !== null && (!Number.isFinite(input.hours) || input.hours < 0 || input.hours > 10_000)) add("hours", "Hours from 0");
  if (input.cost !== undefined && input.cost !== null && (!Number.isFinite(input.cost) || input.cost < 0 || input.cost > 1_000_000_000)) add("cost", "An amount from 0");
}

async function shiftOf(tx: Tx, shiftId: string) {
  const [row] = await rowsOf(
    tx,
    sql`select s.id, s.employee_id, s.location_id, s.day::text as day, s.starts_at, s.ends_at, s.break_minutes, s.status, e.name, e.user_id
        from hr_shifts s join employees e on e.id = s.employee_id where s.id = ${shiftId} limit 1`,
  );
  return row ?? null;
}

const userOf = (actor: CateringActor) => (isId(actor.operator.id) ? actor.operator.id.toLowerCase() : null);

/** Adds a person (a roster shift) or a group of people to a session. */
export async function addSessionStaff(sessionId: string, input: StaffInput, actor: CateringActor): Promise<SessionStaffView> {
  requireCatering(actor, LOGISTICS_WRITERS);
  const { problems, add } = problemsBag();
  if (input.shiftId && !isId(input.shiftId)) add("shiftId", "Shift not found");
  if (input.staffId && !isId(input.staffId)) add("staffId", "Not one of the staff");
  if (!input.shiftId && !textOrNull(input.name, 160)) add("name", "A name, or pick a roster shift");
  checkNumbers(input, add);
  failIf(problems);
  const shiftId = input.shiftId ? input.shiftId.toLowerCase() : null;
  if (shiftId && !(await tenantHasModule(HRM_MODULE))) throw new ValidationError({ shiftId: ["HR is not on for this business: type the name instead"] });
  try {
    const id = await withTransaction("catering.staff.add", async (tx) => {
      const { session, event } = await sessionFor(tx, sessionId, actor);
      if (!isOpenEvent(event.status)) throw new ConflictError(`Event ${event.number} is ${event.status}`);
      if (session.status === "cancelled") throw new ConflictError(`Session ${session.name} was cancelled`);
      let name = textOrNull(input.name, 160);
      let employeeId: string | null = null;
      let staffId = input.staffId ? input.staffId.toLowerCase() : null;
      let hours = input.hours ?? null;
      if (shiftId) {
        const shift = await shiftOf(tx, shiftId);
        if (!shift) throw new ValidationError({ shiftId: ["Shift not found"] });
        if (shift.status === "cancelled") throw new ValidationError({ shiftId: ["That shift was cancelled"] });
        employeeId = String(shift.employee_id);
        name = name ?? String(shift.name ?? "Staff");
        staffId = staffId ?? (shift.user_id ? String(shift.user_id) : null);
        if (hours === null) hours = shiftHours(shift.starts_at as string, shift.ends_at as string, num(shift.break_minutes));
      }
      const rowId = newId();
      await tx.insert(cateringSessionStaff).values({
        _id: rowId,
        eventId: event.id,
        sessionId: session.id,
        shiftId,
        employeeId,
        staffId,
        name: name!,
        role: input.role ?? "waiter",
        headcount: shiftId ? 1 : (input.headcount ?? 1),
        hours: hours === null ? null : round6(hours),
        cost: round4(input.cost ?? 0),
        status: "active",
        note: textOrNull(input.note, 500),
        createdBy: userOf(actor),
      });
      await audit(actor.audit, { action: "CREATE", resource: AUDIT_RESOURCE, resourceId: rowId, resourceName: `${event.number} · ${session.name}`, changes: { after: { step: "staff_added", name, role: input.role ?? "waiter", shiftId, hours, cost: input.cost ?? 0 }, summary: `Staff added to ${event.number} ${session.name}: ${name}` } }, { tx });
      return rowId;
    });
    return (await staffViews(db, await db.select().from(cateringSessionStaff).where(eq(cateringSessionStaff._id, id))))[0]!;
  } catch (error) {
    if (isUniqueViolation(error)) throw new ConflictError("That shift is already on this session");
    throw error;
  }
}

async function lockStaff(tx: Tx, rowId: string, actor: CateringActor) {
  const id = idOrNotFound(rowId, "Not found");
  const [row] = await tx.select().from(cateringSessionStaff).where(eq(cateringSessionStaff._id, id)).for("update").limit(1);
  if (!row) throw new NotFoundError("Not found");
  const event = await eventFor(tx, String(row.eventId), actor).catch(() => {
    throw new NotFoundError("Not found");
  });
  return { row, event };
}

/** Changes a row's role, head count, hours, cost or note. */
export async function updateSessionStaff(rowId: string, input: StaffInput, actor: CateringActor): Promise<SessionStaffView> {
  requireCatering(actor, LOGISTICS_WRITERS);
  const { problems, add } = problemsBag();
  checkNumbers(input, add);
  if (input.name !== undefined && input.name !== null && !textOrNull(input.name, 160)) add("name", "A name");
  failIf(problems);
  const id = await withTransaction("catering.staff.update", async (tx) => {
    const { row, event } = await lockStaff(tx, rowId, actor);
    if (row.status !== "active") throw new ConflictError("This row was released");
    const set: Partial<typeof cateringSessionStaff.$inferInsert> = {};
    if (input.name) set.name = textOrNull(input.name, 160)!;
    if (input.role) set.role = input.role;
    if (input.headcount && !row.shiftId) set.headcount = input.headcount;
    if (input.hours !== undefined) set.hours = input.hours === null ? null : round6(input.hours);
    if (input.cost !== undefined && input.cost !== null) set.cost = round4(input.cost);
    if (input.note !== undefined) set.note = textOrNull(input.note, 500);
    if (Object.keys(set).length) await tx.update(cateringSessionStaff).set(set).where(eq(cateringSessionStaff._id, row._id));
    await audit(actor.audit, { action: "UPDATE", resource: AUDIT_RESOURCE, resourceId: String(row._id), resourceName: event.number, changes: { before: { hours: row.hours, cost: row.cost, role: row.role }, after: { step: "staff_changed", ...set }, summary: `Staff changed on ${event.number}: ${row.name}` } }, { tx });
    return row._id;
  });
  return (await staffViews(db, await db.select().from(cateringSessionStaff).where(eq(cateringSessionStaff._id, id))))[0]!;
}

/** Takes a row off its session. */
export async function releaseSessionStaff(rowId: string, actor: CateringActor): Promise<SessionStaffView> {
  requireCatering(actor, LOGISTICS_WRITERS);
  const id = await withTransaction("catering.staff.release", async (tx) => {
    const { row, event } = await lockStaff(tx, rowId, actor);
    if (row.status === "released") return row._id;
    await tx.update(cateringSessionStaff).set({ status: "released", releasedAt: new Date() }).where(eq(cateringSessionStaff._id, row._id));
    await audit(actor.audit, { action: "UPDATE", resource: AUDIT_RESOURCE, resourceId: String(row._id), resourceName: event.number, changes: { after: { step: "staff_released" }, summary: `Staff taken off ${event.number}: ${row.name}` } }, { tx });
    return row._id;
  });
  return (await staffViews(db, await db.select().from(cateringSessionStaff).where(eq(cateringSessionStaff._id, id))))[0]!;
}

/** The roster shifts of the event's branch on the session's day, not yet on the session (the picker; empty with HRM off). */
export async function rosterShiftsForSession(sessionId: string, actor: CateringActor): Promise<{ hrOn: boolean; shifts: Array<{ id: string; employeeId: string; name: string; startsAt: string; endsAt: string; hours: number; status: string; label: string | null }> }> {
  requireCatering(actor, LOGISTICS_READERS);
  const { session, event } = await sessionFor(db, sessionId, actor);
  if (!(await tenantHasModule(HRM_MODULE))) return { hrOn: false, shifts: [] };
  const taken = await db.select({ shiftId: cateringSessionStaff.shiftId }).from(cateringSessionStaff).where(and(eq(cateringSessionStaff.sessionId, session.id), eq(cateringSessionStaff.status, "active")));
  const takenIds = new Set(taken.map((row) => String(row.shiftId)));
  const rows = await rowsOf(
    db,
    sql`select s.id, s.employee_id, s.starts_at, s.ends_at, s.break_minutes, s.status, s.label, e.name
        from hr_shifts s join employees e on e.id = s.employee_id
        where s.location_id = ${event.locationId} and s.day = ${session.serveDate} and s.status <> 'cancelled'
        order by s.starts_at, e.name limit 200`,
  );
  return {
    hrOn: true,
    shifts: rows
      .filter((row) => !takenIds.has(String(row.id)))
      .map((row) => ({
        id: String(row.id),
        employeeId: String(row.employee_id),
        name: String(row.name ?? ""),
        startsAt: new Date(row.starts_at as string).toISOString(),
        endsAt: new Date(row.ends_at as string).toISOString(),
        hours: shiftHours(row.starts_at as string, row.ends_at as string, num(row.break_minutes)),
        status: String(row.status),
        label: row.label ? String(row.label) : null,
      })),
  };
}
