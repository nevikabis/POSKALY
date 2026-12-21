/**
 * BT Wave 3 Lane H6 (D-790): the night audit's pure rules (no database).
 *
 * The audit runs at the hotel's audit hour on the shop's clock (`hotel_ops_settings.audit_hour`, default 02:00). It closes a
 * night: run at 12:00 or later, that day's night (an audit at 23:00 posts tonight); before 12:00, the night before (an audit at
 * 02:00 posts the night just slept). Every in-house stay's room nights up to and including that night are posted to their
 * folios (H2's `postRoomNightsIn` with the next day as its bound), each once; a booking still confirmed whose arrival is that
 * night or earlier is a no-show when the shop's rule says so (`at_audit`).
 */

const addDay = (day: string, days: number): string => {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

/** The night an audit run at this clock closes (pure). */
export function auditNightOf(clock: { day: string; hour: number }): string {
  return clock.hour >= 12 ? clock.day : addDay(clock.day, -1);
}

/** Whether the scheduled audit is due at this clock (its hour, once per night: the run record holds the once). Pure. */
export function auditDue(clock: { hour: number }, auditHour: number): boolean {
  return clock.hour === auditHour;
}

/** The first day no night is posted for: the day after the night closed (H2's `postRoomNightsIn` bound). Pure. */
export function postBefore(auditNight: string): string {
  return addDay(auditNight, 1);
}

/** Whether a booking is a no-show at this audit under the shop's rule (pure). */
export function isNoShowAt(booking: { status: string; arrival: string }, auditNight: string, rule: "at_audit" | "off"): boolean {
  return rule === "at_audit" && booking.status === "confirmed" && booking.arrival <= auditNight;
}
