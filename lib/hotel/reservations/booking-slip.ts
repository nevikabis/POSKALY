import { and, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelAgents, hotelDeposits, hotelReservations, type HotelStayPolicy } from "@/lib/pg/schema";
import { getSettingsLean } from "../../settings/settings-store";
import { HOTEL_READERS, idOrNotFound, requireHotel, round4, type HotelViewer } from "../hotel-access";
import { heldOfDeposit } from "../money/deposit-rules";
import { readReservation, type ReservationView } from "./reservation-views";
import { bookingPolicy } from "./stay-policy";

/**
 * HC lane C (D-812, HC-36): what a booking's confirmation slip shows (printed or saved as PDF from the browser): the shop,
 * the booking (number, dates, rooms and their nights' prices, the booker and staying guests), the agent it came through, the
 * advance taken (deposits on it, less what went back) and the cancellation and no-show policy the booking keeps. SMS and
 * email come later (HC-26). Any hotel reader.
 */
export interface BookingSlip {
  shop: { name: string; phone: string | null; address: string | null };
  reservation: ReservationView;
  agentName: string | null;
  advance: number;
  policy: HotelStayPolicy;
  printedAt: string;
}

export async function bookingSlip(id: string, viewer: HotelViewer): Promise<BookingSlip> {
  requireHotel(viewer, HOTEL_READERS);
  const reservationId = idOrNotFound(id, "Booking not found");
  const reservation = await readReservation(reservationId, viewer);
  const [row] = await db.select().from(hotelReservations).where(eq(hotelReservations._id, reservationId)).limit(1);
  const deposits = await db.select().from(hotelDeposits).where(and(eq(hotelDeposits.reservationId, reservationId)));
  const advance = round4(deposits.filter((deposit) => deposit.status === "held").reduce((sum, deposit) => sum + heldOfDeposit(deposit), 0));
  const [agent] = row?.agentId ? await db.select({ name: hotelAgents.name }).from(hotelAgents).where(eq(hotelAgents._id, row.agentId)).limit(1) : [];
  const general = ((await getSettingsLean()).general ?? {}) as { storeName?: string; storePhone?: string; storeAddress?: string };
  return {
    shop: { name: general.storeName?.trim() || "", phone: general.storePhone?.trim() || null, address: general.storeAddress?.trim() || null },
    reservation,
    agentName: agent?.name ?? null,
    advance,
    policy: await bookingPolicy(db, row ?? { policy: null }),
    printedAt: new Date().toISOString(),
  };
}
