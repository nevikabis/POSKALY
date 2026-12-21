import { and, asc, eq, gt, gte, inArray, isNull, lt, lte, max, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import {
  appointmentItems,
  appointments,
  assetDowntimes,
  assetMaintenanceCosts,
  assetMaintenanceTickets,
  customers,
  gymAccessEvents,
  gymDeposits,
  gymEventRegistrations,
  gymEvents,
  gymFacilities,
  gymFacilityEquipment,
  gymGroupMembers,
  gymGuestPasses,
  gymLockerAssignments,
  gymLockers,
  gymMemberGroups,
  gymMembers,
  gymVisits,
  memberships,
} from "@/lib/pg/schema";
import { ValidationError } from "../../api/errors";
import { listMaintainedAssets } from "../../asset-maintenance/maintenance-overview";
import { warrantiesOf } from "../../asset-maintenance/warranties";
import { businessDay, businessMinuteOfDay, dayStart, resolveTimeZone } from "../../dates/business-time";
import { getSettingsLean } from "../../settings/settings-store";
import { idOrNotFound, isDay, READ_ACCESS, requireAny, shopToday, type GymViewer } from "../gym-access";
import { isoWeekday, plusDays } from "../access/access-rules";
import { absentMembers, dailyAttendance, daysOf, downtimeHours, fillPercent, heldPart, MAX_REPORT_DAYS, netMaintenanceCost, peakHours, equipmentWarranty, type AttendanceReport, type PeakHours } from "./report-rules";

/**
 * BT Wave 2 G2 Gym & Club (D-782, 09 "Facility, locker and reports"): the gym's reports, read from the entry log and the
 * visits (gym_access_events, gym_visits), the lockers, the guest passes and events, appointments' class bookings and Lane S's
 * maintenance tables (read only). Every report takes a period of business days (`fromDay`–`toDay`, at most 92, the last 30
 * days by default) and a branch; the asker's branches bound it. Any gym key reads them.
 */

export interface ReportQuery {
  fromDay?: string;
  toDay?: string;
  locationId?: string;
}

interface Period {
  fromDay: string;
  toDay: string;
  days: string[];
  from: Date;
  to: Date;
  zone: string;
  locationIds: string[] | null;
}

async function periodOf(query: ReportQuery, viewer: GymViewer): Promise<Period> {
  requireAny(viewer, READ_ACCESS);
  const zone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const today = await shopToday();
  const toDay = query.toDay && isDay(query.toDay) ? query.toDay : today;
  const fromDay = query.fromDay && isDay(query.fromDay) ? query.fromDay : plusDays(toDay, -29);
  if (fromDay > toDay) throw new ValidationError({ fromDay: ["On or before the last day"] });
  const days = daysOf(fromDay, toDay);
  if (days.length > MAX_REPORT_DAYS) throw new ValidationError({ fromDay: [`At most ${MAX_REPORT_DAYS} days`] });
  let locationIds = viewer.scope.locationIds === null ? null : [...viewer.scope.locationIds];
  if (query.locationId) {
    const id = idOrNotFound(query.locationId, "Branch");
    if (locationIds !== null && !locationIds.includes(id)) locationIds = [];
    else locationIds = [id];
  }
  return { fromDay, toDay, days, from: dayStart(fromDay, zone), to: dayStart(plusDays(toDay, 1), zone), zone, locationIds };
}

const inBranches = (column: Parameters<typeof eq>[0], period: Period): SQL | null => (period.locationIds === null ? null : period.locationIds.length ? inArray(column, period.locationIds) : sql`false`);
const allOf = (...parts: (SQL | null | undefined)[]): SQL | undefined => {
  const kept = parts.filter((part): part is SQL => Boolean(part));
  return kept.length ? and(...kept) : undefined;
};

const MAX_ROWS = 100_000;

// ------------------------------------------------------------------ attendance and peak hours

export async function attendanceReport(query: ReportQuery, viewer: GymViewer): Promise<AttendanceReport & { fromDay: string; toDay: string }> {
  const period = await periodOf(query, viewer);
  const visits = await db
    .select({ customerId: gymVisits.customerId, guestPassId: gymVisits.guestPassId, checkedInAt: gymVisits.checkedInAt, checkedOutAt: gymVisits.checkedOutAt, status: gymVisits.status })
    .from(gymVisits)
    .where(allOf(isNull(gymVisits.facilityId), gte(gymVisits.checkedInAt, period.from), lt(gymVisits.checkedInAt, period.to), inBranches(gymVisits.locationId, period)))
    .limit(MAX_ROWS);
  const denied = await db
    .select({ occurredAt: gymAccessEvents.occurredAt })
    .from(gymAccessEvents)
    .where(allOf(eq(gymAccessEvents.decision, "denied"), eq(gymAccessEvents.direction, "in"), isNull(gymAccessEvents.facilityId), gte(gymAccessEvents.occurredAt, period.from), lt(gymAccessEvents.occurredAt, period.to), inBranches(gymAccessEvents.locationId, period)))
    .limit(MAX_ROWS);
  const report = dailyAttendance(
    visits.map((visit) => ({
      day: businessDay(visit.checkedInAt, period.zone),
      customerId: visit.customerId ?? null,
      guest: Boolean(visit.guestPassId) || !visit.customerId,
      minutes: visit.status === "closed" && visit.checkedOutAt ? Math.round((visit.checkedOutAt.getTime() - visit.checkedInAt.getTime()) / 60_000) : null,
    })),
    denied.map((row) => businessDay(row.occurredAt, period.zone)),
    period.days,
  );
  return { fromDay: period.fromDay, toDay: period.toDay, ...report };
}

export async function peakHoursReport(query: ReportQuery & { facilityId?: string }, viewer: GymViewer): Promise<PeakHours & { fromDay: string; toDay: string; visits: number }> {
  const period = await periodOf(query, viewer);
  const facility = query.facilityId ? eq(gymVisits.facilityId, idOrNotFound(query.facilityId, "Facility")) : isNull(gymVisits.facilityId);
  const rows = await db
    .select({ checkedInAt: gymVisits.checkedInAt })
    .from(gymVisits)
    .where(allOf(facility, gte(gymVisits.checkedInAt, period.from), lt(gymVisits.checkedInAt, period.to), inBranches(gymVisits.locationId, period)))
    .limit(MAX_ROWS);
  const checkIns = rows.map((row) => ({ weekday: isoWeekday(businessDay(row.checkedInAt, period.zone)), hour: Math.floor(businessMinuteOfDay(row.checkedInAt, period.zone) / 60) }));
  return { fromDay: period.fromDay, toDay: period.toDay, visits: rows.length, ...peakHours(checkIns, period.days.length) };
}

// ------------------------------------------------------------------ absent members

export interface AbsentMemberRow {
  customerId: string;
  name: string;
  phone: string | null;
  memberNo: string;
  joinedOn: string;
  lastVisitDay: string | null;
  daysAway: number;
  planName: string | null;
  endsOn: string | null;
}

/** Active members holding a current membership who have not come for `days` days (14 by default). At most 1000, longest away first. */
export async function absentReport(query: { days?: number; locationId?: string }, viewer: GymViewer): Promise<{ days: number; today: string; members: AbsentMemberRow[]; count: number }> {
  requireAny(viewer, READ_ACCESS);
  const days = Math.min(Math.max(Math.trunc(query.days ?? 14) || 14, 1), 365);
  const today = await shopToday();
  const zone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const current = and(eq(memberships.status, "active"), lte(memberships.startsOn, today), gte(memberships.endsOn, today));
  const own = await db.select({ customerId: memberships.customerId, planName: memberships.planName, endsOn: memberships.endsOn }).from(memberships).where(current).limit(MAX_ROWS);
  const shared = await db
    .select({ customerId: gymGroupMembers.customerId, planName: memberships.planName, endsOn: memberships.endsOn })
    .from(gymGroupMembers)
    .innerJoin(gymMemberGroups, eq(gymMemberGroups._id, gymGroupMembers.groupId))
    .innerJoin(memberships, eq(memberships._id, gymMemberGroups.membershipId))
    .where(and(eq(gymGroupMembers.status, "active"), current))
    .limit(MAX_ROWS);
  const holding = new Map<string, { planName: string; endsOn: string }>();
  for (const row of [...own, ...shared]) {
    const known = holding.get(row.customerId);
    if (!known || known.endsOn < row.endsOn) holding.set(row.customerId, { planName: row.planName, endsOn: row.endsOn });
  }
  const ids = [...holding.keys()];
  if (ids.length === 0) return { days, today, members: [], count: 0 };
  const members: { customerId: string; name: string; phone: string | null; memberNo: string; joinedOn: string }[] = [];
  for (let index = 0; index < ids.length; index += 1000) {
    const slice = ids.slice(index, index + 1000);
    members.push(
      ...(await db
        .select({ customerId: gymMembers.customerId, name: customers.name, phone: customers.phone, memberNo: gymMembers.memberNo, joinedOn: gymMembers.joinedOn })
        .from(gymMembers)
        .innerJoin(customers, eq(customers._id, gymMembers.customerId))
        .where(and(inArray(gymMembers.customerId, slice), eq(gymMembers.status, "active")))),
    );
  }
  const branch = query.locationId ? eq(gymVisits.locationId, idOrNotFound(query.locationId, "Branch")) : viewer.scope.locationIds === null ? undefined : viewer.scope.locationIds.length ? inArray(gymVisits.locationId, [...viewer.scope.locationIds]) : sql`false`;
  const last = new Map<string, Date>();
  for (let index = 0; index < members.length; index += 1000) {
    const slice = members.slice(index, index + 1000).map((member) => member.customerId);
    const rows = await db
      .select({ customerId: gymVisits.customerId, last: max(gymVisits.checkedInAt) })
      .from(gymVisits)
      .where(allOf(inArray(gymVisits.customerId, slice), branch ?? null))
      .groupBy(gymVisits.customerId);
    for (const row of rows) if (row.customerId && row.last) last.set(row.customerId, row.last);
  }
  const rows = absentMembers(
    members.map((member) => ({ ...member, lastVisitDay: last.has(member.customerId) ? businessDay(last.get(member.customerId)!, zone) : null })),
    today,
    days,
  ).slice(0, 1000);
  return {
    days,
    today,
    members: rows.map((row) => ({ ...row, planName: holding.get(row.customerId)?.planName ?? null, endsOn: holding.get(row.customerId)?.endsOn ?? null })),
    count: rows.length,
  };
}

// ------------------------------------------------------------------ class fill and events

export interface ClassSessionRow {
  productId: string;
  name: string;
  startsAt: string;
  locationId: string;
  capacity: number;
  booked: number;
  attended: number;
  noShows: number;
  fill: number;
}

/**
 * Class fill: appointments' services that take more than one customer at once (a class), each session (service × start)
 * with its places booked, attended and no-shows; and the gym's events with their tickets. At most 500 sessions.
 */
export async function classFillReport(query: ReportQuery, viewer: GymViewer) {
  const period = await periodOf(query, viewer);
  const rows = await db
    .select({ productId: appointmentItems.productId, name: appointmentItems.name, startsAt: appointmentItems.startsAt, capacity: appointmentItems.capacity, status: appointments.status, locationId: appointments.locationId })
    .from(appointmentItems)
    .innerJoin(appointments, eq(appointments._id, appointmentItems.appointmentId))
    .where(allOf(gt(appointmentItems.capacity, 1), gte(appointmentItems.startsAt, period.from), lt(appointmentItems.startsAt, period.to), notInArray(appointments.status, ["cancelled", "requested"]), inBranches(appointments.locationId, period)))
    .orderBy(asc(appointmentItems.startsAt))
    .limit(MAX_ROWS);
  const sessions = new Map<string, ClassSessionRow>();
  for (const row of rows) {
    const key = `${row.productId}|${row.startsAt.toISOString()}|${row.locationId}`;
    const session = sessions.get(key) ?? { productId: row.productId, name: row.name, startsAt: row.startsAt.toISOString(), locationId: row.locationId, capacity: row.capacity, booked: 0, attended: 0, noShows: 0, fill: 0 };
    session.booked += 1;
    session.capacity = Math.max(session.capacity, row.capacity);
    if (row.status === "checked_in" || row.status === "in_progress" || row.status === "completed") session.attended += 1;
    if (row.status === "no_show") session.noShows += 1;
    sessions.set(key, session);
  }
  const list = [...sessions.values()].map((session) => ({ ...session, fill: fillPercent(session.booked, session.capacity) })).slice(0, 500);
  const byClass = new Map<string, { productId: string; name: string; sessions: number; booked: number; places: number; attended: number }>();
  for (const session of list) {
    const total = byClass.get(session.productId) ?? { productId: session.productId, name: session.name, sessions: 0, booked: 0, places: 0, attended: 0 };
    total.sessions += 1;
    total.booked += session.booked;
    total.places += session.capacity;
    total.attended += session.attended;
    byClass.set(session.productId, total);
  }
  const events = await eventRows(period);
  return {
    fromDay: period.fromDay,
    toDay: period.toDay,
    sessions: list,
    classes: [...byClass.values()].map((total) => ({ ...total, fill: fillPercent(total.booked, total.places) })).sort((a, b) => b.fill - a.fill),
    events: events.map((event) => ({ id: event.id, name: event.name, code: event.code, startsAt: event.startsAt, capacity: event.capacity, registered: event.registered, attended: event.attended, fill: fillPercent(event.registered, event.capacity) })),
  };
}

async function eventRows(period: Period) {
  const events = await db
    .select({ id: gymEvents._id, name: gymEvents.name, code: gymEvents.code, kind: gymEvents.kind, startsAt: gymEvents.startsAt, capacity: gymEvents.capacity, status: gymEvents.status, memberFee: gymEvents.memberFee, guestFee: gymEvents.guestFee })
    .from(gymEvents)
    .where(allOf(gte(gymEvents.startsAt, period.from), lt(gymEvents.startsAt, period.to), inBranches(gymEvents.locationId, period)))
    .orderBy(asc(gymEvents.startsAt))
    .limit(500);
  const ids = events.map((event) => event.id);
  const registrations = ids.length
    ? await db
        .select({ eventId: gymEventRegistrations.eventId, status: gymEventRegistrations.status, fee: gymEventRegistrations.fee, saleId: gymEventRegistrations.saleId, customerId: gymEventRegistrations.customerId })
        .from(gymEventRegistrations)
        .where(inArray(gymEventRegistrations.eventId, ids))
    : [];
  return events.map((event) => {
    const mine = registrations.filter((row) => row.eventId === event.id && row.status !== "cancelled");
    return {
      id: event.id,
      name: event.name,
      code: event.code,
      kind: event.kind,
      status: event.status,
      startsAt: event.startsAt.toISOString(),
      capacity: event.capacity,
      registered: mine.length,
      members: mine.filter((row) => row.customerId).length,
      guests: mine.filter((row) => !row.customerId).length,
      attended: mine.filter((row) => row.status === "attended").length,
      noShows: mine.filter((row) => row.status === "no_show").length,
      feesPaid: Math.round(mine.filter((row) => row.saleId).reduce((sum, row) => sum + Number(row.fee), 0) * 10_000) / 10_000,
      feesDue: Math.round(mine.filter((row) => !row.saleId).reduce((sum, row) => sum + Number(row.fee), 0) * 10_000) / 10_000,
    };
  });
}

/** Events of the period: places, members and guests registered, attended, no-shows, fees paid and still due. At most 500. */
export async function eventsReport(query: ReportQuery, viewer: GymViewer) {
  const period = await periodOf(query, viewer);
  const events = (await eventRows(period)).map((event) => ({ ...event, fill: fillPercent(event.registered, event.capacity) }));
  return {
    fromDay: period.fromDay,
    toDay: period.toDay,
    events,
    totals: {
      events: events.length,
      registered: events.reduce((sum, event) => sum + event.registered, 0),
      attended: events.reduce((sum, event) => sum + event.attended, 0),
      feesPaid: Math.round(events.reduce((sum, event) => sum + event.feesPaid, 0) * 10_000) / 10_000,
      feesDue: Math.round(events.reduce((sum, event) => sum + event.feesDue, 0) * 10_000) / 10_000,
    },
  };
}

// ------------------------------------------------------------------ guests

/** Guest passes of the period: free, due, paid, cancelled, used at the gate, fees; the members who bring most. */
export async function guestsReport(query: ReportQuery, viewer: GymViewer) {
  const period = await periodOf(query, viewer);
  const passes = await db
    .select({ id: gymGuestPasses._id, hostCustomerId: gymGuestPasses.hostCustomerId, status: gymGuestPasses.status, fee: gymGuestPasses.fee, visitOn: gymGuestPasses.visitOn })
    .from(gymGuestPasses)
    .where(allOf(gte(gymGuestPasses.visitOn, period.fromDay), lte(gymGuestPasses.visitOn, period.toDay), inBranches(gymGuestPasses.locationId, period)))
    .limit(MAX_ROWS);
  const ids = passes.map((pass) => pass.id);
  const used = new Set<string>();
  for (let index = 0; index < ids.length; index += 1000) {
    const rows = await db.select({ id: gymVisits.guestPassId }).from(gymVisits).where(and(inArray(gymVisits.guestPassId, ids.slice(index, index + 1000)), isNull(gymVisits.facilityId)));
    for (const row of rows) if (row.id) used.add(row.id);
  }
  const count = (status: string) => passes.filter((pass) => pass.status === status).length;
  const hosts = new Map<string, number>();
  for (const pass of passes) if (pass.status !== "cancelled") hosts.set(pass.hostCustomerId, (hosts.get(pass.hostCustomerId) ?? 0) + 1);
  const top = [...hosts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10);
  const names = new Map(top.length ? (await db.select({ id: customers._id, name: customers.name }).from(customers).where(inArray(customers._id, top.map(([id]) => id)))).map((row) => [row.id, row.name]) : []);
  const byDay = new Map(period.days.map((day) => [day, 0]));
  for (const pass of passes) if (pass.status !== "cancelled" && byDay.has(pass.visitOn)) byDay.set(pass.visitOn, byDay.get(pass.visitOn)! + 1);
  return {
    fromDay: period.fromDay,
    toDay: period.toDay,
    totals: {
      passes: passes.filter((pass) => pass.status !== "cancelled").length,
      free: count("free"),
      due: count("due"),
      paid: count("paid"),
      cancelled: count("cancelled"),
      entered: used.size,
      feesPaid: Math.round(passes.filter((pass) => pass.status === "paid").reduce((sum, pass) => sum + Number(pass.fee), 0) * 10_000) / 10_000,
      feesDue: Math.round(passes.filter((pass) => pass.status === "due").reduce((sum, pass) => sum + Number(pass.fee), 0) * 10_000) / 10_000,
    },
    days: period.days.map((day) => ({ day, passes: byDay.get(day) ?? 0 })),
    topHosts: top.map(([id, passes]) => ({ customerId: id, name: names.get(id) ?? "Customer", passes })),
  };
}

// ------------------------------------------------------------------ facilities and lockers

/** Each facility's visits, people, average stay, refusals at its gate and who is inside now; the lockers' use and deposits. */
export async function facilitiesReport(query: ReportQuery, viewer: GymViewer) {
  const period = await periodOf(query, viewer);
  const facilities = await db
    .select({ id: gymFacilities._id, name: gymFacilities.name, kind: gymFacilities.kind, locationId: gymFacilities.locationId, capacity: gymFacilities.capacity, status: gymFacilities.status })
    .from(gymFacilities)
    .where(allOf(ne(gymFacilities.status, "removed"), inBranches(gymFacilities.locationId, period)))
    .orderBy(asc(gymFacilities.name))
    .limit(500);
  const ids = facilities.map((facility) => facility.id);
  const visits = ids.length
    ? await db
        .select({ facilityId: gymVisits.facilityId, customerId: gymVisits.customerId, checkedInAt: gymVisits.checkedInAt, checkedOutAt: gymVisits.checkedOutAt, status: gymVisits.status })
        .from(gymVisits)
        .where(and(inArray(gymVisits.facilityId, ids), gte(gymVisits.checkedInAt, period.from), lt(gymVisits.checkedInAt, period.to)))
        .limit(MAX_ROWS)
    : [];
  const refusals = ids.length
    ? await db
        .select({ facilityId: gymAccessEvents.facilityId, reason: gymAccessEvents.reason })
        .from(gymAccessEvents)
        .where(and(inArray(gymAccessEvents.facilityId, ids), eq(gymAccessEvents.decision, "denied"), gte(gymAccessEvents.occurredAt, period.from), lt(gymAccessEvents.occurredAt, period.to)))
        .limit(MAX_ROWS)
    : [];
  const now = Date.now();
  const facilityRows = facilities.map((facility) => {
    const mine = visits.filter((visit) => visit.facilityId === facility.id);
    const stays = mine.filter((visit) => visit.status === "closed" && visit.checkedOutAt).map((visit) => (visit.checkedOutAt!.getTime() - visit.checkedInAt.getTime()) / 60_000);
    const denied = refusals.filter((row) => row.facilityId === facility.id);
    return {
      id: facility.id,
      name: facility.name,
      kind: facility.kind,
      locationId: facility.locationId,
      capacity: facility.capacity ?? null,
      status: facility.status,
      visits: mine.length,
      people: new Set(mine.map((visit) => visit.customerId).filter(Boolean)).size,
      averageMinutes: stays.length ? Math.round((stays.reduce((sum, value) => sum + value, 0) / stays.length) * 10) / 10 : null,
      refusedFull: denied.filter((row) => row.reason === "facility_full").length,
      refusedClosed: denied.filter((row) => row.reason === "facility_closed").length,
      refusedNotInPlan: denied.filter((row) => row.reason === "facility_not_in_plan").length,
      insideNow: mine.filter((visit) => visit.status === "open" && now - visit.checkedInAt.getTime() < 48 * 3_600_000).length,
    };
  });

  const lockers = await db.select({ id: gymLockers._id, status: gymLockers.status, locationId: gymLockers.locationId }).from(gymLockers).where(allOf(ne(gymLockers.status, "removed"), inBranches(gymLockers.locationId, period))).limit(MAX_ROWS);
  const lockerIds = lockers.map((locker) => locker.id);
  const assignments = lockerIds.length
    ? await db
        .select({ lockerId: gymLockerAssignments.lockerId, holder: gymLockerAssignments.holder, status: gymLockerAssignments.status, startsAt: gymLockerAssignments.startsAt, untilOn: gymLockerAssignments.untilOn, depositId: gymLockerAssignments.depositId })
        .from(gymLockerAssignments)
        .where(and(inArray(gymLockerAssignments.lockerId, lockerIds), or(eq(gymLockerAssignments.status, "active"), and(gte(gymLockerAssignments.startsAt, period.from), lt(gymLockerAssignments.startsAt, period.to)))!))
        .limit(MAX_ROWS)
    : [];
  const active = assignments.filter((row) => row.status === "active");
  const inPeriod = assignments.filter((row) => row.startsAt >= period.from && row.startsAt < period.to);
  const depositIds = [...new Set(active.map((row) => row.depositId).filter((id): id is string => Boolean(id)))];
  const deposits = depositIds.length
    ? await db.select({ amount: gymDeposits.amount, refundedAmount: gymDeposits.refundedAmount, forfeitedAmount: gymDeposits.forfeitedAmount }).from(gymDeposits).where(and(inArray(gymDeposits._id, depositIds), eq(gymDeposits.status, "held")))
    : [];
  const today = await shopToday();
  return {
    fromDay: period.fromDay,
    toDay: period.toDay,
    facilities: facilityRows,
    lockers: {
      lockers: lockers.length,
      takenNow: active.length,
      freeNow: lockers.filter((locker) => locker.status === "available").length - active.length,
      outOfOrder: lockers.filter((locker) => locker.status === "out_of_order").length,
      given: inPeriod.length,
      givenToMembers: inPeriod.filter((row) => row.holder === "member").length,
      givenForTheDay: inPeriod.filter((row) => row.holder === "day").length,
      overdue: active.filter((row) => row.untilOn !== null && row.untilOn < today).length,
      depositsHeld: Math.round(deposits.reduce((sum, deposit) => sum + heldPart({ amount: Number(deposit.amount), refundedAmount: Number(deposit.refundedAmount), forfeitedAmount: Number(deposit.forfeitedAmount) }), 0) * 10_000) / 10_000,
    },
  };
}

// ------------------------------------------------------------------ equipment

/** The gym's machines: down now, tickets opened, maintenance cost (costs less reversals) and hours down in the period. */
export async function equipmentReport(query: ReportQuery, viewer: GymViewer) {
  const period = await periodOf(query, viewer);
  const assets = await listMaintainedAssets({ locationId: query.locationId ?? null }, viewer);
  const ids = assets.map((asset) => asset.id);
  if (ids.length === 0) return { fromDay: period.fromDay, toDay: period.toDay, assets: [], totals: { assets: 0, downNow: 0, ticketsOpened: 0, ticketsUnderWarranty: 0, underWarranty: 0, maintenanceCost: 0, hoursDown: 0 } };
  const tickets = await db.select({ assetId: assetMaintenanceTickets.assetId, createdAt: assetMaintenanceTickets.createdAt }).from(assetMaintenanceTickets).where(and(inArray(assetMaintenanceTickets.assetId, ids), gte(assetMaintenanceTickets.createdAt, period.from), lt(assetMaintenanceTickets.createdAt, period.to)));
  const costs = await db.select({ assetId: assetMaintenanceCosts.assetId, kind: assetMaintenanceCosts.kind, amount: assetMaintenanceCosts.amount }).from(assetMaintenanceCosts).where(and(inArray(assetMaintenanceCosts.assetId, ids), gte(assetMaintenanceCosts.createdAt, period.from), lt(assetMaintenanceCosts.createdAt, period.to)));
  const downtimes = await db
    .select({ assetId: assetDowntimes.assetId, startsAt: assetDowntimes.startsAt, endsAt: assetDowntimes.endsAt })
    .from(assetDowntimes)
    .where(and(inArray(assetDowntimes.assetId, ids), ne(assetDowntimes.status, "cancelled"), lt(assetDowntimes.startsAt, period.to), or(isNull(assetDowntimes.endsAt), gt(assetDowntimes.endsAt, period.from))!));
  const links = await db
    .select({ assetId: gymFacilityEquipment.assetId, facilityId: gymFacilities._id, facilityName: gymFacilities.name })
    .from(gymFacilityEquipment)
    .innerJoin(gymFacilities, eq(gymFacilities._id, gymFacilityEquipment.facilityId))
    .where(and(inArray(gymFacilityEquipment.assetId, ids), eq(gymFacilityEquipment.status, "active")));
  const facilityOf = new Map(links.map((row) => [row.assetId, { id: row.facilityId, name: row.facilityName }]));
  // BT Wave 3 G3 (D-786): each machine's warranty, and the period's tickets opened while it covered their day.
  const warranties = await warrantiesOf(ids);
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  const end = new Date(Math.min(period.to.getTime(), Date.now()));
  const rows = assets.map((asset) => {
    const warranty = warranties.get(asset.id);
    const opened = tickets.filter((row) => row.assetId === asset.id);
    const cost = netMaintenanceCost(costs.filter((row) => row.assetId === asset.id).map((row) => ({ kind: row.kind, amount: Number(row.amount) })));
    return {
      id: asset.id,
      number: asset.number,
      name: asset.name,
      locationId: asset.locationId,
      facilityId: facilityOf.get(asset.id)?.id ?? null,
      facilityName: facilityOf.get(asset.id)?.name ?? null,
      downNow: asset.downNow,
      openTickets: asset.openTickets,
      ticketsOpened: opened.length,
      ticketsUnderWarranty: warranty ? opened.filter((row) => { const day = businessDay(row.createdAt, timeZone); return day >= warranty.startsOn && day <= warranty.endsOn; }).length : 0,
      warranty: equipmentWarranty(warranty),
      maintenanceCost: cost,
      hoursDown: downtimeHours(downtimes.filter((row) => row.assetId === asset.id), period.from, end),
      nextDueDay: asset.nextDueDay,
    };
  });
  return {
    fromDay: period.fromDay,
    toDay: period.toDay,
    assets: rows,
    totals: {
      assets: rows.length,
      downNow: rows.filter((row) => row.downNow).length,
      ticketsOpened: rows.reduce((sum, row) => sum + row.ticketsOpened, 0),
      ticketsUnderWarranty: rows.reduce((sum, row) => sum + row.ticketsUnderWarranty, 0),
      underWarranty: rows.filter((row) => row.warranty?.underWarranty).length,
      maintenanceCost: Math.round(rows.reduce((sum, row) => sum + row.maintenanceCost, 0) * 10_000) / 10_000,
      hoursDown: Math.round(rows.reduce((sum, row) => sum + row.hoursDown, 0) * 10) / 10,
    },
  };
}

// ------------------------------------------------------------------ members (Gym & Club fixes, D19)

export const MEMBER_REPORT_KINDS = ["active", "ending", "renewed", "notRenewed"] as const;
export type MemberReportKind = (typeof MEMBER_REPORT_KINDS)[number];
/** "Ending soon": the memberships that end within this many days (the memberships page's own window). */
export const ENDING_SOON_DAYS = 30;

export interface MemberReportRow {
  id: string;
  customerId: string;
  name: string;
  memberNo: string | null;
  phone: string | null;
  planName: string;
  startsOn: string;
  endsOn: string;
  status: string;
}

/**
 * Gym & Club fixes (D19): the member reports. `active`: memberships active now; `ending`: active ones ending within 30 days; `renewed`
 * and `notRenewed`: memberships that ended in the period (their end day in it), and whether the customer took a later one (one that
 * starts after it, not cancelled). A membership a plan change cancelled is not counted as an end.
 */
export async function membersReport(query: ReportQuery & { kind?: MemberReportKind }, viewer: GymViewer): Promise<{ kind: MemberReportKind; fromDay: string; toDay: string; members: MemberReportRow[]; totals: { members: number } }> {
  const period = await periodOf(query, viewer);
  const kind: MemberReportKind = query.kind && (MEMBER_REPORT_KINDS as readonly string[]).includes(query.kind) ? query.kind : "active";
  const today = await shopToday();
  const later = sql`exists (select 1 from memberships n where n.customer_id = ${memberships.customerId} and n.id <> ${memberships._id} and n.starts_on > ${memberships.startsOn} and n.status <> 'cancelled')`;
  const which: SQL =
    kind === "active"
      ? eq(memberships.status, "active")
      : kind === "ending"
        ? and(eq(memberships.status, "active"), gte(memberships.endsOn, today), lte(memberships.endsOn, plusDays(today, ENDING_SOON_DAYS)))!
        : and(inArray(memberships.status, ["active", "expired"]), gte(memberships.endsOn, period.fromDay), lte(memberships.endsOn, period.toDay), kind === "renewed" ? later : sql`not ${later}`)!;
  const rows = await db
    .select({ id: memberships._id, customerId: memberships.customerId, name: customers.name, phone: customers.phone, memberNo: gymMembers.memberNo, planName: memberships.planName, startsOn: memberships.startsOn, endsOn: memberships.endsOn, status: memberships.status })
    .from(memberships)
    .innerJoin(customers, eq(customers._id, memberships.customerId))
    .leftJoin(gymMembers, eq(gymMembers.customerId, memberships.customerId))
    .where(allOf(which, inBranches(memberships.locationId, period)))
    .orderBy(asc(memberships.endsOn), asc(customers.name))
    .limit(5000);
  const members = rows.map((row) => ({ ...row, memberNo: row.memberNo ?? null, phone: row.phone ?? null }));
  return { kind, fromDay: period.fromDay, toDay: period.toDay, members, totals: { members: members.length } };
}
