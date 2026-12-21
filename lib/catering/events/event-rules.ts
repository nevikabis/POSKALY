import { CATERING_EVENT_TYPES, type CateringEventStatus, type CateringMenuLineKind } from "@/lib/pg/vocab/catering/catering-values";
import { daysBetween, isDay, isId, isTime, moneyOk, problemsBag, round4, textOrNull, wholeIn } from "../catering-actor";

/**
 * BT C1 Catering (D-805): the pure rules of an event and its sessions: what a create or a change may say, what a session's
 * menu costs, when the guest count is locked, and what the calendar warns about (§৫, §9.4).
 */

export interface SessionInput {
  name: string;
  serveDate: string;
  serveAt: string;
  endsAt?: string | null;
  venue?: string | null;
  address?: string | null;
  guestsExpected: number;
  guestsGuaranteed?: number | null;
  note?: string | null;
}

export interface EventInput {
  customerId: string;
  locationId: string;
  eventType?: string | null;
  title?: string | null;
  contactName?: string | null;
  contactPhone?: string | null;
  note?: string | null;
  clientRequestId?: string | null;
  /** The sessions a new event starts with (at least one). */
  sessions?: readonly SessionInput[] | null;
}

export const MAX_SESSIONS = 20;
const REQUEST_KEY = /^[A-Za-z0-9_-]{8,64}$/;

export function sessionProblems(input: Partial<SessionInput>, at = "", options: { partial?: boolean } = {}): Record<string, string[]> {
  const { problems, add } = problemsBag();
  const field = (name: string) => (at ? `${at}.${name}` : name);
  const given = (value: unknown) => !options.partial || value !== undefined;
  if (given(input.name) && !textOrNull(input.name, 80)) add(field("name"), "Name the session (Holud, Wedding, Reception)");
  if (given(input.serveDate) && !isDay(input.serveDate)) add(field("serveDate"), "Choose the day");
  if (given(input.serveAt) && !isTime(input.serveAt)) add(field("serveAt"), "Enter the serving time");
  if (input.endsAt !== undefined && input.endsAt !== null && input.endsAt !== "" && !isTime(input.endsAt)) add(field("endsAt"), "Enter the end time");
  if (given(input.guestsExpected) && !wholeIn(input.guestsExpected, 0, 100_000)) add(field("guestsExpected"), "0 to 100,000 guests");
  if (input.guestsGuaranteed !== undefined && input.guestsGuaranteed !== null && !wholeIn(input.guestsGuaranteed, 0, 100_000)) add(field("guestsGuaranteed"), "0 to 100,000 guests");
  return problems;
}

export function eventProblems(input: Partial<EventInput>, options: { partial?: boolean } = {}): Record<string, string[]> {
  const { problems, add } = problemsBag();
  const given = (value: unknown) => !options.partial || value !== undefined;
  if (given(input.customerId) && !isId(input.customerId)) add("customerId", "Choose the customer");
  if (given(input.locationId) && !isId(input.locationId)) add("locationId", "Choose the branch");
  if (input.eventType !== undefined && input.eventType !== null && !(CATERING_EVENT_TYPES as readonly string[]).includes(input.eventType)) add("eventType", "Choose the kind of event");
  if (input.clientRequestId !== undefined && input.clientRequestId !== null && !REQUEST_KEY.test(input.clientRequestId)) add("clientRequestId", "The request key is malformed");
  if (input.contactPhone && String(input.contactPhone).trim().length > 40) add("contactPhone", "At most 40 characters");
  if (!options.partial) {
    const sessions = input.sessions ?? [];
    if (!Array.isArray(sessions) || sessions.length === 0) add("sessions", "Add at least one session");
    else if (sessions.length > MAX_SESSIONS) add("sessions", `At most ${MAX_SESSIONS} sessions`);
    else sessions.forEach((session, index) => Object.assign(problems, sessionProblems(session, `sessions.${index}`)));
  }
  return problems;
}

/** The guests a session counts: the guaranteed count once given, the expected one before. */
export function sessionGuests(session: { guestsExpected: number; guestsGuaranteed: number | null }): number {
  return session.guestsGuaranteed ?? session.guestsExpected;
}

/** A package line bills at least the package's fewest guests. */
export function packageQty(guests: number, minGuests: number): number {
  return Math.max(guests, minGuests);
}

export interface PricedLine {
  kind: CateringMenuLineKind;
  qty: number;
  unitPrice: number;
}

export const lineAmount = (line: Pick<PricedLine, "qty" | "unitPrice">): number => round4(Number(line.qty) * Number(line.unitPrice));

/** A session's menu total: every line's qty times its unit price. */
export function menuTotal(lines: readonly PricedLine[]): number {
  return round4(lines.reduce((sum, line) => sum + lineAmount(line), 0));
}

/** Whether the guest count is locked for a session `lockDays` before its day (a change then needs a reason). */
export function guestsLocked(serveDate: string, today: string, lockDays: number): boolean {
  return daysBetween(today, serveDate) < lockDays;
}

/** The statuses whose sessions may still be changed, added, moved or cancelled. */
export const EVENT_EDITABLE: readonly CateringEventStatus[] = ["inquiry", "quoted", "confirmed", "in_production"];
/** The statuses an event may be cancelled from (§9.4: every one before served). */
export const EVENT_CANCELLABLE: readonly CateringEventStatus[] = ["inquiry", "quoted", "confirmed", "in_production"];

/** A day over the kitchen's capacity (a warning, never a refusal). */
export interface CapacityWarning {
  day: string;
  guests: number;
  capacity: number;
}

/** The days over capacity, from each day's guests (pure). */
export function capacityWarnings(days: ReadonlyMap<string, number>, capacity: number | null): CapacityWarning[] {
  if (!capacity) return [];
  return [...days.entries()]
    .filter(([, guests]) => guests > capacity)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, guests]) => ({ day, guests, capacity }));
}

/**
 * Each session's share of an accepted quotation's total (pure): the lines built from a session add to its share; the
 * shares are scaled to the total (tax and discounts spread with them) and the rounding left on the last.
 */
export function sessionShares(lines: ReadonlyArray<{ sessionId: string | null; amount: number }>, total: number, fallback: ReadonlyArray<{ sessionId: string; total: number }>): Array<{ sessionId: string; total: number }> {
  const sums = new Map<string, number>();
  for (const line of lines) if (line.sessionId) sums.set(line.sessionId, (sums.get(line.sessionId) ?? 0) + Number(line.amount));
  const base = sums.size > 0 && lines.every((line) => line.sessionId) ? [...sums.entries()].map(([sessionId, sum]) => ({ sessionId, total: sum })) : fallback.map((entry) => ({ ...entry }));
  const whole = base.reduce((sum, entry) => sum + entry.total, 0);
  if (base.length === 0) return [];
  if (whole <= 0) {
    const even = round4(total / base.length);
    return base.map((entry, index) => ({ sessionId: entry.sessionId, total: index === base.length - 1 ? round4(total - even * (base.length - 1)) : even }));
  }
  let given = 0;
  return base.map((entry, index) => {
    const share = index === base.length - 1 ? round4(total - given) : round4((entry.total / whole) * total);
    given = round4(given + share);
    return { sessionId: entry.sessionId, total: share };
  });
}

export const moneyOrNull = (value: unknown): number | null => (moneyOk(value) ? round4(value) : null);
