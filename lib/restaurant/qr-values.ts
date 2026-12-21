/**
 * CG-34 (D-468): ordering at a table by its QR code, and the guests' calls: the vocabularies, the limits and the
 * guest's view of an order's progress. Client-safe: the guest's page, the floor and the services read the same. The
 * database's CHECKs hold the same lists (lib/pg/schema/restaurant.ts). Ported from posmic without online bill-pay.
 */

/** A guest's order: waiting for a person, confirmed (on the table's tab, sent to the kitchen), or rejected with a reason. */
export const QR_ORDER_STATUSES = ["waiting", "confirmed", "rejected"] as const;
export type QrOrderStatus = (typeof QR_ORDER_STATUSES)[number];

/** What a guest asks for from the table. */
export const GUEST_CALL_KINDS = ["waiter", "bill"] as const;
export type GuestCallKind = (typeof GUEST_CALL_KINDS)[number];

/** A table's bells on the floor (posmic's `paid` is online bill-pay's, not raised here). */
export const TABLE_CALL_KINDS = [...GUEST_CALL_KINDS, "paid"] as const;
export type TableCallKind = (typeof TABLE_CALL_KINDS)[number];

export const QR_LIMITS = {
  /** Lines in one order, and how many of one line. */
  linesPerOrder: 30,
  qtyPerLine: 20,
  /** A line's note for the kitchen. */
  lineNote: 200,
  /** Orders a table may have waiting for a person at once. */
  waitingPerTable: 3,
  /** A waiting order nobody decided lapses: no longer on the floor, not counted, never confirmed. */
  lapseMinutes: 180,
  /** How long a guest's page reads an order it placed. */
  guestReadHours: 12,
  /** The orders one read asks about. */
  ordersPerRead: 10,
  /** A rejection's reason, which the guest reads. */
  rejectReason: 300,
} as const;

/**
 * The public routes' abuse limits, per window: orders and calls per table (its code) and per address. An address is
 * often a restaurant's whole Wi-Fi, so its limits are the looser ones; the cap on waiting orders holds a table too.
 */
export const QR_RATE_LIMITS = {
  windowMs: 10 * 60_000,
  ordersPerTable: 8,
  ordersPerAddress: 20,
  callsPerTable: 12,
  callsPerAddress: 30,
} as const;

/** Why a menu item cannot be ordered now: the kitchen marked it sold out, or it is out of stock. */
export const QR_UNAVAILABLE_REASONS = ["sold_out", "off_hours", "out_of_stock"] as const;
export type QrUnavailableReason = (typeof QR_UNAVAILABLE_REASONS)[number];

/**
 * Where a guest's order stands, as the guest's page says it: received (waiting for a person), confirmed (the kitchen has
 * it, not started), in the kitchen (being made), ready, served; or rejected, or lapsed (nobody decided it in time).
 */
export const QR_GUEST_STAGES = ["received", "confirmed", "kitchen", "ready", "served", "rejected", "lapsed"] as const;
export type QrGuestStage = (typeof QR_GUEST_STAGES)[number];

/** A confirmed order's item in the kitchen: its ticket new, being made, ready, served. */
export const QR_KITCHEN_STAGES = ["confirmed", "kitchen", "ready", "served"] as const;
export type QrKitchenStage = (typeof QR_KITCHEN_STAGES)[number];

const MINUTE = 60_000;

/** Whether a waiting order has lapsed by `now`: nobody confirmed or rejected it within `lapseMinutes`. */
export function qrOrderLapsed(order: { status: string; placedAt: Date | string }, now: Date): boolean {
  if (order.status !== "waiting") return false;
  const placed = order.placedAt instanceof Date ? order.placedAt : new Date(order.placedAt);
  return now.getTime() - placed.getTime() >= QR_LIMITS.lapseMinutes * MINUTE;
}

/** The instant before which a waiting order placed has lapsed by `now`. */
export function qrLapseCutoff(now: Date): Date {
  return new Date(now.getTime() - QR_LIMITS.lapseMinutes * MINUTE);
}

/** A kitchen ticket's item as the guest's stage reads it: the ticket's status, and the item's own (ready alone). */
export function kitchenStageOf(ticketStatus: string, itemStatus: string): QrKitchenStage | null {
  if (ticketStatus === "void" || itemStatus === "void") return null;
  if (ticketStatus === "served") return "served";
  if (ticketStatus === "ready" || itemStatus === "ready") return "ready";
  if (ticketStatus === "preparing") return "kitchen";
  return "confirmed";
}

/**
 * Where an order's items stand together: served when every one is, ready when every one is ready (or served), in the
 * kitchen once the kitchen has started on any of them, else confirmed.
 */
export function orderKitchenStage(stages: ReadonlyArray<QrKitchenStage | null>): QrKitchenStage {
  const known = stages.filter((stage): stage is QrKitchenStage => stage !== null);
  if (known.length === 0) return "confirmed";
  if (known.every((stage) => stage === "served")) return "served";
  if (known.every((stage) => stage === "ready" || stage === "served")) return "ready";
  return known.some((stage) => stage !== "confirmed") ? "kitchen" : "confirmed";
}

/** An order's stage for the guest: its status, and once confirmed where its items stand in the kitchen together. */
export function qrGuestStageOf(order: { status: string; placedAt: Date | string }, kitchen: ReadonlyArray<QrKitchenStage | null>, now: Date): QrGuestStage {
  if (order.status === "rejected") return "rejected";
  if (order.status === "waiting") return qrOrderLapsed(order, now) ? "lapsed" : "received";
  return orderKitchenStage(kitchen);
}

export function isTableCallKind(value: unknown): value is TableCallKind {
  return typeof value === "string" && (TABLE_CALL_KINDS as readonly string[]).includes(value);
}

/** What a guest may raise themselves. */
export function isGuestCallKind(value: unknown): value is GuestCallKind {
  return typeof value === "string" && (GUEST_CALL_KINDS as readonly string[]).includes(value);
}
