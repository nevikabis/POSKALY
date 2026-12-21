import { and, desc, eq, lt } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelChannelBookings, hotelChannelMessages, hotelChannelReviews, hotelChannels, hotelReservations, type HotelChannelReviewStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, uniqueViolationConstraint, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { clean, idOrNotFound, isId, textOrNull } from "../hotel-access";
import { actorIdOf, auditOf, CHANNEL_KEYS, requireChannelKey, type HotelChannelActor } from "./channel-access";
import { applyInbound } from "./inbound";
import type { InboundReservation } from "./providers/types";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): the inbound review queue: a channel booking that did not fit (no room left, a code not
 * mapped, rooms changed at the channel, a guest in the house cancelled there) waits here with its reason and the message it
 * came in. Staff:
 *
 * - **try again** (after freeing a room or mapping the code): the kept message goes through the same path as the webhook's
 *   (H1's services, inside their transaction); done, the review is resolved with the booking; refused, it stays open with the
 *   new reason (409);
 * - **link** a booking they made by hand: the external reservation is linked to it (reconciliation, later messages);
 * - **dismiss** with a note (the channel was told by other means).
 *
 * `hotel.channels`; another branch's connection's review is 404.
 */

export interface ReviewView {
  id: string;
  channelId: string;
  channelName: string;
  externalId: string;
  action: "new" | "modify" | "cancel";
  reason: string;
  status: HotelChannelReviewStatus;
  reservationId: string | null;
  reservationNumber: string | null;
  message: { arrival: string; departure: string; guest: string; rooms: number; total: number; version: string };
  note: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

async function reviewsWhere(condition: ReturnType<typeof and>, actor: HotelChannelActor, limit = 100): Promise<ReviewView[]> {
  const rows = await db
    .select({ review: hotelChannelReviews, channel: hotelChannels, payload: hotelChannelMessages.payload, version: hotelChannelMessages.externalVersion, number: hotelReservations.number })
    .from(hotelChannelReviews)
    .innerJoin(hotelChannels, eq(hotelChannels._id, hotelChannelReviews.channelId))
    .innerJoin(hotelChannelMessages, eq(hotelChannelMessages._id, hotelChannelReviews.messageId))
    .leftJoin(hotelReservations, eq(hotelReservations._id, hotelChannelReviews.reservationId))
    .where(condition)
    .orderBy(desc(hotelChannelReviews.createdAt), desc(hotelChannelReviews._id))
    .limit(limit);
  return rows
    .filter((row) => canAccessLocation(actor.scope, row.channel.locationId))
    .map((row) => {
      const message = row.payload as unknown as InboundReservation;
      return {
        id: row.review._id,
        channelId: row.channel._id,
        channelName: row.channel.name,
        externalId: row.review.externalId,
        action: row.review.action,
        reason: row.review.reason,
        status: row.review.status,
        reservationId: row.review.reservationId ?? null,
        reservationNumber: row.number ?? null,
        message: { arrival: message.arrival, departure: message.departure, guest: message.guest?.name ?? "", rooms: message.rooms?.length ?? 0, total: Number(message.total ?? 0), version: row.version },
        note: row.review.note ?? null,
        createdAt: row.review.createdAt.toISOString(),
        resolvedAt: row.review.resolvedAt?.toISOString() ?? null,
      };
    });
}

export async function findReviews(query: { channelId?: string; status?: HotelChannelReviewStatus; before?: string }, actor: HotelChannelActor): Promise<ReviewView[]> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  return reviewsWhere(
    and(
      eq(hotelChannelReviews.status, query.status ?? "open"),
      query.channelId && isId(query.channelId) ? eq(hotelChannelReviews.channelId, query.channelId.toLowerCase()) : undefined,
      query.before && isId(query.before) ? lt(hotelChannelReviews._id, query.before.toLowerCase()) : undefined,
    ),
    actor,
  );
}

export async function readReview(id: string, actor: HotelChannelActor): Promise<ReviewView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const [view] = await reviewsWhere(and(eq(hotelChannelReviews._id, idOrNotFound(id, "Review not found"))), actor, 1);
  if (!view) throw new NotFoundError("Review not found");
  return view;
}

async function openReview(id: string, actor: HotelChannelActor) {
  const reviewId = idOrNotFound(id, "Review not found");
  const [row] = await db
    .select({ review: hotelChannelReviews, channel: hotelChannels, payload: hotelChannelMessages.payload })
    .from(hotelChannelReviews)
    .innerJoin(hotelChannels, eq(hotelChannels._id, hotelChannelReviews.channelId))
    .innerJoin(hotelChannelMessages, eq(hotelChannelMessages._id, hotelChannelReviews.messageId))
    .where(eq(hotelChannelReviews._id, reviewId))
    .limit(1);
  if (!row || !canAccessLocation(actor.scope, row.channel.locationId)) throw new NotFoundError("Review not found");
  if (row.review.status !== "open") throw new ConflictError(row.review.status === "resolved" ? "This review is resolved" : "This review was dismissed");
  return row;
}

/** Runs the kept message again: resolved with the booking, or refused (409) with the new reason, the review left open. */
export async function retryReview(id: string, actor: HotelChannelActor): Promise<ReviewView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const row = await openReview(id, actor);
  const message = row.payload as unknown as InboundReservation;
  await applyInbound(row.channel, message, { kind: "review", reviewId: row.review._id, actorId: actorIdOf(actor) });
  await audit(auditOf(actor), { action: "UPDATE", resource: "hotelChannel", resourceId: row.channel._id, resourceName: row.channel.name, metadata: { event: "review_retried", reviewId: row.review._id, externalId: row.review.externalId } });
  return readReview(row.review._id, actor);
}

/** Links a booking made by hand to the external reservation and resolves the review. */
export async function linkReview(id: string, input: { reservationId: string; note?: string | null }, actor: HotelChannelActor): Promise<ReviewView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  if (!isId(input.reservationId)) throw new ValidationError({ reservationId: ["Pick the booking"] });
  if (clean(input.note).length > 500) throw new ValidationError({ note: ["At most 500 characters"] });
  const row = await openReview(id, actor);
  const message = row.payload as unknown as InboundReservation;
  const reservationId = input.reservationId.toLowerCase();
  try {
    await withTransaction("hotel.channel.review.link", async (tx) => {
      const [booking] = await tx.select().from(hotelReservations).where(eq(hotelReservations._id, reservationId)).limit(1);
      if (!booking || !canAccessLocation(actor.scope, booking.locationId)) throw new ValidationError({ reservationId: ["Booking not found"] });
      const [existing] = await tx.select().from(hotelChannelBookings).where(and(eq(hotelChannelBookings.channelId, row.channel._id), eq(hotelChannelBookings.externalId, row.review.externalId))).limit(1);
      if (existing && existing.reservationId !== reservationId) throw new ConflictError(`This reservation is linked to another booking already`);
      if (!existing) {
        await tx.insert(hotelChannelBookings).values({
          channelId: row.channel._id,
          externalId: row.review.externalId,
          reservationId,
          lastVersion: message.version,
          status: message.action === "cancel" ? "cancelled" : "active",
          channelArrival: message.arrival,
          channelDeparture: message.departure,
          channelTotal: Number(message.total ?? 0),
          prepaid: Boolean(message.prepaid),
          channelCommission: Number(message.commission ?? 0),
        });
      }
      await tx.update(hotelChannelReviews).set({ status: "resolved", reservationId, note: textOrNull(input.note), resolvedAt: new Date(), resolvedBy: actorIdOf(actor), updatedAt: new Date() }).where(eq(hotelChannelReviews._id, row.review._id));
      await audit(auditOf(actor), { action: "UPDATE", resource: "hotelChannel", resourceId: row.channel._id, resourceName: row.channel.name, metadata: { event: "review_linked", reviewId: row.review._id, reservationId } }, { tx });
    });
  } catch (error) {
    if (uniqueViolationConstraint(error) === "hotel_channel_bookings_reservation_key") throw new ValidationError({ reservationId: ["This booking is linked to another channel reservation"] });
    throw error;
  }
  return readReview(row.review._id, actor);
}

export async function dismissReview(id: string, input: { note: string }, actor: HotelChannelActor): Promise<ReviewView> {
  requireChannelKey(actor, CHANNEL_KEYS.channels);
  const note = clean(input.note);
  if (!note) throw new ValidationError({ note: ["Say why it is dismissed"] });
  if (note.length > 500) throw new ValidationError({ note: ["At most 500 characters"] });
  const row = await openReview(id, actor);
  await withTransaction("hotel.channel.review.dismiss", async (tx) => {
    await tx.update(hotelChannelReviews).set({ status: "dismissed", note, resolvedAt: new Date(), resolvedBy: actorIdOf(actor), updatedAt: new Date() }).where(and(eq(hotelChannelReviews._id, row.review._id), eq(hotelChannelReviews.status, "open")));
    await audit(auditOf(actor), { action: "UPDATE", resource: "hotelChannel", resourceId: row.channel._id, resourceName: row.channel.name, metadata: { event: "review_dismissed", reviewId: row.review._id } }, { tx });
  });
  return readReview(row.review._id, actor);
}
