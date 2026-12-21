import { and, eq, gt, inArray, isNull, lte, lt, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointments } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { APPOINTMENTS_FEATURE, systemAppointmentActor } from "./appointment-actor";
import { refundRemainingDeposit } from "./appointment-deposits";
import { chargeOwedAppointmentFees } from "./appointment-fees";
import { queueAppointmentMessage } from "./appointment-queue";
import { HOUR_MS } from "./appointment-rules";
import { cancelAppointment } from "./appointments";
import { expireOffers } from "./waitlist";

/**
 * CG3 W3-T3 (F1 step 4, F2 step 4, F3, F5, F4): the five-minute sweep of a business (`appointments.sweep`):
 *
 * - the 24-hour and 2-hour reminders now due (an appointment made after the mark gets no reminder for it; the message
 *   claims its own `*_sent_at`, so a reminder goes once);
 * - an online deposit not paid in time: the appointment is cancelled ("Deposit not paid"), the time is freed (and offered
 *   to the waiting list) and the customer told;
 * - reschedule requests past their answer time expire; waiting-list offers past their hold expire and pass to the next match;
 * - a closed appointment still holding an advance (a refund that failed for a passing reason) is paid back again;
 * - P3B (D-670): a closed appointment whose fee beyond the deposit is not on the customer's account yet is charged again.
 *
 * Idempotent: every step selects what is still to do.
 */

const TWO_HOURS = 2 * HOUR_MS;
const DAY = 24 * HOUR_MS;

export interface SweepResult {
  reminders: number;
  released: number;
  requestsExpired: number;
  offersExpired: number;
  refundsRetried: number;
  feesCharged: number;
}

export async function runAppointmentSweep(now: Date = new Date()): Promise<SweepResult> {
  const result: SweepResult = { reminders: 0, released: 0, requestsExpired: 0, offersExpired: 0, refundsRetried: 0, feesCharged: 0 };
  if (!(await tenantHasFeature(APPOINTMENTS_FEATURE))) return result;
  const db = getDb();
  const at = (ms: number) => new Date(now.getTime() + ms);

  const due24 = await db
    .select({ id: appointments._id })
    .from(appointments)
    .where(and(eq(appointments.status, "confirmed"), isNull(appointments.reminder24SentAt), gt(appointments.startsAt, at(TWO_HOURS)), lte(appointments.startsAt, at(DAY)), sql`${appointments.createdAt} <= ${appointments.startsAt} - interval '24 hours'`))
    .limit(500);
  const due2 = await db
    .select({ id: appointments._id })
    .from(appointments)
    .where(and(eq(appointments.status, "confirmed"), isNull(appointments.reminder2SentAt), gt(appointments.startsAt, now), lte(appointments.startsAt, at(TWO_HOURS)), sql`${appointments.createdAt} <= ${appointments.startsAt} - interval '2 hours'`))
    .limit(500);
  for (const [kind, rows] of [["reminder24", due24], ["reminder2", due2]] as const) {
    for (const row of rows) {
      await withTransaction("appointments.sweep.reminder", async (tx) => queueAppointmentMessage(tx, row.id, kind));
      result.reminders += 1;
    }
  }

  const unpaid = await db
    .select({ id: appointments._id })
    .from(appointments)
    .where(and(eq(appointments.status, "requested"), eq(appointments.depositStatus, "due"), lt(appointments.holdExpiresAt, now)))
    .limit(200);
  const system = systemAppointmentActor("Appointments");
  for (const row of unpaid) {
    try {
      await cancelAppointment(system, row.id, { reason: "Deposit not paid", byShop: true, tellCustomer: false }, { now });
      await withTransaction("appointments.sweep.released", async (tx) => queueAppointmentMessage(tx, row.id, "deposit_released"));
      result.released += 1;
    } catch (error) {
      console.error(`[appointments] could not release ${row.id}:`, error);
    }
  }

  result.requestsExpired = 0; // BT port: no customer change requests (the portal booking is not ported).
  result.offersExpired = await expireOffers(now);

  const owed = await db
    .select({ id: appointments._id })
    .from(appointments)
    .where(and(inArray(appointments.status, ["cancelled", "no_show"]), inArray(appointments.depositStatus, ["paid", "kept"]), gt(appointments.updatedAt, at(-14 * DAY))))
    .limit(100);
  for (const row of owed) if ((await refundRemainingDeposit(row.id, { now })) === "refunded") result.refundsRetried += 1;
  result.feesCharged = await chargeOwedAppointmentFees(now);
  return result;
}
