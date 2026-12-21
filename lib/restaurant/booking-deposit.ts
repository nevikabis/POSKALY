import type { Booking } from "./booking-view";

/**
 * CG-18 (D-463): a booking's deposit as Restaurant → Reservations shows and works it. Pure.
 */

/** How a deposit is paid or paid back (record-only, as every tender: the money methods the receipts take). */
export const DEPOSIT_METHODS = ["cash", "card", "bank", "manual"] as const;
export type DepositMethod = (typeof DEPOSIT_METHODS)[number];

/** A typed amount as the wire takes it (a decimal string above nothing), else null. */
export function depositAmountOf(text: string): string | null {
  const value = Number(text);
  return text.trim() !== "" && Number.isFinite(value) && value > 0 ? String(value) : null;
}

/** What may be done with a booking's deposit now: take one, or pay one back. */
export function depositActions(booking: Pick<Booking, "status" | "deposit">): { take: boolean; refund: boolean } {
  const deposit = booking.deposit;
  return {
    take: booking.status === "booked" && !deposit,
    refund: Boolean(deposit && (deposit.status === "owed" || (deposit.status === "held" && booking.status !== "seated"))),
  };
}
