import type * as z from "zod";
import type { roomMapGetContract } from "@/lib/hotel/contracts/hotel";
import { BedDouble } from "@/components/icons/filled/bed-double";
import { CircleCheck } from "@/components/icons/filled/circle-check";
import { CalendarCheck } from "@/components/icons/i/calendar-check";
import { LogOut } from "@/components/icons/i/log-out";
import { SprayCan } from "@/components/icons/i/spray-can";
import { Wrench } from "@/components/icons/i/wrench";
import type { LucideIcon } from "@/components/icons/types";
import type { HotelCan } from "@/lib/hotel/hotel-sections";
import type { TableStateKey } from "@/lib/status-registry";

/** D-820 (POS-097): the room map's shapes as the API answers them, how each state looks, and what a member may do with a room. */

// posify port: the contract's own response schema (posmic read it from its generated OpenAPI client).
export type RoomMap = z.output<typeof roomMapGetContract.response>;
export type RoomMapRoom = RoomMap["rooms"][number];
export type RoomMapFloor = RoomMap["floors"][number];
export type RoomState = RoomMapRoom["state"];

/** The states in the order of a room's day: the legend and the phone's list follow it. */
export const ROOM_STATES = ["free", "booked", "occupied", "due_out", "dirty", "out_of_order"] as const satisfies readonly RoomState[];

/**
 * A state's icon and colours: the restaurant floor's own six (`TABLE_STATE_CLASSES`), so the two maps of the till look alike. Kept
 * here and not in the status registry, which every shop's till loads at once: the map is loaded by a hotel alone.
 */
export const ROOM_STATE_LOOK: Readonly<Record<RoomState, { colour: TableStateKey; icon: LucideIcon }>> = {
  free: { colour: "free", icon: CircleCheck },
  booked: { colour: "ready", icon: CalendarCheck },
  occupied: { colour: "seated", icon: BedDouble },
  due_out: { colour: "ordering", icon: LogOut },
  dirty: { colour: "served", icon: SprayCan },
  out_of_order: { colour: "clearing", icon: Wrench },
};

/** The booking a room speaks of: the guests in it, else the one still to arrive. */
export const bookingOfRoom = (room: RoomMapRoom) => room.stay ?? room.arrival;

export const ROOM_ACTIONS = ["book", "checkIn", "openBooking", "openBill", "addCharge", "chargeFromTill", "checkOut", "openStay", "markClean", "backInService"] as const;
export type RoomAction = (typeof ROOM_ACTIONS)[number];

/**
 * What the member may do with a room now, the main step first. A dirty room is cleaned before it is given out, so Mark clean is the
 * only step that moves it on; the booking that waits for it can still be opened. The server decides again on every one.
 */
export function roomActions(room: RoomMapRoom, can: HotelCan, atTill: boolean): RoomAction[] {
  const clean = can.reserve || can.setup || can.housekeeping;
  const steps: Array<[RoomAction, boolean]> = [];
  if (room.state === "free") steps.push(["book", can.reserve]);
  // A hold is confirmed on the booking before its guest can be checked in.
  else if (room.state === "booked") steps.push(["checkIn", can.frontDesk && !room.arrival?.hold], ["openBooking", room.arrival !== null]);
  else if (room.state === "dirty") steps.push(["markClean", clean], ["openBooking", room.arrival !== null]);
  else if (room.state === "out_of_order") steps.push(["backInService", can.setup]);
  else if (room.stay) {
    const folio = can.folio ? room.stay.folio : null;
    const bill: Array<[RoomAction, boolean]> = [["openBill", folio !== null], ["addCharge", folio?.status === "open"], ["chargeFromTill", atTill]];
    const checkOut: [RoomAction, boolean] = ["checkOut", can.frontDesk];
    steps.push(...(room.state === "due_out" ? [checkOut, ...bill] : [...bill, checkOut]));
    // A day use is kept on its booking: it has no nights, so no stay to prepare or move.
    steps.push([room.stay.stayKind === "day_use" ? "openBooking" : "openStay", true], ["markClean", room.housekeeping === "dirty" && clean]);
  }
  return steps.flatMap(([action, allowed]) => (allowed ? [action] : []));
}
