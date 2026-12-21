import { and, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelChannelBookings, hotelChannelMappings, hotelChannelMessages, hotelChannelReviews, hotelChannels, hotelReservationRooms, hotelReservations, type HotelChannelOutcome, type HotelChannelRow } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ApiError, uniqueViolationConstraint } from "../../api/errors";
import { paymentTokenDigest } from "./webhook-tokens";
import { hotelOn } from "../hotel-access";
import { amendReservation, cancelReservation, createReservation } from "../reservations/reservations";
import { actorIdOf, CHANNEL_SYSTEM_VIEWER } from "./channel-access";
import { openChannel } from "./channel-open";
import { mapInboundRooms } from "./channel-rules";
import { ChannelMessageError, type InboundReservation } from "./providers/types";
// The outbound listener rides with every inbound booking: the booking's nights are marked for the push in its transaction.
import "./outbound";

/**
 * BT Wave 3 Lane H4 Hotel (D-788): a channel manager's inbound webhook, `POST /api/v1/public/pay/hotel-channel/<token>` (the
 * address the connection shows). The token names the business (the resolver runs this in its scope, principal `webhook`, no
 * session); then, in order:
 *
 *  1. The connection whose token digest matches (404 otherwise), the type's feature (404 for another type), its adapter (503
 *     when none: the provider retries).
 *  2. **The signature, before any write** (the adapter checks the raw body with the connection's webhook secret, a tenant
 *     secret): 401 when it does not match. Then the message read (400 when malformed: the provider's log shows it), its
 *     property id the connection's own (404 otherwise: another business's property id is never this one's), the connection on
 *     (503 while off: the provider retries, no booking is lost).
 *  3. **Once per (channel, external id, version)**: a message already kept answers 200 `duplicate` with what it did; two at once
 *     meet the unique index and the loser answers the same.
 *  4. A new booking is made through H1's `createReservation`, a modified one changes dates through `amendReservation`, a
 *     cancelled one goes through `cancelReservation`; the message row and the link to the external reservation are written
 *     **inside that service's transaction** (`afterWrite`), so a booking exists exactly when its message does.
 *  5. **A booking that does not fit is not dropped**: no room left, a code not mapped, rooms changed at the channel, a guest in the
 *     house cancelled there: the message is kept with the outcome `review` and a review row with the reason; staff resolve it
 *     (./reviews.ts). Answered 200: the provider must not resend what is kept.
 *
 * Every verified message is kept (append-only `hotel_channel_messages`).
 */

const MESSAGE_KEY = "hotel_channel_messages_version_key";

export interface ChannelWebhookAnswer {
  status: 200 | 400 | 401 | 404 | 503;
  outcome: "applied" | "review" | "ignored" | "duplicate" | "bad_signature" | "malformed" | "unknown_address" | "unknown_property" | "not_configured" | "off";
  reservationId?: string | null;
  reviewId?: string | null;
}

const answer = (status: ChannelWebhookAnswer["status"], outcome: ChannelWebhookAnswer["outcome"], extra: Partial<ChannelWebhookAnswer> = {}): ChannelWebhookAnswer => ({ status, outcome, ...extra });

export async function handleChannelWebhook(input: { token: string; rawBody: string; signature: string | null | undefined; now?: Date }): Promise<ChannelWebhookAnswer> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(input.token)) return answer(404, "unknown_address");
  const [channel] = await db.select().from(hotelChannels).where(eq(hotelChannels.webhookTokenDigest, paymentTokenDigest(input.token))).limit(1);
  if (!channel) return answer(404, "unknown_address");
  if (!(await hotelOn())) return answer(404, "unknown_address");
  const provider = await openChannel(channel);
  if (!provider) return answer(503, "not_configured");
  if (!provider.verifyWebhook(input.rawBody, input.signature)) return answer(401, "bad_signature");
  let message: InboundReservation | null;
  try {
    message = provider.readReservation(input.rawBody);
  } catch (error) {
    if (error instanceof ChannelMessageError) return answer(400, "malformed");
    throw error;
  }
  if (!message) return answer(200, "ignored");
  if (message.propertyId !== channel.propertyId) return answer(404, "unknown_property");
  if (!channel.enabled) return answer(503, "off");
  await db.update(hotelChannels).set({ lastWebhookAt: input.now ?? new Date() }).where(eq(hotelChannels._id, channel._id));
  const kept = await keptMessage(channel._id, message);
  if (kept) return answer(200, "duplicate", { reservationId: kept.reservationId ?? null });
  try {
    const done = await applyInbound(channel, message, { kind: "message" });
    return answer(200, done.outcome, { reservationId: done.reservationId, reviewId: done.reviewId });
  } catch (error) {
    if (uniqueViolationConstraint(error) === MESSAGE_KEY) {
      const again = await keptMessage(channel._id, message);
      return answer(200, "duplicate", { reservationId: again?.reservationId ?? null });
    }
    throw error;
  }
}

async function keptMessage(channelId: string, message: Pick<InboundReservation, "externalId" | "version">) {
  const [row] = await db
    .select()
    .from(hotelChannelMessages)
    .where(and(eq(hotelChannelMessages.channelId, channelId), eq(hotelChannelMessages.externalId, message.externalId), eq(hotelChannelMessages.externalVersion, message.version)))
    .limit(1);
  return row ?? null;
}

/** How the outcome is recorded: a new message, or a review being tried again (its message is kept already). */
export type InboundRecord = { kind: "message" } | { kind: "review"; reviewId: string; actorId: string | null };

interface Applied {
  outcome: HotelChannelOutcome;
  reservationId: string | null;
  reviewId: string | null;
}

/** A refusal while trying a review again: the review stays open with this reason. */
export class InboundRefusal extends ApiError {
  constructor(message: string) {
    super(message, 409, "CONFLICT");
  }
}

async function writeMessage(tx: Tx, channel: HotelChannelRow, message: InboundReservation, outcome: HotelChannelOutcome, reservationId: string | null, reason: string | null): Promise<string> {
  const [row] = await tx
    .insert(hotelChannelMessages)
    .values({ channelId: channel._id, externalId: message.externalId, externalVersion: message.version, action: message.action, outcome, reservationId, reason: reason?.slice(0, 500) ?? null, payload: message as unknown as Record<string, unknown> })
    .returning({ id: hotelChannelMessages._id });
  return row!.id;
}

async function linkBooking(tx: Tx, channel: HotelChannelRow, message: InboundReservation, reservationId: string, status: "active" | "cancelled"): Promise<void> {
  await tx
    .insert(hotelChannelBookings)
    .values({ channelId: channel._id, externalId: message.externalId, reservationId, lastVersion: message.version, status, channelArrival: message.arrival, channelDeparture: message.departure, channelTotal: message.total, prepaid: message.prepaid, channelCommission: message.commission })
    .onConflictDoUpdate({
      target: [hotelChannelBookings.channelId, hotelChannelBookings.externalId],
      set: { lastVersion: message.version, status, channelArrival: message.arrival, channelDeparture: message.departure, channelTotal: message.total, prepaid: message.prepaid, channelCommission: message.commission, updatedAt: new Date() },
    });
}

/** Inside the booking's own transaction: the message (or the review) and the link. */
function recorder(channel: HotelChannelRow, message: InboundReservation, record: InboundRecord, status: "active" | "cancelled") {
  return async (tx: Tx, reservationId: string) => {
    if (record.kind === "message") await writeMessage(tx, channel, message, "applied", reservationId, null);
    else await tx.update(hotelChannelReviews).set({ status: "resolved", reservationId, resolvedAt: new Date(), resolvedBy: record.actorId, updatedAt: new Date() }).where(eq(hotelChannelReviews._id, record.reviewId));
    await linkBooking(tx, channel, message, reservationId, status);
  };
}

/** Keeps the message for staff with the reason (or, trying a review again, refuses with it). */
async function toReview(channel: HotelChannelRow, message: InboundReservation, record: InboundRecord, reason: string, reservationId: string | null = null): Promise<Applied> {
  if (record.kind === "review") {
    await db.update(hotelChannelReviews).set({ reason: reason.slice(0, 500), updatedAt: new Date() }).where(eq(hotelChannelReviews._id, record.reviewId));
    throw new InboundRefusal(reason);
  }
  let reviewId = "";
  await withTransaction("hotel.channel.review", async (tx) => {
    const messageId = await writeMessage(tx, channel, message, "review", reservationId, reason);
    const [row] = await tx.insert(hotelChannelReviews).values({ channelId: channel._id, messageId, externalId: message.externalId, action: message.action, reason: reason.slice(0, 500), reservationId }).returning({ id: hotelChannelReviews._id });
    reviewId = row!.id;
  });
  return { outcome: "review", reservationId, reviewId };
}

async function ignore(channel: HotelChannelRow, message: InboundReservation, record: InboundRecord, reason: string, reservationId: string | null): Promise<Applied> {
  if (record.kind === "review") {
    await db.update(hotelChannelReviews).set({ status: "dismissed", note: reason.slice(0, 500), resolvedAt: new Date(), resolvedBy: record.actorId, updatedAt: new Date() }).where(eq(hotelChannelReviews._id, record.reviewId));
    return { outcome: "ignored", reservationId, reviewId: record.reviewId };
  }
  await withTransaction("hotel.channel.ignore", async (tx) => {
    await writeMessage(tx, channel, message, "ignored", reservationId, reason);
    if (reservationId) await linkBooking(tx, channel, message, reservationId, message.action === "cancel" ? "cancelled" : "active");
  });
  return { outcome: "ignored", reservationId, reviewId: null };
}

const refusalOf = (error: unknown): string | null => {
  if (!(error instanceof ApiError) || error instanceof InboundRefusal) return null;
  if (error.statusCode !== 409 && error.statusCode !== 400 && error.statusCode !== 404) return null;
  const details = (error as { errors?: Record<string, string[]> }).errors;
  const fields = details ? Object.values(details).flat().join("; ") : "";
  return fields ? `${error.message}: ${fields}` : error.message;
};

/**
 * Applies one verified message: create, change dates or cancel through H1's services, or keep it for review. Internal
 * (the webhook; ./reviews.ts tries a review again with its kept message).
 */
export async function applyInbound(channel: HotelChannelRow, message: InboundReservation, record: InboundRecord): Promise<Applied> {
  const [link] = await db.select().from(hotelChannelBookings).where(and(eq(hotelChannelBookings.channelId, channel._id), eq(hotelChannelBookings.externalId, message.externalId))).limit(1);
  const [ours] = link ? await db.select().from(hotelReservations).where(eq(hotelReservations._id, link.reservationId)).limit(1) : [];
  const viewer = record.kind === "review" ? { ...CHANNEL_SYSTEM_VIEWER, userId: record.actorId ?? CHANNEL_SYSTEM_VIEWER.userId } : CHANNEL_SYSTEM_VIEWER;

  if (message.action === "cancel") {
    if (!ours) return ignore(channel, message, record, "No booking of ours for this reservation", null);
    if (ours.status === "cancelled" || ours.status === "no_show") return ignore(channel, message, record, "Our booking is closed already", ours._id);
    if (ours.status === "in_house" || ours.status === "checked_out") return toReview(channel, message, record, `Cancelled at ${channel.name}, but the guest ${ours.status === "in_house" ? "is in the house" : "has checked out"} (${ours.number})`, ours._id);
    try {
      await cancelReservation(ours._id, { reason: `Cancelled at ${message.channelName ?? channel.name}`, afterWrite: recorder(channel, message, record, "cancelled") }, viewer);
      return { outcome: "applied", reservationId: ours._id, reviewId: record.kind === "review" ? record.reviewId : null };
    } catch (error) {
      const reason = refusalOf(error);
      if (reason === null) throw error;
      return toReview(channel, message, record, reason, ours._id);
    }
  }

  const mappings = await db
    .select({ channelId: hotelChannelMappings.channelId, kind: hotelChannelMappings.kind, roomTypeId: hotelChannelMappings.roomTypeId, ratePlanId: hotelChannelMappings.ratePlanId, channelCode: hotelChannelMappings.channelCode })
    .from(hotelChannelMappings)
    .where(and(eq(hotelChannelMappings.channelId, channel._id), eq(hotelChannelMappings.status, "active")));
  const mapped = mapInboundRooms(channel._id, message.rooms, mappings);
  if (mapped.unmapped.length) return toReview(channel, message, record, `Not mapped: ${mapped.unmapped.join(", ")}`, ours?._id ?? null);

  if (ours && ours.status !== "cancelled" && ours.status !== "no_show") {
    if (ours.status === "checked_out") return ignore(channel, message, record, "The guest has checked out", ours._id);
    const lines = (await db.select().from(hotelReservationRooms).where(eq(hotelReservationRooms.reservationId, ours._id))).filter((line) => line.status === "active");
    const have = lines.map((line) => line.roomTypeId).sort().join(",");
    const want = mapped.lines.map((line) => line.roomTypeId).sort().join(",");
    if (have !== want) return toReview(channel, message, record, `Rooms changed at ${channel.name}: change ${ours.number}'s rooms by hand`, ours._id);
    try {
      await amendReservation(ours._id, { arrival: message.arrival, departure: message.departure, afterWrite: recorder(channel, message, record, "active") }, viewer);
      return { outcome: "applied", reservationId: ours._id, reviewId: record.kind === "review" ? record.reviewId : null };
    } catch (error) {
      const reason = refusalOf(error);
      if (reason === null) throw error;
      return toReview(channel, message, record, reason, ours._id);
    }
  }
  if (ours) return toReview(channel, message, record, `Our booking ${ours.number} is ${ours.status === "no_show" ? "a no-show" : "cancelled"}: book again by hand`, ours._id);

  try {
    const booking = await createReservation(
      {
        locationId: channel.locationId,
        arrival: message.arrival,
        departure: message.departure,
        status: "confirmed",
        source: "ota",
        sourceRef: `${message.channelName ? `${message.channelName} ` : ""}${message.externalId}`.slice(0, 80),
        bookerName: message.guest.name,
        bookerPhone: message.guest.phone,
        bookerEmail: message.guest.email,
        note: message.note,
        agentId: channel.agentId ?? null,
        rooms: mapped.lines.map((line) => ({ roomTypeId: line.roomTypeId, ratePlanId: line.ratePlanId, adults: line.adults, children: line.children })),
        afterWrite: recorder(channel, message, record, "active"),
      },
      viewer,
    );
    return { outcome: "applied", reservationId: booking.id, reviewId: record.kind === "review" ? record.reviewId : null };
  } catch (error) {
    const reason = refusalOf(error);
    if (reason === null) throw error;
    return toReview(channel, message, record, reason, null);
  }
}

/** The audit's actor id of a review's resolver (exported for reviews.ts). */
export const resolverIdOf = actorIdOf;
