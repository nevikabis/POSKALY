/**
 * BT Wave 3 Lane H6 (D-790): the till's Room charge lookup, pure (room-charge-slot.tsx and its test): the branch's in-house
 * stays (`GET /api/v1/hotel/in-house`) found by a room number or a booking number as the cashier types.
 */

export interface InHouseStay {
  reservationId: string;
  number: string;
  guest: string;
  rooms: string[];
  folioId: string | null;
  folioNumber: string | null;
}

const norm = (value: string) => value.trim().toLowerCase();

/** The stays whose room, booking number or guest starts with (or holds) the text; all of them for no text. */
export function matchInHouse(stays: readonly InHouseStay[], text: string): InHouseStay[] {
  const q = norm(text);
  if (!q) return [...stays];
  const starts = stays.filter((stay) => stay.rooms.some((room) => norm(room).startsWith(q)) || norm(stay.number).startsWith(q));
  const holds = stays.filter((stay) => !starts.includes(stay) && (norm(stay.guest).includes(q) || norm(stay.number).includes(q)));
  return [...starts, ...holds];
}

/** The one stay a typed room or booking number names exactly, or null. */
export function exactInHouse(stays: readonly InHouseStay[], text: string): InHouseStay | null {
  const q = norm(text);
  if (!q) return null;
  const found = stays.filter((stay) => stay.rooms.some((room) => norm(room) === q) || norm(stay.number) === q);
  return found.length === 1 ? found[0]! : null;
}

/** Whether the till offers Room charge: the hotel's type feature on and the till online. */
export function offersRoomCharge(features: readonly string[] | null | undefined, isOffline: boolean): boolean {
  return !isOffline && Boolean(features?.includes("hotel.pms"));
}
