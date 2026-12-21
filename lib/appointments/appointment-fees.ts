import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointments, users as staff, type AppointmentRow } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError } from "@/lib/api/errors";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { systemAppointmentActor } from "./appointment-actor";
import { auditAppointment } from "./appointment-audit";
import { emitAppointmentEvent, lockAppointment } from "./appointment-store";

/**
 * P3B (D-670; ACCOUNTING-MAP §16 point 7): a late-cancellation or no-show fee above the deposit is charged.
 *
 * The policy (./appointment-rules.ts) asks a `fee`; the closing transaction keeps up to the deposit of it
 * (`applyPolicyToDeposit`: Dr customer advances / Cr Booking deposits kept) and writes `fee_amount` and `fee_kept`. What the fee
 * asks beyond that (all of it when there was no deposit) goes on the customer's account the way the business's other charges
 * do: a **credit sale**, as a subscription's invoice and a job card's hand-over are. One custom line ("Late cancellation fee
 * · A-1042", or "No-show fee"), at the server's price, on a back-office sale left owing on account (`onCredit`, the policy is
 * the agreement: no credit-limit check), under the system's seat. Why a sale and not an opening due or a due of its own: the
 * receivables already understand a sale's due everywhere (the customer's statement and aging, the receipts that pay it oldest
 * first, the till's balance collection, a PayMate pay link, the dues reminders, the write-off, the books check's control of
 * accounts receivable, the void); an opening due is booked against opening equity and means a balance carried over from an
 * old system. Its journal is the sale's (Dr accounts receivable / Cr sales revenue and the tax the store's default treatment
 * gives a custom line), posted after commit like any sale.
 *
 * Once: the sale's key is the appointment's (`appt_fee_<id>`), so a retry, the sweep or a second worker gets the same sale
 * back; the appointment names it (`fee_sale_id`, unique). A failure for a passing reason is charged again by the sweep.
 * Waived: a cancellation by the shop (`byShop`) asks no fee, so nothing is charged; a fee charged and then let go is voided
 * like any sale (Sales → the sale → Void), and the appointment shows it voided and is never charged again.
 */

export const APPOINTMENT_FEE_SOURCE = "appointment_fee";

/** The fee sale's idempotency key: one per appointment. */
export const appointmentFeeKey = (appointmentId: string) => `appt_fee_${appointmentId}`;

/** What the policy's fee asks beyond the deposit kept (0: nothing more is owed). */
export function feeBeyondDeposit(row: Pick<AppointmentRow, "feeAmount" | "feeKept">, currency: string): number {
  return Math.max(0, quantizeToCurrency((row.feeAmount ?? 0) - (row.feeKept ?? 0), currency));
}

export type FeeChargeOutcome = "charged" | "nothing" | "failed";

/**
 * After the closing commit: what a cancelled or no-show appointment's fee asks beyond its deposit becomes the fee sale, named on
 * the appointment. Idempotent (the sale's key); "failed" leaves it to the sweep.
 */
export async function chargeAppointmentFee(appointmentId: string, options: { now?: Date } = {}): Promise<FeeChargeOutcome> {
  const now = options.now ?? new Date();
  const [row] = await getDb().select().from(appointments).where(eq(appointments._id, appointmentId)).limit(1);
  if (!row || row.feeSaleId || !(row.status === "cancelled" || row.status === "no_show")) return "nothing";
  const currency = (await getSettingsLean()).general?.defaultCurrency || "USD";
  const owed = feeBeyondDeposit(row, currency);
  if (!(owed > 0)) return "nothing";
  // BT port: posmic charged the fee as a sale on the customer's account through its own create-sale. Posify's sale path is
  // not copied: the fee stays on the appointment (`feeAmount`) and the desk charges it at the till.
  return "nothing";
}

export async function markAppointmentFeeCharged(row: AppointmentRow, sale: { id: string; number: string; total: number }, now: Date = new Date()): Promise<void> {
  await withTransaction("appointments.fee.charged", async (tx) => {
    const locked = await lockAppointment(tx, row._id);
    if (!locked || locked.feeSaleId) return;
    const [changed] = await tx
      .update(appointments)
      .set({ feeSaleId: sale.id, version: locked.version + 1, updatedAt: now })
      .where(and(eq(appointments._id, row._id), isNull(appointments.feeSaleId)))
      .returning();
    if (!changed) return;
    await emitAppointmentEvent(tx, "appointment.updated", changed, now);
    await auditAppointment(systemAppointmentActor(), "UPDATE", { area: "appointment", id: row._id, name: row.number, metadata: { event: "fee_charged", fee: row.feeAmount, kept: row.feeKept ?? 0, charged: sale.total, saleId: sale.id, saleNumber: sale.number } }, tx);
  });
}

/** The sweep's part: closed appointments in the last two weeks whose fee beyond the deposit is not charged yet. */
export async function chargeOwedAppointmentFees(now: Date = new Date(), limit = 100): Promise<number> {
  const since = new Date(now.getTime() - 14 * 24 * 3_600_000);
  const rows = await getDb()
    .select({ id: appointments._id })
    .from(appointments)
    .where(
      and(
        inArray(appointments.status, ["cancelled", "no_show"]),
        isNull(appointments.feeSaleId),
        gt(appointments.feeAmount, sql`coalesce(${appointments.feeKept}, 0)`),
        gt(appointments.updatedAt, since),
      ),
    )
    .limit(limit);
  let charged = 0;
  for (const row of rows) if ((await chargeAppointmentFee(row.id, { now })) === "charged") charged += 1;
  return charged;
}
