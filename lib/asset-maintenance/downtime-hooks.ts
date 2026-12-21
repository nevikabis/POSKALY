import type { DowntimeNote } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import type { MaintenanceActor } from "./maintenance-store";

/**
 * BT Wave 2 Lane H3 (D-785): the downtime hook registry. A business type that keeps its own idea of "this thing is out of use"
 * listens to the shared maintenance's downtimes instead of the maintenance code knowing about it: a hotel room whose air
 * conditioner is down goes out of order (core/hotel/rooms/room-downtime.ts), a gym machine or a laundry washer may do the same.
 *
 *   onDowntimeChange(listener, key?)   registers a listener (a key replaces the listener registered under it: a module loaded
 *                                      twice never listens twice)
 *
 * Every listener runs inside the transaction that opens, ends, cancels or moves the downtime, after the downtime's own rows are
 * written, so what it does commits or rolls back with the downtime. A listener that cannot do its part (a room whose nights are
 * booked) does not throw: it writes down why and answers a note, and the notes are kept on the downtime
 * (`asset_downtimes.notes`) for the ticket and the boards to show. A listener that throws fails the downtime's write.
 */

export type DowntimeChangeKind = "opened" | "ended" | "cancelled";

export interface DowntimeChange {
  kind: DowntimeChangeKind;
  downtime: {
    id: string;
    assetId: string;
    ticketId: string | null;
    startsAt: Date;
    /** For `ended`: the instant it ended (its own end when that came first). */
    endsAt: Date | null;
    reason: string;
  };
  actor: MaintenanceActor;
}

export type DowntimeListener = (tx: Tx, change: DowntimeChange) => Promise<DowntimeNote[] | void>;

const listeners = new Map<string, DowntimeListener>();
let anonymous = 0;

/** Registers a listener for every downtime opened, ended or cancelled. Answers a function that removes it. */
export function onDowntimeChange(listener: DowntimeListener, key?: string): () => void {
  const name = key ?? `listener-${(anonymous += 1)}`;
  listeners.set(name, listener);
  return () => {
    if (listeners.get(name) === listener) listeners.delete(name);
  };
}

/** The registered listeners' keys (tests, and the boot check that the hotel's is there). */
export function downtimeListenerKeys(): string[] {
  return [...listeners.keys()];
}

/** Runs every listener in the caller's transaction, in the order they were registered; answers their notes. */
export async function runDowntimeListeners(tx: Tx, change: DowntimeChange): Promise<DowntimeNote[]> {
  const notes: DowntimeNote[] = [];
  for (const listener of listeners.values()) {
    const answer = await listener(tx, change);
    if (Array.isArray(answer)) notes.push(...answer);
  }
  return notes;
}
