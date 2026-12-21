/**
 * The value of a list's "range" filter, held in the query string as one param:
 * `100_500`, `100_` (at least 100) or `_500` (at most 500).
 *
 * One param rather than `min` + `max` for the reason the date filter is one
 * (lib/dates/date-filter.ts): a filter change is a single navigation.
 *
 * Runtime-free: the toolbar's inputs and the server's query read the same
 * value with the same arithmetic.
 */

const NUMBER = String.raw`\d{1,12}(?:\.\d{1,4})?`;

/** Source of the pattern, so a zod schema can reuse it without a regex copy. */
export const NUMBER_RANGE_PATTERN = new RegExp(`^(${NUMBER})?_(${NUMBER})?$`);

export interface NumberRange {
  min?: number;
  max?: number;
}

/** The two ends of a range value, or null for no filter (empty, junk, or min above max). */
export function parseNumberRange(value: string | undefined): NumberRange | null {
  if (!value) return null;
  const match = NUMBER_RANGE_PATTERN.exec(value);
  if (!match) return null;
  const min = match[1] === undefined ? undefined : Number(match[1]);
  const max = match[2] === undefined ? undefined : Number(match[2]);
  if (min === undefined && max === undefined) return null;
  if (min !== undefined && max !== undefined && min > max) return null;
  return {
    ...(min !== undefined ? { min } : {}),
    ...(max !== undefined ? { max } : {}),
  };
}

/**
 * What two typed boxes stand for: `"all"` when both are empty or unusable, and
 * the ends swapped when the smaller number was typed second.
 */
export function encodeNumberRange(min: string, max: string): string {
  const clean = (text: string) => {
    const trimmed = text.trim();
    return new RegExp(`^${NUMBER}$`).test(trimmed) ? String(Number(trimmed)) : "";
  };
  let low = clean(min);
  let high = clean(max);
  if (low && high && Number(low) > Number(high)) [low, high] = [high, low];
  return low || high ? `${low}_${high}` : "all";
}
