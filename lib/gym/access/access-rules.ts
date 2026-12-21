import type { GymAccessDecision, GymAccessDirection, GymAccessReason, GymCredentialKind, GymTimeWindowJson } from "@/lib/pg/schema";
import { businessDay, dayStart } from "../../dates/business-time";

/**
 * BT Wave 2 G2 Gym & Club (D-782): the gate's rules, pure (no database), so the unit tests and the Android or hardware
 * vendors read one answer.
 *
 * The decision for a person at a place (a branch's main gate, or a facility inside it) at an instant:
 *   1. the member record: `suspended` or `left` refuses;
 *   2. a facility must be open (active, its weekday, its hours);
 *   3. each holding of the person (their own memberships and the shared ones they belong to) is looked at: cancelled ones
 *      are ignored; paused refuses as `paused`; past its end (and the grace days) `expired`; before its start `not_started`;
 *      a current one is held to its plan's access (branches, weekdays, hours, facilities, visits a day). The first holding
 *      that passes opens the gate; when none does, the most useful refusal is answered (a plan rule before paused, before
 *      not started, before expired, before no membership at all);
 *   4. a member who owes more than the settings allow is refused `overdue` even with a good holding;
 *   5. a full facility refuses last.
 * Leaving (`out`) is never refused for a known person: the visit closes.
 */

export const ALL_DAYS: readonly number[] = [1, 2, 3, 4, 5, 6, 7];

export interface PlanAccessRule {
  days: readonly number[];
  windows: readonly GymTimeWindowJson[];
  locationIds: readonly string[];
  allFacilities: boolean;
  facilityIds: readonly string[];
  visitsPerDay: number | null;
}

/** A plan without its own row: every day, all day, every branch, every facility, no daily limit. */
export const OPEN_RULE: PlanAccessRule = Object.freeze({ days: ALL_DAYS, windows: [], locationIds: [], allFacilities: true, facilityIds: [], visitsPerDay: null });

export interface HoldingFact {
  id: string;
  planId: string;
  planName: string;
  status: "active" | "paused" | "expired" | "cancelled";
  startsOn: string;
  endsOn: string;
}

export interface FacilityFact {
  id: string;
  status: "active" | "closed" | "removed";
  days: readonly number[];
  opensAt: number;
  closesAt: number;
  capacity: number | null;
  /** People inside now (open visits). */
  inside: number;
}

export interface AccessSettingsFact {
  denyOnDue: boolean;
  dueAllowance: number;
  graceDays: number;
}

export interface AccessFacts {
  member: { status: "active" | "suspended" | "left" } | null;
  holdings: readonly HoldingFact[];
  /** A plan's access by its id; a plan absent here is {@link OPEN_RULE}. */
  rules: Readonly<Record<string, PlanAccessRule>>;
  dueBalance: number;
  settings: AccessSettingsFact;
  /** The business day (YYYY-MM-DD) and minute of the day at the instant, on the business's clock. */
  today: string;
  minute: number;
  locationId: string;
  facility: FacilityFact | null;
  /** Main-gate visits the person already made today (any branch). */
  visitsToday: number;
}

export interface AccessVerdict {
  allowed: boolean;
  reason: GymAccessReason;
  /** The holding that opened the gate, or the one the refusal is about. */
  membershipId: string | null;
  planName: string | null;
  endsOn: string | null;
  /** Gym & Club fixes (C13): the visit pack or day pass that opened the gate (a check-in takes one visit of it). */
  packageId?: string | null;
  /** Its visits left before this check-in. */
  visitsLeft?: number | null;
}

/** Gym & Club fixes (C13): a visit pack or day pass the person holds: live, with visits left. */
export interface PackagePassFact {
  id: string;
  name: string;
  startsOn: string;
  endsOn: string | null;
  totalUses: number;
  usedUses: number;
}

/** The refusals about a membership's own rules a visit pack lets the person past (the person, the place and dues still count). */
const PACKAGE_COVERS: ReadonlySet<GymAccessReason> = new Set(["no_membership", "expired", "paused", "not_started", "wrong_day", "outside_hours", "wrong_branch", "daily_limit"]);

/**
 * Gym & Club fixes (C13): a refusal a visit pack or day pass turns into a welcome: at the main entrance, when the membership is
 * what said no, and the pack has started, not ended and has a visit left. Pure.
 */
export function packageVerdict(verdict: AccessVerdict, pass: PackagePassFact | null, facts: { today: string; facilityId: string | null }): AccessVerdict {
  if (verdict.allowed || !pass || facts.facilityId || !PACKAGE_COVERS.has(verdict.reason)) return verdict;
  if (pass.startsOn > facts.today || (pass.endsOn !== null && pass.endsOn < facts.today) || pass.usedUses >= pass.totalUses) return verdict;
  return { allowed: true, reason: "ok", membershipId: null, planName: pass.name, endsOn: pass.endsOn, packageId: pass.id, visitsLeft: pass.totalUses - pass.usedUses };
}

/** ISO weekday of a day (1 Monday … 7 Sunday). */
export function isoWeekday(day: string): number {
  const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
  return weekday === 0 ? 7 : weekday;
}

/** A day plus whole days (negative goes back). */
export function plusDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export const inWindow = (minute: number, window: GymTimeWindowJson): boolean => minute >= window.from && minute < window.to;

/** "06:30" → 390; null when not a time. "24:00" is 1440 (the end of the day). */
export function minuteOfTime(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (minutes > 59 || hours > 24 || (hours === 24 && minutes > 0)) return null;
  return hours * 60 + minutes;
}

/** 390 → "06:30". */
export function timeOfMinute(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
}

/** Problems with a list of windows: each `from` before its `to`, inside the day, not overlapping. */
export function windowProblems(windows: readonly GymTimeWindowJson[]): string | null {
  if (windows.length > 6) return "At most 6 time windows";
  const sorted = [...windows].sort((a, b) => a.from - b.from);
  for (let index = 0; index < sorted.length; index += 1) {
    const window = sorted[index]!;
    if (!Number.isInteger(window.from) || !Number.isInteger(window.to) || window.from < 0 || window.to > 1440 || window.to <= window.from) return "Each window starts before it ends, inside the day";
    if (index > 0 && window.from < sorted[index - 1]!.to) return "Windows must not overlap";
  }
  return null;
}

/** Problems with a list of ISO weekdays: 1 to 7, at least one, none twice. */
export function daysProblems(days: readonly number[]): string | null {
  if (days.length === 0) return "At least one day";
  if (days.some((day) => !Number.isInteger(day) || day < 1 || day > 7)) return "Days are 1 (Monday) to 7 (Sunday)";
  if (new Set(days).size !== days.length) return "A day is listed twice";
  return null;
}

export function facilityOpen(facility: Pick<FacilityFact, "status" | "days" | "opensAt" | "closesAt">, weekday: number, minute: number): boolean {
  return facility.status === "active" && facility.days.includes(weekday) && minute >= facility.opensAt && minute < facility.closesAt;
}

type HoldingReason = Extract<GymAccessReason, "ok" | "paused" | "expired" | "not_started" | "wrong_branch" | "wrong_day" | "outside_hours" | "facility_not_in_plan" | "daily_limit">;

/** One holding against the place and the instant. Null: a cancelled holding (not counted). */
export function holdingReason(holding: HoldingFact, facts: Pick<AccessFacts, "rules" | "settings" | "today" | "minute" | "locationId" | "facility" | "visitsToday">): HoldingReason | null {
  if (holding.status === "cancelled") return null;
  if (holding.status === "paused") return "paused";
  const lastDay = plusDays(holding.endsOn, Math.max(0, facts.settings.graceDays));
  if (lastDay < facts.today) return "expired";
  if (holding.startsOn > facts.today) return "not_started";
  const rule = facts.rules[holding.planId] ?? OPEN_RULE;
  if (rule.locationIds.length > 0 && !rule.locationIds.includes(facts.locationId)) return "wrong_branch";
  if (!rule.days.includes(isoWeekday(facts.today))) return "wrong_day";
  if (rule.windows.length > 0 && !rule.windows.some((window) => inWindow(facts.minute, window))) return "outside_hours";
  if (facts.facility && !rule.allFacilities && !rule.facilityIds.includes(facts.facility.id)) return "facility_not_in_plan";
  if (!facts.facility && rule.visitsPerDay !== null && facts.visitsToday >= rule.visitsPerDay) return "daily_limit";
  return "ok";
}

/** Which refusal says most when no holding opens the gate (lower first). */
const REFUSAL_RANK: Readonly<Record<HoldingReason, number>> = {
  ok: 0,
  wrong_branch: 1,
  wrong_day: 1,
  outside_hours: 1,
  facility_not_in_plan: 1,
  daily_limit: 1,
  paused: 2,
  not_started: 3,
  expired: 4,
};

const verdict = (allowed: boolean, reason: GymAccessReason, holding: HoldingFact | null): AccessVerdict => ({
  allowed,
  reason,
  membershipId: holding?.id ?? null,
  planName: holding?.planName ?? null,
  endsOn: holding?.endsOn ?? null,
});

const round4 = (value: number) => Math.round(value * 10_000) / 10_000;

/** The decision to let a person in (see the module comment). */
export function decideAccess(facts: AccessFacts): AccessVerdict {
  if (facts.member?.status === "suspended") return verdict(false, "suspended", null);
  if (facts.member?.status === "left") return verdict(false, "left", null);
  if (facts.facility && !facilityOpen(facts.facility, isoWeekday(facts.today), facts.minute)) return verdict(false, "facility_closed", null);

  // Latest end first: the holding that runs longest is the one to name.
  const holdings = [...facts.holdings].sort((a, b) => (a.endsOn < b.endsOn ? 1 : a.endsOn > b.endsOn ? -1 : 0));
  let best: { holding: HoldingFact; reason: HoldingReason } | null = null;
  for (const holding of holdings) {
    const reason = holdingReason(holding, facts);
    if (reason === null) continue;
    if (reason === "ok") {
      best = { holding, reason };
      break;
    }
    if (!best || REFUSAL_RANK[reason] < REFUSAL_RANK[best.reason]) best = { holding, reason };
  }
  if (!best) return verdict(false, "no_membership", null);
  if (best.reason !== "ok") return verdict(false, best.reason, best.holding);
  if (facts.settings.denyOnDue && round4(facts.dueBalance) > round4(facts.settings.dueAllowance)) return verdict(false, "overdue", best.holding);
  if (facts.facility && facts.facility.capacity !== null && facts.facility.inside >= facts.facility.capacity) return verdict(false, "facility_full", best.holding);
  return verdict(true, "ok", best.holding);
}

// ------------------------------------------------------------------ guest passes at the gate

export interface GuestPassFact {
  status: "free" | "due" | "paid" | "cancelled";
  visitOn: string;
  locationId: string;
  /** Already let in once (a pass opens the main gate once). */
  used: boolean;
}

/** A guest's pass at the main gate: today's, at its branch, free or paid, not used. A facility gate does not take a pass. */
export function decideGuestPass(pass: GuestPassFact, facts: { today: string; locationId: string; facilityId: string | null }): { allowed: boolean; reason: GymAccessReason } {
  if (pass.status === "cancelled") return { allowed: false, reason: "guest_cancelled" };
  if (pass.status === "due") return { allowed: false, reason: "guest_unpaid" };
  if (pass.visitOn !== facts.today) return { allowed: false, reason: "guest_wrong_day" };
  if (pass.locationId !== facts.locationId) return { allowed: false, reason: "guest_wrong_branch" };
  if (facts.facilityId) return { allowed: false, reason: "facility_not_in_plan" };
  if (pass.used) return { allowed: false, reason: "guest_used" };
  return { allowed: true, reason: "guest" };
}

// ------------------------------------------------------------------ credentials

const GUEST_PASS_CODE = /^GP[:-]([0-9a-f]{24})$/i;

/** What a guest pass's QR holds: `GP-<pass id>`. */
export const guestPassCode = (passId: string): string => `GP-${passId.toLowerCase()}`;

/** The pass id inside a guest pass's QR, or null. */
export function guestPassIdOf(text: string): string | null {
  const match = GUEST_PASS_CODE.exec(text.trim());
  return match ? match[1]!.toLowerCase() : null;
}

/** An RFID UID or a fingerprint id as stored: upper case, no spaces, colons or dashes. */
export function normalizeReaderValue(value: unknown): string {
  return typeof value === "string" ? value.trim().toUpperCase().replace(/[\s:-]+/g, "").slice(0, 128) : "";
}

/** What the log keeps of a credential: a reader's id is cut to its last four characters; a card, QR or member no. kept. */
export function credentialTextFor(kind: GymCredentialKind, text: string): string | null {
  const value = text.trim();
  if (!value) return null;
  if (kind === "rfid" || kind === "fingerprint") return value.length <= 4 ? value : `…${value.slice(-4)}`;
  return value.slice(0, 80);
}

// ------------------------------------------------------------------ the answer a gate acts on

/** A short line for the gate's display or the desk's toast. */
export const REASON_MESSAGES: Readonly<Record<GymAccessReason, string>> = {
  ok: "Welcome",
  override: "Opened by the desk",
  guest: "Welcome, guest",
  repeat: "Already checked in",
  exit: "Goodbye",
  unknown_credential: "Card not recognised",
  card_inactive: "This card is no longer valid",
  not_member: "Not a member",
  suspended: "Membership suspended: see the desk",
  left: "No longer a member",
  no_membership: "No membership: see the desk",
  expired: "Membership expired: please renew",
  paused: "Membership paused",
  not_started: "Membership has not started yet",
  overdue: "Payment due: see the desk",
  wrong_day: "Your plan does not include today",
  outside_hours: "Outside your plan's hours",
  wrong_branch: "Your plan is for another branch",
  facility_not_in_plan: "Your plan does not include this area",
  facility_closed: "Closed now",
  facility_full: "Full: please wait",
  daily_limit: "Today's visits are used",
  guest_unpaid: "Guest pass not paid: see the desk",
  guest_used: "Guest pass already used",
  guest_wrong_day: "Guest pass is for another day",
  guest_wrong_branch: "Guest pass is for another branch",
  guest_cancelled: "Guest pass cancelled",
};

// ------------------------------------------------------------------ offline batches

export interface OfflineEventInput {
  deviceEventId: string;
  occurredAt: string;
  credential: string;
  kind?: GymCredentialKind | null;
  direction: GymAccessDirection;
  /** What the device did while it was offline. */
  decision: GymAccessDecision;
}

export interface PlannedOfflineEvent extends OfflineEventInput {
  at: Date;
  late: boolean;
}

export interface OfflinePlan {
  /** New events, oldest first, each with its instant and late flag. */
  fresh: PlannedOfflineEvent[];
  /** Repeated in the batch or already written before: answered, never written twice. */
  duplicates: string[];
  /** Ids whose time is not usable (unreadable, in the future past the skew, older than the window). */
  rejected: { deviceEventId: string; problem: string }[];
}

export const OFFLINE_FUTURE_SKEW_MS = 5 * 60 * 1000;
export const OFFLINE_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * An offline batch made ready to write: deduplicated by the device's event id (in the batch and against the ids already
 * written), ordered by when each happened, flagged late when it reached the server more than `lateAfterMinutes` after it
 * happened. A time in the future (past five minutes of clock skew) or older than 30 days is refused.
 */
export function planOfflineBatch(events: readonly OfflineEventInput[], known: ReadonlySet<string>, now: Date, lateAfterMinutes: number): OfflinePlan {
  const seen = new Set<string>();
  const fresh: PlannedOfflineEvent[] = [];
  const duplicates: string[] = [];
  const rejected: { deviceEventId: string; problem: string }[] = [];
  for (const event of events) {
    const id = event.deviceEventId;
    if (seen.has(id) || known.has(id)) {
      duplicates.push(id);
      continue;
    }
    seen.add(id);
    const at = new Date(event.occurredAt);
    const time = at.getTime();
    if (Number.isNaN(time)) {
      rejected.push({ deviceEventId: id, problem: "Not a time" });
      continue;
    }
    if (time > now.getTime() + OFFLINE_FUTURE_SKEW_MS) {
      rejected.push({ deviceEventId: id, problem: "In the future" });
      continue;
    }
    if (time < now.getTime() - OFFLINE_MAX_AGE_MS) {
      rejected.push({ deviceEventId: id, problem: "Older than 30 days" });
      continue;
    }
    fresh.push({ ...event, at, late: now.getTime() - time > lateAfterMinutes * 60_000 });
  }
  fresh.sort((a, b) => a.at.getTime() - b.at.getTime() || (a.deviceEventId < b.deviceEventId ? -1 : 1));
  return { fresh, duplicates, rejected };
}

/** What an entry does to the person's open visit at the place. */
export function visitStep(direction: GymAccessDirection, open: { checkedInAt: Date } | null, at: Date, repeatScanSeconds: number): "open" | "repeat" | "reopen" | "close" | "none" {
  if (direction === "out") return open ? "close" : "none";
  if (!open) return "open";
  return at.getTime() - open.checkedInAt.getTime() <= repeatScanSeconds * 1000 ? "repeat" : "reopen";
}

/**
 * BT Wave 3 G3 (D-786): when a visit left open is closed by the daily job: at the facility's closing time on the day the person
 * came in (the business's calendar), or `autoCloseHours` after the entry, whichever is first; null while neither has passed.
 * A visit without a facility (the gym's main door) closes by the hours alone. An entry made after the facility closed (an
 * override) closes at the entry itself.
 */
export function staleVisitCloseAt(visit: { checkedInAt: Date; facilityClosesAt: number | null }, rule: { autoCloseHours: number; timeZone: string }, now: Date): Date | null {
  const byHours = visit.checkedInAt.getTime() + rule.autoCloseHours * 3_600_000;
  let closeAt = byHours;
  if (visit.facilityClosesAt !== null) {
    const closing = dayStart(businessDay(visit.checkedInAt, rule.timeZone), rule.timeZone).getTime() + visit.facilityClosesAt * 60_000;
    closeAt = Math.min(byHours, Math.max(closing, visit.checkedInAt.getTime()));
  }
  return closeAt <= now.getTime() ? new Date(closeAt) : null;
}
