/**
 * Editing an inventory row's Available figure (main-app's `stock-edit.ts`,
 * reduced: the ERP keeps no committed or unavailable units, so Available and
 * On hand are one number). Pure and client-safe.
 *
 * A save sends the *change*, not the new total: a sale that landed between
 * loading the page and saving it is kept, and the change lands on the chosen
 * branch only.
 */

const PLACES = 6;

/** Rounds to the unit's decimals (0 for pieces), so a typed 2.0004 kg is not 2.0004. */
export function roundToDecimals(value: number, decimals: number): number {
  const places = Math.min(PLACES, Math.max(0, Math.trunc(decimals)));
  const factor = 10 ** places;
  const rounded = Math.round((Number.isFinite(value) ? value : 0) * factor) / factor;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** What a save sends for a row: the target minus what the row showed. 0 means nothing to save. */
export function quantityDelta(fetched: number, target: number): number {
  const delta = Math.round((target - fetched) * 10 ** PLACES) / 10 ** PLACES;
  return Object.is(delta, -0) ? 0 : delta;
}
