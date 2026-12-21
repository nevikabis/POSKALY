/**
 * Why stock was adjusted (Stock → Adjustments, and the inventory list's inline
 * edit). Client-safe.
 *
 * `MANUAL_ADJUSTMENT_REASONS` are what a person picks. `SYSTEM_ADJUSTMENT_REASONS`
 * are written by another flow that has already decided the quantity: a stock
 * count's variance, the units a transfer receiver rejected, an opening-stock
 * import. They show in the same list and the same ledger, but are never offered
 * in the form.
 */

export const MANUAL_ADJUSTMENT_REASONS = [
  "correction",
  "damaged",
  "expired",
  "lost",
  "theft",
  "found",
  "internal_use",
  "other",
] as const;

export const SYSTEM_ADJUSTMENT_REASONS = ["count", "transfer_rejected"] as const;

export const ADJUSTMENT_REASONS = [...MANUAL_ADJUSTMENT_REASONS, ...SYSTEM_ADJUSTMENT_REASONS] as const;

export type ManualAdjustmentReason = (typeof MANUAL_ADJUSTMENT_REASONS)[number];
export type AdjustmentReason = (typeof ADJUSTMENT_REASONS)[number];

export function isManualAdjustmentReason(value: unknown): value is ManualAdjustmentReason {
  return typeof value === "string" && (MANUAL_ADJUSTMENT_REASONS as readonly string[]).includes(value);
}

export function isAdjustmentReason(value: unknown): value is AdjustmentReason {
  return typeof value === "string" && (ADJUSTMENT_REASONS as readonly string[]).includes(value);
}

/**
 * Reasons that only make sense one way: damaged, expired, lost, theft and
 * internal use take stock out; found brings it in. The form refuses a line
 * that points the other way so a "theft" is never typed as +3.
 */
export const REASON_DIRECTION: Partial<Record<AdjustmentReason, 1 | -1>> = {
  damaged: -1,
  expired: -1,
  lost: -1,
  theft: -1,
  internal_use: -1,
  found: 1,
};

export function reasonAllowsQuantity(reason: AdjustmentReason, qtyChange: number): boolean {
  const direction = REASON_DIRECTION[reason];
  return direction === undefined || Math.sign(qtyChange) === direction;
}

export const ADJUSTMENT_STATUSES = ["pending", "applied", "rejected"] as const;
export type AdjustmentStatus = (typeof ADJUSTMENT_STATUSES)[number];

/** What produced the adjustment document. */
// BT Catering C3 (D-807): + catering_production, a catering production run's issue and return (its loss posts to catering_food_cost).
export const ADJUSTMENT_SOURCE_KINDS = ["manual", "inventory_screen", "stock_count", "transfer", "catering_production"] as const;
export type AdjustmentSourceKind = (typeof ADJUSTMENT_SOURCE_KINDS)[number];
