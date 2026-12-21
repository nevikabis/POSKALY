/**
 * A clock the demo seed can set: the history it writes spans thirty days,
 * and the services stamp every document, movement and journal with "now".
 *
 * Rather than teach each service to take a date (most never should: a till
 * sale happens when it happens), the seed process moves its own clock. While
 * installed, `new Date()` and `Date.now()` answer the time set with
 * `setClockTo`, advancing in real time from there, so documents written one
 * after another still come out in order. Dates built from a value
 * (`new Date(x)`, `Date.UTC`, `Date.parse`) are untouched.
 *
 * For a seed script only, never inside the app: install, run, restore.
 * Timers and the database driver's own timeouts use monotonic clocks
 * (`setTimeout`, `process.hrtime`), so they are not affected.
 */

const RealDate = Date;
let offsetMs = 0;
let installed = false;

// Named "Date": libraries tell a date by its constructor's name (Mongoose's clone
// turns anything else into a number).
const ClockDate = class Date extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(RealDate.now() + offsetMs);
    else super(...(args as [string | number | Date]));
  }

  static override now(): number {
    return RealDate.now() + offsetMs;
  }

  /** Dates made before the swap (or by a module that kept the real `Date`) are still dates. */
  static [Symbol.hasInstance](value: unknown): boolean {
    return value instanceof RealDate;
  }
};

/** Replace the process's `Date` with the settable one. */
export function installClock(): void {
  if (installed) return;
  globalThis.Date = ClockDate as DateConstructor;
  installed = true;
}

/** Make "now" this instant (it then advances in real time). */
export function setClockTo(at: Date | number): void {
  const target = typeof at === "number" ? at : at.getTime();
  offsetMs = target - RealDate.now();
}

/** Put the real clock back. */
export function restoreClock(): void {
  globalThis.Date = RealDate;
  offsetMs = 0;
  installed = false;
}
