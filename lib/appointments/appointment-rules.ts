import { addDays, addMonths, businessDay, businessMinuteOfDay, monthDays } from "@/lib/dates/business-time";
import { instantAtMinute, weekDayOf } from "@/lib/hr/hr-time";
import type { AppointmentPolicyOutcome, RecurrenceFrequency, ServiceDepositKind, WaitlistTimeOfDay } from "@/lib/pg/schema";
import type { LatePolicy } from "./appointment-settings";

/**
 * CG3 W3-T3 (design/SV.md flows F1 to F6): the pure rules of appointments. No database, no clock but the arguments:
 * the slot engine's interval arithmetic (`findSlots` in ./slots.ts reads the rows and calls these), the cancellation
 * policy (F4), the series dates (F6), the deposit amount, the waiting-list match (F5) and the calendar file (SV11).
 * Times are milliseconds since the epoch inside the arithmetic, `Date`s at the edges.
 */

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;

export interface Interval {
  start: number;
  end: number;
}

/** Sorted, overlapping or touching intervals joined. */
export function mergeIntervals(list: readonly Interval[]): Interval[] {
  const sorted = list.filter((i) => i.end > i.start).map((i) => ({ ...i })).sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: Interval[] = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push(interval);
  }
  return merged;
}

/** What is left of `base` when `busy` is taken out. */
export function subtractIntervals(base: readonly Interval[], busy: readonly Interval[]): Interval[] {
  const blocked = mergeIntervals(busy);
  const free: Interval[] = [];
  for (const window of mergeIntervals(base)) {
    let from = window.start;
    for (const block of blocked) {
      if (block.end <= from) continue;
      if (block.start >= window.end) break;
      if (block.start > from) free.push({ start: from, end: block.start });
      from = Math.max(from, block.end);
      if (from >= window.end) break;
    }
    if (from < window.end) free.push({ start: from, end: window.end });
  }
  return free;
}

/** The parts of `a` that are also in `b`. */
export function intersectIntervals(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const left = mergeIntervals(a);
  const right = mergeIntervals(b);
  const out: Interval[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length && j < right.length) {
    const start = Math.max(left[i]!.start, right[j]!.start);
    const end = Math.min(left[i]!.end, right[j]!.end);
    if (end > start) out.push({ start, end });
    if (left[i]!.end < right[j]!.end) i += 1;
    else j += 1;
  }
  return out;
}

/** The most intervals of `list` that overlap at any one instant inside `within`. */
export function maxConcurrent(list: readonly Interval[], within: Interval): number {
  const points: Array<[number, number]> = [];
  for (const interval of list) {
    const start = Math.max(interval.start, within.start);
    const end = Math.min(interval.end, within.end);
    if (end > start) points.push([start, 1], [end, -1]);
  }
  // Ends before starts at the same instant: back to back is not an overlap.
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let current = 0;
  let max = 0;
  for (const [, delta] of points) {
    current += delta;
    if (current > max) max = current;
  }
  return max;
}

/** Whether one more use of something with `capacity` fits in `window` beside the `existing` uses. */
export function fitsCapacity(existing: readonly Interval[], window: Interval, capacity: number): boolean {
  return maxConcurrent(existing, window) < capacity;
}

/** The busy window of a service: the time itself and its buffers. */
export function busyWindow(startsAt: Date, endsAt: Date, bufferBeforeMinutes: number, bufferAfterMinutes: number): { busyFrom: Date; busyUntil: Date } {
  return { busyFrom: new Date(startsAt.getTime() - bufferBeforeMinutes * MINUTE_MS), busyUntil: new Date(endsAt.getTime() + bufferAfterMinutes * MINUTE_MS) };
}

export interface SlotQuery {
  /** The free windows of the person and the resources together. */
  free: readonly Interval[];
  lengthMinutes: number;
  bufferBeforeMinutes: number;
  bufferAfterMinutes: number;
  stepMinutes: number;
  /** The grid starts at this instant (the local midnight), so chips fall on :00, :15 … on the branch's clock. */
  origin: number;
  /** Nothing earlier than this (now plus the notice). */
  notBefore: number;
  /** Nothing later than this start. */
  notAfter?: number;
}

/** The starts a service can begin at: the window holds its buffers and its length, on the grid. */
export function slotStarts(query: SlotQuery): number[] {
  const step = query.stepMinutes * MINUTE_MS;
  const length = query.lengthMinutes * MINUTE_MS;
  const starts: number[] = [];
  for (const window of mergeIntervals(query.free)) {
    const earliest = Math.max(window.start + query.bufferBeforeMinutes * MINUTE_MS, query.notBefore);
    const latest = window.end - query.bufferAfterMinutes * MINUTE_MS - length;
    let candidate = query.origin + Math.ceil((earliest - query.origin) / step) * step;
    for (; candidate <= latest; candidate += step) {
      if (query.notAfter !== undefined && candidate > query.notAfter) break;
      starts.push(candidate);
    }
  }
  return starts;
}

// ── Time of day (the waiting list, the booking page's groups) ─────────────────────────────────

/** Morning until 12:00, afternoon until 17:00, evening after. */
export function timeOfDayOf(minuteOfDay: number): Exclude<WaitlistTimeOfDay, "any"> {
  return minuteOfDay < 720 ? "morning" : minuteOfDay < 1020 ? "afternoon" : "evening";
}

export interface WaitlistWish {
  weekdays: readonly number[];
  fromDay: string | null;
  toDay: string | null;
  timeOfDay: WaitlistTimeOfDay;
  employeeId: string | null;
}

/** Whether a freed time (its local day and minute, its person) is one a waiting customer wants (F5). */
export function waitlistMatches(wish: WaitlistWish, time: { day: string; minuteOfDay: number; employeeId: string | null }): boolean {
  if (wish.employeeId && wish.employeeId !== time.employeeId) return false;
  if (wish.fromDay && time.day < wish.fromDay) return false;
  if (wish.toDay && time.day > wish.toDay) return false;
  if (wish.weekdays.length > 0 && !wish.weekdays.includes(weekDayOf(time.day))) return false;
  return wish.timeOfDay === "any" || wish.timeOfDay === timeOfDayOf(time.minuteOfDay);
}

// ── The cancellation policy (F4) ────────────────────────────────────────────────────────────────

export interface PolicyInput {
  startsAt: Date;
  now: Date;
  freeCancelHours: number;
  lateCancel: LatePolicy;
  noShow: LatePolicy;
  /** What the customer paid as a deposit (0: none). */
  deposit: number;
}

export interface PolicyDecision {
  outcome: AppointmentPolicyOutcome;
  /** Kept as income (a late deposit, or a fee taken from it). */
  keep: number;
  /** Paid back to the customer. */
  refund: number;
  /** The fee the policy asked for (0 unless the action is a fee). */
  fee: number;
}

const cents = (value: number) => Math.round(value * 100) / 100;

function decide(action: LatePolicy, deposit: number, outcome: AppointmentPolicyOutcome): PolicyDecision {
  if (action.action === "keep_deposit") return { outcome, keep: deposit, refund: 0, fee: 0 };
  if (action.action === "fee") {
    const keep = Math.min(deposit, action.fee);
    return { outcome, keep: cents(keep), refund: cents(deposit - keep), fee: action.fee };
  }
  return { outcome, keep: 0, refund: deposit, fee: 0 };
}

/** A customer's cancellation: free when it is early enough, else the late rule. */
export function cancellationDecision(input: PolicyInput): PolicyDecision {
  const freeUntil = input.startsAt.getTime() - input.freeCancelHours * HOUR_MS;
  if (input.now.getTime() <= freeUntil) return { outcome: "free", keep: 0, refund: input.deposit, fee: 0 };
  return decide(input.lateCancel, input.deposit, "late");
}

/** A no-show: the no-show rule. */
export function noShowDecision(input: Pick<PolicyInput, "noShow" | "deposit">): PolicyDecision {
  return decide(input.noShow, input.deposit, "no_show");
}

/** The policy in words, as customers read it (SV4 "the policy in words", SV10 step 5). */
export function policyInWords(input: { freeCancelHours: number; lateCancel: LatePolicy; hasDeposit: boolean; money: (amount: number) => string }): string {
  const free = input.freeCancelHours > 0 ? `Cancel free until ${input.freeCancelHours} hours before.` : "Cancel free any time before it starts.";
  if (input.freeCancelHours <= 0) return free;
  const { lateCancel } = input;
  if (lateCancel.action === "keep_deposit") return input.hasDeposit ? `${free} After that the deposit is kept.` : `${free} After that, cancelling is not free.`;
  if (lateCancel.action === "fee") return `${free} After that a fee of ${input.money(lateCancel.fee)} is charged.`;
  return `${free} After that, cancelling costs nothing.`;
}

// ── Deposits ────────────────────────────────────────────────────────────────────────────────

export interface DepositRule {
  kind: ServiceDepositKind;
  value: number | null;
}

/** The deposit a booking asks for: the service's own rule, else the shop's default; a percent of the price, or a fixed amount (never more than the price). */
export function depositAmountOf(own: DepositRule, fallback: DepositRule, price: number): number {
  const rule = own.kind !== "none" ? own : fallback;
  if (rule.kind === "none" || !rule.value || rule.value <= 0 || price <= 0) return 0;
  const raw = rule.kind === "percent" ? (price * rule.value) / 100 : rule.value;
  return cents(Math.min(raw, price));
}

// ── Series (F6) ─────────────────────────────────────────────────────────────────────────────────

export interface SeriesInput {
  anchor: Date;
  zone: string;
  frequency: RecurrenceFrequency;
  /** The most appointments, the first included. */
  count?: number | null;
  /** The last day (local, inclusive). */
  until?: string | null;
  max: number;
}

function nextDay(anchorDay: string, frequency: RecurrenceFrequency, index: number): string {
  if (frequency === "weekly") return addDays(anchorDay, 7 * index);
  if (frequency === "biweekly") return addDays(anchorDay, 14 * index);
  const month = addMonths(anchorDay.slice(0, 7), index);
  const dayOfMonth = Number(anchorDay.slice(8, 10));
  const lastDay = Number(monthDays(month).last.slice(8, 10));
  return `${month}-${String(Math.min(dayOfMonth, lastDay)).padStart(2, "0")}`;
}

/** The start of each appointment of a series, the same wall-clock time on the branch's clock, the first being the anchor. */
export function seriesStarts(input: SeriesInput): Date[] {
  const anchorDay = businessDay(input.anchor, input.zone);
  const minute = businessMinuteOfDay(input.anchor, input.zone);
  const limit = Math.min(input.count ?? input.max, input.max);
  const starts: Date[] = [];
  for (let index = 0; index < limit; index += 1) {
    const day = nextDay(anchorDay, input.frequency, index);
    if (input.until && day > input.until) break;
    starts.push(index === 0 ? new Date(input.anchor.getTime()) : instantAtMinute(day, minute, input.zone));
  }
  return starts;
}

// ── The calendar file (SV11 "Add to calendar") ─────────────────────────────────────────────────

const icsStamp = (date: Date) => date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const icsText = (value: string) => value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");

/** An .ics file of one appointment (RFC 5545; UTC times). */
export function appointmentIcs(input: { uid: string; summary: string; startsAt: Date; endsAt: Date; location: string | null; description: string | null; now: Date }): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Posmic//Appointments//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${input.uid}`,
    `DTSTAMP:${icsStamp(input.now)}`,
    `DTSTART:${icsStamp(input.startsAt)}`,
    `DTEND:${icsStamp(input.endsAt)}`,
    `SUMMARY:${icsText(input.summary)}`,
    ...(input.location ? [`LOCATION:${icsText(input.location)}`] : []),
    ...(input.description ? [`DESCRIPTION:${icsText(input.description)}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];
  return `${lines.join("\r\n")}\r\n`;
}

// ── Who is busy, what is blocked ───────────────────────────────────────────────────────────────

export interface BusyItem {
  appointmentId: string;
  productId: string;
  startsAt: number;
  endsAt: number;
  busyFrom: number;
  busyUntil: number;
}

/**
 * Whether a person can take `candidate` beside what they already hold. Nothing overlapping: yes. A class (a service whose
 * capacity is above 1) shares one person: every overlapping item is the same service at exactly the same time and fewer
 * than `capacity` appointments hold it.
 */
export function personCanTake(existing: readonly BusyItem[], candidate: { productId: string; startsAt: number; endsAt: number; busyFrom: number; busyUntil: number; capacity: number; appointmentId?: string | null }): boolean {
  const overlapping = existing.filter((item) => item.appointmentId !== candidate.appointmentId && item.busyFrom < candidate.busyUntil && item.busyUntil > candidate.busyFrom);
  if (overlapping.length === 0) return true;
  if (candidate.capacity <= 1) return false;
  const sameClass = overlapping.every((item) => item.productId === candidate.productId && item.startsAt === candidate.startsAt && item.endsAt === candidate.endsAt);
  if (!sameClass) return false;
  return new Set(overlapping.map((item) => item.appointmentId)).size < candidate.capacity;
}

export interface BlockFacts {
  from: string;
  to: string;
  repeat: "none" | "weekly";
}

/** The intervals a resource is blocked inside `range`; a weekly block repeats on its weekday at its hours, on the branch's clock. */
export function blockIntervals(blocks: readonly BlockFacts[], range: Interval, zone: string): Interval[] {
  const out: Interval[] = [];
  for (const block of blocks) {
    const from = Date.parse(block.from);
    const to = Date.parse(block.to);
    if (!(to > from)) continue;
    if (block.repeat === "none") {
      if (to > range.start && from < range.end) out.push({ start: from, end: to });
      continue;
    }
    const length = to - from;
    const anchorDay = businessDay(new Date(from), zone);
    const minute = businessMinuteOfDay(new Date(from), zone);
    let day = businessDay(new Date(range.start - length), zone);
    const last = businessDay(new Date(range.end), zone);
    for (let guard = 0; day <= last && guard < 400; guard += 1, day = addDays(day, 1)) {
      if (day < anchorDay || weekDayOf(day) !== weekDayOf(anchorDay)) continue;
      const start = instantAtMinute(day, minute, zone).getTime();
      if (start + length > range.start && start < range.end) out.push({ start, end: start + length });
    }
  }
  return out;
}
