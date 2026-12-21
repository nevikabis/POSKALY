import { and, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelReservations, hotelRooms } from "@/lib/pg/schema";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import type { TagView } from "../../tags/tags";
import { idOrNotFound, isId } from "../hotel-access";
import { assignReservationRoom } from "../reservations/reservations";
import { setRoomState } from "../rooms/rooms";
import { FRONT_DESK_KEYS, requireDesk, type HotelActor } from "./front-desk-access";
import { reissueRoomKey } from "./room-keys";
import { roomsByLine, shopClock } from "./stay-store";
import { readStay, type StayView } from "./stay-views";

/**
 * BT H2 Hotel (D-784): a room move during the stay. H1's `assignReservationRoom` moves the staying room's nights from tonight on
 * into the new room at their posted rates (an upgrade keeps the rate; the nights slept stay where they were, and so do their
 * folio lines). After it: the old room `vacant` and `dirty`, the new one `occupied` (H1's `setRoomState`), and the room's key
 * reissued for the new door (Lane S's tags).
 */
export async function moveRoom(reservationId: string, lineId: string, input: { roomId: string; version?: number; reason?: string | null; acceptDirty?: boolean }, actor: HotelActor): Promise<{ stay: StayView; key: TagView | null }> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.frontDesk);
  if (!isId(input.roomId)) throw new ValidationError({ roomId: ["Pick the room"] });
  const id = idOrNotFound(reservationId, "Booking not found");
  const line = idOrNotFound(lineId, "Room of the booking not found");
  const [row] = await db.select().from(hotelReservations).where(eq(hotelReservations._id, id)).limit(1);
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Booking not found");
  if (row.status !== "in_house") throw new ConflictError("Only an in-house guest is moved: assign the room on the booking instead");
  // Hotel port T2 (B13): as at check-in, a room not cleaned yet is taken only when the desk says that is fine.
  const [target] = await db.select({ number: hotelRooms.number, housekeeping: hotelRooms.housekeeping }).from(hotelRooms).where(and(eq(hotelRooms._id, input.roomId.toLowerCase()), eq(hotelRooms.locationId, row.locationId))).limit(1);
  if (target?.housekeeping === "dirty" && input.acceptDirty !== true) throw new ValidationError({ acceptDirty: [`Room ${target.number} is not cleaned yet`] });
  const clock = await shopClock();
  const before = (await roomsByLine(db, id, clock.day)).get(line) ?? null;
  // HC lane C (D-812, HC-15): the move's reason goes in the booking's history and the activity log.
  const view = await assignReservationRoom(id, line, { roomId: input.roomId, version: input.version, reason: input.reason ?? null }, viewer);
  const after = (await roomsByLine(db, id, clock.day)).get(line) ?? null;
  if (before && after && before._id !== after._id) {
    try {
      await setRoomState(before._id, { occupancy: "vacant", housekeeping: "dirty" }, viewer);
      await setRoomState(after._id, { occupancy: "occupied" }, viewer);
    } catch (error) {
      console.error(`[hotel] the rooms of ${view.number}'s move were not marked:`, error);
    }
  }
  let key: TagView | null = null;
  if (after) {
    try {
      key = await reissueRoomKey(line, after.number, viewer);
    } catch (error) {
      console.error(`[hotel] the key of ${view.number}'s room was not reissued:`, error);
    }
  }
  await audit(actor.audit, { action: "UPDATE", resource: "hotelStay", resourceId: id, resourceName: view.number, metadata: { event: "room_moved", from: before?.number ?? null, to: after?.number ?? null, reason: input.reason ?? null } });
  return { stay: await readStay(id, viewer), key };
}
