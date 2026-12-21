import { and, asc, eq, gt, inArray, lt, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelFolios, hotelGuests, hotelReservationRooms, hotelReservations, hotelRoomTypes } from "@/lib/pg/schema";
import { hasPermission } from "../../access/permissions";
import { AuthorizationError, ValidationError } from "../../api/errors";
import { isDay, isId, requireBranch, type HotelViewer } from "../hotel-access";
import { readHotelSettings } from "../hotel-settings";
import { readReservation, summaryOf, type ReservationSummary, type ReservationView } from "../reservations/reservation-views";
import { folioCountsOf, foliosOfReservation, inScope, summaryOfFolio, totalsOfFolio, type FolioListRow } from "../folio/folio-store";
import { findDeposits, type DepositView } from "../money/deposits";
import { FRONT_DESK_READERS, requireDesk } from "./front-desk-access";
import { roomKeysOf } from "./room-keys";
import { roomsByLine, shopClock } from "./stay-store";
import { stayTimeQuotes, type StayTimeQuote } from "./stay-time-charges";

/**
 * BT H2 Hotel (D-784): what the front desk reads.
 *
 * - **The boards** of a branch for a day: arrivals (bookings arriving that day, held, confirmed or already in), departures
 *   (leaving that day, in the house or out), and the guests in the house; each row with its rooms (assigned or not), the
 *   primary guests and the folios' count.
 * - **A stay**: the booking (H1's view), its folios with their balances, its deposits, each room's active key, and what an early
 *   check-in (on the arrival day, before check-in) or a late check-out (on the departure day, in the house) would cost now.
 * - **The in-house rooms** of a branch for the till's room charge: the booking's number, its rooms and its guest, readable by
 *   whoever works the till (`pos.access`) as well as the hotel's readers.
 */

export interface DeskRoom {
  lineId: string;
  roomType: string;
  room: { id: string; number: string } | null;
  assigned: boolean;
  guest: string | null;
}

export interface DeskRow extends ReservationSummary {
  rooms: DeskRoom[];
  /** Every room assigned: ready to check in (registration is checked at the check-in). */
  ready: boolean;
  folios: { open: number; billed: number; closed: number };
}

export interface FrontDeskBoard {
  locationId: string;
  day: string;
  arrivals: DeskRow[];
  departures: DeskRow[];
  inHouse: DeskRow[];
}

async function rowsOf(reservations: Array<typeof hotelReservations.$inferSelect>, day: string): Promise<DeskRow[]> {
  if (!reservations.length) return [];
  const ids = reservations.map((row) => row._id);
  const lines = await db
    .select({ line: hotelReservationRooms, typeName: hotelRoomTypes.name, guest: hotelGuests.fullName })
    .from(hotelReservationRooms)
    .innerJoin(hotelRoomTypes, eq(hotelRoomTypes._id, hotelReservationRooms.roomTypeId))
    .leftJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
    .where(and(inArray(hotelReservationRooms.reservationId, ids), eq(hotelReservationRooms.status, "active")))
    .orderBy(asc(hotelReservationRooms.sortOrder));
  const counts = await folioCountsOf(ids);
  const now = new Date();
  const out: DeskRow[] = [];
  for (const reservation of reservations) {
    const rooms = await roomsByLine(db, reservation._id, day < reservation.arrival ? reservation.arrival : day);
    const own = lines.filter((entry) => entry.line.reservationId === reservation._id);
    out.push({
      ...summaryOf(reservation, now),
      rooms: own.map(({ line, typeName, guest }) => {
        const room = rooms.get(line._id);
        return { lineId: line._id, roomType: typeName, room: room && line.roomAssigned ? { id: room._id, number: room.number } : null, assigned: line.roomAssigned, guest: guest ?? null };
      }),
      ready: own.length > 0 && own.every(({ line }) => line.roomAssigned),
      folios: counts.get(reservation._id) ?? { open: 0, billed: 0, closed: 0 },
    });
  }
  return out;
}

/** Hotel port T2 (B11): a booking still confirmed after its arrival day, with nights left: the desk sees it among the arrivals, "Late". */
export function isLateArrival(row: { arrival: string; departure: string; status: string }, day: string): boolean {
  return row.status === "confirmed" && row.arrival < day && row.departure > day;
}

export async function frontDeskBoard(query: { locationId: string; day?: string }, viewer: HotelViewer): Promise<FrontDeskBoard> {
  requireDesk(viewer, FRONT_DESK_READERS);
  if (!isId(query.locationId)) throw new ValidationError({ locationId: ["Pick the branch"] });
  if (query.day !== undefined && !isDay(query.day)) throw new ValidationError({ day: ["A day as YYYY-MM-DD"] });
  const locationId = query.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  const day = query.day ?? (await shopClock()).day;
  const rows = await db
    .select()
    .from(hotelReservations)
    .where(
      and(
        eq(hotelReservations.locationId, locationId),
        or(
          and(eq(hotelReservations.arrival, day), inArray(hotelReservations.status, ["hold", "confirmed", "in_house"])),
          // Hotel port T2 (B11): a late arrival (an earlier arrival day, still confirmed, not in, not a no-show, nights left).
          and(lt(hotelReservations.arrival, day), gt(hotelReservations.departure, day), eq(hotelReservations.status, "confirmed")),
          and(eq(hotelReservations.departure, day), inArray(hotelReservations.status, ["in_house", "checked_out"])),
          eq(hotelReservations.status, "in_house"),
        ),
      ),
    )
    .orderBy(asc(hotelReservations.arrival), asc(hotelReservations.number))
    .limit(600);
  const all = await rowsOf(rows, day);
  return {
    locationId,
    day,
    arrivals: all.filter((row) => (row.arrival === day && ["hold", "confirmed", "in_house"].includes(row.status)) || isLateArrival(row, day)),
    departures: all.filter((row) => row.departure === day && ["in_house", "checked_out"].includes(row.status)),
    inHouse: all.filter((row) => row.status === "in_house"),
  };
}

export interface StayKeyView {
  lineId: string;
  roomNumber: string | null;
  keys: Array<{ id: string; code: string; issuedAt: string }>;
}

export interface StayView {
  reservation: ReservationView;
  today: string;
  folios: FolioListRow[];
  deposits: DepositView[];
  depositHeld: number;
  keys: StayKeyView[];
  /** What an early check-in would cost now (the arrival day, before check-in); null otherwise. */
  early: StayTimeQuote[] | null;
  /** What a late check-out would cost now (the departure day, in the house); null otherwise. */
  late: StayTimeQuote[] | null;
}

export async function readStay(id: string, viewer: HotelViewer): Promise<StayView> {
  requireDesk(viewer, FRONT_DESK_READERS);
  const reservation = await readReservation(id, viewer);
  const clock = await shopClock();
  const folioRows = await foliosOfReservation(db, reservation.id);
  const folios: FolioListRow[] = [];
  for (const folio of folioRows) {
    const totals = await totalsOfFolio(db, folio);
    folios.push({ ...summaryOfFolio(folio, reservation.number), balance: totals.balance, charges: totals.charges });
  }
  const { deposits, heldTotal } = await findDeposits({ reservationId: reservation.id, status: "all" }, viewer);
  const lineIds = reservation.rooms.filter((line) => line.status === "active").map((line) => line.id);
  const keyMap = await roomKeysOf(lineIds);
  const rooms = await roomsByLine(db, reservation.id, clock.day);
  const keys = lineIds.map((lineId) => ({ lineId, roomNumber: rooms.get(lineId)?.number ?? null, keys: (keyMap.get(lineId) ?? []).map((tag) => ({ id: tag.id, code: tag.code, issuedAt: tag.issuedAt })) }));
  let early: StayTimeQuote[] | null = null;
  let late: StayTimeQuote[] | null = null;
  if ((reservation.status === "confirmed" && clock.day === reservation.arrival) || (reservation.status === "in_house" && clock.day === reservation.departure)) {
    const [row] = await db.select().from(hotelReservations).where(eq(hotelReservations._id, reservation.id)).limit(1);
    const settings = await readHotelSettings();
    if (row && reservation.status === "confirmed") early = await stayTimeQuotes(db, row, "early", clock.minute, settings);
    if (row && reservation.status === "in_house") late = await stayTimeQuotes(db, row, "late", clock.minute, settings);
  }
  return { reservation, today: clock.day, folios, deposits, depositHeld: heldTotal, keys, early, late };
}

export interface InHouseRoom {
  reservationId: string;
  number: string;
  guest: string;
  rooms: string[];
  folioId: string | null;
  folioNumber: string | null;
}

/** The branch's in-house stays for the till's room charge (`pos.access` or a hotel reader). */
export async function inHouseRooms(query: { locationId: string }, viewer: HotelViewer): Promise<InHouseRoom[]> {
  const readers: readonly string[] = [...FRONT_DESK_READERS, "pos.access"];
  if (!readers.some((key) => hasPermission(viewer.permissions, key))) {
    const refusal = new AuthorizationError("You do not have permission to do this");
    refusal.details = { permissions: [...readers] };
    throw refusal;
  }
  if (!isId(query.locationId)) throw new ValidationError({ locationId: ["Pick the branch"] });
  const locationId = query.locationId.toLowerCase();
  requireBranch(viewer, locationId);
  const clock = await shopClock();
  const stays = await db.select().from(hotelReservations).where(and(eq(hotelReservations.locationId, locationId), eq(hotelReservations.status, "in_house"), inScope(viewer.scope, hotelReservations.locationId))).orderBy(asc(hotelReservations.number)).limit(500);
  const out: InHouseRoom[] = [];
  for (const stay of stays) {
    const rooms = await roomsByLine(db, stay._id, clock.day);
    const [folio] = await db.select({ id: hotelFolios._id, number: hotelFolios.number }).from(hotelFolios).where(and(eq(hotelFolios.reservationId, stay._id), eq(hotelFolios.kind, "guest"), eq(hotelFolios.status, "open"))).limit(1);
    const [guest] = await db
      .select({ name: hotelGuests.fullName })
      .from(hotelReservationRooms)
      .innerJoin(hotelGuests, eq(hotelGuests._id, hotelReservationRooms.guestId))
      .where(and(eq(hotelReservationRooms.reservationId, stay._id), eq(hotelReservationRooms.status, "active")))
      .orderBy(asc(hotelReservationRooms.sortOrder))
      .limit(1);
    out.push({ reservationId: stay._id, number: stay.number, guest: guest?.name ?? stay.bookerName, rooms: [...new Set([...rooms.values()].map((room) => room.number))], folioId: folio?.id ?? null, folioNumber: folio?.number ?? null });
  }
  return out;
}
