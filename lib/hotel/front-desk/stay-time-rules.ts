import { round4 } from "../hotel-access";

/**
 * BT H2 Hotel (D-784): the early check-in and late check-out charge, pure (no database). The night it is priced at is the
 * night before the arrival (early) or the departure night (late), at the room's plan price for its people (rate-plans.ts
 * `pricingFor` and rate-rules.ts `quoteNights`); this file only says how much of that night is owed:
 *
 *   early:  arriving at or after the check-in time: nothing; within the grace minutes before it: nothing (`grace`); before
 *           `fullNightAt` (06:00 to start): the whole night (`full`); else the policy's percent of it (`percent`).
 *   late:   leaving at or before the check-out time: nothing; within the grace minutes after it: nothing (`grace`); at or after
 *           `fullNightAt` (18:00 to start): the whole night (`full`); else the percent (`percent`).
 *
 * The desk may waive it (`hotel.rate_override`); a charge is a folio line of its own (`early_check_in`, `late_check_out`).
 */

export interface StayTimePolicy {
  graceMinutes: number;
  percent: number;
  /** HH:MM: before it (early) or from it on (late) the whole night is owed. */
  fullNightAt: string;
}

export type StayTimeKind = "early" | "late";
export type StayTimeBasis = "none" | "grace" | "percent" | "full";

export interface StayTimeCharge {
  kind: StayTimeKind;
  /** How many minutes before the check-in time (after the check-out time); 0 when on time. */
  minutes: number;
  basis: StayTimeBasis;
  /** The part of the night owed, 0 to 100. */
  percent: number;
  amount: number;
}

const TIME = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;

/** Minutes since midnight of an HH:MM time; null when it is not one. */
export function minutesOfTime(value: string): number | null {
  const match = TIME.exec(value);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** HH:MM of a minute of the day (0 … 1439). */
export function timeOfMinutes(minutes: number): string {
  const whole = ((Math.trunc(minutes) % 1440) + 1440) % 1440;
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * The charge of arriving (`early`) or leaving (`late`) at `atMinute` (minute of the shop's day) against the standard time
 * (`standardTime`, the check-in or check-out time), a night priced at `nightPrice`.
 */
export function stayTimeCharge(kind: StayTimeKind, atMinute: number, standardTime: string, policy: StayTimePolicy, nightPrice: number): StayTimeCharge {
  const standard = minutesOfTime(standardTime) ?? (kind === "early" ? 14 * 60 : 12 * 60);
  const fullAt = minutesOfTime(policy.fullNightAt);
  const minutes = Math.max(0, kind === "early" ? standard - atMinute : atMinute - standard);
  const none = (basis: StayTimeBasis): StayTimeCharge => ({ kind, minutes, basis, percent: 0, amount: 0 });
  if (minutes <= 0) return none("none");
  if (minutes <= Math.max(0, policy.graceMinutes)) return none("grace");
  const full = fullAt !== null && (kind === "early" ? atMinute < fullAt : atMinute >= fullAt);
  const percent = full ? 100 : Math.min(100, Math.max(0, Math.trunc(policy.percent)));
  if (percent === 0) return none("percent");
  return { kind, minutes, basis: full ? "full" : "percent", percent, amount: round4((Math.max(0, nightPrice) * percent) / 100) };
}
