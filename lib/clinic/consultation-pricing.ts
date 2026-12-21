import { and, desc, eq, inArray, isNull, lt, ne, or } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointmentItems, appointments } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { ValidationError } from "@/lib/api/errors";
import { businessDay } from "@/lib/dates/business-time";
import { assertAppointmentBranch, assertAppointmentsOnPlan, assertId, APPOINTMENT_KEYS, requireAppointmentKey, type AppointmentActor } from "@/lib/appointments/appointment-actor";
import { appointmentZone } from "@/lib/appointments/appointment-config";
import { decideConsultationFee, isFeeRefusal, type ConsultationFees, type FeeDecision, type LastVisit } from "./consultation-fee";
import { consultationFeesOf } from "./doctor-profiles";

/**
 * BT T2 Clinic (D-755): the clinic's fee rule (./consultation-fee.ts) against the records: the patient's last full-fee visit
 * with the doctor, and one entry point that both the quote (`quoteConsultation`, before booking) and the booking itself
 * (appointments.ts) call, so the bill is what was quoted.
 *
 * A visit counts once it has happened or is under way (checked in, started or completed), at an earlier time, for the
 * same consultation service with the same doctor, and was full-fee (a new visit, or one booked before fees existed).
 */

const VISITED = ["checked_in", "in_progress", "completed"] as const;

/** The patient's last full-fee visit with the doctor before `before` (null: none). */
export async function lastFullFeeVisit(input: { customerId: string; employeeId: string; productId: string; before: Date; zone: string; exceptAppointmentId?: string | null }, executor: Executor = getDb()): Promise<LastVisit | null> {
  const where = [
    eq(appointments.customerId, input.customerId),
    inArray(appointments.status, [...VISITED]),
    lt(appointmentItems.startsAt, input.before),
    eq(appointmentItems.employeeId, input.employeeId),
    eq(appointmentItems.productId, input.productId),
    or(isNull(appointmentItems.visitKind), eq(appointmentItems.visitKind, "new")),
  ];
  if (input.exceptAppointmentId) where.push(ne(appointments._id, input.exceptAppointmentId));
  const [row] = await executor
    .select({ id: appointments._id, startsAt: appointmentItems.startsAt })
    .from(appointmentItems)
    .innerJoin(appointments, eq(appointments._id, appointmentItems.appointmentId))
    .where(and(...where))
    .orderBy(desc(appointmentItems.startsAt))
    .limit(1);
  return row ? { appointmentId: row.id, day: businessDay(row.startsAt, input.zone) } : null;
}

/** The fee of one consultation, or null when the doctor prices none (the service's own price stands). A refusal is a 400. */
export async function decideFor(fees: ConsultationFees, input: { customerId: string; employeeId: string; productId: string; startsAt: Date; zone: string; asked?: "report" | null }, executor: Executor = getDb()): Promise<FeeDecision | null> {
  const lastVisit = await lastFullFeeVisit({ customerId: input.customerId, employeeId: input.employeeId, productId: input.productId, before: input.startsAt, zone: input.zone }, executor);
  const decision = decideConsultationFee(fees, { day: businessDay(input.startsAt, input.zone), lastVisit, asked: input.asked ?? null });
  if (isFeeRefusal(decision)) throw new ValidationError({ visitKind: [decision.refused] });
  return decision;
}

export interface ConsultationQuote extends FeeDecision {
  employeeId: string;
  productId: string;
}

/**
 * What a consultation would cost the patient if booked at `startsAt` (`appointments.view`): the same rule the booking runs.
 * Null when the doctor prices none.
 */
export async function quoteConsultation(
  actor: AppointmentActor,
  input: { locationId: string; customerId: string; employeeId: string; productId: string; startsAt: Date | string; visitKind?: "report" | null },
): Promise<ConsultationQuote | null> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.view, "You cannot see appointments");
  const locationId = assertId(input.locationId, "locationId");
  assertAppointmentBranch(actor, locationId);
  const employeeId = assertId(input.employeeId, "employeeId");
  const productId = assertId(input.productId, "productId");
  const customerId = assertId(input.customerId, "customerId");
  const startsAt = input.startsAt instanceof Date ? input.startsAt : new Date(input.startsAt);
  if (Number.isNaN(startsAt.getTime())) throw new ValidationError({ startsAt: ["Choose the date and time"] });
  const fees = (await consultationFeesOf([employeeId], productId)).get(employeeId);
  if (!fees) {
    if (input.visitKind === "report") throw new ValidationError({ visitKind: ["This doctor has no report fee"] });
    return null;
  }
  const decision = await decideFor(fees, { customerId, employeeId, productId, startsAt, zone: await appointmentZone(locationId), asked: input.visitKind ?? null });
  return decision ? { ...decision, employeeId, productId } : null;
}
