import { addDays } from "@/lib/dates/business-time";
import { weekDayOf } from "@/lib/hr/hr-time";

/**
 * How many people the roster needs (docs/HRM2_PLAN.md §4.17, Q25): a
 * suggestion only, it never puts a shift on the roster. Pure and
 * client-safe.
 *
 * - **The average:** for each day of the week shown, the same weekday of the
 *   `weeks` weeks before (and never after yesterday), holidays left out, the
 *   sales and the bills of each hour on the branch's clock, summed and
 *   divided by how many of those days counted. A day with no sale counts as
 *   a zero; a holiday does not count at all.
 * - **The need:** `max(minimumPeople, ceil(sales ÷ salesPerPersonHour),
 *   ceil(bills ÷ billsPerPersonHour))`, a rate left empty counting nothing.
 *   An hour that never had a sale on that weekday needs nobody: the shop was
 *   shut then, and `minimumPeople` is the floor of an open hour only.
 * - **On the roster:** the shifts that share any minute of the hour.
 */

export interface StaffingRates {
  salesPerPersonHour: number | null;
  billsPerPersonHour: number | null;
  minimumPeople: number;
}

/** One hour of sales on one past day, on the branch's clock. */
export interface HourFact {
  day: string;
  hour: number;
  /** Net sales of the hour. */
  net: number;
  /** Bills (sales rung up) of the hour. */
  bills: number;
}

/** The past days whose same weekday is averaged for `day`: `weeks` of them, back from the last one not after `lastDay`. */
export function sampleDays(day: string, weeks: number, lastDay: string): string[] {
  let first = addDays(day, -7);
  while (first > lastDay) first = addDays(first, -7);
  return Array.from({ length: weeks }, (_, index) => addDays(first, -7 * index));
}

export interface HourAverage {
  hour: number;
  net: number;
  bills: number;
}

/**
 * The hourly averages for `day` from the facts of its sample days, holidays
 * left out. `counted` is how many days the average is over (0: no history).
 */
export function hourAverages(input: { day: string; samples: readonly string[]; holidays: ReadonlySet<string>; facts: readonly HourFact[] }): {
  counted: number;
  hours: HourAverage[];
} {
  const used = input.samples.filter((sample) => !input.holidays.has(sample) && weekDayOf(sample) === weekDayOf(input.day));
  const usedSet = new Set(used);
  const sums = new Map<number, { net: number; bills: number }>();
  for (const fact of input.facts) {
    if (!usedSet.has(fact.day)) continue;
    const sum = sums.get(fact.hour) ?? { net: 0, bills: 0 };
    sum.net += fact.net;
    sum.bills += fact.bills;
    sums.set(fact.hour, sum);
  }
  const counted = used.length;
  const hours = [...sums.entries()]
    .sort(([a], [b]) => a - b)
    .map(([hour, sum]) => ({ hour, net: counted ? sum.net / counted : 0, bills: counted ? sum.bills / counted : 0 }));
  return { counted, hours };
}

/** People an hour needs from its averages; 0 for an hour with no sale. */
export function peopleNeeded(average: Pick<HourAverage, "net" | "bills">, rates: StaffingRates): number {
  if (!(average.bills > 0) && !(average.net > 0)) return 0;
  const bySales = rates.salesPerPersonHour && rates.salesPerPersonHour > 0 ? Math.ceil(Math.max(0, average.net) / rates.salesPerPersonHour - 1e-9) : 0;
  const byBills = rates.billsPerPersonHour && rates.billsPerPersonHour > 0 ? Math.ceil(Math.max(0, average.bills) / rates.billsPerPersonHour - 1e-9) : 0;
  return Math.max(rates.minimumPeople, bySales, byBills);
}

/** A shift's minutes from its day's midnight (end past 1440 for a night shift). */
export interface SpanOnDay {
  day: string;
  from: number;
  to: number;
}

/** How many shifts share any minute of `hour` on `day` (a night shift of the day before reaching in counts). */
export function peopleOn(spans: readonly SpanOnDay[], day: string, hour: number): number {
  const from = hour * 60;
  const to = from + 60;
  let count = 0;
  for (const span of spans) {
    const offset = span.day === day ? 0 : span.day === addDays(day, -1) ? -1440 : null;
    if (offset === null) continue;
    if (span.from + offset < to && from < span.to + offset) count += 1;
  }
  return count;
}
