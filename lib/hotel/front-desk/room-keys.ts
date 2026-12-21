import { and, desc, eq } from "drizzle-orm";
import { hotelGuests, hotelReservationRooms, hotelReservations, hotelRoomNights, hotelRooms } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { registerTagSubject } from "../../tags/tag-subjects";
import { issueTags, reissueTag, retireTagsOfSubject, tagsOfSubject, tagsOn, type TagView } from "../../tags/tags";
import type { HotelViewer } from "../hotel-access";

/**
 * BT H2 Hotel (D-784): a room key per staying room, through Lane S's tag registry (core/tags; called, never edited). The tag's
 * kind is `room_key` (numbered RK-…), its subject `room_booking`, the room of the booking (`hotel_reservation_rooms`), so one
 * active key per staying room (Lane S's `tags_active_subject_key`). Keys are issued at check-in while the shop's tags are on
 * (Settings → Inventory; a hotel starts with them on), reissued when the room moves during the stay (the card is encoded
 * again), and retired at check-out inside its transaction. A scan of a key answers the stay (the reader below).
 */
export const ROOM_KEY_SUBJECT = "room_booking";

/** The room a booking's room sleeps in now: its latest active night's. Internal. */
async function currentRoomOf(executor: Executor, lineId: string): Promise<{ id: string; number: string } | null> {
  const [night] = await executor
    .select({ id: hotelRooms._id, number: hotelRooms.number })
    .from(hotelRoomNights)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
    .where(and(eq(hotelRoomNights.reservationRoomId, lineId), eq(hotelRoomNights.status, "active")))
    .orderBy(desc(hotelRoomNights.night))
    .limit(1);
  return night ?? null;
}

// The scan of a room key: the stay, its room now, its guest and nights.
registerTagSubject(ROOM_KEY_SUBJECT, async (id, executor) => {
  const [row] = await executor
    .select({ line: hotelReservationRooms, reservation: hotelReservations, guest: hotelGuests.fullName })
    .from(hotelReservationRooms)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelReservationRooms.reservationId))
    .leftJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
    .where(eq(hotelReservationRooms._id, id))
    .limit(1);
  if (!row) return null;
  const room = await currentRoomOf(executor, id);
  return {
    type: ROOM_KEY_SUBJECT,
    id,
    label: `${room ? `Room ${room.number}` : "Room"} · ${row.reservation.number}`,
    detail: `${row.guest ?? row.reservation.bookerName} · ${row.reservation.arrival} → ${row.reservation.departure}`,
    status: row.reservation.status,
    locationId: row.reservation.locationId,
    href: `/hotel/front-desk?stay=${row.reservation._id}`,
    customerId: row.reservation.bookerCustomerId ?? null,
  };
});

const tagActorOf = (viewer: HotelViewer) => ({ userId: viewer.userId, scope: viewer.scope });

/**
 * Issues a key for each staying room that has no active one (after the check-in committed: the tag registry runs its own
 * transaction). None while the shop's tags are off. Answers the keys issued.
 */
export async function issueRoomKeys(reservation: { number: string; locationId: string }, rooms: ReadonlyArray<{ lineId: string; roomNumber: string | null }>, viewer: HotelViewer): Promise<TagView[]> {
  if (!rooms.length || !(await tagsOn())) return [];
  const wanted: Array<{ lineId: string; roomNumber: string | null }> = [];
  for (const room of rooms) {
    const held = await tagsOfSubject(ROOM_KEY_SUBJECT, room.lineId);
    if (!held.some((tag) => tag.status === "active" && tag.kind === "room_key")) wanted.push(room);
  }
  if (!wanted.length) return [];
  return issueTags(
    wanted.map((room) => ({
      kind: "room_key" as const,
      subjectType: ROOM_KEY_SUBJECT,
      subjectId: room.lineId,
      subjectLabel: `${room.roomNumber ? `Room ${room.roomNumber}` : "Room"} · ${reservation.number}`,
      locationId: reservation.locationId,
    })),
    tagActorOf(viewer),
  );
}

/** Retires every active key of the staying rooms, inside the caller's transaction (check-out). Answers how many. */
export async function retireRoomKeysIn(tx: Tx, lineIds: readonly string[], reason: string, viewer: HotelViewer): Promise<number> {
  let count = 0;
  for (const lineId of lineIds) count += await retireTagsOfSubject(ROOM_KEY_SUBJECT, lineId, reason, tagActorOf(viewer), tx);
  return count;
}

/** The active keys of each staying room (the stay's view). */
export async function roomKeysOf(lineIds: readonly string[]): Promise<Map<string, TagView[]>> {
  const out = new Map<string, TagView[]>();
  for (const lineId of lineIds) out.set(lineId, (await tagsOfSubject(ROOM_KEY_SUBJECT, lineId)).filter((tag) => tag.status === "active"));
  return out;
}

/** A room moved during the stay: its active key is reissued (a new code for the new door). Answers the new key, if any. */
export async function reissueRoomKey(lineId: string, roomNumber: string, viewer: HotelViewer): Promise<TagView | null> {
  if (!(await tagsOn())) return null;
  const active = (await tagsOfSubject(ROOM_KEY_SUBJECT, lineId)).find((tag) => tag.status === "active" && tag.kind === "room_key");
  if (!active) return null;
  // BT hotel test fixes (D-796): the new card names the new door, not the one the guest left.
  const booking = (active.subjectLabel ?? "").split(" · ").slice(1).join(" · ");
  return reissueTag(active.id, { reason: `Moved to room ${roomNumber}`, subjectLabel: `Room ${roomNumber}${booking ? ` · ${booking}` : ""}` }, tagActorOf(viewer));
}
