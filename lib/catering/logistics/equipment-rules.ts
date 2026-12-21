/**
 * BT Catering lane C4 (D-808): the equipment rules, pure.
 *
 * An allocation holds `qty` units of a product at a branch from `outAt` to `dueBackAt`. What it still holds is what has not
 * come back nor been written off (damaged or lost units left stock through their adjustment, so they no longer count against
 * the on hand). What a new allocation may take is the branch's on hand less what every other active allocation whose window
 * overlaps still holds.
 */

export interface AllocationHold {
  qty: number;
  returned: number;
  damaged: number;
  lost: number;
}

const round6 = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** Units of an allocation not yet accounted for (returned, damaged or lost). */
export function outstanding(hold: AllocationHold): number {
  return Math.max(0, round6(hold.qty - hold.returned - hold.damaged - hold.lost));
}

/** Two windows overlap when each starts before the other ends (touching ends do not overlap). */
export function windowsOverlap(aStart: number, aEnd: number, bStart: number, bEnd: number): boolean {
  return aStart < bEnd && bStart < aEnd;
}

/** On hand less what the overlapping allocations still hold (never below 0). */
export function availableQty(onHand: number, overlappingHolds: readonly AllocationHold[]): number {
  const held = overlappingHolds.reduce((sum, hold) => sum + outstanding(hold), 0);
  return Math.max(0, round6(onHand - held));
}

export type ReturnProblem = "nothing" | "negative" | "too_many" | "charge_without_fault" | "charge_negative";

/** What is wrong with a return against what the allocation still holds (null: nothing). */
export function returnProblem(input: { returned: number; damaged: number; lost: number; customerAtFault: boolean; charge: number }, stillOut: number): ReturnProblem | null {
  if (input.returned < 0 || input.damaged < 0 || input.lost < 0) return "negative";
  const total = round6(input.returned + input.damaged + input.lost);
  if (total <= 0) return "nothing";
  if (total > stillOut + 1e-9) return "too_many";
  if (input.charge < 0) return "charge_negative";
  if (input.charge > 0 && !input.customerAtFault) return "charge_without_fault";
  return null;
}

/** Whether an allocation has nothing left out. */
export const fullyAccounted = (hold: AllocationHold) => outstanding(hold) <= 0;

/** Labour hours of a roster shift: its span less its break, at two places. */
export function shiftHours(startsAt: Date | string, endsAt: Date | string, breakMinutes: number): number {
  const span = (new Date(endsAt).getTime() - new Date(startsAt).getTime()) / 3_600_000 - Math.max(0, breakMinutes) / 60;
  return Math.max(0, Math.round(span * 100) / 100);
}
