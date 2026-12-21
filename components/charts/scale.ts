/**
 * Small helpers the chart wrappers share (DESIGN section 4.11): no package,
 * plain numbers in, plain numbers and CSS variables out.
 */

/** The series colour for the nth series: chart 1 is the accent, 2 and 3 the brand's secondary and accent, 4 to 6 Settings, Appearance. */
export function chartColor(index: number): string {
  return `var(--chart-${(((index % 6) + 6) % 6) + 1})`;
}

/** The comparison period's colour. */
export const CHART_MUTED = "var(--chart-muted)";

/** The default figure format: the number as it is. */
export function plain(value: number): string {
  return String(value);
}

/** A ceiling on a round number at or above the largest value (1, 2, 2.5, 5 or 10 times a power of ten), and its evenly spaced ticks from zero. */
export function niceScale(top: number, steps = 4): { max: number; ticks: number[] } {
  if (!(top > 0)) return { max: 1, ticks: Array.from({ length: steps + 1 }, (_, index) => index / steps) };
  const unit = 10 ** Math.floor(Math.log10(top));
  const lead = top / unit;
  const step = [1, 2, 2.5, 5, 10].find((candidate) => lead <= candidate) ?? 10;
  const max = step * unit;
  return { max, ticks: Array.from({ length: steps + 1 }, (_, index) => (max / steps) * index) };
}

/** Every nth label so that at most `limit` are named: a long series drops some rather than overlap them. */
export function labelStep(count: number, limit: number): number {
  return Math.max(1, Math.ceil(count / Math.max(1, limit)));
}
