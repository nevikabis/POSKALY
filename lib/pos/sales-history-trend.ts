import { addDays } from "@/lib/dates/business-time";

/**
 * Sales History G11: how the period's sales ran — by day (by month past two
 * months), set beside the same stretch just before it, and by hour of day —
 * and how the period compares with the one before. Pure, so a unit test
 * reads it without a database.
 */

/** Past this many days the trend is by month: a year of daily bars is noise. */
export const TREND_DAILY_MAX_DAYS = 62;

export type TrendUnit = "day" | "month";

export interface TrendRow {
  /** A business day (`YYYY-MM-DD`) or month (`YYYY-MM`). */
  key: string;
  net: number;
  sales: number;
  /** The same place in the period before: the n-th day (or month) of it. */
  previousKey: string | null;
  previousNet: number;
}

/** Every business day from `from` to `to`, both included. */
export function daysOf(from: string, to: string): string[] {
  const days: string[] = [];
  for (let day = from; day <= to && days.length < 1_000; day = addDays(day, 1)) days.push(day);
  return days;
}

/** The stretch of the same length just before a period: 1–7 Oct is set beside 24–30 Sep. */
export function previousPeriod(from: string, to: string): { from: string; to: string } {
  const length = daysOf(from, to).length;
  return { from: addDays(from, -length), to: addDays(from, -1) };
}

export function trendUnitOf(from: string, to: string): TrendUnit {
  return daysOf(from, to).length > TREND_DAILY_MAX_DAYS ? "month" : "day";
}

const keysOf = (from: string, to: string, unit: TrendUnit) => {
  const days = daysOf(from, to);
  return unit === "day" ? days : [...new Set(days.map((day) => day.slice(0, 7)))];
};

/**
 * The trend's rows: every day (or month) of the period, a quiet one at 0,
 * each beside its place in the period before.
 */
export function trendRows(
  period: { from: string; to: string },
  unit: TrendUnit,
  rows: ReadonlyArray<{ key: string | number | null; net: number; sales: number }>,
  previousRows: ReadonlyArray<{ key: string | number | null; net: number }>,
): TrendRow[] {
  const before = previousPeriod(period.from, period.to);
  const keys = keysOf(period.from, period.to, unit);
  const previousKeys = keysOf(before.from, before.to, unit);
  const now = new Map(rows.map((row) => [String(row.key), row]));
  const then = new Map(previousRows.map((row) => [String(row.key), row]));
  return keys.map((key, index) => {
    const previousKey = previousKeys[index] ?? null;
    return {
      key,
      net: now.get(key)?.net ?? 0,
      sales: now.get(key)?.sales ?? 0,
      previousKey,
      previousNet: previousKey ? (then.get(previousKey)?.net ?? 0) : 0,
    };
  });
}

/** Every hour of the day, 0 to 23, a quiet one at 0. */
export function hourRows(rows: ReadonlyArray<{ key: string | number | null; net: number; sales: number }>): Array<{ hour: number; net: number; sales: number }> {
  const byHour = new Map(rows.map((row) => [Number(row.key), row]));
  return Array.from({ length: 24 }, (_, hour) => ({ hour, net: byHour.get(hour)?.net ?? 0, sales: byHour.get(hour)?.sales ?? 0 }));
}

/** The change from the period before, as a share (0.12 = 12% up); null when there was nothing before to compare with. */
export function changeOf(now: number, before: number): number | null {
  if (!before) return null;
  return (now - before) / Math.abs(before);
}
