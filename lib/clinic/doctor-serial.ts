import { and, asc, eq, inArray, isNotNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointmentItems, customers, queueServices, queueTickets, type AppointmentRow } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { insertTicketIn, queueDayAt, textSerialIssued, ticketPhoneOf, ticketStanding } from "@/lib/queue/queue-tickets";
import { QUEUE_FEATURE } from "./doctor-profiles";

/**
 * BT T2 Clinic (D-755): one check-in, one token. When an appointment is checked in and one of its doctors has their own
 * serial at the branch (clinic/doctor-profiles.ts, `queue_services.employee_id`), the check-in's transaction takes that
 * serial's next number for the appointment (`queue_tickets.appointment_id`, unique), with the patient's phone; after the
 * commit the patient gets a text with their number, the number being seen and how many wait before them. A walk-in takes a
 * number of the same serial at the desk (queue-tickets.ts `issueTicket`, which texts the same way).
 *
 * Nothing stops a check-in: a plan without queue tickets, a paused serial or a doctor without one simply issues nothing.
 *
 * CLN-B (D-942): the token then follows its appointment (queue-tickets.ts `moveAppointmentTicket`): started is serving, completed
 * or billed is served, cancelled is left, a no-show is a no-show; each in the appointment's own transaction.
 */

export interface DoctorSerialIssued {
  ticketId: string;
  label: string;
  serviceName: string;
  hasPhone: boolean;
}

export interface AppointmentSerialView {
  ticketId: string;
  label: string;
  serviceId: string;
  serviceName: string;
  status: string;
  nowServing: string | null;
  ahead: number;
}

type TicketRow = typeof queueTickets.$inferSelect;
const issuedRows = new WeakMap<DoctorSerialIssued, { row: TicketRow; serviceName: string }>();

/** Issues the appointment's serial in the check-in's transaction (null: none to issue). A second call answers the first token. */
export async function issueDoctorSerial(tx: Executor, appointment: Pick<AppointmentRow, "_id" | "locationId" | "customerId">, now: Date): Promise<DoctorSerialIssued | null> {
  const [had] = await tx.select().from(queueTickets).where(eq(queueTickets.appointmentId, appointment._id)).limit(1);
  if (had) return null;
  const doctors = (
    await tx
      .select({ employeeId: appointmentItems.employeeId })
      .from(appointmentItems)
      .where(and(eq(appointmentItems.appointmentId, appointment._id), isNotNull(appointmentItems.employeeId)))
      .orderBy(asc(appointmentItems.position))
  ).flatMap((item) => (item.employeeId ? [item.employeeId] : []));
  if (doctors.length === 0) return null;
  const serials = await tx
    .select({ id: queueServices._id, employeeId: queueServices.employeeId, name: queueServices.name })
    .from(queueServices)
    .where(and(eq(queueServices.locationId, appointment.locationId), inArray(queueServices.employeeId, doctors), eq(queueServices.status, "active")));
  const serial = doctors.map((id) => serials.find((service) => service.employeeId === id)).find(Boolean);
  if (!serial || !(await tenantHasFeature(QUEUE_FEATURE))) return null;
  const [customer] = await tx.select({ phone: customers.phone }).from(customers).where(eq(customers._id, appointment.customerId)).limit(1);
  const phone = await ticketPhoneOf(customer?.phone ?? null, { lenient: true });
  const day = await queueDayAt(appointment.locationId, now);
  // CLN-B (D-942): the ticket names the patient, so the console shows who holds it.
  const { row } = await insertTicketIn(tx, { locationId: appointment.locationId, serviceId: serial.id, day, phone, source: "counter", appointmentId: appointment._id, customerId: appointment.customerId }, now);
  const issued: DoctorSerialIssued = { ticketId: row._id, label: row.label, serviceName: serial.name, hasPhone: row.phone !== null };
  issuedRows.set(issued, { row, serviceName: serial.name });
  return issued;
}

/** After the commit: the patient's text (a failure is logged, never raised). */
export async function textDoctorSerial(issued: DoctorSerialIssued): Promise<void> {
  const held = issuedRows.get(issued);
  if (held) await textSerialIssued(held.row, held.serviceName);
}

/** The serials appointments were given, with where each stands now (by appointment id). */
export async function serialsOfAppointments(ids: readonly string[], executor: Executor = getDb()): Promise<Map<string, AppointmentSerialView>> {
  if (ids.length === 0) return new Map();
  const rows = await executor.select().from(queueTickets).where(inArray(queueTickets.appointmentId, [...ids]));
  if (rows.length === 0) return new Map();
  const names = new Map(
    (await executor.select({ id: queueServices._id, name: queueServices.name }).from(queueServices).where(inArray(queueServices._id, [...new Set(rows.map((row) => row.serviceId))]))).map((row) => [row.id, row.name]),
  );
  const out = new Map<string, AppointmentSerialView>();
  for (const row of rows) {
    const standing = await ticketStanding(row, executor);
    out.set(row.appointmentId!, { ticketId: row._id, label: row.label, serviceId: row.serviceId, serviceName: names.get(row.serviceId) ?? "", status: row.status, nowServing: standing.nowServing, ahead: standing.ahead });
  }
  return out;
}
