import { and, asc, eq } from "drizzle-orm";
import { hotelReservationEvents, hotelReservationRooms, hotelReservations, hotelRoomNights, hotelRooms, type HotelEventKind, type HotelReservationRow, type HotelRoomRow } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { businessDay, businessMinuteOfDay, resolveTimeZone } from "../../dates/business-time";
import { getSettingsLean } from "../../settings/settings-store";
import { idOrNotFound, wholeIn, type HotelViewer } from "../hotel-access";
import { actorIdOf } from "./front-desk-access";

/** BT H2 Hotel (D-784): what the front desk's services share: the stay locked, its rooms tonight, the shop's clock. */

/** The booking locked for a desk write: the branch checked (404), its `version` when sent (409 when stale). */
export async function lockStay(tx: Tx, id: string, viewer: HotelViewer, version?: number): Promise<HotelReservationRow> {
  const reservationId = idOrNotFound(id, "Booking not found");
  if (version !== undefined && !wholeIn(version, 1, 2_000_000_000)) throw new ValidationError({ version: ["The booking's version"] });
  const [row] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, reservationId)).limit(1).for("update");
  if (!row || !canAccessLocation(viewer.scope, row.locationId)) throw new NotFoundError("Booking not found");
  if (version !== undefined && version !== row.version) throw new ConflictError("This booking was changed meanwhile: open it again", { version: row.version });
  return row;
}

export async function stayEvent(tx: Tx, reservationId: string, kind: HotelEventKind, viewer: HotelViewer, detail: Record<string, unknown> = {}): Promise<void> {
  await tx.insert(hotelReservationEvents).values({ reservationId, kind, detail, actorId: actorIdOf(viewer) });
}

export async function activeLinesOf(executor: Executor, reservationId: string) {
  return (await executor.select().from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, reservationId)).orderBy(asc(hotelReservationRooms.sortOrder), asc(hotelReservationRooms.createdAt))).filter((line) => line.status === "active");
}

/**
 * The room each staying room sleeps in on a night (its active night of that day), else on its latest active night: by the
 * booking's room line. Internal.
 */
export async function roomsByLine(executor: Executor, reservationId: string, night: string): Promise<Map<string, HotelRoomRow>> {
  const rows = await executor
    .select({ lineId: hotelRoomNights.reservationRoomId, night: hotelRoomNights.night, room: hotelRooms })
    .from(hotelRoomNights)
    .innerJoin(hotelRooms, eq(hotelRooms._id, hotelRoomNights.roomId))
    .where(and(eq(hotelRoomNights.reservationId, reservationId), eq(hotelRoomNights.status, "active")))
    .orderBy(asc(hotelRoomNights.night));
  const byLine = new Map<string, typeof rows>();
  for (const row of rows) byLine.set(row.lineId, [...(byLine.get(row.lineId) ?? []), row]);
  const out = new Map<string, HotelRoomRow>();
  for (const [lineId, nights] of byLine) {
    // The night asked; else the latest night before it; else the first night (the rows are in night order).
    const pick = nights.find((entry) => entry.night === night) ?? [...nights].reverse().find((entry) => entry.night < night) ?? nights[0]!;
    out.set(lineId, pick.room);
  }
  return out;
}

/** The shop's day and minute of the day now (its time zone). */
export async function shopClock(at: Date = new Date()): Promise<{ day: string; minute: number; timeZone: string }> {
  const timeZone = resolveTimeZone((await getSettingsLean()).general?.timezone);
  return { day: businessDay(at, timeZone), minute: businessMinuteOfDay(at, timeZone), timeZone };
}
