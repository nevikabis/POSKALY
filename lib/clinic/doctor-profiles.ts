import { and, asc, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { doctorProfiles, employees, locations, products, queueCounters, queueServices, serviceSettings, staffServiceLevels, staffSkills, type ChamberHoursJson } from "@/lib/pg/schema";
import { newId } from "@/lib/ids";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { canAccessLocation } from "@/lib/access/scope";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { addDays, businessDay } from "@/lib/dates/business-time";
import { instantAtMinute, weekDayOf } from "@/lib/hr/hr-time";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { assertAppointmentsOnPlan, assertId, APPOINTMENT_KEYS, requireAppointmentKey, type AppointmentActor } from "@/lib/appointments/appointment-actor";
import { auditAppointment } from "@/lib/appointments/appointment-audit";
import { readAppointmentSettings } from "@/lib/appointments/appointment-config";
import type { ConsultationFees } from "./consultation-fee";

/**
 * BT T2 Clinic (D-755): a doctor's profile (db/schema/clinic.ts), on Appointments → Staff and skills.
 *
 * - Read with `appointments.view`; saved whole with `appointments.settings` (an Activity-log row, area `staff`).
 * - Chamber hours: weekly sittings by branch on the branch's clock; the slot engine adds them to the doctor's working time
 *   (`chamberWindows`), so a doctor with no HR roster is still bookable in their chamber.
 * - Fees: the consultation service and the new, follow-up and report fees with their windows (clinic/consultation-fee.ts).
 * - Own serial: on save, each chamber branch gets the doctor's queue service (the first free letter, their initial first)
 *   and a counter that calls it, while the plan has queue tickets. Made once: a service the owner renamed, paused or
 *   archived is never made again for that branch while one is live; switching it off leaves the queue as it is.
 * - CLN-A (D-941): saving an active profile makes the doctor bookable ("Can be booked") and adds the consultation service
 *   to their services when missing, in the same transaction (makeBookable); a chamber branch counts as one of their
 *   branches for the calendar and the slot engine (service-setup.ts listStaffSetup, slots.ts bookablePeople). Switching
 *   the profile off changes neither: the staff screen's switch is the owner's.
 * - CLN-A (D-941): the doctors' list carries Settings → Appointments `doctorProfiles` (`doctorProfilesOn`), so a clinic
 *   manager, who holds `appointments.settings` but no `settings.*` key, learns it without reading the settings document.
 */

export const QUEUE_FEATURE = "queue.tickets";
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const MAX_CHAMBERS = 42;
const MAX_FEE = 10_000_000;

export interface DoctorSerialView {
  locationId: string;
  serviceId: string;
  letter: string;
}

export interface DoctorProfileView {
  employeeId: string;
  employeeName: string;
  displayName: string;
  specialty: string | null;
  degrees: string | null;
  registrationNo: string | null;
  chambers: ChamberHoursJson[];
  consultationProductId: string | null;
  consultationName: string | null;
  fees: ConsultationFees;
  ownSerial: boolean;
  serials: DoctorSerialView[];
  /** BT T3 (D-756): the doctor's share in percent of their consultations and of the tests they order (null: none). */
  consultationSharePct: number | null;
  labSharePct: number | null;
  isActive: boolean;
}

export interface DoctorProfileInput {
  displayName?: string | null;
  specialty?: string | null;
  degrees?: string | null;
  registrationNo?: string | null;
  chambers?: ChamberHoursJson[];
  consultationProductId?: string | null;
  newFee?: number | null;
  followUpFee?: number | null;
  followUpDays?: number | null;
  reportFee?: number | null;
  reportDays?: number | null;
  ownSerial?: boolean;
  consultationSharePct?: number | null;
  labSharePct?: number | null;
  isActive?: boolean;
}

type ProfileRow = typeof doctorProfiles.$inferSelect;

const text = (value: string | null | undefined, max: number, field: string, problems: Record<string, string[]>): string | null => {
  const trimmed = (value ?? "").trim();
  if (trimmed.length > max) problems[field] = [`At most ${max} characters`];
  return trimmed || null;
};

const minuteOf = (time: string): number => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** What is wrong with a profile's chamber hours and fees, by field (empty: nothing). Pure. */
export function doctorProfileProblems(input: DoctorProfileInput): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  const chambers = input.chambers ?? [];
  if (chambers.length > MAX_CHAMBERS) problems.chambers = [`At most ${MAX_CHAMBERS} sittings`];
  for (const [index, sitting] of chambers.entries()) {
    const at = `chambers.${index}`;
    if (!Number.isInteger(sitting.weekday) || sitting.weekday < 0 || sitting.weekday > 6) problems[at] = ["Choose the day of the week"];
    else if (!TIME.test(sitting.from) || !TIME.test(sitting.to)) problems[at] = ["Give the hours as HH:MM"];
    else if (minuteOf(sitting.to) <= minuteOf(sitting.from)) problems[at] = ["The sitting ends after it starts"];
  }
  // Two sittings of one day may not overlap (two branches at once is a mistake too).
  for (let a = 0; a < chambers.length; a += 1) {
    for (let b = a + 1; b < chambers.length; b += 1) {
      const x = chambers[a]!;
      const y = chambers[b]!;
      if (x.weekday !== y.weekday || !TIME.test(x.from) || !TIME.test(x.to) || !TIME.test(y.from) || !TIME.test(y.to)) continue;
      if (minuteOf(x.from) < minuteOf(y.to) && minuteOf(y.from) < minuteOf(x.to)) problems[`chambers.${b}`] = ["It overlaps another sitting of that day"];
    }
  }
  const fee = (value: number | null | undefined, field: string) => {
    if (value === null || value === undefined) return;
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > MAX_FEE) problems[field] = ["Give an amount of 0 or more"];
  };
  const days = (value: number | null | undefined, field: string) => {
    if (value === null || value === undefined) return;
    if (!Number.isInteger(value) || value < 1 || value > 90) problems[field] = ["1 to 90 days"];
  };
  fee(input.newFee, "newFee");
  fee(input.followUpFee, "followUpFee");
  fee(input.reportFee, "reportFee");
  // BT T3 (D-756): the share rates, percent.
  for (const field of ["consultationSharePct", "labSharePct"] as const) {
    const value = input[field];
    if (value !== null && value !== undefined && (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 100)) problems[field] = ["0 to 100 percent"];
  }
  days(input.followUpDays, "followUpDays");
  days(input.reportDays, "reportDays");
  const set = (value: unknown) => value !== null && value !== undefined;
  if (set(input.followUpFee) !== set(input.followUpDays)) problems.followUpDays ??= ["A follow-up fee needs its days, and days need the fee"];
  if (set(input.reportFee) !== set(input.reportDays)) problems.reportDays ??= ["A report fee needs its days, and days need the fee"];
  if ((set(input.followUpFee) || set(input.reportFee)) && !set(input.newFee)) problems.newFee ??= ["Give the new-patient fee first"];
  if (set(input.newFee) && !input.consultationProductId) problems.consultationProductId = ["Choose the consultation service the fees are for"];
  return problems;
}

async function viewsOf(rows: readonly ProfileRow[], executor: Executor): Promise<DoctorProfileView[]> {
  if (rows.length === 0) return [];
  const employeeIds = rows.map((row) => row.employeeId);
  const productIds = [...new Set(rows.flatMap((row) => (row.consultationProductId ? [row.consultationProductId] : [])))];
  const [people, services, serials] = await Promise.all([
    executor.select({ id: employees._id, name: employees.name }).from(employees).where(inArray(employees._id, employeeIds)),
    productIds.length ? executor.select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, productIds)) : Promise.resolve([]),
    executor
      .select({ employeeId: queueServices.employeeId, locationId: queueServices.locationId, serviceId: queueServices._id, letter: queueServices.letter })
      .from(queueServices)
      .where(and(inArray(queueServices.employeeId, employeeIds), ne(queueServices.status, "archived"))),
  ]);
  const nameOf = new Map(people.map((person) => [person.id, person.name]));
  const serviceName = new Map(services.map((service) => [service.id, service.name]));
  return rows.map((row) => {
    const employeeName = nameOf.get(row.employeeId) ?? "";
    return {
      employeeId: row.employeeId,
      employeeName,
      displayName: row.displayName ?? employeeName,
      specialty: row.specialty ?? null,
      degrees: row.degrees ?? null,
      registrationNo: row.registrationNo ?? null,
      chambers: row.chambers,
      consultationProductId: row.consultationProductId ?? null,
      consultationName: row.consultationProductId ? (serviceName.get(row.consultationProductId) ?? null) : null,
      fees: { newFee: row.newFee ?? null, followUpFee: row.followUpFee ?? null, followUpDays: row.followUpDays ?? null, reportFee: row.reportFee ?? null, reportDays: row.reportDays ?? null },
      ownSerial: row.ownSerial,
      serials: serials.filter((serial) => serial.employeeId === row.employeeId).map((serial) => ({ locationId: serial.locationId, serviceId: serial.serviceId, letter: serial.letter })),
      consultationSharePct: row.consultationSharePct ?? null,
      labSharePct: row.labSharePct ?? null,
      isActive: row.isActive,
    };
  });
}

/** CLN-A (D-941): whether Settings → Appointments has doctors' profiles on (a clinic's type default). */
export async function doctorProfilesOn(): Promise<boolean> {
  return (await readAppointmentSettings()).doctorProfiles === true;
}

/** CLN-A (D-941): the doctor can be booked, and does the consultation service; the level and online switch stay as set. */
async function makeBookable(executor: Executor, employeeId: string, consultationProductId: string | null): Promise<{ bookable: boolean; serviceAdded: boolean }> {
  const [level] = await executor.select({ isBookable: staffServiceLevels.isBookable }).from(staffServiceLevels).where(eq(staffServiceLevels.employeeId, employeeId)).limit(1);
  if (!level?.isBookable) {
    // As the staff screen's save does (service-setup.ts saveOneStaff): one row per person, the level and online switch kept.
    await executor
      .insert(staffServiceLevels)
      .values({ _id: newId(), employeeId, isBookable: true, bookableOnline: true, levelId: null })
      .onConflictDoUpdate({ target: [staffServiceLevels.employeeId], set: { isBookable: true, updatedAt: sql`now()` } });
  }
  let serviceAdded = false;
  if (consultationProductId) {
    const [done] = await executor
      .select({ id: staffSkills._id })
      .from(staffSkills)
      .where(and(eq(staffSkills.employeeId, employeeId), eq(staffSkills.kind, "service"), eq(staffSkills.productId, consultationProductId)))
      .limit(1);
    if (!done) {
      await executor.insert(staffSkills).values({ _id: newId(), employeeId, kind: "service", productId: consultationProductId, skill: null });
      serviceAdded = true;
    }
  }
  return { bookable: !level?.isBookable, serviceAdded };
}

/** Every doctor's profile, by name (`appointments.view`). */
export async function listDoctorProfiles(actor: AppointmentActor): Promise<DoctorProfileView[]> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  const rows = await getDb().select().from(doctorProfiles);
  return (await viewsOf(rows, getDb())).sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** One doctor's profile, active or not; null when the employee has none. */
export async function readDoctorProfile(employeeId: string, executor: Executor = getDb()): Promise<DoctorProfileView | null> {
  const [row] = await executor.select().from(doctorProfiles).where(eq(doctorProfiles.employeeId, employeeId)).limit(1);
  return row ? ((await viewsOf([row], executor))[0] ?? null) : null;
}

/** The active profiles of some employees that price a consultation of `productId` (the booking's pricing). */
export async function consultationFeesOf(employeeIds: readonly string[], productId: string, executor: Executor = getDb()): Promise<Map<string, ConsultationFees>> {
  if (employeeIds.length === 0) return new Map();
  const rows = await executor
    .select()
    .from(doctorProfiles)
    .where(and(inArray(doctorProfiles.employeeId, [...employeeIds]), eq(doctorProfiles.consultationProductId, productId), eq(doctorProfiles.isActive, true), isNotNull(doctorProfiles.newFee)));
  return new Map(rows.map((row) => [row.employeeId, { newFee: row.newFee ?? null, followUpFee: row.followUpFee ?? null, followUpDays: row.followUpDays ?? null, reportFee: row.reportFee ?? null, reportDays: row.reportDays ?? null }]));
}

/** A doctor's chamber sittings at a branch inside `range`, as instants (an active profile only; none: []). */
export async function chamberWindows(employeeId: string, locationId: string, range: { start: number; end: number }, zone: string, executor: Executor = getDb()): Promise<Array<{ start: number; end: number }>> {
  const [row] = await executor.select({ chambers: doctorProfiles.chambers, isActive: doctorProfiles.isActive }).from(doctorProfiles).where(eq(doctorProfiles.employeeId, employeeId)).limit(1);
  const sittings = row?.isActive ? row.chambers.filter((sitting) => sitting.locationId === locationId) : [];
  if (sittings.length === 0) return [];
  const out: Array<{ start: number; end: number }> = [];
  const firstDay = businessDay(new Date(range.start), zone);
  const lastDay = businessDay(new Date(range.end - 1), zone);
  for (let day = firstDay, guard = 0; day <= lastDay && guard < 400; day = addDays(day, 1), guard += 1) {
    const weekday = weekDayOf(day);
    for (const sitting of sittings) {
      if (sitting.weekday !== weekday) continue;
      const start = instantAtMinute(day, minuteOf(sitting.from), zone).getTime();
      const end = instantAtMinute(day, minuteOf(sitting.to), zone).getTime();
      if (end > range.start && start < range.end) out.push({ start, end });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** The first free capital letter at a branch for a doctor's serial: their initial if free, else A to Z. */
export function serialLetterFor(name: string, taken: ReadonlySet<string>): string | null {
  const initial = name
    .replace(/^\s*(dr\.?|prof\.?)\s+/i, "")
    .trim()
    .charAt(0)
    .toUpperCase();
  if (/^[A-Z]$/.test(initial) && !taken.has(initial)) return initial;
  for (let code = 65; code <= 90; code += 1) {
    const letter = String.fromCharCode(code);
    if (!taken.has(letter)) return letter;
  }
  return null;
}

/** BT T2: the doctor's own serial at each chamber branch, made once (a live one stands), in the caller's transaction. */
async function ensureSerials(executor: Executor, employeeId: string, name: string, locationIds: readonly string[], avgMinutes: number): Promise<number> {
  let made = 0;
  for (const locationId of locationIds) {
    const live = await executor.select({ id: queueServices._id, letter: queueServices.letter, employeeId: queueServices.employeeId }).from(queueServices).where(and(eq(queueServices.locationId, locationId), ne(queueServices.status, "archived")));
    if (live.some((service) => service.employeeId === employeeId)) continue;
    const letter = serialLetterFor(name, new Set(live.map((service) => service.letter)));
    if (!letter) continue;
    const [service] = await executor
      .insert(queueServices)
      .values({ locationId, letter, name: name.slice(0, 80), avgMinutes, employeeId, position: live.length })
      .returning({ id: queueServices._id });
    await executor.insert(queueCounters).values({ locationId, name: name.slice(0, 80), boardLabel: letter, serviceIds: [service!.id] });
    made += 1;
  }
  return made;
}

/** Saves a doctor's whole profile (`appointments.settings`); answers it as stored. */
export async function saveDoctorProfile(actor: AppointmentActor, employeeId: string, input: DoctorProfileInput): Promise<DoctorProfileView> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.settings, "You cannot change the appointment set-up");
  const id = assertId(employeeId, "employeeId");
  const [person] = await getDb().select({ id: employees._id, name: employees.name, status: employees.status }).from(employees).where(eq(employees._id, id)).limit(1);
  if (!person) throw new NotFoundError("Employee");
  const problems: Record<string, string[]> = {};
  const displayName = text(input.displayName, 80, "displayName", problems);
  const specialty = text(input.specialty, 80, "specialty", problems);
  const degrees = text(input.degrees, 200, "degrees", problems);
  const registrationNo = text(input.registrationNo, 40, "registrationNo", problems);
  Object.assign(problems, doctorProfileProblems(input));
  const chambers = (input.chambers ?? []).map((sitting) => ({ locationId: String(sitting.locationId ?? "").toLowerCase(), weekday: sitting.weekday, from: sitting.from, to: sitting.to }));
  const branchIds = [...new Set(chambers.map((sitting) => sitting.locationId))];
  if (branchIds.length > 0) {
    const known = new Set((await getDb().select({ id: locations._id }).from(locations).where(inArray(locations._id, branchIds))).map((row) => row.id));
    chambers.forEach((sitting, index) => {
      if (!known.has(sitting.locationId) || !canAccessLocation(actor.scope, sitting.locationId)) problems[`chambers.${index}`] ??= ["Choose one of your branches"];
    });
  }
  let consultationProductId: string | null = null;
  let consultationMinutes = 10;
  if (input.consultationProductId) {
    consultationProductId = assertId(input.consultationProductId, "consultationProductId");
    const [service] = await getDb()
      .select({ kind: products.kind, status: products.status, minutes: serviceSettings.durationMinutes })
      .from(products)
      .leftJoin(serviceSettings, eq(serviceSettings.productId, products._id))
      .where(eq(products._id, consultationProductId))
      .limit(1);
    if (!service || service.kind !== "service" || service.status === "archived") problems.consultationProductId = ["Choose a service"];
    else consultationMinutes = Math.min(240, Math.max(1, service.minutes ?? 10));
  }
  if (Object.keys(problems).length > 0) throw new ValidationError(problems);
  const values = {
    displayName,
    specialty,
    degrees,
    registrationNo,
    chambers,
    consultationProductId,
    newFee: input.newFee ?? null,
    followUpFee: input.followUpFee ?? null,
    followUpDays: input.followUpDays ?? null,
    reportFee: input.reportFee ?? null,
    reportDays: input.reportDays ?? null,
    ownSerial: Boolean(input.ownSerial),
    consultationSharePct: input.consultationSharePct ?? null,
    labSharePct: input.labSharePct ?? null,
    isActive: input.isActive ?? true,
  };
  const serialsOn = values.ownSerial && values.isActive && (await tenantHasFeature(QUEUE_FEATURE));
  await withTransaction("clinic.doctor_profile.save", async (tx) => {
    const [before] = await tx.select().from(doctorProfiles).where(eq(doctorProfiles.employeeId, id)).limit(1);
    if (before) await tx.update(doctorProfiles).set({ ...values, updatedAt: new Date() }).where(eq(doctorProfiles._id, before._id));
    else await tx.insert(doctorProfiles).values({ employeeId: id, ...values });
    const serials = serialsOn ? await ensureSerials(tx, id, displayName ?? person.name, branchIds, consultationMinutes) : 0;
    const booking = values.isActive ? await makeBookable(tx, id, consultationProductId) : { bookable: false, serviceAdded: false };
    await auditAppointment(
      actor,
      before ? "UPDATE" : "CREATE",
      {
        area: "staff",
        id,
        name: displayName ?? person.name,
        changes: { summary: before ? `Changed the doctor profile of ${displayName ?? person.name}` : `Added a doctor profile for ${displayName ?? person.name}` },
        metadata: { doctorProfile: true, chambers: chambers.length, fees: values.newFee !== null, serialsMade: serials, madeBookable: booking.bookable, consultationServiceAdded: booking.serviceAdded },
      },
      tx,
    );
  });
  return (await readDoctorProfile(id))!;
}

/** The doctor's live serial at a branch (null: none, or the profile has no own serial). */
export async function doctorSerialAt(employeeId: string, locationId: string, executor: Executor = getDb()): Promise<{ id: string; letter: string; name: string; status: string } | null> {
  const [row] = await executor
    .select({ id: queueServices._id, letter: queueServices.letter, name: queueServices.name, status: queueServices.status })
    .from(queueServices)
    .where(and(eq(queueServices.employeeId, employeeId), eq(queueServices.locationId, locationId), ne(queueServices.status, "archived")))
    .orderBy(asc(queueServices.position))
    .limit(1);
  return row ?? null;
}
