/**
 * CG3 W3-T3: the words appointments send to customers (confirmation, reminders, moved, cancelled, offers). English only:
 * the keys are the ones of `packages/i18n/pending/C3AP.en.json` under `appointmentMessages` (the owner's Codex run
 * translates the file; the join task points `appointmentText` at the server translator, keyed the same way). Placeholders
 * are `{name}`.
 */

export const APPOINTMENT_TEXT = {
  confirmation: "{shop}: your appointment {number} is booked for {when} at {branch}. Manage it: {link}",
  held: "{shop}: we are holding {when} for you until {until}. Pay the deposit of {amount} to confirm it: {link}",
  confirmedByDeposit: "{shop}: thank you, your deposit is paid and your appointment {number} on {when} is confirmed. Manage it: {link}",
  reminder24: "{shop}: a reminder of your appointment tomorrow, {when}, at {branch}. Manage it: {link}",
  reminder2: "{shop}: a reminder of your appointment in 2 hours, {when}, at {branch}. Manage it: {link}",
  moved: "{shop}: your appointment {number} moved to {when}. Manage it: {link}",
  cancelled: "{shop}: your appointment {number} on {when} was cancelled.",
  requestAccepted: "{shop}: your new time is confirmed: {when}. Manage it: {link}",
  requestDeclined: "{shop}: {message}",
  requestExpired: "{shop}: we could not answer your request in time. Your appointment stays on {when}.",
  waitlistOffer: "{shop}: a time opened up: {when}. Book it before {until}: {link}",
  depositReleased: "{shop}: the time {when} was released because the deposit was not paid. You can book another time: {link}",
  declineDefault: "Sorry, that time is not free. Your appointment stays on {when}.",
  emailSubject: "{shop}: your appointment {number}",
  refusalNotWorking: "{name} is not working at {time}",
  refusalBusy: "{name} has an appointment at {time}",
  refusalResourceFull: "{name} is full at {time}",
  taken: "That time was just taken. Choose another.",
} as const;

export type AppointmentTextKey = keyof typeof APPOINTMENT_TEXT;

export function appointmentText(key: AppointmentTextKey, values: Record<string, string | number> = {}): string {
  return APPOINTMENT_TEXT[key].replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}

/** "Tue 2 Dec, 10:30" on the branch's clock. */
export function formatWhen(date: Date, zone: string): string {
  try {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
    return `${get("weekday")} ${get("day")} ${get("month")}, ${get("hour")}:${get("minute")}`;
  } catch {
    return date.toISOString().slice(0, 16).replace("T", " ");
  }
}

/** "10:30" on the branch's clock. */
export function formatTime(date: Date, zone: string): string {
  return formatWhen(date, zone).split(", ")[1] ?? "";
}
