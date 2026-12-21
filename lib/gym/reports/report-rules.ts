import type { WarrantyView } from "../../asset-maintenance/warranties";
/**
 * BT Wave 2 G2 Gym & Club (D-782): the gym reports' sums, pure (the unit tests read them). The readers (gym-reports.ts)
 * fetch the rows of a period and turn instants into business days and hours before these run.
 */

export const MAX_REPORT_DAYS = 92;

/** Every day from `from` to `to`, both included (empty when `to` is before `from`). */
export function daysOf(from: string, to: string): string[] {
  const days: string[] = [];
  const date = new Date(`${from}T00:00:00Z`);
  const last = new Date(`${to}T00:00:00Z`).getTime();
  while (date.getTime() <= last && days.length <= MAX_REPORT_DAYS + 1) {
    days.push(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return days;
}

const round1 = (value: number) => Math.round(value * 10) / 10;
const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

export interface VisitFact {
  day: string;
  /** The person (a customer); null for a guest or a visitor. */
  customerId: string | null;
  guest: boolean;
  /** Minutes from check-in to check-out; null while open or closed by itself. */
  minutes: number | null;
}

export interface AttendanceDay {
  day: string;
  visits: number;
  people: number;
  members: number;
  guests: number;
  denied: number;
  averageMinutes: number | null;
}

export interface AttendanceReport {
  days: AttendanceDay[];
  totals: { visits: number; people: number; guests: number; denied: number; averageMinutes: number | null; averagePerDay: number };
}

/** Visits, people (each customer once a day; each guest a person), guests, refusals and the average stay, by day. */
export function dailyAttendance(visits: readonly VisitFact[], deniedDays: readonly string[], days: readonly string[]): AttendanceReport {
  const byDay = new Map<string, { visits: number; customers: Set<string>; guests: number; minutes: number[]; denied: number }>();
  for (const day of days) byDay.set(day, { visits: 0, customers: new Set(), guests: 0, minutes: [], denied: 0 });
  const everyone = new Set<string>();
  let guestsTotal = 0;
  const allMinutes: number[] = [];
  for (const visit of visits) {
    const bucket = byDay.get(visit.day);
    if (!bucket) continue;
    bucket.visits += 1;
    if (visit.customerId && !visit.guest) {
      bucket.customers.add(visit.customerId);
      everyone.add(visit.customerId);
    } else {
      bucket.guests += 1;
      guestsTotal += 1;
    }
    if (visit.minutes !== null) {
      bucket.minutes.push(visit.minutes);
      allMinutes.push(visit.minutes);
    }
  }
  for (const day of deniedDays) {
    const bucket = byDay.get(day);
    if (bucket) bucket.denied += 1;
  }
  const average = (values: readonly number[]) => (values.length ? round1(values.reduce((sum, value) => sum + value, 0) / values.length) : null);
  const rows = days.map((day) => {
    const bucket = byDay.get(day)!;
    return { day, visits: bucket.visits, people: bucket.customers.size + bucket.guests, members: bucket.customers.size, guests: bucket.guests, denied: bucket.denied, averageMinutes: average(bucket.minutes) };
  });
  const visitsTotal = rows.reduce((sum, row) => sum + row.visits, 0);
  return {
    days: rows,
    totals: {
      visits: visitsTotal,
      people: everyone.size + guestsTotal,
      guests: guestsTotal,
      denied: rows.reduce((sum, row) => sum + row.denied, 0),
      averageMinutes: average(allMinutes),
      averagePerDay: days.length ? round1(visitsTotal / days.length) : 0,
    },
  };
}

export interface PeakHours {
  hours: { hour: number; visits: number; perDay: number }[];
  weekdays: { weekday: number; visits: number }[];
  peakHour: number | null;
  /** Visits in each weekday × hour cell (weekday 1 Monday … 7 Sunday), for a heat map. */
  grid: number[][];
}

/** Check-ins by hour of the business day and by weekday, each hour's average per day of the period. */
export function peakHours(checkIns: readonly { weekday: number; hour: number }[], dayCount: number): PeakHours {
  const hours = Array.from({ length: 24 }, () => 0);
  const weekdays = Array.from({ length: 7 }, () => 0);
  const grid = Array.from({ length: 7 }, () => Array.from({ length: 24 }, () => 0));
  for (const checkIn of checkIns) {
    if (checkIn.hour < 0 || checkIn.hour > 23 || checkIn.weekday < 1 || checkIn.weekday > 7) continue;
    hours[checkIn.hour]! += 1;
    weekdays[checkIn.weekday - 1]! += 1;
    grid[checkIn.weekday - 1]![checkIn.hour]! += 1;
  }
  let peakHour: number | null = null;
  hours.forEach((count, hour) => {
    if (count > 0 && (peakHour === null || count > hours[peakHour]!)) peakHour = hour;
  });
  return {
    hours: hours.map((visits, hour) => ({ hour, visits, perDay: dayCount > 0 ? round1(visits / dayCount) : 0 })),
    weekdays: weekdays.map((visits, index) => ({ weekday: index + 1, visits })),
    peakHour,
    grid,
  };
}

/** Whole days from `from` to `to`. */
export function daysApart(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

/** The members not seen for at least `days` days (never seen counts from the day they joined), longest away first. */
export function absentMembers<T extends { lastVisitDay: string | null; joinedOn: string }>(members: readonly T[], today: string, days: number): (T & { daysAway: number })[] {
  return members
    .map((member) => ({ ...member, daysAway: daysApart(member.lastVisitDay ?? member.joinedOn, today) }))
    .filter((member) => member.daysAway >= days)
    .sort((a, b) => b.daysAway - a.daysAway);
}

/** A share in percent with one decimal (0 when there is nothing to fill). */
export function fillPercent(booked: number, capacity: number): number {
  return capacity > 0 ? round1((booked / capacity) * 100) : 0;
}

/** Hours of downtime inside a period: each window cut to the period (an open one runs to the period's end or now). */
export function downtimeHours(windows: readonly { startsAt: Date; endsAt: Date | null }[], from: Date, to: Date): number {
  let ms = 0;
  for (const window of windows) {
    const start = Math.max(window.startsAt.getTime(), from.getTime());
    const end = Math.min((window.endsAt ?? to).getTime(), to.getTime());
    if (end > start) ms += end - start;
  }
  return round1(ms / 3_600_000);
}

/** What maintenance cost: costs less their reversals. */
export function netMaintenanceCost(rows: readonly { kind: "cost" | "reversal"; amount: number }[]): number {
  return round4(rows.reduce((sum, row) => sum + (row.kind === "reversal" ? -row.amount : row.amount), 0));
}

/** A deposit's part still held. */
export const heldPart = (deposit: { amount: number; refundedAmount: number; forfeitedAmount: number }): number => round4(Math.max(0, deposit.amount - deposit.refundedAmount - deposit.forfeitedAmount));

/** BT Wave 3 G3 (D-786): what the gym shows of a machine's warranty: who gives it, its last day, whether it covers today. */
export interface EquipmentWarranty {
  provider: string;
  endsOn: string;
  underWarranty: boolean;
}

export function equipmentWarranty(warranty: WarrantyView | null | undefined): EquipmentWarranty | null {
  return warranty ? { provider: warranty.provider, endsOn: warranty.endsOn, underWarranty: warranty.state === "covered" } : null;
}
