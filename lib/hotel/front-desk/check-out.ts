import { and, eq } from "drizzle-orm";
import { hotelDeposits, hotelFolios, hotelReservations } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { accrueAgentCommissionIn } from "../agents/agent-commissions";
import { addDays, HOTEL_KEYS, requireHotel } from "../hotel-access";
import { readHotelSettings } from "../hotel-settings";
import { setRoomState } from "../rooms/rooms";
import { postRoomNightsIn, retryOnNightLine } from "../folio/folio-charges";
import { folioTotals } from "../folio/folio-rules";
import { bumpOpenFoliosOf, folioLinesOf, folioMoneyOf, foliosOfReservation, nightsNotOnFolio, prepareFolioNumber } from "../folio/folio-store";
import { actorIdOf, FRONT_DESK_KEYS, requireDesk, type HotelActor } from "./front-desk-access";
import { retireRoomKeysIn } from "./room-keys";
import { activeLinesOf, lockStay, roomsByLine, shopClock, stayEvent } from "./stay-store";
import { postStayTimeChargesIn, stayTimeQuotes } from "./stay-time-charges";
import { readStay, type StayView } from "./stay-views";
import { confirmCheckOutMinibar } from "../housekeeping/minibar";
import type { CountedQuantity } from "../housekeeping/minibar-rules";

/**
 * BT H2 Hotel (D-784): check-out, in two steps.
 *
 * 1. **Prepare** (`prepareCheckOut`): on the departure day, every night of the stay not on a folio yet is posted at its posted
 *    amount, and a late check-out is charged by the policy (waived with `hotel.rate_override`). A stay leaving earlier changes
 *    its departure to today first (H1's amend); a stay past its departure is extended first. HC lane D (D-813, HC-14): the
 *    minibar counted for each room (`minibar`) is charged to the folio and taken out of stock once, after the nights.
 * 2. The folios are billed and settled (folio-billing.ts), or their lines moved to a company folio and the rest settled.
 * 3. **Check out** (`checkOut`): every folio of the booking closed (an empty one is closed here, with no sale), no deposit
 *    held; in one transaction the booking `checked_out` (when, by whom), its keys retired (Lane S's `retireTagsOfSubject`), an
 *    event and an audit row; after it commits each room `vacant` and `dirty` through H1's `setRoomState` (housekeeping's turn).
 */

/** POS-162: a day use has no nights, which name the rooms to free here: it would leave its room occupied by nobody. */
function requireOvernight(row: { stayKind: string; number: string }): void {
  if (row.stayKind === "day_use") throw new ConflictError(`${row.number} is a day guest: check them out under Day use at the front desk, or from the room map`);
}

export async function prepareCheckOut(
  reservationId: string,
  input: { version?: number; lateCharge?: "policy" | "waive"; minibar?: Array<{ roomId: string; lines: CountedQuantity[] }> },
  actor: HotelActor,
  options: { now?: Date } = {},
): Promise<StayView> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.frontDesk);
  if (input.lateCharge !== undefined && input.lateCharge !== "policy" && input.lateCharge !== "waive") throw new ValidationError({ lateCharge: ["Policy or waive"] });
  if (input.lateCharge === "waive") requireHotel(viewer, HOTEL_KEYS.rateOverride, "You may not waive a late check-out's charge");
  const now = options.now ?? new Date();
  const clock = await shopClock(now);
  const settings = await readHotelSettings();
  const actorId = actorIdOf(viewer);
  await prepareFolioNumber();
  const id = await withTransaction("hotel.stay.prepareCheckOut", async (tx) => {
    try {
      const row = await lockStay(tx, reservationId, viewer, input.version);
      requireOvernight(row);
      if (row.status !== "in_house") throw new ConflictError(row.status === "checked_out" ? "The guest has checked out" : "The guest is not checked in");
      if (clock.day > row.departure) throw new ConflictError(`The stay ended on ${row.departure}: extend it to today first`);
      // BT hotel test fixes (D-796): a one-night stay may leave on its arrival day (its night is charged, no late charge).
      const leavingOnArrival = clock.day === row.arrival && addDays(row.arrival, 1) === row.departure;
      if (clock.day < row.departure && !leavingOnArrival) throw new ConflictError(`The stay runs to ${row.departure}: change its departure to today first`);
      const nights = await postRoomNightsIn(tx, row, row.departure, actorId);
      let late = 0;
      if (input.lateCharge !== "waive" && !leavingOnArrival) late = await postStayTimeChargesIn(tx, row, "late", await stayTimeQuotes(tx, row, "late", clock.minute, settings), clock.minute, actorId);
      await bumpOpenFoliosOf(tx, row._id);
      await tx.update(hotelReservations).set({ version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
      await audit(actor.audit, { action: "UPDATE", resource: "hotelStay", resourceId: row._id, resourceName: row.number, metadata: { event: "check_out_prepared", nights, late, waived: input.lateCharge === "waive" } }, { tx });
      return row._id;
    } catch (error) {
      retryOnNightLine(error);
    }
  });
  // HC lane D (D-813, HC-14, Q16): the minibar counted at Prepare check-out: each room's count charged and out of stock once
  // (a prepare run again finds the count and posts nothing twice; housekeeping/minibar.ts).
  for (const room of input.minibar ?? []) await confirmCheckOutMinibar(id, { roomId: room.roomId, lines: room.lines }, actor);
  return readStay(id, viewer);
}

export async function checkOut(reservationId: string, input: { version?: number }, actor: HotelActor, options: { now?: Date } = {}): Promise<StayView> {
  const viewer = actor.viewer;
  requireDesk(viewer, FRONT_DESK_KEYS.frontDesk);
  const now = options.now ?? new Date();
  const actorId = actorIdOf(viewer);
  const done = await withTransaction("hotel.stay.checkOut", async (tx) => {
    const row = await lockStay(tx, reservationId, viewer, input.version);
    requireOvernight(row);
    if (row.status !== "in_house") throw new ConflictError(row.status === "checked_out" ? "The guest has checked out" : "The guest is not checked in");
    // Every night on a folio: the check-out was prepared.
    if ((await nightsNotOnFolio(tx, row._id)).length) throw new ConflictError("Some nights are not on a bill yet: choose Take payment (or Prepare check-out) first, then check out");
    const folios = await foliosOfReservation(tx, row._id);
    const unsettled: string[] = [];
    for (const folio of folios) {
      if (folio.status === "closed") continue;
      const [locked] = await tx.select().from(hotelFolios).where(eq(hotelFolios._id, folio._id)).limit(1).for("update");
      const lines = await folioLinesOf(tx, folio._id);
      const totals = folioTotals(lines, await folioMoneyOf(tx, locked!));
      const deposits = await tx.select({ id: hotelDeposits._id }).from(hotelDeposits).where(and(eq(hotelDeposits.folioId, folio._id), eq(hotelDeposits.status, "held"))).limit(1);
      // A folio with nothing left on it (its lines moved to a company folio, or none) is closed here, with no sale.
      if (locked!.status === "open" && Math.abs(totals.charges) < 0.00005 && Math.abs(totals.balance) < 0.00005 && !deposits.length) {
        await tx.update(hotelFolios).set({ status: "closed", closedAt: now, closedBy: actorId, version: locked!.version + 1, updatedAt: now }).where(eq(hotelFolios._id, folio._id));
        continue;
      }
      unsettled.push(folio.number);
    }
    if (unsettled.length) throw new ConflictError(`Settle ${unsettled.length === 1 ? `folio ${unsettled[0]}` : `folios ${unsettled.join(", ")}`} first, or move what a company pays to its folio`, { folios: unsettled });
    const lines = await activeLinesOf(tx, row._id);
    const rooms = await roomsByLine(tx, row._id, addDays(row.departure, -1));
    const keys = await retireRoomKeysIn(tx, lines.map((line) => line._id), "Checked out", viewer);
    await tx.update(hotelReservations).set({ status: "checked_out", checkedOutAt: now, checkedOutBy: actorId, version: row.version + 1, updatedAt: now }).where(eq(hotelReservations._id, row._id));
    await stayEvent(tx, row._id, "checked_out", viewer, { keys, folios: folios.map((folio) => folio.number) });
    // BT H4 (D-788): the booking's agent earns its commission once, posted after commit by the accounting job.
    await accrueAgentCommissionIn(tx, row, (await shopClock(now)).day, actorId);
    await audit(actor.audit, { action: "UPDATE", resource: "hotelStay", resourceId: row._id, resourceName: row.number, metadata: { event: "checked_out", keysRetired: keys } }, { tx });
    return { row, rooms: [...new Map([...rooms.values()].map((room) => [room._id, room])).values()] };
  });
  for (const room of done.rooms) {
    try {
      await setRoomState(room._id, { occupancy: "vacant", housekeeping: "dirty" }, viewer);
    } catch (error) {
      console.error(`[hotel] room ${room.number} was not marked vacant and dirty at ${done.row.number}'s check-out:`, error);
    }
  }
  return readStay(done.row._id, viewer);
}
