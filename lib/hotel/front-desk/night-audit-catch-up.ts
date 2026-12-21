/**
 * HC lane D (D-813, docs/hotel-complete-plan.md HC-13, Q7, Q11): the night audit's catch-up, failures and review, the pure
 * rules (no database).
 *
 * - **Catch-up**: every night after the last audited one (a run `done` or `done_with_failures`, by the job or the desk) up to
 *   the latest night whose audit hour has passed is audited, in order (business date). A business that never ran one starts
 *   at that latest night; a gap longer than `CATCH_UP_LIMIT` nights is cut to its last nights (the earlier ones are the
 *   desk's to run by hand, a chosen night).
 * - **Failures**: a run some stays or bookings failed in is `done_with_failures`; only those are tried again (the job up to
 *   `JOB_RETRY_LIMIT` times, the desk whenever it asks).
 * - **Review**: on the first catch-up (`hotel_ops_settings.audit_caught_up_at` still null) a confirmed booking whose arrival is
 *   more than `REVIEW_AFTER_DAYS` days before the shop's business date goes to review instead of becoming a no-show; every
 *   later run leaves it out until an authorised member decides.
 */

export const CATCH_UP_LIMIT = 31;
export const JOB_RETRY_LIMIT = 3;
export const REVIEW_AFTER_DAYS = 3;

const addDay = (day: string, days: number): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/**
 * The latest night whose audit is due by this clock (pure). The audit of a night runs at the audit hour: on that day when the
 * hour is 12 or later (23:00 closes tonight), on the next day before 12 (02:00 closes the night just slept).
 */
export function latestClosableNight(clock: { day: string; hour: number }, auditHour: number): string {
  if (auditHour >= 12) return clock.hour >= auditHour ? clock.day : addDay(clock.day, -1);
  return clock.hour >= auditHour ? addDay(clock.day, -1) : addDay(clock.day, -2);
}

/** The nights to audit, in order, after `lastAudited` up to `upTo` (pure; see the module comment). */
export function nightsToAudit(lastAudited: string | null, upTo: string, limit: number = CATCH_UP_LIMIT): string[] {
  if (!lastAudited) return [upTo];
  if (lastAudited >= upTo) return [];
  const nights: string[] = [];
  for (let night = addDay(lastAudited, 1); night <= upTo; night = addDay(night, 1)) nights.push(night);
  return nights.length > limit ? nights.slice(nights.length - limit) : nights;
}

/** How many nights the audit is behind (pure): 0 when it is up to date. */
export function nightsBehind(lastAudited: string | null, upTo: string): number {
  if (!lastAudited) return 1;
  if (lastAudited >= upTo) return 0;
  return Math.round((Date.parse(`${upTo}T00:00:00Z`) - Date.parse(`${lastAudited}T00:00:00Z`)) / 86_400_000);
}

/**
 * Hotel port T2 (B10): how far behind when no night was ever audited (pure): counted from the first night the hotel had a room
 * (its first room's day), not from a night before the shop existed; no room yet, or the first room newer than the due night, is 0.
 */
export function nightsBehindSince(lastAudited: string | null, upTo: string, firstNight: string | null): number {
  if (lastAudited) return nightsBehind(lastAudited, upTo);
  if (!firstNight || firstNight > upTo) return 0;
  return nightsBehind(addDay(firstNight, -1), upTo);
}

/** Whether a confirmed booking is past review age on the first catch-up: arrival more than 3 days before today (pure). */
export function staleForReview(arrival: string, today: string): boolean {
  return arrival < addDay(today, -REVIEW_AFTER_DAYS);
}

/** A run's status by what is still failed (pure). */
export function runStatusOf(failures: readonly unknown[]): "done" | "done_with_failures" {
  return failures.length ? "done_with_failures" : "done";
}

/** Whether the job tries a failed run again (pure): the desk always may. */
export function jobMayRetry(run: { status: string; retries: number }): boolean {
  return run.status === "done_with_failures" && run.retries < JOB_RETRY_LIMIT;
}

/** Whether "keep" may close a review (pure): the booking left `confirmed`, or its arrival is after the last audited night. */
export function mayKeep(booking: { status: string; arrival: string }, lastAudited: string | null): boolean {
  if (booking.status !== "confirmed") return true;
  return lastAudited === null || booking.arrival > lastAudited;
}
