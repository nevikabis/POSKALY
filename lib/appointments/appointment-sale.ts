import { and, eq, isNull } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { appointments } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError } from "@/lib/api/errors";
import { auditAppointment } from "./appointment-audit";
import { assertAppointmentsOnPlan, assertId, APPOINTMENT_KEYS, requireAppointmentKey, type AppointmentActor } from "./appointment-actor";
import { heldDepositOfAppointment } from "./appointment-deposits";
import { emitAppointmentEvent, readAppointment, type AppointmentView } from "./appointment-store";
import { getWritableAppointment } from "./appointments";
import { moveAppointmentTicket } from "@/lib/queue/queue-tickets";

/**
 * CG3 W3-T3 (F7): check in, complete, sale.
 *
 * "Complete and take payment" marks the appointment Completed and answers the cart the web till opens as an incoming cart
 * (`IncomingCart`, `replace`; W3-T4 wires `wcmp/pos/cart-sources-host.tsx`): the services with their staff (the commission
 * person of each line), the package uses marked (the item's `holdingId`, W3-T6), and the deposit paid against the sale. The
 * sale is a normal till sale; when it completes the sale hook calls `linkAppointmentSale` (the sale names the appointment)
 * and `applyAppointmentDepositToSale` (./appointment-deposits.ts) takes the deposit's advance as payment. Without a till,
 * `mode: "draft"` makes a draft sale (a reserved seam: drafts are order headers) named `appointment:<id>`.
 */

export interface AppointmentCartLine {
  appointmentItemId: string;
  productId: string;
  name: string;
  qty: 1;
  unitPrice: number;
  /** The commission person of the line (the employee who does the service). */
  employeeId: string | null;
  /** A package or membership use that pays the line (W3-T6): the till redeems it instead of charging. */
  holdingId: string | null;
}

export interface AppointmentCart {
  appointmentId: string;
  number: string;
  customerId: string;
  locationId: string;
  lines: AppointmentCartLine[];
  /** The deposit paid and still held (applied to the sale), or null. */
  deposit: { amount: number; receiptId: string } | null;
}

export interface CompleteInput {
  /** `till`: answer the cart; `draft`: also make a draft sale; `none`: only mark it done (the sale is made elsewhere). */
  mode: "till" | "draft" | "none";
}

export interface CompleteResult {
  appointment: AppointmentView;
  cart: AppointmentCart | null;
  /** The draft made by `mode: "draft"`. */
  draftId: string | null;
}

async function cartOf(view: AppointmentView): Promise<AppointmentCart> {
  const deposit = await heldDepositOfAppointment(view.id);
  return {
    appointmentId: view.id,
    number: view.number,
    customerId: view.customerId,
    locationId: view.locationId,
    lines: view.items
      .filter((item) => item.employeeId !== null)
      .map((item) => ({ appointmentItemId: item.id, productId: item.productId, name: item.name, qty: 1 as const, unitPrice: item.price, employeeId: item.employeeId, holdingId: item.holdingId })),
    deposit: deposit ? { amount: deposit.amount, receiptId: deposit.receiptId } : null,
  };
}

export async function completeAppointment(actor: AppointmentActor, id: string, input: CompleteInput = { mode: "till" }, options: { now?: Date } = {}): Promise<CompleteResult> {
  await assertAppointmentsOnPlan();
  requireAppointmentKey(actor, APPOINTMENT_KEYS.book, "You cannot complete appointments");
  const now = options.now ?? new Date();
  // CLN-A (D-941): completing is acting: the person's own column unless they manage appointments (a doctor sees every one).
  const before = await getWritableAppointment(actor, assertId(id, "id"));
  if (before.status === "completed") {
    return { appointment: before, cart: input.mode === "none" ? null : await cartOf(before), draftId: null };
  }
  if (!["confirmed", "checked_in", "in_progress"].includes(before.status)) throw new ConflictError(`This appointment is ${before.status.replace("_", " ")}: it cannot be completed`, { status: before.status });
  await withTransaction("appointments.complete", async (tx) => {
    const [row] = await tx
      .update(appointments)
      .set({ status: "completed", completedAt: now, holdExpiresAt: null, startedAt: before.startedAt ?? now, version: before.version + 1, updatedAt: now })
      .where(and(eq(appointments._id, before.id), eq(appointments.version, before.version)))
      .returning();
    if (!row) throw new ConflictError("This appointment was changed by someone else. Reload it and try again.");
    // Clinic port B (posmic CLN-B, D-942): its serial ticket follows: completed is served.
    await moveAppointmentTicket(tx, row._id, "done", now);
    await emitAppointmentEvent(tx, "appointment.updated", row, now);
    await auditAppointment(actor, "STATUS_CHANGE", { area: "appointment", id: row._id, name: row.number, changes: { before: { status: before.status }, after: { status: "completed" } } }, tx);
  });
  const appointment = (await readAppointment(before.id))!;
  if (input.mode === "none") return { appointment, cart: null, draftId: null };
  const cart = await cartOf(appointment);
  const draftId: string | null = null;
  // BT port: Posify has no sale drafts; "draft" answers the cart as "till" does.
  return { appointment, cart, draftId };
}

/** The sale names the appointment (once): called in the sale's transaction by the till's sale hook. */
export async function linkAppointmentSale(tx: Tx, appointmentId: string, saleId: string, customerId: string | null = null): Promise<void> {
  // The till names the appointment, so a sale to another customer never takes it (W3-J2).
  const conditions = [eq(appointments._id, appointmentId), isNull(appointments.saleId), ...(customerId ? [eq(appointments.customerId, customerId)] : [])];
  const linked = await tx.update(appointments).set({ saleId }).where(and(...conditions)).returning({ id: appointments._id });
  // Clinic port B (posmic CLN-B, D-942): billed is served: the serial leaves the queue with the sale.
  if (linked.length > 0) await moveAppointmentTicket(tx, appointmentId, "done", new Date());
}

/** The appointment a sale was made for, or null. */
export async function appointmentOfSale(saleId: string): Promise<{ id: string; number: string } | null> {
  const [row] = await getDb().select({ id: appointments._id, number: appointments.number }).from(appointments).where(eq(appointments.saleId, saleId)).limit(1);
  return row ?? null;
}
