import { and, asc, eq } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { hotelDeposits, hotelFolios, hotelRoomNights, hotelSettings, hotelStaySettlements, type HotelReservationRow, type HotelSettlementKind, type HotelStayPolicy } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { newId } from "../../ids";
import { bumpFolio, insertFolioLine } from "../folio/folio-store";
import { shopClock } from "../front-desk/stay-store";
import { daysBetween, failIf, HOTEL_KEYS, HOTEL_READERS, problemsBag, requireHotel, round4, wholeIn, type HotelViewer } from "../hotel-access";
import { HOTEL_DEFAULTS } from "../hotel-settings";
import { heldOfDeposit } from "../money/deposit-rules";

/**
 * HC lane C (D-812, docs/hotel-complete-plan.md HC-11, Q10, Q15): the hotel's cancellation and no-show policy, and the one
 * rule every cancellation and no-show follows (the desk's cancel, the desk's no-show and, through `markNoShow`, the night
 * audit's).
 *
 * - **The policy** lives on `hotel_settings` (`hotel.setup` changes it): cancelled at least `freeCancelHours` before the
 *   arrival day's check-in time is free; later costs `cancelFeePercent` of the first `cancelFeeNights` nights' posted amounts
 *   (all rooms of the booking); a no-show `noShowFeePercent` of the first `noShowFeeNights` nights. A booking keeps the policy
 *   of the day it was made (`hotel_reservations.policy`); one made before keeps today's settings.
 * - **The settlement**, in the cancellation's own transaction (`applyStayPolicyIn`): the fee up to the advance held on the
 *   booking's open guest folio is posted there (an extra line), and a `hotel_stay_settlements` row says what is left: the rest
 *   of the advance to give back (the folio settled after the commit, money/cancel-refund.ts) and the fee above the advance (the
 *   payer's due, else to collect). Once per booking (`hotel_stay_settlements_reservation_key`): a retry finds it.
 */

export type StayPolicySettings = Omit<HotelStayPolicy, "checkInTime">;

export const STAY_POLICY_DEFAULTS: Readonly<StayPolicySettings> = Object.freeze({
  freeCancelHours: 24,
  cancelFeePercent: 100,
  cancelFeeNights: 1,
  noShowFeePercent: 100,
  noShowFeeNights: 1,
});

/** The policy as the settings say now (with the check-in time the hours count to). */
export async function readStayPolicy(executor: Executor = db): Promise<HotelStayPolicy> {
  const [row] = await executor.select().from(hotelSettings).limit(1);
  if (!row) return { ...STAY_POLICY_DEFAULTS, checkInTime: HOTEL_DEFAULTS.checkInTime };
  return {
    freeCancelHours: row.cancelFreeHours,
    cancelFeePercent: row.cancelFeePercent,
    cancelFeeNights: row.cancelFeeNights,
    noShowFeePercent: row.noShowFeePercent,
    noShowFeeNights: row.noShowFeeNights,
    checkInTime: row.checkInTime,
  };
}

/** The policy settings for the Hotel settings card (any hotel reader). */
export async function stayPolicyFor(viewer: HotelViewer): Promise<HotelStayPolicy> {
  requireHotel(viewer, HOTEL_READERS);
  return readStayPolicy();
}

/** The problems of a policy change, by field (pure). */
export function stayPolicyProblems(input: Partial<StayPolicySettings>): Record<string, string[]> {
  const { problems, add } = problemsBag();
  if (input.freeCancelHours !== undefined && !wholeIn(input.freeCancelHours, 0, 720)) add("freeCancelHours", "0 to 720 hours");
  if (input.cancelFeePercent !== undefined && !wholeIn(input.cancelFeePercent, 0, 100)) add("cancelFeePercent", "0 to 100 percent");
  if (input.cancelFeeNights !== undefined && !wholeIn(input.cancelFeeNights, 1, 30)) add("cancelFeeNights", "1 to 30 nights");
  if (input.noShowFeePercent !== undefined && !wholeIn(input.noShowFeePercent, 0, 100)) add("noShowFeePercent", "0 to 100 percent");
  if (input.noShowFeeNights !== undefined && !wholeIn(input.noShowFeeNights, 1, 30)) add("noShowFeeNights", "1 to 30 nights");
  return problems;
}

/** Saves what was sent (`hotel.setup`); the hotel's other settings stay as they are. New bookings take it; old ones keep theirs. */
export async function saveStayPolicy(input: Partial<StayPolicySettings>, viewer: HotelViewer): Promise<HotelStayPolicy> {
  requireHotel(viewer, HOTEL_KEYS.setup);
  failIf(stayPolicyProblems(input));
  const now = await readStayPolicy();
  const next: StayPolicySettings = {
    freeCancelHours: input.freeCancelHours ?? now.freeCancelHours,
    cancelFeePercent: input.cancelFeePercent ?? now.cancelFeePercent,
    cancelFeeNights: input.cancelFeeNights ?? now.cancelFeeNights,
    noShowFeePercent: input.noShowFeePercent ?? now.noShowFeePercent,
    noShowFeeNights: input.noShowFeeNights ?? now.noShowFeeNights,
  };
  const values = {
    cancelFreeHours: next.freeCancelHours,
    cancelFeePercent: next.cancelFeePercent,
    cancelFeeNights: next.cancelFeeNights,
    noShowFeePercent: next.noShowFeePercent,
    noShowFeeNights: next.noShowFeeNights,
    updatedAt: new Date(),
  };
  await db.insert(hotelSettings).values(values).onConflictDoUpdate({ target: [hotelSettings.singleton], set: values });
  return readStayPolicy();
}

const minutesOf = (time: string) => {
  const [hours, minutes] = time.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
};

/** Hours from the shop's clock to the arrival day's check-in time (below 0 once it has passed). Pure. */
export function hoursBeforeArrival(arrival: string, checkInTime: string, clock: { day: string; minute: number }): number {
  return (daysBetween(clock.day, arrival) * 1440 + minutesOf(checkInTime) - clock.minute) / 60;
}

/**
 * The fee the policy asks (pure): `nightTotals` are the booking's nights' posted amounts summed over its rooms, in night order;
 * `hoursBefore` is how long before the arrival day's check-in it is cancelled (null: not known, no free window).
 */
export function policyFee(policy: HotelStayPolicy, kind: HotelSettlementKind, nightTotals: readonly number[], hoursBefore: number | null): number {
  if (kind === "cancel" && hoursBefore !== null && hoursBefore >= policy.freeCancelHours) return 0;
  const percent = kind === "cancel" ? policy.cancelFeePercent : policy.noShowFeePercent;
  const nights = kind === "cancel" ? policy.cancelFeeNights : policy.noShowFeeNights;
  if (!(percent > 0)) return 0;
  const base = nightTotals.slice(0, Math.max(1, nights)).reduce((sum, amount) => sum + amount, 0);
  return round4((base * percent) / 100);
}

/** The policy a booking keeps: its own snapshot, else the settings now. */
export async function bookingPolicy(executor: Executor, row: Pick<HotelReservationRow, "policy">): Promise<HotelStayPolicy> {
  return row.policy ?? (await readStayPolicy(executor));
}

/** The booking's active nights' amounts summed per night, in night order. */
async function nightTotalsOf(executor: Executor, reservationId: string): Promise<number[]> {
  const nights = await executor
    .select({ night: hotelRoomNights.night, amount: hotelRoomNights.amount })
    .from(hotelRoomNights)
    .where(and(eq(hotelRoomNights.reservationId, reservationId), eq(hotelRoomNights.status, "active")))
    .orderBy(asc(hotelRoomNights.night));
  const byNight = new Map<string, number>();
  for (const night of nights) byNight.set(night.night, round4((byNight.get(night.night) ?? 0) + Number(night.amount)));
  return [...byNight.keys()].sort().map((night) => byNight.get(night)!);
}

/** What the policy asks of this booking now (before its nights are released). */
export async function stayFeeIn(executor: Executor, row: HotelReservationRow, kind: HotelSettlementKind, at: Date = new Date()): Promise<{ fee: number; policy: HotelStayPolicy; hoursBefore: number }> {
  const policy = await bookingPolicy(executor, row);
  const clock = await shopClock(at);
  const hoursBefore = hoursBeforeArrival(row.arrival, policy.checkInTime, clock);
  return { fee: policyFee(policy, kind, await nightTotalsOf(executor, row._id), hoursBefore), policy, hoursBefore };
}

/** What a cancellation or no-show leaves (pure): the fee kept from the advance, the rest of the advance and the fee above it. */
export function settlementSplit(fee: number, advance: number): { feeFromAdvance: number; refund: number; due: number } {
  const feeFromAdvance = round4(Math.min(Math.max(0, fee), Math.max(0, advance)));
  return { feeFromAdvance, refund: round4(Math.max(0, advance) - feeFromAdvance), due: round4(Math.max(0, fee) - feeFromAdvance) };
}

/**
 * The one rule (see the module comment), inside the transaction that cancels or marks the no-show, before its nights are
 * released. `fee` given: the desk's own figure instead of the policy's. Answers the settlement's id (null: nothing to settle,
 * no fee and no advance) and the fee. A second call for the booking answers the first one's.
 */
export async function applyStayPolicyIn(
  tx: Tx,
  row: HotelReservationRow,
  kind: HotelSettlementKind,
  options: { fee?: number | null; actorId: string | null; at?: Date },
): Promise<{ settlementId: string | null; fee: number }> {
  const [already] = await tx.select({ id: hotelStaySettlements._id, fee: hotelStaySettlements.fee }).from(hotelStaySettlements).where(eq(hotelStaySettlements.reservationId, row._id)).limit(1);
  if (already) return { settlementId: already.id, fee: Number(already.fee) };
  const fee = options.fee !== undefined && options.fee !== null ? round4(options.fee) : (await stayFeeIn(tx, row, kind, options.at)).fee;
  const [folio] = await tx
    .select()
    .from(hotelFolios)
    .where(and(eq(hotelFolios.reservationId, row._id), eq(hotelFolios.kind, "guest"), eq(hotelFolios.status, "open")))
    .limit(1)
    .for("update");
  const deposits = folio ? await tx.select().from(hotelDeposits).where(and(eq(hotelDeposits.folioId, folio._id), eq(hotelDeposits.status, "held"))) : [];
  const advance = round4(deposits.reduce((sum, deposit) => sum + heldOfDeposit(deposit), 0));
  if (!(fee > 0) && !(advance > 0)) return { settlementId: null, fee: 0 };
  const split = settlementSplit(fee, advance);
  if (folio && split.feeFromAdvance > 0) {
    await insertFolioLine(tx, {
      folioId: folio._id,
      reservationId: row._id,
      kind: "extra",
      description: `${kind === "cancel" ? "Cancellation fee" : "No-show fee"} ${row.number}`,
      quantity: 1,
      unitPrice: split.feeFromAdvance,
      amount: split.feeFromAdvance,
      reason: split.due > 0 ? `Fee ${fee}; ${split.due} above the advance is due` : null,
      postedBy: options.actorId,
    });
    await bumpFolio(tx, folio);
  }
  const settlementId = newId();
  await tx.insert(hotelStaySettlements).values({
    _id: settlementId,
    reservationId: row._id,
    locationId: row.locationId,
    kind,
    folioId: folio && advance > 0 ? folio._id : null,
    fee,
    advance,
    feeFromAdvance: split.feeFromAdvance,
    refundAmount: split.refund,
    dueAmount: split.due,
    payerCustomerId: folio?.payerCustomerId ?? row.bookerCustomerId ?? null,
    refundStatus: folio && advance > 0 ? "pending" : "none",
    dueStatus: split.due > 0 ? "pending" : "none",
    createdBy: options.actorId,
  });
  return { settlementId, fee };
}
