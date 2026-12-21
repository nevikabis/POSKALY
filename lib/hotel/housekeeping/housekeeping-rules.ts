/**
 * BT Wave 2 Lane H3 (D-785): housekeeping's pure rules (no database), shared by the services, the screens and the tests.
 *
 *   open → assigned → in_progress → done → inspected;  done | inspected → reopened (open or assigned);  open | assigned |
 *   in_progress → cancelled.  A task may be finished straight from open or assigned (started at that moment), and given to
 *   another housekeeper while it is still to finish.
 */

export type TaskStatus = "open" | "assigned" | "in_progress" | "done" | "inspected" | "cancelled";

export function taskMoves(status: TaskStatus): { assign: boolean; start: boolean; finish: boolean; inspect: boolean; reopen: boolean; cancel: boolean } {
  const live = status === "open" || status === "assigned" || status === "in_progress";
  return {
    assign: live,
    start: status === "open" || status === "assigned",
    finish: live,
    inspect: status === "done",
    reopen: status === "done" || status === "inspected",
    cancel: live,
  };
}

/** Whole minutes from one instant to a later one (null when either is missing or the order is wrong). */
export function minutesBetween(from: Date | string | null | undefined, to: Date | string | null | undefined): number | null {
  if (!from || !to) return null;
  const start = typeof from === "string" ? Date.parse(from) : from.getTime();
  const end = typeof to === "string" ? Date.parse(to) : to.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return Math.round((end - start) / 60_000);
}

/** The average of whole minutes, rounded (null for none). */
export function averageMinutes(values: ReadonlyArray<number | null>): number | null {
  const kept = values.filter((value): value is number => typeof value === "number");
  if (!kept.length) return null;
  return Math.round(kept.reduce((sum, value) => sum + value, 0) / kept.length);
}

/**
 * Whether a room stays over tonight and needs its daily cleaning: booked tonight and occupied (the front desk checked the guest
 * in), or held by the same booking last night and tonight (a stay going on whatever the booking's status says). A room leaving
 * today is not: its check-out makes the turnover task.
 */
export function staysOver(room: { occupancy: "vacant" | "occupied" }, lastNightBooking: string | null, tonightBooking: string | null): boolean {
  if (tonightBooking === null) return false;
  if (room.occupancy === "occupied") return true;
  return lastNightBooking !== null && lastNightBooking === tonightBooking;
}
