import { WARRANTY_CLAIM_STATUSES, type WarrantyClaimStatus, type WarrantyFaultyState } from "@/lib/pg/vocab/inventory/stock-ops-values";
import { warrantyUntil } from "@/lib/inventory/serial-rules";

/**
 * posify-cloud (CG-44, D-497): a warranty claim's rules, pure (the screens and
 * the tests share them).
 *
 * A claim is taken in (`received`), may go to the supplier for repair
 * (`with_supplier`), and ends repaired, replaced, refunded or rejected. A
 * repaired or rejected unit goes back to the customer (`returned`); a
 * replacement and a refund end the claim where they happen (the customer
 * leaves with the new unit or the money).
 *
 * In warranty: the unit's last covered day (`warrantyUntil`: the serial's,
 * set when it was sold, else the sale's day plus the product's months, as the
 * serial's is worked out) is on or after the day the claim is taken in. A
 * product without a warranty is never in warranty. A replacement or a refund
 * of a claim out of warranty is goodwill: it needs a reason.
 */

export { WARRANTY_CLAIM_STATUSES };
export type { WarrantyClaimStatus, WarrantyFaultyState };

/** Where each status may go next. */
export const WARRANTY_TRANSITIONS: Readonly<Record<WarrantyClaimStatus, readonly WarrantyClaimStatus[]>> = {
  received: ["with_supplier", "repaired", "replaced", "refunded", "rejected"],
  with_supplier: ["repaired", "replaced", "refunded", "rejected"],
  repaired: ["returned"],
  rejected: ["returned"],
  replaced: [],
  refunded: [],
  returned: [],
};

/** The statuses a claim is still being worked on in. */
export const OPEN_WARRANTY_STATUSES: readonly WarrantyClaimStatus[] = ["received", "with_supplier", "repaired", "rejected"];

export function canMoveClaim(from: WarrantyClaimStatus, to: WarrantyClaimStatus): boolean {
  return WARRANTY_TRANSITIONS[from].includes(to);
}

/** The last covered day: the serial's own when it has one, else the sale's day plus the product's months. */
export function claimWarrantyUntil(input: { serialWarrantyUntil?: string | null; soldDay?: string | null; warrantyMonths?: number | null }): string | null {
  if (input.serialWarrantyUntil) return input.serialWarrantyUntil;
  if (!input.soldDay) return null;
  return warrantyUntil(input.soldDay, input.warrantyMonths ?? null);
}

/** Whether a unit covered to `until` is in warranty on `day` (both `YYYY-MM-DD`). */
export function isInWarranty(until: string | null | undefined, day: string): boolean {
  return Boolean(until) && (until as string) >= day;
}

/** Whole days left on the warranty on `day` (0 on its last day); null without one; negative once it has passed. */
export function warrantyDaysLeft(until: string | null | undefined, day: string): number | null {
  if (!until) return null;
  const ms = Date.parse(`${until}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}
