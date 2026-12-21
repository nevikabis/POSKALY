import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelAuditReviews, hotelReservations, type HotelAuditReviewDecision } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { canAccessLocation } from "../../access/scope";
import { ConflictError, NotFoundError, ValidationError } from "../../api/errors";
import { audit } from "../../audit";
import { clean, HOTEL_KEYS, idOrNotFound, type HotelViewer } from "../hotel-access";
import { markDayUseNoShow } from "../reservations/day-use";
import { markNoShow } from "../reservations/reservations";
import { actorIdOf, FRONT_DESK_KEYS, FRONT_DESK_READERS, requireDesk, type HotelActor } from "./front-desk-access";
import { lastAuditedNight } from "./night-audit";
import { mayKeep } from "./night-audit-catch-up";

/**
 * HC lane D (D-813, HC-13, Q11): the night audit's review list. The first catch-up puts a confirmed booking more than 3 days
 * past its arrival here instead of marking it a no-show (night-audit.ts); every scheduled run, desk batch and retry then
 * leaves it alone until an authorised member (`hotel.reserve` with `hotel.front_desk` or `hotel.folio`) decides, with a
 * reason:
 * - `no_show`: lane C's `markNoShow` (its nights freed; a day use's slot freed), then the review is resolved;
 * - `keep`: the booking stays (only once its arrival was moved after the last audited night, or it left `confirmed`: checked
 *   in or cancelled at the desk); later audits treat it by the usual rule.
 * A booking that left `confirmed` by another path closes its review on the next read (`closed`). Audited (`hotelAuditReview`).
 */

export interface AuditReviewView {
  id: string;
  reservationId: string;
  number: string;
  bookerName: string;
  arrival: string;
  departure: string;
  bookingStatus: string;
  locationId: string;
  auditNight: string;
  status: "open" | "resolved";
  decision: HotelAuditReviewDecision | null;
  note: string | null;
  decidedAt: string | null;
  createdAt: string;
}

const DECIDERS = [FRONT_DESK_KEYS.frontDesk, FRONT_DESK_KEYS.folio] as const;

async function reviewRows(where: ReturnType<typeof eq> | undefined) {
  return db
    .select({ review: hotelAuditReviews, number: hotelReservations.number, bookerName: hotelReservations.bookerName, departure: hotelReservations.departure, bookingStatus: hotelReservations.status, locationId: hotelReservations.locationId })
    .from(hotelAuditReviews)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelAuditReviews.reservationId))
    .where(where)
    .orderBy(asc(hotelAuditReviews.arrival), asc(hotelAuditReviews._id))
    .limit(200);
}

function view(row: Awaited<ReturnType<typeof reviewRows>>[number]): AuditReviewView {
  const { review } = row;
  return {
    id: String(review._id),
    reservationId: String(review.reservationId),
    number: row.number,
    bookerName: row.bookerName,
    arrival: review.arrival,
    departure: row.departure,
    bookingStatus: row.bookingStatus,
    locationId: String(row.locationId),
    auditNight: review.auditNight,
    status: review.status,
    decision: review.decision ?? null,
    note: review.note ?? null,
    decidedAt: review.decidedAt ? review.decidedAt.toISOString() : null,
    createdAt: review.createdAt.toISOString(),
  };
}

/** Closes the open reviews of bookings that left `confirmed` meanwhile (checked in, cancelled, marked at the desk). */
async function closeSettled(): Promise<void> {
  const settled = await db
    .select({ id: hotelAuditReviews._id })
    .from(hotelAuditReviews)
    .innerJoin(hotelReservations, eq(hotelReservations._id, hotelAuditReviews.reservationId))
    .where(and(eq(hotelAuditReviews.status, "open"), ne(hotelReservations.status, "confirmed")));
  if (!settled.length) return;
  const now = new Date();
  await db
    .update(hotelAuditReviews)
    .set({ status: "resolved", decision: "closed", note: "The booking was settled at the desk", decidedAt: now, updatedAt: now })
    .where(and(inArray(hotelAuditReviews._id, settled.map((row) => row.id)), eq(hotelAuditReviews.status, "open")));
}

/** The bookings waiting in review (any front-desk reader; another branch's left out), oldest arrival first; a short list (200). */
export async function auditReviews(viewer: HotelViewer): Promise<AuditReviewView[]> {
  requireDesk(viewer, FRONT_DESK_READERS);
  await closeSettled();
  const rows = await reviewRows(eq(hotelAuditReviews.status, "open"));
  return rows.map(view).filter((row) => canAccessLocation(viewer.scope, row.locationId));
}

/** A member decides a review with a reason (see the module comment). Answers the review. */
export async function decideAuditReview(reviewId: string, input: { decision: "no_show" | "keep"; reason: string }, actor: HotelActor): Promise<AuditReviewView> {
  requireDesk(actor.viewer, DECIDERS);
  requireDesk(actor.viewer, HOTEL_KEYS.reserve, "Deciding a booking in review needs the right to change bookings");
  const id = idOrNotFound(reviewId, "Review not found");
  if (input.decision !== "no_show" && input.decision !== "keep") throw new ValidationError({ decision: ["No-show or keep"] });
  const reason = clean(input.reason);
  if (!reason) throw new ValidationError({ reason: ["Say why"] });
  if (reason.length > 300) throw new ValidationError({ reason: ["At most 300 characters"] });

  const [found] = await reviewRows(eq(hotelAuditReviews._id, id));
  if (!found || !canAccessLocation(actor.viewer.scope, String(found.locationId))) throw new NotFoundError("Review not found");
  if (found.review.status !== "open") throw new ConflictError("This review was decided already");

  if (input.decision === "no_show") {
    if (found.bookingStatus === "confirmed") {
      const [booking] = await db.select({ stayKind: hotelReservations.stayKind }).from(hotelReservations).where(eq(hotelReservations._id, found.review.reservationId)).limit(1);
      if (booking?.stayKind === "day_use") await markDayUseNoShow(found.review.reservationId, actor.viewer);
      else await markNoShow(found.review.reservationId, {}, actor.viewer);
    }
  } else {
    // The arrival as it is now: the desk may have moved it since the review was made.
    const [booking] = await db.select({ status: hotelReservations.status, arrival: hotelReservations.arrival }).from(hotelReservations).where(eq(hotelReservations._id, found.review.reservationId)).limit(1);
    if (!booking || !mayKeep(booking, await lastAuditedNight())) throw new ConflictError("Move the booking's arrival to tonight or later first, or mark it a no-show");
  }

  const decided = await withTransaction("hotel.nightAudit.review", async (tx) => {
    const now = new Date();
    const [row] = await tx
      .update(hotelAuditReviews)
      .set({ status: "resolved", decision: input.decision, note: reason, decidedBy: actorIdOf(actor.viewer), decidedAt: now, updatedAt: now })
      .where(and(eq(hotelAuditReviews._id, id), eq(hotelAuditReviews.status, "open")))
      .returning();
    if (!row) throw new ConflictError("This review was decided already");
    await audit(actor.audit, { action: "UPDATE", resource: "hotelAuditReview", resourceId: id, resourceName: found.number, metadata: { decision: input.decision, reason } }, { tx });
    return row;
  });
  const [after] = await reviewRows(eq(hotelAuditReviews._id, decided._id));
  return view(after!);
}
