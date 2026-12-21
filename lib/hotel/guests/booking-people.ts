import { and, desc, eq, ilike, inArray, ne, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { customers, hotelGuests, hotelReservationGuests, hotelReservations } from "@/lib/pg/schema";
import { likeContains } from "../../api/validate";
import { clean, HOTEL_KEYS, mayHotel, requireHotel, type HotelViewer } from "../hotel-access";
import { guestView, type GuestView } from "./guests";

/**
 * HC lane C (D-812, HC-10): who a booking is for, found by name, phone or identity number in the guest register and among
 * the customers at once. A guest comes with their stays (not cancelled), the last departure and VIP; picking one fills the
 * booker (their customer record when they have one) and makes them the first room's primary staying guest. A customer with a
 * guest record is listed once, as the guest. The identity number is searched only with `hotel.guest_ids`. `hotel.reserve`.
 */

export interface BookingGuestHit {
  guest: GuestView;
  stays: number;
  nights: number;
  lastDeparture: string | null;
}

export interface BookingCustomerHit {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
}

export async function findBookingPeople(query: { q?: string }, viewer: HotelViewer): Promise<{ guests: BookingGuestHit[]; customers: BookingCustomerHit[] }> {
  requireHotel(viewer, [HOTEL_KEYS.reserve, HOTEL_KEYS.view]);
  const q = clean(query.q);
  if (q.length < 2) return { guests: [], customers: [] };
  const like = likeContains(q);
  const digits = q.replace(/[\s-]/g, "");
  const byDocument = mayHotel(viewer, HOTEL_KEYS.guestIds) ? [ilike(hotelGuests.idNumber, likeContains(digits || q))] : [];
  const guestRows = await db
    .select({ guest: hotelGuests, customerName: customers.name })
    .from(hotelGuests)
    .leftJoin(customers, eq(customers._id, hotelGuests.customerId))
    .where(and(eq(hotelGuests.status, "active"), or(ilike(hotelGuests.fullName, like), ilike(hotelGuests.phone, like), ilike(hotelGuests.email, like), ...byDocument)!))
    .orderBy(desc(hotelGuests.vip), desc(hotelGuests.updatedAt))
    .limit(10);
  const guestIds = guestRows.map((row) => row.guest._id);
  const stays = guestIds.length
    ? await db
        .select({ guestId: hotelReservationGuests.guestId, nights: hotelReservations.nights, departure: hotelReservations.departure })
        .from(hotelReservationGuests)
        .innerJoin(hotelReservations, eq(hotelReservations._id, hotelReservationGuests.reservationId))
        .where(and(inArray(hotelReservationGuests.guestId, guestIds), eq(hotelReservationGuests.status, "active"), ne(hotelReservations.status, "cancelled")))
    : [];
  const guests: BookingGuestHit[] = guestRows.map((row) => {
    const own = stays.filter((stay) => stay.guestId === row.guest._id);
    return {
      guest: guestView(row.guest, row.customerName ?? null, viewer),
      stays: own.length,
      nights: own.reduce((sum, stay) => sum + stay.nights, 0),
      lastDeparture: own.reduce<string | null>((last, stay) => (!last || stay.departure > last ? stay.departure : last), null),
    };
  });
  const asGuest = new Set(guestRows.map((row) => row.guest.customerId).filter((id): id is string => Boolean(id)));
  const customerRows = await db
    .select({ id: customers._id, name: customers.name, phone: customers.phone, email: customers.email })
    .from(customers)
    .where(and(eq(customers.isActive, true), or(ilike(customers.name, like), ilike(customers.phone, like), ilike(customers.email, like))!))
    .orderBy(customers.name)
    .limit(10);
  return {
    guests,
    customers: customerRows.filter((row) => !asGuest.has(row.id)).map((row) => ({ id: row.id, name: row.name, phone: row.phone ?? null, email: row.email ?? null })),
  };
}
