import { eq, inArray } from "drizzle-orm";
import { hotelGuests, hotelReservations } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import type { TagView } from "../../tags/tags";
import { HOTEL_KEYS, requireHotel } from "../hotel-access";
import { readHotelSettings } from "../hotel-settings";
import { setRoomState } from "../rooms/rooms";
import { bumpOpenFoliosOf, guestFolioIn, prepareFolioNumber } from "../folio/folio-store";
import { actorIdOf, FRONT_DESK_KEYS, requireDesk, type HotelActor } from "./front-desk-access";
import { readStay, type StayView } from "./stay-views";
import { issueRoomKeys } from "./room-keys";
import { activeLinesOf, lockStay, roomsByLine, shopClock, stayEvent } from "./stay-store";
import { postStayTimeChargesIn, stayTimeQuotes } from "./stay-time-charges";

/**
 * BT H2 Hotel (D-784): check-in.
 *
 * A confirmed booking, from its arrival day to the day before its departure, whose every room is assigned (H1's
 * `assignReservationRoom`: a type booking's rooms are placeholders until then) and whose every room has its primary guest
 * registered with an identity document (H1's guest register; writing the document takes `hotel.guest_ids`). Tonight's rooms
 * may not be out of order or still occupied; a dirty room is refused unless the desk accepts it (`acceptDirty`).
 *
 * In one transaction: the booking `in_house` (checked in when, by whom; the version bumped), its guest folio opened, an early
 * check-in charged by the policy (the desk may waive it with `hotel.rate_override`), an event and an audit row. After it
 * commits: each room `occupied` through H1's `setRoomState`, and a key per room issued through Lane S's tags (room-keys.ts).
 * A deposit is taken beside it (money/deposits.ts).
 */

export interface CheckInInput {
  version?: number;
  /** `policy` (the default): charge an early arrival as the hotel settings say; `waive`: no charge (`hotel.rate_override`). */
  earlyCharge?: "policy" | "waive";
  /** Check in to a room still marked dirty. */
  acceptDirty?: boolean;
}

export interface CheckInResult {
  stay: StayView;
  keys: TagView[];
}

export async function checkIn(reservationId: string, input: CheckInInput, actor: HotelActor, options: { now?: Date } = {}): Promise<CheckInResult> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.frontDesk);
  if (input.earlyCharge !== undefined && input.earlyCharge !== "policy" && input.earlyCharge !== "waive") throw new ValidationError({ earlyCharge: ["Policy or waive"] });
  if (input.earlyCharge === "waive") requireHotel(viewer, HOTEL_KEYS.rateOverride, "You may not waive an early check-in's charge");
  const now = options.now ?? new Date();
  const clock = await shopClock(now);
  const settings = await readHotelSettings();
  await prepareFolioNumber();
  const actorId = actorIdOf(viewer);
  const done = await withTransaction("hotel.stay.checkIn", async (tx) => {
    const row = await lockStay(tx, reservationId, viewer, input.version);
    if (row.status === "hold") throw new ConflictError("Confirm the hold first");
    if (row.status === "in_house") throw new ConflictError("The guest is checked in already");
    if (row.status !== "confirmed") throw new ConflictError(`This booking is ${row.status.replace("_", " ")}`);
    if (clock.day < row.arrival) throw new ConflictError(`The stay starts on ${row.arrival}: change its arrival to check in today`);
    if (clock.day >= row.departure) throw new ConflictError(`The stay ended on ${row.departure}`);
    const lines = await activeLinesOf(tx, row._id);
    if (!lines.length) throw new ConflictError("This booking has no room");
    if (lines.some((line) => !line.roomAssigned)) throw new ValidationError({ rooms: ["Assign a room to every room of the booking first"] });
    const rooms = await roomsByLine(tx, row._id, clock.day);
    const problems: Record<string, string[]> = {};
    const add = (field: string, message: string) => (problems[field] ??= []).push(message);
    for (const line of lines) {
      const room = rooms.get(line._id);
      if (!room) {
        add("rooms", "A room of the booking holds no night");
        continue;
      }
      if (room.outOfOrder && (!room.outOfOrderFrom || room.outOfOrderFrom <= clock.day) && (!room.outOfOrderUntil || room.outOfOrderUntil > clock.day)) throw new ConflictError(`Room ${room.number} is out of order: move the guest to another room`);
      if (room.occupancy === "occupied") throw new ConflictError(`Room ${room.number} is still occupied`);
      if (room.housekeeping === "dirty" && input.acceptDirty !== true) add("acceptDirty", `Room ${room.number} is not cleaned yet`);
    }
    const guestIds = lines.map((line) => line.guestId).filter((id): id is string => Boolean(id));
    const guests = guestIds.length ? await tx.select({ id: hotelGuests._id, idNumber: hotelGuests.idNumber, idExpiry: hotelGuests.idExpiry, status: hotelGuests.status }).from(hotelGuests).where(inArray(hotelGuests._id, guestIds)) : [];
    for (const line of lines) {
      const guest = guests.find((entry) => entry.id === line.guestId);
      const number = rooms.get(line._id)?.number;
      if (!guest || guest.status !== "active" || !guest.idNumber) add("guests", `${number ? `Room ${number}` : "A room"} needs its guest registered with an identity document`);
      // BT hotel test fixes (D-796): an expired document does not register a guest.
      else if (guest.idExpiry && guest.idExpiry < clock.day) add("guests", `${number ? `Room ${number}` : "A room"}: the guest's identity document expired on ${guest.idExpiry}`);
    }
    if (Object.keys(problems).length) throw new ValidationError(problems);
    const folio = await guestFolioIn(tx, row, actorId);
    let early = 0;
    if (clock.day === row.arrival && input.earlyCharge !== "waive") {
      early = await postStayTimeChargesIn(tx, row, "early", await stayTimeQuotes(tx, row, "early", clock.minute, settings), clock.minute, actorId);
    }
    await bumpOpenFoliosOf(tx, row._id);
    await tx.update(hotelReservations).set({ status: "in_house", checkedInAt: now, checkedInBy: actorId, version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await stayEvent(tx, row._id, "checked_in", viewer, { folio: folio.number, early, waived: input.earlyCharge === "waive", rooms: lines.length });
    await audit(actor.audit, { action: "UPDATE", resource: "hotelStay", resourceId: row._id, resourceName: row.number, metadata: { event: "checked_in", folio: folio.number, early, waived: input.earlyCharge === "waive" } }, { tx });
    return { row, rooms: lines.map((line) => ({ lineId: line._id, room: rooms.get(line._id) ?? null })) };
  });
  // After the commit: the rooms occupied (H1's room status) and their keys (Lane S's tags), each in its own transaction.
  for (const { room } of done.rooms) {
    if (!room) continue;
    try {
      await setRoomState(room._id, { occupancy: "occupied" }, viewer);
    } catch (error) {
      console.error(`[hotel] room ${room.number} was not marked occupied at ${done.row.number}'s check-in:`, error);
    }
  }
  let keys: TagView[] = [];
  try {
    keys = await issueRoomKeys(done.row, done.rooms.map(({ lineId, room }) => ({ lineId, roomNumber: room?.number ?? null })), viewer);
  } catch (error) {
    console.error(`[hotel] the room keys of ${done.row.number} were not issued:`, error);
  }
  return { stay: await readStay(done.row._id, viewer), keys };
}
