/**
 * BT Wave 3 Lane H6 (D-790): the wire's shapes of the night audit runs, day use and day rates (packages/contracts/src/routes/
 * hotel.ts), for the front desk's panels and the rates' day rate; money as decimal strings.
 */

export interface NightAuditRun {
  id: string;
  auditNight: string;
  trigger: "job" | "desk";
  /** HC lane D (D-813): done_with_failures, a run whose failures wait for a retry. */
  status: "running" | "done" | "done_with_failures";
  stays: number;
  nightsPosted: number;
  noShows: number;
  noShowNumbers: string[];
  failures: Array<{ number: string; error: string; reservationId: string | null; step: "post" | "no_show" | null }>;
  reviewNumbers: string[];
  retries: number;
  startedAt: string;
  finishedAt: string | null;
  runBy: string | null;
}

export interface DayUse {
  id: string;
  number: string;
  locationId: string;
  day: string;
  status: "hold" | "confirmed" | "cancelled" | "no_show" | "in_house" | "checked_out";
  roomId: string;
  roomNumber: string;
  bookerName: string;
  bookerPhone: string | null;
  dayRate: string;
  slot: "active" | "released";
  dayRatePosted: boolean;
  version: number;
}

export interface DayRatePlan {
  ratePlanId: string;
  roomTypeId: string;
  name: string;
  dayRate: string;
}

/** The plans that sell day use for a room of this type (pure). */
export function dayRatesForRoom(plans: readonly DayRatePlan[], roomTypeId: string): DayRatePlan[] {
  return plans.filter((plan) => plan.roomTypeId === roomTypeId);
}

/** A day rate typed in a form: a decimal of 0 or more, empty for none (pure). */
export function dayRateInput(text: string): { ok: true; value: string | null } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed) return { ok: true, value: null };
  if (!/^\d+(\.\d{1,4})?$/.test(trimmed)) return { ok: false };
  return { ok: true, value: trimmed };
}
