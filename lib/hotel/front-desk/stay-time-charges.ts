import { and, eq, inArray } from "drizzle-orm";
import { hotelFolioLines, hotelRoomNights, type HotelReservationRow } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { addDays, round4 } from "../hotel-access";
import type { HotelSettings } from "../hotel-settings";
import { pricingFor, pricingPlanOf } from "../rates/rate-plans";
import { quoteNights } from "../rates/rate-rules";
import { nightsOf } from "../reservations/stay-rules";
import { openLines } from "../folio/folio-rules";
import { chargeFolioFor, insertFolioLine } from "../folio/folio-store";
import { activeLinesOf, roomsByLine } from "./stay-store";
import { stayTimeCharge, timeOfMinutes, type StayTimeCharge, type StayTimeKind } from "./stay-time-rules";

/**
 * BT H2 Hotel (D-784): an early check-in's or a late check-out's charge per staying room, at the plan's price: the night before
 * the arrival (early) or the departure night (late) priced by the room's own plan for its people (rate-plans.ts `pricingFor`,
 * rate-rules.ts `quoteNights`; a typed rate stays the typed rate), of which the policy says how much is owed
 * (stay-time-rules.ts). When the plan no longer sells (archived, its dates passed), the room's average posted night is the
 * price. Posted as a folio line of its own (`early_check_in`, `late_check_out`) on the room's folio, once per room and kind.
 */

export interface StayTimeQuote {
  lineId: string;
  roomNumber: string | null;
  night: string;
  nightPrice: number;
  charge: StayTimeCharge;
}

export async function stayTimeQuotes(executor: Executor, reservation: HotelReservationRow, kind: StayTimeKind, atMinute: number, settings: HotelSettings): Promise<StayTimeQuote[]> {
  const lines = await activeLinesOf(executor, reservation._id);
  const night = kind === "early" ? addDays(reservation.arrival, -1) : reservation.departure;
  const rooms = await roomsByLine(executor, reservation._id, kind === "early" ? reservation.arrival : addDays(reservation.departure, -1));
  const stayNights = nightsOf(reservation.arrival, reservation.departure);
  const policy = kind === "early" ? { graceMinutes: settings.earlyGraceMinutes, percent: settings.earlyPercent, fullNightAt: settings.earlyFullNightBefore } : { graceMinutes: settings.lateGraceMinutes, percent: settings.latePercent, fullNightAt: settings.lateFullNightAfter };
  const out: StayTimeQuote[] = [];
  for (const line of lines) {
    let nightPrice: number;
    try {
      const pricing = await pricingFor(executor, { roomTypeId: line.roomTypeId, ratePlanId: line.ratePlanId ?? null, nightlyRate: line.nightlyRateOverride ?? null, bookerCustomerId: reservation.bookerCustomerId ?? null, nights: stayNights }, "rooms");
      const quote = quoteNights(pricing.plan ? pricingPlanOf(pricing.plan) : null, pricing.prices, [night], settings.weekendNights, { adults: line.adults, children: line.children, extraBeds: line.extraBeds, baseAdults: pricing.type.baseAdults, baseChildren: pricing.type.baseChildren }, line.nightlyRateOverride ?? null);
      nightPrice = quote.total;
    } catch {
      const posted = await executor.select({ amount: hotelRoomNights.amount }).from(hotelRoomNights).where(and(eq(hotelRoomNights.reservationRoomId, line._id), eq(hotelRoomNights.status, "active")));
      nightPrice = posted.length ? round4(posted.reduce((sum, entry) => sum + entry.amount, 0) / posted.length) : 0;
    }
    const standard = kind === "early" ? settings.checkInTime : settings.checkOutTime;
    out.push({ lineId: line._id, roomNumber: rooms.get(line._id)?.number ?? null, night, nightPrice, charge: stayTimeCharge(kind, atMinute, standard, policy, nightPrice) });
  }
  return out;
}

/** Posts the quotes owing money, once per staying room and kind, inside the caller's transaction. Answers what was posted. */
export async function postStayTimeChargesIn(tx: Tx, reservation: HotelReservationRow, kind: StayTimeKind, quotes: readonly StayTimeQuote[], atMinute: number, actorId: string | null): Promise<number> {
  const lineKind = kind === "early" ? "early_check_in" : "late_check_out";
  const existing = await tx.select().from(hotelFolioLines).where(and(eq(hotelFolioLines.reservationId, reservation._id), inArray(hotelFolioLines.kind, [lineKind])));
  const already = new Set(openLines(existing).map((line) => line.description));
  let total = 0;
  for (const quote of quotes) {
    if (!(quote.charge.amount > 0)) continue;
    const words = kind === "early" ? "Early check-in" : "Late check-out";
    const description = `${words} · ${quote.roomNumber ? `Room ${quote.roomNumber}` : "Room"} · ${timeOfMinutes(atMinute)} (${quote.charge.percent}% of a night)`;
    if ([...already].some((text) => text.startsWith(`${words} · ${quote.roomNumber ? `Room ${quote.roomNumber}` : "Room"} ·`))) continue;
    const folio = await chargeFolioFor(tx, reservation, quote.lineId, lineKind, actorId);
    await insertFolioLine(tx, { folioId: folio._id, reservationId: reservation._id, kind: lineKind, description, night: quote.night, quantity: 1, unitPrice: quote.charge.amount, amount: quote.charge.amount, reason: `${quote.charge.minutes} minutes`, postedBy: actorId });
    total = round4(total + quote.charge.amount);
  }
  return total;
}
