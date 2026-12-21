import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import { LAUNDRY_FAIL_REASONS, type LaundryErrandStatus, type LaundryFailReason } from "@/lib/pg/schema";

/**
 * BT Wave 2 Lane L2 (D-783, 11-laundry.md "Pickup ও delivery"): the pure rules of a pickup or a drop-off (no database),
 * shared by the services and the unit tests.
 *
 * - The charge: each run not cancelled adds its charge to the job's one labour line (`deliveryLabel`), unless the job's
 *   garments come to the shop's free-over amount; the line is kept in step as the minimum order's top-up is.
 * - The window: the end after the start, at most 12 hours long, starting at most 60 days ahead and not more than a day ago.
 * - The code at the door: four digits for the customer to read out to the rider; the errand keeps only a hash of its id and
 *   the code, compared in constant time.
 * - The moves: requested → assigned (a rider) → out (on the way) → done; out or assigned → failed (a reason), tried again
 *   (assigned or requested); anything not done → cancelled.
 */

export const MAX_WINDOW_HOURS = 12;
export const MAX_DAYS_AHEAD = 60;
export const OTP_DIGITS = 4;

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** The job's pickup and delivery charge now: the runs' charges added, 0 once the garments reach `freeOver`. */
export function jobDeliveryCharge(charges: readonly number[], garmentsTotal: number, freeOver: number | null): number {
  if (freeOver !== null && freeOver >= 0 && garmentsTotal >= freeOver) return 0;
  const total = charges.reduce((sum, charge) => sum + (Number.isFinite(charge) && charge > 0 ? charge : 0), 0);
  return round4(total);
}

/** What is wrong with a window (empty: nothing). */
export function windowProblems(start: Date, end: Date, now: Date = new Date()): Record<string, string[]> {
  const problems: Record<string, string[]> = {};
  if (Number.isNaN(start.getTime())) problems.windowStart = ["A date and time"];
  if (Number.isNaN(end.getTime())) problems.windowEnd = ["A date and time"];
  if (Object.keys(problems).length > 0) return problems;
  if (end.getTime() <= start.getTime()) problems.windowEnd = ["After the start"];
  else if (end.getTime() - start.getTime() > MAX_WINDOW_HOURS * 3_600_000) problems.windowEnd = [`At most ${MAX_WINDOW_HOURS} hours after the start`];
  if (start.getTime() > now.getTime() + MAX_DAYS_AHEAD * 86_400_000) problems.windowStart = [`At most ${MAX_DAYS_AHEAD} days ahead`];
  if (end.getTime() < now.getTime() - 86_400_000) problems.windowEnd = ["The window is already over"];
  return problems;
}

/** A new code for the door (four digits, leading zeros kept). */
export function newOtp(): string {
  return String(randomInt(0, 10 ** OTP_DIGITS)).padStart(OTP_DIGITS, "0");
}

export function otpHash(errandId: string, code: string): string {
  return createHash("sha256").update(`${errandId}:${code.trim()}`).digest("hex");
}

/** Does the code read out match the errand's hash. */
export function otpMatches(errandId: string, code: string | null | undefined, hash: string | null): boolean {
  if (!hash || typeof code !== "string" || !/^\d{4}$/.test(code.trim())) return false;
  const a = Buffer.from(otpHash(errandId, code), "hex");
  const b = Buffer.from(hash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export const isFailReason = (value: unknown): value is LaundryFailReason => typeof value === "string" && (LAUNDRY_FAIL_REASONS as readonly string[]).includes(value);

/** What may happen to an errand in this status. */
export function errandMoves(status: LaundryErrandStatus): { assign: boolean; out: boolean; complete: boolean; fail: boolean; cancel: boolean } {
  return {
    assign: status === "requested" || status === "assigned" || status === "failed",
    out: status === "assigned",
    complete: status === "assigned" || status === "out",
    fail: status === "assigned" || status === "out",
    cancel: status !== "done" && status !== "cancelled",
  };
}

/** The status after a change of rider: with a rider assigned, without one requested (a failed one tries again). */
export function statusAfterAssign(riderId: string | null): LaundryErrandStatus {
  return riderId ? "assigned" : "requested";
}

/**
 * A rider's run list in order. BT L3 (D-787): the day's saved order first (`saved`: the errands' ids as the dispatcher or the
 * rider set them; ids no longer on the list skipped), then the runs not in it by the earliest window, then the number.
 */
export function runOrder<T extends { id?: string; windowStart: Date; number: string }>(errands: readonly T[], saved: readonly string[] = []): T[] {
  const at = new Map(saved.map((id, index) => [id, index]));
  const rank = (errand: T) => (errand.id !== undefined && at.has(errand.id) ? at.get(errand.id)! : Number.POSITIVE_INFINITY);
  return [...errands].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra < rb ? -1 : 1;
    return a.windowStart.getTime() - b.windowStart.getTime() || a.number.localeCompare(b.number);
  });
}

/** BT L3 (D-787): the ids after moving one up or down one place (the ends stay put); null when the id is not on the list. */
export function moveInOrder(ids: readonly string[], id: string, direction: "up" | "down"): string[] | null {
  const index = ids.indexOf(id);
  if (index < 0) return null;
  const target = direction === "up" ? index - 1 : index + 1;
  const next = [...ids];
  if (target < 0 || target >= ids.length) return next;
  [next[index], next[target]] = [next[target]!, next[index]!];
  return next;
}

// ── BT L3 (D-787): the door code's words, a rider's cash ─────────────────────────

export const CODE_MASK = "••••";

/** Words with the code masked: what the message log and the SMS outbox keep. */
export function maskCode(text: string, code: string): string {
  const trimmed = code.trim();
  return trimmed ? text.split(trimmed).join(CODE_MASK) : text;
}

/** "Sat 6 Dec, 10:00–12:00" on the shop's clock. */
export function windowWords(start: Date, end: Date, zone: string): string {
  const fmt = (options: Intl.DateTimeFormatOptions, date: Date) => {
    try {
      return new Intl.DateTimeFormat("en-GB", { timeZone: zone, ...options }).format(date);
    } catch {
      return new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", ...options }).format(date);
    }
  };
  const time: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit", hour12: false };
  return `${fmt({ weekday: "short", day: "numeric", month: "short" }, start)}, ${fmt(time, start)}–${fmt(time, end)}`;
}

export interface RiderCashEntry {
  kind: "collected" | "handed_in";
  amount: number;
  at: Date;
}

export interface RiderCashHolding {
  /** Collected − handed in. */
  held: number;
  collected: number;
  handedIn: number;
  /** When the oldest cash still held was collected (hand-ins pay off the oldest first); null when nothing is held. */
  oldestAt: Date | null;
  /** Its age in hours (whole hours, rounded down). */
  ageHours: number;
}

/** What a rider holds and how old the oldest of it is: hand-ins take the oldest collections first. */
export function riderCashHolding(entries: readonly RiderCashEntry[], now: Date = new Date()): RiderCashHolding {
  const sorted = [...entries].sort((a, b) => a.at.getTime() - b.at.getTime());
  const collected = round4(sorted.filter((entry) => entry.kind === "collected").reduce((sum, entry) => sum + entry.amount, 0));
  const handedIn = round4(sorted.filter((entry) => entry.kind === "handed_in").reduce((sum, entry) => sum + entry.amount, 0));
  let paid = handedIn;
  let oldestAt: Date | null = null;
  for (const entry of sorted) {
    if (entry.kind !== "collected") continue;
    if (paid >= entry.amount - 0.00005) {
      paid = round4(paid - entry.amount);
      continue;
    }
    oldestAt = entry.at;
    break;
  }
  const held = round4(Math.max(0, collected - handedIn));
  if (held <= 0) oldestAt = null;
  const ageHours = oldestAt ? Math.max(0, Math.floor((now.getTime() - oldestAt.getTime()) / 3_600_000)) : 0;
  return { held, collected, handedIn, oldestAt, ageHours };
}

export type RiderCashWarning = "over_limit" | "too_old";

/** The shop's warnings for a rider's holding (past the amount, or held longer than the hours). */
export function riderCashWarnings(holding: Pick<RiderCashHolding, "held" | "ageHours">, limits: { riderCashLimit: number | null; riderCashHours: number | null }): RiderCashWarning[] {
  const warnings: RiderCashWarning[] = [];
  if (limits.riderCashLimit !== null && holding.held > limits.riderCashLimit) warnings.push("over_limit");
  if (limits.riderCashHours !== null && holding.held > 0 && holding.ageHours >= limits.riderCashHours) warnings.push("too_old");
  return warnings;
}

/** A hand-in's problem (empty: none): more than zero, at most what the rider holds. */
export function handInProblems(amount: number, held: number): Record<string, string[]> {
  if (!Number.isFinite(amount) || amount <= 0) return { amount: ["An amount more than 0"] };
  if (round4(amount) > round4(held)) return { amount: [`At most what the rider holds (${round4(held)})`] };
  return {};
}

/** "10:00–12:00" style words are the screen's; this is the rule for "late": the window is over and the run not done. */
export function isLate(errand: { status: LaundryErrandStatus; windowEnd: Date }, now: Date = new Date()): boolean {
  return (errand.status === "requested" || errand.status === "assigned" || errand.status === "out") && errand.windowEnd.getTime() < now.getTime();
}
