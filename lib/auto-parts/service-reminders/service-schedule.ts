/**
 * BT P Auto Parts (D-777): when a vehicle's next service falls due, by day or by km, and whether a reminder is due now.
 * Pure (no database): the vehicle's save, the odometer's reading and the reminder job all ask these, so they agree.
 *
 * - The next due day is the last service's day plus the interval in days; the next due km is the last service's km plus
 *   the interval in km. With no service recorded yet, the plan starts from the first reading (or the vehicle's add day).
 * - A km due is seen coming from the vehicle's own pace (km a day between its first and last readings, when at least a day
 *   apart), else the shop's assumed pace: projected km today = the last reading + pace × days since it.
 * - A reminder is due when the day is within the lead days of the due day, or the projected km within the lead km of the
 *   due km. One reminder per due point (`dueKey` = due day | due km): the job never sends two for the same due, and a
 *   new due point (a service recorded, the plan changed) is a new key. Only the vehicle whose reading changed moves.
 */

const DAY_MS = 86_400_000;
const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY_MS);
const dayOf = (number: number) => new Date(number * DAY_MS).toISOString().slice(0, 10);

export interface ServicePlan {
  serviceEveryKm: number | null;
  serviceEveryDays: number | null;
  lastServiceOn: string | null;
  lastServiceKm: number | null;
  /** Where the plan starts when no service is recorded: the first reading (or the vehicle's add day) and its km. */
  startOn: string | null;
  startKm: number | null;
}

export function nextServiceDue(plan: ServicePlan): { nextServiceOn: string | null; nextServiceKm: number | null } {
  const fromDay = plan.lastServiceOn ?? plan.startOn;
  const fromKm = plan.lastServiceKm ?? plan.startKm;
  return {
    nextServiceOn: plan.serviceEveryDays && fromDay ? dayOf(dayNumber(fromDay) + plan.serviceEveryDays) : null,
    nextServiceKm: plan.serviceEveryKm && fromKm !== null && fromKm !== undefined ? fromKm + plan.serviceEveryKm : null,
  };
}

/** Km a day from a vehicle's readings (oldest to newest by day), or null when they span less than a day or go backwards. */
export function paceOf(readings: ReadonlyArray<{ readOn: string; readingKm: number }>): number | null {
  if (readings.length < 2) return null;
  const sorted = [...readings].sort((a, b) => a.readOn.localeCompare(b.readOn) || a.readingKm - b.readingKm);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const days = dayNumber(last.readOn) - dayNumber(first.readOn);
  const km = last.readingKm - first.readingKm;
  if (days < 1 || km < 0) return null;
  return km / days;
}

export function projectedKm(last: { km: number | null; on: string | null }, pace: number, today: string): number | null {
  if (last.km === null || last.on === null) return null;
  const days = Math.max(0, dayNumber(today) - dayNumber(last.on));
  return Math.round(last.km + pace * days);
}

export const dueKeyOf = (due: { nextServiceOn: string | null; nextServiceKm: number | null }) => `${due.nextServiceOn ?? ""}|${due.nextServiceKm ?? ""}`;

export interface ReminderCheck {
  nextServiceOn: string | null;
  nextServiceKm: number | null;
  lastOdometerKm: number | null;
  lastOdometerOn: string | null;
  /** Km a day: the vehicle's own pace, else the shop's. */
  pace: number;
  leadDays: number;
  leadKm: number;
  today: string;
}

/** Whether a reminder is due today, and for which due point; null when not yet (or the vehicle has no plan). */
export function reminderDue(check: ReminderCheck): { trigger: "date" | "km"; dueKey: string; dueOn: string | null; dueKm: number | null; projectedKm: number | null } | null {
  if (!check.nextServiceOn && check.nextServiceKm === null) return null;
  const dueKey = dueKeyOf(check);
  const projected = projectedKm({ km: check.lastOdometerKm, on: check.lastOdometerOn }, check.pace, check.today);
  if (check.nextServiceOn && dayNumber(check.nextServiceOn) - dayNumber(check.today) <= check.leadDays) {
    return { trigger: "date", dueKey, dueOn: check.nextServiceOn, dueKm: check.nextServiceKm, projectedKm: projected };
  }
  if (check.nextServiceKm !== null && projected !== null && projected >= check.nextServiceKm - check.leadKm) {
    return { trigger: "km", dueKey, dueOn: check.nextServiceOn, dueKm: check.nextServiceKm, projectedKm: projected };
  }
  return null;
}

/** The reminder's words: the shop's template (or the built-in one) with {customer}, {vehicle}, {due}, {shop} filled in. */
export function reminderText(template: string, values: { customer: string; vehicle: string; due: string; shop: string }): string {
  return template.replace(/\{(customer|vehicle|due|shop)\}/g, (_match, name: keyof typeof values) => values[name] ?? "").replace(/\s+/g, " ").trim();
}

/** "on 15 Jan 2027 or at 12,000 km": the due in words (English; the SMS template carries the shop's own words). */
export function dueWords(due: { dueOn: string | null; dueKm: number | null }): string {
  const parts: string[] = [];
  if (due.dueOn) {
    const date = new Date(`${due.dueOn}T00:00:00Z`);
    parts.push(`on ${date.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`);
  }
  if (due.dueKm !== null) parts.push(`at ${due.dueKm.toLocaleString("en-US")} km`);
  return parts.join(" or ");
}
