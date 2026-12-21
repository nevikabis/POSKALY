import { addDays, dayStart } from "@/lib/dates/business-time";
import { daysInPeriod } from "@/lib/reports/report-period";

/**
 * The owner's overview (admin dashboard v2, 2026-10-19, D1–D11): which days
 * each figure is measured against and how the rows are shaped for the
 * widgets. Runtime-free, so the data layer and the tests share it.
 */

/** What a period's figures are measured against: none for all time. */
export interface ComparisonWindow {
  /**
   * "weekday": one day against the same weekday a week before (Sunday
   * against Sunday), cut at the same time when the day is today (D2), so
   * a morning is never set against a whole day. "period": as many days
   * just before.
   */
  basis: "weekday" | "period";
  from: string;
  to: string;
  /** For today: the instant a week ago that matches now. */
  until?: Date;
}

export function comparisonWindow(
  period: { from: string; to: string; all: boolean },
  clock: { today: string; timezone: string; now: Date },
): ComparisonWindow | null {
  if (period.all) return null;
  const days = daysInPeriod(period.from, period.to);
  if (days === 1) {
    const day = addDays(period.from, -7);
    if (period.from !== clock.today) return { basis: "weekday", from: day, to: day };
    const elapsed = clock.now.getTime() - dayStart(clock.today, clock.timezone).getTime();
    return { basis: "weekday", from: day, to: day, until: new Date(dayStart(day, clock.timezone).getTime() + Math.max(0, elapsed)) };
  }
  return { basis: "period", from: addDays(period.from, -days), to: addDays(period.from, -1) };
}

export interface Change {
  /** Size of the change in percent, unsigned; null when there was nothing before (a new figure). */
  percent: number | null;
  direction: "up" | "down" | "neutral";
}

/**
 * The change from `before` to `now`. Nothing before and nothing now: no
 * change to show. Nothing before and something now: "new", never an
 * endless percentage (the reference's "+652%" on a near-empty fortnight).
 */
export function changeOf(now: number, before: number | null | undefined): Change | null {
  if (before === null || before === undefined) return null;
  if (before === 0) return now === 0 ? null : { percent: null, direction: now > 0 ? "up" : "down" };
  const change = ((now - before) / Math.abs(before)) * 100;
  const direction = change > 0.05 ? "up" : change < -0.05 ? "down" : "neutral";
  return { percent: Math.abs(change), direction };
}

/** "4.2%" under ten, "18%" from ten. */
export function percentText(percent: number): string {
  return `${percent >= 10 ? percent.toFixed(0) : percent.toFixed(1)}%`;
}

export interface MixSlice<K> {
  key: K | "other";
  amount: number;
  /** Share of the whole, 0–100. */
  share: number;
  /** How many rows "other" stands for. */
  rows?: number;
}

/**
 * The largest `keep` rows by amount, the rest summed as one "other" slice
 * (D6). Rows at or below zero (a category of returns only) take no slice.
 */
export function topWithOther<K>(rows: ReadonlyArray<{ key: K; amount: number }>, keep = 5): MixSlice<K>[] {
  const positive = rows.filter((row) => row.amount > 0).sort((a, b) => b.amount - a.amount);
  const total = positive.reduce((sum, row) => sum + row.amount, 0);
  if (total <= 0) return [];
  const share = (amount: number) => (amount / total) * 100;
  const kept: MixSlice<K>[] = positive.slice(0, keep).map((row) => ({ key: row.key, amount: row.amount, share: share(row.amount) }));
  const rest = positive.slice(keep);
  if (rest.length === 1) kept.push({ key: rest[0]!.key, amount: rest[0]!.amount, share: share(rest[0]!.amount) });
  else if (rest.length > 1) {
    const amount = rest.reduce((sum, row) => sum + row.amount, 0);
    kept.push({ key: "other", amount, share: share(amount), rows: rest.length });
  }
  return kept;
}

/** Days the busy hours read back (D10): four of each weekday, so one odd day does not paint a row. */
export const BUSY_HOURS_DAYS = 28;
/** The hours drawn at least: the shop's working day; wider when sales ran earlier or later. */
const OPENS = 8;
const CLOSES = 20;

export interface BusyHours {
  hours: number[];
  /** Monday (1) to Sunday (7). */
  days: Array<{ weekday: number; cells: Array<{ hour: number; sales: number; level: 0 | 1 | 2 | 3 | 4 }> }>;
  /** The busiest cell's sales, for the legend. */
  peak: number;
}

/** Five steps of the busiest cell: 0 for none at all, then quarters. */
export function levelOf(value: number, peak: number): 0 | 1 | 2 | 3 | 4 {
  if (value <= 0 || peak <= 0) return 0;
  const ratio = value / peak;
  return ratio > 0.75 ? 4 : ratio > 0.5 ? 3 : ratio > 0.25 ? 2 : 1;
}

/** Sales per "weekday:hour" key into a grid of weekdays by hours. */
export function busyHoursGrid(rows: ReadonlyArray<{ key: string | number | null; sales: number }>): BusyHours {
  const byKey = new Map<string, number>();
  for (const row of rows) if (typeof row.key === "string") byKey.set(row.key, (byKey.get(row.key) ?? 0) + row.sales);
  const active = [...byKey.entries()].filter(([, sales]) => sales > 0).map(([key]) => Number(key.split(":")[1]));
  const first = Math.min(OPENS, ...active);
  const last = Math.max(CLOSES, ...active);
  const hours = Array.from({ length: last - first + 1 }, (_, index) => first + index);
  const peak = Math.max(0, ...byKey.values());
  return {
    hours,
    peak,
    days: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
      weekday,
      cells: hours.map((hour) => {
        const sales = byKey.get(`${weekday}:${hour}`) ?? 0;
        return { hour, sales, level: levelOf(sales, peak) };
      }),
    })),
  };
}

/** Minutes in a slot of the sales overview of one day (dashboard v4: the design's narrow bars). */
export const SLOT_MINUTES = 10;

/** Slots in a day: the sales overview's buckets for a period of one day. */
export const SLOTS_PER_DAY = (24 * 60) / SLOT_MINUTES;
