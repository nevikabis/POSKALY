import { and, eq, gte, inArray, lt, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointmentItems, appointments, commissionRules, customers, doctorProfiles, employees, hrShifts, products } from "@/lib/pg/schema";
import { businessDay } from "@/lib/dates/business-time";
import { APPOINTMENT_KEYS, assertAppointmentsOnPlan, requireAppointmentKey, type AppointmentActor } from "@/lib/appointments/appointment-actor";
import { appointmentZone } from "@/lib/appointments/appointment-config";
import { mergeIntervals, type Interval } from "@/lib/appointments/appointment-rules";
import { chamberWindows } from "@/lib/clinic/doctor-profiles";
import { resolveServiceCommission, type ServiceCommissionRuleFacts } from "@/lib/hr/commission-service-rule";

/**
 * CG3 W3-T3 (G8.1; design/SV.md SV13 "Appointment reports"): the data of the four tabs, `appointments.manage`. The
 * report registry (W4-T10) calls these; the numbers are facts of the tables, never derived from the calendar's screens.
 *
 * - **Utilisation**: booked hours (live and completed appointments' items) over open hours (published shifts at the
 *   branch, less their breaks), by person.
 * - **No-shows**: the rate, the late cancellations, the deposits kept, by week, and the customers who did it more than once.
 * - **People**: revenue (completed appointments' item prices), appointments, the average and the service commission.
 * - **Lead time**: from booking to the appointment, in buckets, and by service; same day and booked online counted.
 *
 * A period is [from, to): instants (the API turns the screen's days into them on the branch's clock).
 */

export interface ReportQuery {
  locationId: string | null;
  from: Date;
  to: Date;
  employeeId?: string | null;
  productId?: string | null;
}

const BOOKED_STATUSES = ["confirmed", "checked_in", "in_progress", "completed"] as const;

async function prepare(actor: AppointmentActor): Promise<void> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.manage, "You cannot see appointment reports");
}

function scoped(actor: AppointmentActor, query: ReportQuery, column: typeof appointments.locationId): SQL[] {
  const where: SQL[] = [];
  if (query.locationId) where.push(eq(column, query.locationId));
  if (actor.scope.locationIds !== null) where.push(inArray(column, [...actor.scope.locationIds]));
  return where;
}

const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places;

// ── Utilisation ────────────────────────────────────────────────────────────────────────────────

export interface UtilisationRow {
  employeeId: string;
  name: string;
  openHours: number;
  bookedHours: number;
  utilisation: number | null;
  appointments: number;
}

export interface UtilisationReport {
  utilisation: number | null;
  bookedHours: number;
  openHours: number;
  idleHours: number;
  rows: UtilisationRow[];
}

export async function utilisationReport(actor: AppointmentActor, query: ReportQuery): Promise<UtilisationReport> {
  await prepare(actor);
  const db = getDb();
  const shiftWhere: SQL[] = [eq(hrShifts.status, "published"), gte(hrShifts.startsAt, query.from), lt(hrShifts.startsAt, query.to)];
  if (query.locationId) shiftWhere.push(eq(hrShifts.locationId, query.locationId));
  if (actor.scope.locationIds !== null) shiftWhere.push(inArray(hrShifts.locationId, [...actor.scope.locationIds]));
  if (query.employeeId) shiftWhere.push(eq(hrShifts.employeeId, query.employeeId));
  const open = await db
    .select({ employeeId: hrShifts.employeeId, hours: sql<number>`coalesce(sum(extract(epoch from (${hrShifts.endsAt} - ${hrShifts.startsAt})) / 3600.0 - ${hrShifts.breakMinutes} / 60.0), 0)`.mapWith(Number) })
    .from(hrShifts)
    .where(and(...shiftWhere))
    .groupBy(hrShifts.employeeId);
  const chamber = await chamberHours(actor, query);
  for (const [employeeId, hours] of chamber) {
    const row = open.find((o) => o.employeeId === employeeId);
    if (row) row.hours += hours;
    else open.push({ employeeId, hours });
  }
  const bookedWhere: SQL[] = [inArray(appointments.status, [...BOOKED_STATUSES]), gte(appointments.startsAt, query.from), lt(appointments.startsAt, query.to), sql`${appointmentItems.employeeId} is not null`, ...scoped(actor, query, appointments.locationId)];
  if (query.employeeId) bookedWhere.push(eq(appointmentItems.employeeId, query.employeeId));
  const booked = await db
    .select({
      employeeId: appointmentItems.employeeId,
      hours: sql<number>`coalesce(sum(extract(epoch from (${appointmentItems.endsAt} - ${appointmentItems.startsAt})) / 3600.0), 0)`.mapWith(Number),
      count: sql<number>`count(distinct ${appointmentItems.appointmentId})`.mapWith(Number),
    })
    .from(appointmentItems)
    .innerJoin(appointments, eq(appointments._id, appointmentItems.appointmentId))
    .where(and(...bookedWhere))
    .groupBy(appointmentItems.employeeId);
  const ids = [...new Set([...open.map((o) => o.employeeId), ...booked.flatMap((b) => (b.employeeId ? [b.employeeId] : []))])];
  // CLN-E (D-945): a doctor under the name patients see.
  const names = ids.length
    ? await db
        .select({ id: employees._id, name: sql<string>`coalesce(nullif(${doctorProfiles.displayName}, ''), ${employees.name})` })
        .from(employees)
        .leftJoin(doctorProfiles, eq(doctorProfiles.employeeId, employees._id))
        .where(inArray(employees._id, ids))
    : [];
  const rows: UtilisationRow[] = ids
    .map((id) => {
      const openHours = round(open.find((o) => o.employeeId === id)?.hours ?? 0);
      const mine = booked.find((b) => b.employeeId === id);
      const bookedHours = round(mine?.hours ?? 0);
      return { employeeId: id, name: names.find((n) => n.id === id)?.name ?? "", openHours, bookedHours, utilisation: openHours > 0 ? round(bookedHours / openHours, 4) : null, appointments: mine?.count ?? 0 };
    })
    .sort((a, b) => (b.utilisation ?? -1) - (a.utilisation ?? -1));
  const openHours = round(rows.reduce((sum, r) => sum + r.openHours, 0));
  const bookedHours = round(rows.reduce((sum, r) => sum + r.bookedHours, 0));
  return { utilisation: openHours > 0 ? round(bookedHours / openHours, 4) : null, bookedHours, openHours, idleHours: round(Math.max(0, openHours - bookedHours)), rows };
}

const hoursOf = (list: readonly Interval[]) => list.reduce((sum, item) => sum + (item.end - item.start), 0) / 3_600_000;

/**
 * CLN-E (D-945): by doctor, the hours their chamber sittings add to the period beyond their published shifts at the same
 * branch (a doctor with no HR roster: all of them). An active profile only; the branches the report and the actor reach.
 */
async function chamberHours(actor: AppointmentActor, query: ReportQuery): Promise<Map<string, number>> {
  const db = getDb();
  const where: SQL[] = [eq(doctorProfiles.isActive, true)];
  if (query.employeeId) where.push(eq(doctorProfiles.employeeId, query.employeeId));
  const profiles = await db.select({ employeeId: doctorProfiles.employeeId, chambers: doctorProfiles.chambers }).from(doctorProfiles).where(and(...where));
  const range = { start: query.from.getTime(), end: query.to.getTime() };
  const out = new Map<string, number>();
  if (range.end <= range.start) return out;
  for (const profile of profiles) {
    const branches = [...new Set((profile.chambers ?? []).map((sitting) => sitting.locationId))].filter(
      (locationId) => (!query.locationId || locationId === query.locationId) && (actor.scope.locationIds === null || actor.scope.locationIds.includes(locationId)),
    );
    for (const locationId of branches) {
      const zone = await appointmentZone(locationId);
      const sittings = (await chamberWindows(profile.employeeId, locationId, range, zone, db))
        .map((window) => ({ start: Math.max(window.start, range.start), end: Math.min(window.end, range.end) }))
        .filter((window) => window.end > window.start);
      if (sittings.length === 0) continue;
      const shifts = (
        await db
          .select({ startsAt: hrShifts.startsAt, endsAt: hrShifts.endsAt })
          .from(hrShifts)
          .where(and(eq(hrShifts.employeeId, profile.employeeId), eq(hrShifts.locationId, locationId), eq(hrShifts.status, "published"), gte(hrShifts.startsAt, query.from), lt(hrShifts.startsAt, query.to)))
      ).map((shift) => ({ start: shift.startsAt.getTime(), end: shift.endsAt.getTime() }));
      const added = hoursOf(mergeIntervals([...shifts, ...sittings])) - hoursOf(mergeIntervals(shifts));
      if (added > 0) out.set(profile.employeeId, (out.get(profile.employeeId) ?? 0) + added);
    }
  }
  return out;
}

// ── No-shows ────────────────────────────────────────────────────────────────────────────────────

export interface NoShowReport {
  /** No-shows over appointments that were due (booked ones that reached their time, no-shows included). */
  noShowRate: number | null;
  noShows: number;
  lateCancellations: number;
  depositsKept: number;
  byWeek: Array<{ weekStart: string; appointments: number; noShows: number; rate: number | null }>;
  repeat: Array<{ customerId: string; name: string; appointments: number; noShows: number; lateCancellations: number; depositsKept: number }>;
}

export async function noShowReport(actor: AppointmentActor, query: ReportQuery): Promise<NoShowReport> {
  await prepare(actor);
  const db = getDb();
  const zone = await appointmentZone(query.locationId ?? actor.scope.locationIds?.[0] ?? "");
  const where: SQL[] = [gte(appointments.startsAt, query.from), lt(appointments.startsAt, query.to), ...scoped(actor, query, appointments.locationId)];
  if (query.employeeId) where.push(sql`exists (select 1 from ${appointmentItems} ai where ai.appointment_id = ${appointments._id} and ai.employee_id = ${query.employeeId})`);
  const rows = await db
    .select({ customerId: appointments.customerId, status: appointments.status, outcome: appointments.policyOutcome, kept: appointments.feeKept, startsAt: appointments.startsAt, depositStatus: appointments.depositStatus, depositAmount: appointments.depositAmount })
    .from(appointments)
    .where(and(...where));
  const due = rows.filter((r) => r.status === "no_show" || r.status === "completed" || r.status === "checked_in" || r.status === "in_progress");
  const noShows = rows.filter((r) => r.status === "no_show");
  const late = rows.filter((r) => r.status === "cancelled" && r.outcome === "late");
  const keptOf = (r: (typeof rows)[number]) => (r.depositStatus === "kept" ? (r.kept ?? r.depositAmount ?? 0) : 0);
  const weeks = new Map<string, { appointments: number; noShows: number }>();
  for (const r of due) {
    const day = businessDay(r.startsAt, zone);
    const date = new Date(`${day}T00:00:00Z`);
    const monday = new Date(date.getTime() - ((date.getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
    const w = weeks.get(monday) ?? { appointments: 0, noShows: 0 };
    w.appointments += 1;
    if (r.status === "no_show") w.noShows += 1;
    weeks.set(monday, w);
  }
  const perCustomer = new Map<string, { appointments: number; noShows: number; late: number; kept: number }>();
  for (const r of rows) {
    const c = perCustomer.get(r.customerId) ?? { appointments: 0, noShows: 0, late: 0, kept: 0 };
    c.appointments += 1;
    if (r.status === "no_show") c.noShows += 1;
    if (r.status === "cancelled" && r.outcome === "late") c.late += 1;
    c.kept += keptOf(r);
    perCustomer.set(r.customerId, c);
  }
  const repeatIds = [...perCustomer.entries()].filter(([, c]) => c.noShows + c.late >= 2).map(([id]) => id);
  const names = repeatIds.length ? await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, repeatIds)) : [];
  return {
    noShowRate: due.length > 0 ? round(noShows.length / due.length, 4) : null,
    noShows: noShows.length,
    lateCancellations: late.length,
    depositsKept: round(rows.reduce((sum, r) => sum + keptOf(r), 0)),
    byWeek: [...weeks.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([weekStart, w]) => ({ weekStart, appointments: w.appointments, noShows: w.noShows, rate: w.appointments > 0 ? round(w.noShows / w.appointments, 4) : null })),
    repeat: repeatIds
      .map((id) => ({ customerId: id, name: names.find((n) => n.id === id)?.name ?? "", appointments: perCustomer.get(id)!.appointments, noShows: perCustomer.get(id)!.noShows, lateCancellations: perCustomer.get(id)!.late, depositsKept: round(perCustomer.get(id)!.kept) }))
      .sort((a, b) => b.noShows + b.lateCancellations - (a.noShows + a.lateCancellations)),
  };
}

// ── People: revenue and commission ──────────────────────────────────────────────────────────────

export interface PeopleRow {
  employeeId: string;
  name: string;
  appointments: number;
  revenue: number;
  average: number;
  commission: number;
}

export interface PeopleReport {
  revenue: number;
  appointments: number;
  average: number;
  commission: number;
  rows: PeopleRow[];
}

export async function peopleReport(actor: AppointmentActor, query: ReportQuery): Promise<PeopleReport> {
  await prepare(actor);
  const db = getDb();
  const zone = await appointmentZone(query.locationId ?? actor.scope.locationIds?.[0] ?? "");
  const where: SQL[] = [eq(appointments.status, "completed"), gte(appointments.startsAt, query.from), lt(appointments.startsAt, query.to), sql`${appointmentItems.employeeId} is not null`, ...scoped(actor, query, appointments.locationId)];
  if (query.employeeId) where.push(eq(appointmentItems.employeeId, query.employeeId));
  if (query.productId) where.push(eq(appointmentItems.productId, query.productId));
  const lines = await db
    .select({ employeeId: appointmentItems.employeeId, appointmentId: appointmentItems.appointmentId, productId: appointmentItems.productId, price: appointmentItems.price, startsAt: appointmentItems.startsAt, categoryId: products.categoryId, brandId: products.brandId })
    .from(appointmentItems)
    .innerJoin(appointments, eq(appointments._id, appointmentItems.appointmentId))
    .innerJoin(products, eq(products._id, appointmentItems.productId))
    .where(and(...where));
  const people = [...new Set(lines.flatMap((l) => (l.employeeId ? [l.employeeId] : [])))];
  const emp = people.length ? await db.select({ id: employees._id, name: employees.name, userId: employees.userId }).from(employees).where(inArray(employees._id, people)) : [];
  const rules = (await db.select().from(commissionRules).where(eq(commissionRules.isActive, true))) as unknown as ServiceCommissionRuleFacts[];
  const rows = people.map((id): PeopleRow => {
    const mine = lines.filter((l) => l.employeeId === id);
    const person = emp.find((e) => e.id === id);
    const revenue = round(mine.reduce((sum, l) => sum + l.price, 0));
    // The person's own rate and roles are not read here: the service rules and the shop's rate rules decide.
    const commission = person?.userId
      ? round(
          mine.reduce(
            (sum, l) => sum + resolveServiceCommission({ item: { productId: l.productId, categoryId: l.categoryId ?? null, brandId: l.brandId ?? null }, person: { userId: person.userId!, roleIds: [] }, day: businessDay(l.startsAt, zone), lineAmount: l.price, rules, personalRate: null }).amount,
            0,
          ),
        )
      : 0;
    const count = new Set(mine.map((l) => l.appointmentId)).size;
    return { employeeId: id, name: person?.name ?? "", appointments: count, revenue, average: count > 0 ? round(revenue / count) : 0, commission };
  });
  rows.sort((a, b) => b.revenue - a.revenue);
  const revenue = round(rows.reduce((sum, r) => sum + r.revenue, 0));
  const count = rows.reduce((sum, r) => sum + r.appointments, 0);
  return { revenue, appointments: count, average: count > 0 ? round(revenue / count) : 0, commission: round(rows.reduce((sum, r) => sum + r.commission, 0)), rows };
}

// ── Lead time ───────────────────────────────────────────────────────────────────────────────────

export const LEAD_BUCKETS = ["same_day", "1_2_days", "3_7_days", "8_30_days", "over_30_days"] as const;
export type LeadBucket = (typeof LEAD_BUCKETS)[number];

export function leadBucketOf(leadDays: number): LeadBucket {
  return leadDays < 1 ? "same_day" : leadDays < 3 ? "1_2_days" : leadDays < 8 ? "3_7_days" : leadDays <= 30 ? "8_30_days" : "over_30_days";
}

export interface LeadTimeReport {
  averageDays: number | null;
  sameDay: number;
  bookedOnline: number;
  buckets: Array<{ bucket: LeadBucket; count: number }>;
  byService: Array<{ productId: string; name: string; appointments: number; averageDays: number | null }>;
}

export async function leadTimeReport(actor: AppointmentActor, query: ReportQuery): Promise<LeadTimeReport> {
  await prepare(actor);
  const db = getDb();
  const where: SQL[] = [gte(appointments.startsAt, query.from), lt(appointments.startsAt, query.to), sql`${appointments.status} <> 'cancelled'`, ...scoped(actor, query, appointments.locationId)];
  const rows = await db
    .select({ id: appointments._id, createdAt: appointments.createdAt, startsAt: appointments.startsAt, source: appointments.source, productId: appointmentItems.productId, name: appointmentItems.name, position: appointmentItems.position })
    .from(appointments)
    .innerJoin(appointmentItems, and(eq(appointmentItems.appointmentId, appointments._id), eq(appointmentItems.position, 0)))
    .where(and(...where));
  const lead = (r: (typeof rows)[number]) => Math.max(0, (r.startsAt.getTime() - r.createdAt.getTime()) / 86_400_000);
  const buckets = new Map<LeadBucket, number>(LEAD_BUCKETS.map((b) => [b, 0]));
  for (const r of rows) buckets.set(leadBucketOf(lead(r)), (buckets.get(leadBucketOf(lead(r))) ?? 0) + 1);
  const services = new Map<string, { name: string; days: number[] }>();
  for (const r of rows) {
    const s = services.get(r.productId) ?? { name: r.name, days: [] };
    s.days.push(lead(r));
    services.set(r.productId, s);
  }
  const mean = (list: number[]) => (list.length ? round(list.reduce((a, b) => a + b, 0) / list.length) : null);
  return {
    averageDays: mean(rows.map(lead)),
    sameDay: buckets.get("same_day") ?? 0,
    bookedOnline: rows.filter((r) => r.source !== "staff").length,
    buckets: LEAD_BUCKETS.map((bucket) => ({ bucket, count: buckets.get(bucket) ?? 0 })),
    byService: [...services.entries()].map(([productId, s]) => ({ productId, name: s.name, appointments: s.days.length, averageDays: mean(s.days) })).sort((a, b) => b.appointments - a.appointments),
  };
}
