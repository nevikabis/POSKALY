import type { Executor } from "@/lib/pg/transaction";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): what moved a hotel's availability, rates or restrictions, told inside the writer's
 * transaction. H1's reservations (every event a booking writes), H3's out-of-order windows and H1's rate plans call
 * `hotelInventoryChanged`; the channel manager (./outbound.ts) listens and marks the nights dirty for the push job in the same
 * transaction. This file imports nothing of the hotel, so those writers depend on no channel code.
 */

export type HotelInventoryChange =
  /** A booking's nights (taken or released): its room types and nights are read from its room-night rows. */
  | { reservationId: string }
  /** Room types over nights (a rate changed): from the first night up to, not including, `toNight` (absent: from today, a year). */
  | { roomTypeIds: readonly string[]; fromNight?: string; toNight?: string }
  /** A room's out-of-order fields changed: its type, from today, a year. */
  | { roomId: string };

export type HotelInventoryListener = (executor: Executor, change: HotelInventoryChange) => Promise<void>;

const KEY = Symbol.for("posify.core.hotelInventoryListeners");
type WithListeners = typeof globalThis & { [KEY]?: Map<string, HotelInventoryListener> };

function listeners(): Map<string, HotelInventoryListener> {
  const slot = globalThis as WithListeners;
  slot[KEY] ??= new Map();
  return slot[KEY];
}

/** Registers (or replaces) a listener by name; null takes it out. */
export function onHotelInventoryChange(name: string, listener: HotelInventoryListener | null): void {
  if (listener) listeners().set(name, listener);
  else listeners().delete(name);
}

/** Tells every listener, inside the caller's transaction (a listener's failure fails the write: it only enqueues). */
export async function hotelInventoryChanged(executor: Executor, change: HotelInventoryChange): Promise<void> {
  for (const listener of listeners().values()) await listener(executor, change);
}
