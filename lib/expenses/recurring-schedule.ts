/**
 * When a repeating expense falls due — the calendar arithmetic, and nothing
 * else.
 *
 * Kept free of models so the Record expense form can show the same dates the
 * daily job will use: the next copy, and the copies already owed by a template
 * dated in the past. Two copies of this logic would eventually disagree about
 * the 31st.
 *
 * An expense's date is kept as a business day ("YYYY-MM-DD", in the
 * business timezone). main-app stored midnight UTC of the picked day, which
 * is the same calendar day, so the arithmetic below is main-app's unchanged
 * and the `…Day` helpers at the end read and write days through it.
 */

export const RECURRING_INTERVALS = ["weekly", "monthly", "quarterly", "yearly"] as const;
export type RecurringInterval = (typeof RECURRING_INTERVALS)[number];

interface RecurringSchedule {
  interval?: RecurringInterval | null;
  /** The next date a copy should be created for; null before the first. */
  nextDueAt?: Date | string | null;
  /** No copy is created for a date after this one. */
  endsAt?: Date | string | null;
}

const toDate = (value: Date | string | null | undefined): Date | null =>
  value ? new Date(value) : null;

/**
 * The next occurrence after `from`. Months step by calendar, not by 30 days.
 *
 * `anchorDay` is the day of the month the template was set up on, and it has to
 * be passed along the whole chain rather than read off the previous occurrence.
 * Rent due on the 31st falls to the 28th in February — that part is unavoidable
 * — but if the next step then measures from the 28th, the 31st is gone for
 * good and the template quietly pays on the 28th for the rest of its life. The
 * anchor is what lets it climb back to the 31st in March.
 */
export function nextOccurrence(
  from: Date,
  interval: RecurringInterval,
  anchorDay = from.getUTCDate(),
): Date {
  if (interval === "weekly") {
    // A week is always seven days; no month-end reasoning applies.
    const next = new Date(from);
    next.setUTCDate(next.getUTCDate() + 7);
    return next;
  }
  const months = interval === "quarterly" ? 3 : interval === "yearly" ? 12 : 1;
  return addMonths(from, months, anchorDay);
}

/**
 * `from` plus `months`, landing on `anchorDay` or the last day of that month.
 *
 * Built from the target month rather than by nudging the date, because
 * `setUTCMonth` overflows: 31 January plus a month is 3 March, since February
 * has no 31st. Asking the target month how many days it has and taking the
 * smaller of the two is what a calendar means by "monthly".
 */
function addMonths(from: Date, months: number, anchorDay: number): Date {
  const target = new Date(
    Date.UTC(
      from.getUTCFullYear(),
      from.getUTCMonth() + months,
      1,
      from.getUTCHours(),
      from.getUTCMinutes(),
      from.getUTCSeconds(),
      from.getUTCMilliseconds(),
    ),
  );
  // Day 0 of the following month is the last day of this one.
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  target.setUTCDate(Math.min(anchorDay, lastDay));
  return target;
}

/** A template that has never run is due one interval after its own date. */
export function dueDateFor(template: {
  date: Date;
  recurring?: RecurringSchedule | null;
}): Date {
  const interval = template.recurring?.interval ?? "monthly";
  return (
    toDate(template.recurring?.nextDueAt) ??
    nextOccurrence(template.date, interval)
  );
}

/**
 * The first due date on or after `day`, stepping from the template's own date.
 *
 * Where a schedule resumes when the past is NOT filled in: a template switched
 * on months after its date, or turned back on after a pause, starts owing from
 * today rather than from whenever it last ran. A copy due today still counts.
 */
export function firstOccurrenceOnOrAfter(
  templateDate: Date,
  interval: RecurringInterval,
  day: Date,
): Date {
  const anchorDay = templateDate.getUTCDate();
  let due = nextOccurrence(templateDate, interval, anchorDay);
  // Bounded: a weekly template from the epoch is still only a few thousand
  // steps, and nothing may loop forever on a bad date.
  for (let step = 0; due < day && step < 20_000; step += 1) {
    due = nextOccurrence(due, interval, anchorDay);
  }
  return due;
}

/**
 * The dates a template already owes: from its next due date up to, but not
 * including, `before`. What switching it on "with the past filled in" would
 * create, and what switching it on without would skip.
 */
export function pastDueOccurrences(
  template: { date: Date; recurring?: RecurringSchedule | null },
  before: Date,
  cap = 500,
): Date[] {
  const interval = template.recurring?.interval ?? "monthly";
  const anchorDay = template.date.getUTCDate();
  const endsAt = toDate(template.recurring?.endsAt);
  const owed: Date[] = [];
  let due = dueDateFor(template);
  while (due < before && (!endsAt || due <= endsAt) && owed.length < cap) {
    owed.push(due);
    due = nextOccurrence(due, interval, anchorDay);
  }
  return owed;
}

// ---------------------------------------------------------------------------
// Business days ("YYYY-MM-DD"): the form and the daily job read these.
// ---------------------------------------------------------------------------

/** A business day as main-app's date-only instant (midnight UTC of that day). */
export function dayAsDate(day: string): Date {
  return new Date(`${day}T00:00:00.000Z`);
}

/** The calendar day of a date-only instant. */
export function dateAsDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export interface RecurringDays {
  interval?: RecurringInterval | null;
  nextDueDay?: string | null;
  endsDay?: string | null;
}

const scheduleOf = (recurring: RecurringDays | null | undefined): RecurringSchedule => ({
  interval: recurring?.interval ?? "monthly",
  nextDueAt: recurring?.nextDueDay ? dayAsDate(recurring.nextDueDay) : null,
  endsAt: recurring?.endsDay ? dayAsDate(recurring.endsDay) : null,
});

/** The next day a copy falls due after `day`, keeping the template's day of the month. */
export function nextOccurrenceDay(day: string, interval: RecurringInterval, anchorDay: number): string {
  return dateAsDay(nextOccurrence(dayAsDate(day), interval, anchorDay));
}

/** The day a template's next copy is due (one interval after its own day, before it first runs). */
export function dueDayFor(template: { day: string; recurring?: RecurringDays | null }): string {
  return dateAsDay(dueDateFor({ date: dayAsDate(template.day), recurring: scheduleOf(template.recurring) }));
}

/** The first due day on or after `today`, stepping from the template's own day. */
export function firstOccurrenceDayOnOrAfter(templateDay: string, interval: RecurringInterval, today: string): string {
  return dateAsDay(firstOccurrenceOnOrAfter(dayAsDate(templateDay), interval, dayAsDate(today)));
}

/** The days a template already owes before `beforeDay` (what "fill in the past" would create). */
export function pastDueDays(
  template: { day: string; recurring?: RecurringDays | null },
  beforeDay: string,
  cap = 500,
): string[] {
  return pastDueOccurrences({ date: dayAsDate(template.day), recurring: scheduleOf(template.recurring) }, dayAsDate(beforeDay), cap).map(dateAsDay);
}

/** The template's day of the month: the anchor every step keeps. */
export function anchorDayOf(day: string): number {
  return dayAsDate(day).getUTCDate();
}
