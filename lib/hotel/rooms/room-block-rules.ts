/**
 * BT Wave 2 Lane H3 (D-785): the pure rules of a room's out-of-order windows (no database).
 *
 * - A maintenance downtime takes a room out for the nights it touches: from the night of the day it starts to the day it ends
 *   (that night is free again: the room is back), at least the night it starts; open-ended until someone ends it.
 * - A room may have more than one active window (by hand, and from a downtime); the room's own fields (D-781's availability
 *   reads them) hold the span covering them all: the earliest first night (none: from now) to the latest day back (none: until
 *   set back).
 */

function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

export interface DayWindow {
  fromDay: string | null;
  untilDay: string | null;
}

/** The nights a downtime from `startDay` to `endDay` (null: open) takes a room out for. */
export function downtimeNights(startDay: string, endDay: string | null): { fromDay: string; untilDay: string | null } {
  if (endDay === null) return { fromDay: startDay, untilDay: null };
  return { fromDay: startDay, untilDay: endDay > startDay ? endDay : addDays(startDay, 1) };
}

/** The one window covering every active window (null when there is none). */
export function spanOfWindows(windows: readonly DayWindow[]): DayWindow | null {
  if (!windows.length) return null;
  const fromDay = windows.some((window) => window.fromDay === null) ? null : windows.map((window) => window.fromDay!).sort()[0]!;
  const untilDay = windows.some((window) => window.untilDay === null) ? null : windows.map((window) => window.untilDay!).sort().at(-1)!;
  return { fromDay, untilDay };
}

/** Whether a window is over on `today` (its day back has come). */
export function windowOver(window: DayWindow, today: string): boolean {
  return window.untilDay !== null && window.untilDay <= today;
}

/** The words a refused window keeps, and the board shows. */
export function refusalText(roomNumber: string, night: string, numbers: readonly string[]): string {
  return `Room ${roomNumber} stays in service: bookings hold it on ${night} (${numbers.slice(0, 5).join(", ")}${numbers.length > 5 ? ", …" : ""}). Move them, then try again.`.slice(0, 300);
}
