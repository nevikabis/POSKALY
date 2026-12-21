import { enqueueInTx } from "@/lib/port-shims/jobs";
import { APPOINTMENT_MESSAGE } from "./appointment-job-names";
import type { Tx } from "@/lib/pg/transaction";
import type { AppointmentMessageExtra, AppointmentMessageKind } from "./appointment-messages";

/**
 * CG3 W3-T3: queues one customer message in the transaction of the write that caused it (a rolled-back write sends
 * nothing; a committed one always sends). The job is `appointments.message` (jobs/src/catalog-appointments.ts).
 */
export async function queueAppointmentMessage(tx: Tx, appointmentId: string, kind: AppointmentMessageKind, extra?: AppointmentMessageExtra): Promise<void> {
  await enqueueInTx(
    tx,
    APPOINTMENT_MESSAGE,
    { v: 1, appointmentId, kind, ...(extra ? { extra } : {}) },
    { singletonKey: `appointment-message:${appointmentId}:${kind}:${extra?.startsAt ?? extra?.until ?? "now"}` },
  );
}

/** Queues a waiting-list offer (the time held for the customer, the link they answer by). */
export async function queueWaitlistOffer(tx: Tx, waitlistId: string, extra: AppointmentMessageExtra): Promise<void> {
  await enqueueInTx(tx, APPOINTMENT_MESSAGE, { v: 1, waitlistId, kind: "waitlist_offer", extra }, { singletonKey: `waitlist-offer:${waitlistId}:${extra.startsAt ?? "now"}` });
}
