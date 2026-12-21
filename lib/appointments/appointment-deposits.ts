import type { AppointmentRow, appointments } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import type { SaleRecord } from "@/lib/sales/sale-record";
import type { PolicyDecision } from "./appointment-rules";
import type { AppointmentActor } from "./appointment-actor";

/**
 * BT port wave 5: posmic took an appointment's deposit online (a PayMate pay link held as the customer's advance).
 * Posify does not port online payments (docs/CLOUD_PORT.md, a decision, not a stub): no deposit link is ever made, so
 * an appointment never holds a deposit. A late-cancel or no-show fee still goes on the customer's account
 * (`feeAmount`), and the customer pays at the till with Posify's own tenders.
 */

export interface DepositLink {
  requestId: string;
  payUrl: string | null;
  amount: number;
  expiresAt: Date;
}

export interface HeldAppointmentDeposit {
  appointmentId: string;
  number: string;
  receiptId: string;
  customerId: string;
  amount: number;
  currency: string;
}

export async function depositsPossible(): Promise<boolean> {
  return false;
}

export async function createDepositLink(_appointmentId: string, _options: { expiresInMinutes?: number | null; now?: Date } = {}): Promise<DepositLink> {
  throw new Error("Online deposits are not available: take the deposit at the till");
}

export async function cancelDepositLink(_row: Pick<AppointmentRow, "depositRequestId" | "depositStatus">): Promise<void> {}

export async function applyPolicyToDeposit(
  _tx: Tx,
  _row: AppointmentRow,
  decision: PolicyDecision,
  _actor: Pick<AppointmentActor, "userId" | "name">,
  _now: Date,
): Promise<Partial<typeof appointments.$inferInsert>> {
  return { depositStatus: null, depositAmount: null, feeAmount: decision.fee > 0 ? decision.fee : null };
}

export async function refundRemainingDeposit(_appointmentId: string, _options: { now?: Date } = {}): Promise<"refunded" | "nothing" | "failed"> {
  return "nothing";
}

export async function heldDepositOfAppointment(_appointmentId: string): Promise<HeldAppointmentDeposit | null> {
  return null;
}

export async function applyAppointmentDepositToSale(_tx: Tx, _deposit: HeldAppointmentDeposit, _sale: SaleRecord, _by: { userId: string; name: string }, _now: Date): Promise<void> {}
