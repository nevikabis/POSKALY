/**
 * BT G Gym & Club (D-779, 09 row 4): the pure rules of body measurements, shared by the store, the page and the tests. No
 * database, no clock.
 *
 * - **BMI** = weight (kg) ÷ height (m)², to one decimal; null without both.
 * - **Category** (WHO adult bands): under 18.5 underweight, under 25 normal, under 30 overweight, else obese.
 * - **Progress**: each measured field's first and latest value over the rows given, and the change between them.
 */

export type BmiCategory = "underweight" | "normal" | "overweight" | "obese";

export function bmiOf(weightKg: number | null | undefined, heightCm: number | null | undefined): number | null {
  if (!weightKg || !heightCm || weightKg <= 0 || heightCm <= 0) return null;
  const metres = heightCm / 100;
  return Math.round((weightKg / (metres * metres)) * 10) / 10;
}

export function bmiCategory(bmi: number | null): BmiCategory | null {
  if (bmi === null) return null;
  if (bmi < 18.5) return "underweight";
  if (bmi < 25) return "normal";
  if (bmi < 30) return "overweight";
  return "obese";
}

export const PROGRESS_FIELDS = ["weightKg", "bmi", "bodyFatPercent", "waistCm", "chestCm", "hipCm", "armCm", "thighCm"] as const;
export type ProgressField = (typeof PROGRESS_FIELDS)[number];

export type MeasuredRow = { measuredOn: string } & Partial<Record<ProgressField, number | null>>;

export interface ProgressSummary {
  field: ProgressField;
  first: number | null;
  latest: number | null;
  change: number | null;
  points: Array<{ day: string; value: number }>;
}

/** Each field's series (oldest first) with its first, latest and change. */
export function progressOf(rows: readonly MeasuredRow[]): ProgressSummary[] {
  const sorted = [...rows].sort((a, b) => (a.measuredOn < b.measuredOn ? -1 : a.measuredOn > b.measuredOn ? 1 : 0));
  return PROGRESS_FIELDS.map((field) => {
    const points = sorted.flatMap((row) => (typeof row[field] === "number" && Number.isFinite(row[field]) ? [{ day: row.measuredOn, value: row[field] as number }] : []));
    const first = points[0]?.value ?? null;
    const latest = points.at(-1)?.value ?? null;
    return { field, first, latest, change: first !== null && latest !== null ? Math.round((latest - first) * 100) / 100 : null, points };
  });
}
