import {
  addDays,
  businessDay,
  dayStart,
  resolveTimeZone,
} from "@/lib/dates/business-time";
import type { KioskOrderStatus } from "./contracts";

export type KioskTransition = "checkout" | "cancel" | "expire" | "ready" | "hand_over" | "sale_void";

export type KioskTransitionDecision =
  | { allowed: true; idempotent: boolean; next: KioskOrderStatus }
  | { allowed: false; reason: string };

/**
 * The one state-machine definition. A retry to its already-reached target is
 * harmless; every other invalid edge becomes a conflict in the owning route.
 */
export function decideKioskTransition(
  current: KioskOrderStatus,
  transition: KioskTransition,
  handoverMode: "at_payment" | "separate" = "separate",
): KioskTransitionDecision {
  const next = transition === "checkout"
    ? handoverMode === "at_payment" ? "handed_over" : "paid"
    : transition === "cancel" || transition === "sale_void" ? "cancelled"
    : transition === "expire" ? "expired"
    : transition === "ready" ? "ready"
    : "handed_over";
  if (current === next) return { allowed: true, idempotent: true, next };

  const allowed =
    (transition === "checkout" && (current === "placed" || current === "expired")) ||
    (transition === "cancel" && (current === "placed" || current === "expired")) ||
    (transition === "expire" && current === "placed") ||
    (transition === "ready" && current === "paid") ||
    (transition === "hand_over" && (current === "paid" || current === "ready")) ||
    (transition === "sale_void" && (current === "paid" || current === "ready"));
  return allowed
    ? { allowed: true, idempotent: false, next }
    : { allowed: false, reason: `Cannot ${transition.replace(/_/g, " ")} a kiosk order that is ${current}` };
}

/** A placed order is effectively expired even before a housekeeping job persists it. */
export function effectiveKioskOrderStatus(
  stored: KioskOrderStatus,
  expiresAt: Date,
  now = new Date(),
): KioskOrderStatus {
  return stored === "placed" && now.getTime() >= expiresAt.getTime() ? "expired" : stored;
}

export interface KioskOrderCutoffs {
  businessDate: string;
  expiresAt: Date;
  payableUntil: Date;
  timeZone: string;
}

/**
 * Save both cutoffs at placement. `dayStart(next day)` is a local midnight
 * converted by Intl, not 24 elapsed hours, which makes spring/fall DST days
 * correct and protects older orders from a later timezone/settings change.
 */
export function kioskOrderCutoffs(input: {
  placedAt: Date;
  expiryMinutes: number;
  timeZone: string;
}): KioskOrderCutoffs {
  const timeZone = resolveTimeZone(input.timeZone);
  const date = businessDay(input.placedAt, timeZone);
  const payableUntil = dayStart(addDays(date, 1), timeZone);
  const lifetime = Math.max(0, Math.trunc(input.expiryMinutes)) * 60_000;
  const expiry = new Date(input.placedAt.getTime() + lifetime);
  return {
    businessDate: date,
    expiresAt: new Date(Math.min(expiry.getTime(), payableUntil.getTime())),
    payableUntil,
    timeZone,
  };
}

/** A checkout may revive an expired unpaid order only before its saved midnight cutoff. */
export function maySettleKioskOrder(input: {
  storedStatus: KioskOrderStatus;
  expiresAt: Date;
  payableUntil: Date;
  now?: Date;
}): boolean {
  const now = input.now ?? new Date();
  const status = effectiveKioskOrderStatus(input.storedStatus, input.expiresAt, now);
  return (status === "placed" || status === "expired") && now.getTime() < input.payableUntil.getTime();
}
