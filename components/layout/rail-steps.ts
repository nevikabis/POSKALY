/**
 * The rail's size steps (POS-068): the rail is as large as its window lets it be and no larger, so every item always shows.
 * A step is a size of the items; the window's height decides the step, by the number of items the rail holds. Smallest first:
 *
 *   (base)  18px icon, items touching: the tightest, what fits a 685px window with 13 items (DC-23)
 *   trim    20px icon on the same 24px box, items 6px taller: what the web's rail takes at a 768px window
 *   snug    20px icon on a 28px box, the rail's own padding back
 *   std     20px icon, the air the rail had before POS-068
 *   mid     22px icon, 4px between items
 *   roomy   24px icon, 6px between items, a 32px icon box
 *
 * The classes live in app-rail.tsx (`STEP`) and the heights in globals.css (`@custom-variant rail-snug` and the rest, one
 * `min-height` per item count). This file is where those heights come from: `railStepMinHeight` is the formula, and
 * tests/rail-steps.test.ts holds globals.css to it, so a change to a step's sizes is made here, then written into the CSS.
 */

export type RailStep = "trim" | "snug" | "std" | "mid" | "roomy";

/** Steps from the smallest up; the base (no step) is below the first. */
export const RAIL_STEPS: readonly RailStep[] = ["trim", "snug", "std", "mid", "roomy"];

/** The fewest and most items (main and foot together) the heights are written for; a rail outside the range takes the nearest. */
export const RAIL_ITEMS_MIN = 8;
export const RAIL_ITEMS_MAX = 15;

/** The item count a rail's heights are looked up by (the `data-rail-count` on its root). */
export function railItemBucket(items: number): number {
  return Math.min(Math.max(items, RAIL_ITEMS_MIN), RAIL_ITEMS_MAX);
}

/**
 * Per step: `pitch`, an item's height plus the gap under it (an icon box, the gap to its name, the name's line, the item's padding), in px,
 * and `fixed`, what the rail holds besides its items (the mark, Create, the account, the rail's own padding and gaps), in px. Both
 * measured on the web's rail in Chromium (docs: the rail's steps).
 */
export const RAIL_STEP_SIZES: Readonly<Record<RailStep, { pitch: number; fixed: number }>> = {
  trim: { pitch: 44, fixed: 195 },
  snug: { pitch: 50, fixed: 221 },
  std: { pitch: 55, fixed: 221 },
  mid: { pitch: 61, fixed: 217 },
  roomy: { pitch: 67, fixed: 213 },
};

/** Slack so a name that takes a second line, or a rounded pixel, never pushes the last item out of view. */
const SLACK = 6;

/** The window height from which a rail of `items` items fits at `step`, rounded up to 10px. */
export function railStepMinHeight(step: RailStep, items: number): number {
  const { pitch, fixed } = RAIL_STEP_SIZES[step];
  return Math.ceil((fixed + railItemBucket(items) * pitch + SLACK) / 10) * 10;
}
