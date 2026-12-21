import { and, eq, gte, inArray, isNull, lte } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelChannelBookings, hotelChannelPayouts, hotelChannels, hotelFolios, hotelMoneyEvents, hotelReservations } from "@/lib/pg/schema";
import { canAccessLocation } from "../../access/scope";
import { ValidationError } from "../../api/errors";
import { daysBetween, failIf, isDay, isId, problemsBag, round4, shopToday } from "../hotel-access";
import { CHANNEL_KEYS, requireChannelKey, type HotelChannelActor } from "./channel-access";
import { reconcileProblems, type ReconcileProblem } from "./channel-rules";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): the channel reconciliation: the channel's bookings (what each message last said) against
 * ours, by arrival in a period (at most 366 days): mismatched dates, amounts and statuses; for prepaid bookings the folio's
 * `ota_prepaid` missing, the OTA's payout missing after the stay or not equal to it; and the payouts that matched no booking.
 * The rules are pure (./channel-rules.ts `reconcileProblems`). `hotel.channels`.
 */

export interface ReconcileRow {
  channelBookingId: string;
  channelId: string;
  channelName: string;
  externalId: string;
  reservationId: string;
  reservationNumber: string | null;
  channel: { arrival: string; departure: string; total: number; status: "active" | "cancelled"; prepaid: boolean; commission: number };
  ours: { arrival: string; departure: string; roomTotal: number; status: string } | null;
  otaPrepaid: number;
  payoutsGross: number;
  problems: ReconcileProblem[];
}

export interface ReconcileReport {
  fromDay: string;
  toDay: string;
  rows: ReconcileRow[];
  matched: number;
  mismatched: number;
  unmatchedPayouts: Array<{ id: string; channelId: string; externalId: string | null; grossAmount: number; commission: number; receivedOn: string; reference: string | null }>;
  totals: { channelTotal: number; ourTotal: number; otaPrepaid: number; payoutsGross: number; commission: number };
}

export async function channelReconciliation(query: { fromDay: string; toDay: string; channelId?: string; onlyProblems?: boolean }, actor: HotelChannelActor): Promise<ReconcileReport> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const { problems, add } = problemsBag();
  if (!isDay(query.fromDay)) add("fromDay", "A day as YYYY-MM-DD");
  if (!isDay(query.toDay)) add("toDay", "A day as YYYY-MM-DD");
  if (query.channelId !== undefined && !isId(query.channelId)) add("channelId", "Pick the connection");
  failIf(problems);
  if (query.toDay < query.fromDay) throw new ValidationError({ toDay: ["On or after the first day"] });
  if (daysBetween(query.fromDay, query.toDay) > 366) throw new ValidationError({ toDay: ["At most 366 days"] });
  const channels = (await db.select().from(hotelChannels).where(query.channelId ? eq(hotelChannels._id, query.channelId.toLowerCase()) : undefined)).filter((row) => canAccessLocation(actor.scope, row.locationId));
  const empty: ReconcileReport = { fromDay: query.fromDay, toDay: query.toDay, rows: [], matched: 0, mismatched: 0, unmatchedPayouts: [], totals: { channelTotal: 0, ourTotal: 0, otaPrepaid: 0, payoutsGross: 0, commission: 0 } };
  if (!channels.length) return empty;
  const channelIds = channels.map((row) => row._id);
  const names = new Map(channels.map((row) => [row._id, row.name]));
  const links = await db
    .select({ link: hotelChannelBookings, ours: hotelReservations })
    .from(hotelChannelBookings)
    .leftJoin(hotelReservations, eq(hotelReservations._id, hotelChannelBookings.reservationId))
    .where(and(inArray(hotelChannelBookings.channelId, channelIds), gte(hotelChannelBookings.channelArrival, query.fromDay), lte(hotelChannelBookings.channelArrival, query.toDay)))
    .limit(5000);
  const reservationIds = links.map((row) => row.link.reservationId);
  const prepaidRows = reservationIds.length
    ? await db
        .select({ reservationId: hotelFolios.reservationId, amount: hotelMoneyEvents.amount })
        .from(hotelMoneyEvents)
        .innerJoin(hotelFolios, eq(hotelFolios._id, hotelMoneyEvents.folioId))
        .where(and(eq(hotelMoneyEvents.kind, "ota_prepaid"), inArray(hotelFolios.reservationId, reservationIds)))
    : [];
  const prepaid = new Map<string, number>();
  for (const row of prepaidRows) if (row.reservationId) prepaid.set(row.reservationId, round4((prepaid.get(row.reservationId) ?? 0) + row.amount));
  const linkIds = links.map((row) => row.link._id);
  const payoutRows = linkIds.length ? await db.select().from(hotelChannelPayouts).where(inArray(hotelChannelPayouts.channelBookingId, linkIds)) : [];
  const payouts = new Map<string, number>();
  for (const row of payoutRows) if (row.channelBookingId) payouts.set(row.channelBookingId, round4((payouts.get(row.channelBookingId) ?? 0) + row.grossAmount));
  const today = await shopToday();
  const rows: ReconcileRow[] = links.map(({ link, ours }) => {
    const channel = { arrival: link.channelArrival, departure: link.channelDeparture, total: link.channelTotal, status: link.status, prepaid: link.prepaid, commission: link.channelCommission };
    const ourSide = ours ? { arrival: ours.arrival, departure: ours.departure, roomTotal: ours.roomTotal, status: ours.status } : null;
    const otaPrepaid = prepaid.get(link.reservationId) ?? 0;
    const payoutsGross = payouts.get(link._id) ?? 0;
    return {
      channelBookingId: link._id,
      channelId: link.channelId,
      channelName: names.get(link.channelId) ?? "",
      externalId: link.externalId,
      reservationId: link.reservationId,
      reservationNumber: ours?.number ?? null,
      channel,
      ours: ourSide,
      otaPrepaid,
      payoutsGross,
      problems: reconcileProblems({ channel, ours: ourSide, otaPrepaid, payoutsGross }, today),
    };
  });
  const unmatched = await db.select().from(hotelChannelPayouts).where(and(inArray(hotelChannelPayouts.channelId, channelIds), isNull(hotelChannelPayouts.channelBookingId))).limit(500);
  const shown = query.onlyProblems ? rows.filter((row) => row.problems.length) : rows;
  return {
    fromDay: query.fromDay,
    toDay: query.toDay,
    rows: shown.sort((a, b) => a.channel.arrival.localeCompare(b.channel.arrival) || a.externalId.localeCompare(b.externalId)),
    matched: rows.filter((row) => !row.problems.length).length,
    mismatched: rows.filter((row) => row.problems.length).length,
    unmatchedPayouts: unmatched.map((row) => ({ id: row._id, channelId: row.channelId, externalId: row.externalId ?? null, grossAmount: row.grossAmount, commission: row.commission, receivedOn: row.receivedOn, reference: row.reference ?? null })),
    totals: {
      channelTotal: round4(rows.reduce((sum, row) => sum + (row.channel.status === "active" ? row.channel.total : 0), 0)),
      ourTotal: round4(rows.reduce((sum, row) => sum + (row.ours && row.ours.status !== "cancelled" && row.ours.status !== "no_show" ? row.ours.roomTotal : 0), 0)),
      otaPrepaid: round4(rows.reduce((sum, row) => sum + row.otaPrepaid, 0)),
      payoutsGross: round4(payoutRows.reduce((sum, row) => sum + row.grossAmount, 0)),
      commission: round4(payoutRows.reduce((sum, row) => sum + row.commission, 0)),
    },
  };
}
