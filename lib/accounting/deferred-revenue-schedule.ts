import { quantizeToCurrency } from "../intl/money";
import { addDays, addMonths, monthDays } from "../dates/business-time";

/**
 * posify-cloud CG-45 (D-498): deferred revenue's arithmetic, pure (no database, no clock), so the sale's
 * schedule, the monthly recognition, a return's split and the reports all read the same figures, and a
 * replay always plans the same journals.
 *
 * - **The term.** "Over N months": from the day of the sale to the day before the same day N months on
 *   (sold 2026-01-15 for 12 months: 2026-01-15 to 2027-01-14). "Over a range": from the range's first day,
 *   or the day of the sale when later, to its last day; sold after the range ended, all of it in the
 *   sale's own month.
 * - **The shares.** `daily`: each business month's share is the line's net times the service's days in
 *   that month over all its days (pro rata). `monthly`: equal shares, one a month from the month of the
 *   sale (N of them; over a range, one for each month it touches). Shares are cut from the running total
 *   (`q(A × done / all) − q(A × done before / all)`), so they add up to the net exactly.
 * - **Recognised** once a month is over, dated its last day (as depreciation is).
 * - **A return** stops the returned units' recognition from the month of the return on; of their refund,
 *   the share of the line recognised before that month comes out of sales (in the return's period), the
 *   rest out of deferred revenue (`returnRecognisedShare`). **A void** stops everything from its month
 *   on; what was recognised before is taken back out of sales on the void's day.
 * - The last month takes whatever is left of the liability (never below 0), so a line's deferred revenue
 *   always comes back to exactly 0.
 */

/** `usage` (CG3 W3-T6): a prepaid package earned by its uses, not by months: it has no shares and no months here. */
export type DeferralBasis = "daily" | "monthly" | "usage";

export interface DeferralRule {
  months: number | null;
  startsOn: string | null;
  endsOn: string | null;
  basis: DeferralBasis;
}

export interface ScheduleTerm {
  startDay: string;
  endDay: string;
  months: number | null;
}

export interface ScheduleLike extends ScheduleTerm {
  amount: number;
  basis: DeferralBasis;
}

export interface ScheduleShare {
  /** "YYYY-MM". */
  month: string;
  /** The service's days in the month (daily), or 0 (monthly). */
  days: number;
  amount: number;
}

/** A return of some of the line's units, as the recognition reads it. */
export interface ScheduleReturn {
  /** The business day of the return. */
  day: string;
  /** The returned units over the line's units (0 to 1). */
  fraction: number;
  /** What the return refunded for them, net of tax (the return line's amount). */
  amount: number;
}

const month = (day: string) => day.slice(0, 7);

/** Days from `from` to `to`, both included. */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.UTC(+to.slice(0, 4), +to.slice(5, 7) - 1, +to.slice(8, 10)) - Date.UTC(+from.slice(0, 4), +from.slice(5, 7) - 1, +from.slice(8, 10))) / 86_400_000) + 1;
}

/** The same day `months` months on, clamped to the month's last day (Jan 31 + 1 → Feb 28). */
export function addMonthsToDay(day: string, months: number): string {
  const target = addMonths(month(day), months);
  const last = monthDays(target).last;
  const wanted = `${target}-${day.slice(8, 10)}`;
  return wanted > last ? last : wanted;
}

/** The service's first and last day for a sale on `saleDay` under `rule`. */
export function scheduleTerm(rule: DeferralRule, saleDay: string): ScheduleTerm {
  if (rule.months) {
    return { startDay: saleDay, endDay: addDays(addMonthsToDay(saleDay, rule.months), -1), months: rule.months };
  }
  const startsOn = rule.startsOn ?? saleDay;
  const endsOn = rule.endsOn ?? saleDay;
  if (saleDay > endsOn) return { startDay: saleDay, endDay: saleDay, months: null };
  return { startDay: saleDay > startsOn ? saleDay : startsOn, endDay: endsOn, months: null };
}

/** The business months from `from` to `to`, both included. */
export function monthsFrom(from: string, to: string): string[] {
  const out: string[] = [];
  for (let at = from; at <= to; at = addMonths(at, 1)) out.push(at);
  return out;
}

/** Each month's share of the schedule's net, before any return or void. */
export function scheduleShares(schedule: ScheduleLike, currency: string): ScheduleShare[] {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const amount = q(schedule.amount);
  if (schedule.basis === "usage") return [];
  if (schedule.basis === "monthly") {
    const count = schedule.months ?? monthsFrom(month(schedule.startDay), month(schedule.endDay)).length;
    const months = Array.from({ length: count }, (_, index) => addMonths(month(schedule.startDay), index));
    return months.map((at, index) => ({ month: at, days: 0, amount: q(q((amount * (index + 1)) / count) - q((amount * index) / count)) }));
  }
  const total = daysBetween(schedule.startDay, schedule.endDay);
  let done = 0;
  return monthsFrom(month(schedule.startDay), month(schedule.endDay)).map((at) => {
    const { first, last } = monthDays(at);
    const days = daysBetween(first > schedule.startDay ? first : schedule.startDay, last < schedule.endDay ? last : schedule.endDay);
    const before = done;
    done += days;
    return { month: at, days, amount: q(q((amount * done) / total) - q((amount * before) / total)) };
  });
}

/** What the schedule recognises before `month` (its shares of the months before it), as a share of its net (0 to 1). */
export function recognisedShareBefore(schedule: ScheduleLike, beforeMonth: string, currency: string): number {
  const amount = quantizeToCurrency(schedule.amount, currency);
  if (!(amount > 0)) return 0;
  const before = scheduleShares(schedule, currency)
    .filter((share) => share.month < beforeMonth)
    .reduce((sum, share) => sum + share.amount, 0);
  return Math.min(1, Math.max(0, quantizeToCurrency(before, currency) / amount));
}

/** Of a return's refund: what comes out of sales (recognised before its month) and what out of deferred revenue. */
export function returnSplit(schedule: ScheduleLike, ret: Pick<ScheduleReturn, "day" | "amount">, currency: string): { recognised: number; deferred: number } {
  const q = (value: number) => quantizeToCurrency(value, currency);
  const recognised = q(ret.amount * recognisedShareBefore(schedule, month(ret.day), currency));
  return { recognised, deferred: q(ret.amount - recognised) };
}

export interface RecognitionMonth {
  month: string;
  /** The month's share for the units still held (0 when nothing is left to recognise). */
  amount: number;
}

export interface RecognitionPlan {
  /** Every month of the schedule with what it recognises (0 after a void or a full return). */
  months: RecognitionMonth[];
  /** What a void takes back out of sales on its day: everything recognised before its month. */
  voidReversal: number;
  /** Nothing is left to recognise after `throughMonth` (every month with an amount is at or before it). */
  finishedBy(throughMonth: string): boolean;
}

/** The whole recognition of a schedule given its returns and its void (if any). */
export function recognitionPlan(
  schedule: ScheduleLike,
  events: { returns: readonly ScheduleReturn[]; voidDay?: string | null },
  currency: string,
): RecognitionPlan {
  const q = (value: number) => quantizeToCurrency(value, currency);
  // A usage schedule is recognised by its package's uses (deferred-revenue.ts), never by months: nothing to plan here.
  if (schedule.basis === "usage") return { months: [], voidReversal: 0, finishedBy: () => false };
  const amount = q(schedule.amount);
  const shares = scheduleShares(schedule, currency);
  const voidMonth = events.voidDay ? month(events.voidDay) : null;
  const heldIn = (at: string) => {
    if (voidMonth && voidMonth <= at) return 0;
    const returned = events.returns.filter((ret) => month(ret.day) <= at).reduce((sum, ret) => sum + ret.fraction, 0);
    return Math.max(0, 1 - returned);
  };
  const months: RecognitionMonth[] = shares.map((share) => ({ month: share.month, amount: q(share.amount * heldIn(share.month)) }));
  const last = months[months.length - 1];
  if (last && heldIn(last.month) > 1e-9) {
    const earlier = months.slice(0, -1).reduce((sum, entry) => sum + entry.amount, 0);
    const returnedDeferred = events.returns.reduce((sum, ret) => sum + returnSplit(schedule, ret, currency).deferred, 0);
    last.amount = Math.max(0, q(amount - earlier - returnedDeferred));
  }
  const voidReversal = voidMonth ? q(months.filter((entry) => entry.month < voidMonth).reduce((sum, entry) => sum + entry.amount, 0)) : 0;
  return {
    months,
    voidReversal,
    finishedBy: (throughMonth) => months.every((entry) => entry.amount === 0 || entry.month <= throughMonth),
  };
}
