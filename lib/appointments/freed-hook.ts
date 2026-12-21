import type { AppointmentRow } from "@/lib/pg/schema";

/**
 * CG3 W3-T3 (F5): a time freed by a cancellation or a move is offered to the waiting list after the commit. The waiting
 * list (./waitlist.ts) registers its handler here, so the write paths do not import it (it imports them).
 */
export type FreedTime = Pick<AppointmentRow, "_id" | "locationId" | "startsAt" | "endsAt"> & { items: Array<{ productId: string; employeeId: string | null; startsAt: Date; endsAt: Date }> };

type Handler = (freed: FreedTime, now: Date) => Promise<void>;

let handler: Handler | null = null;

export function setFreedTimeHandler(next: Handler | null): void {
  handler = next;
}

/** Best effort: the offer never fails the write that freed the time. */
export async function notifyFreedTime(freed: FreedTime, now: Date): Promise<void> {
  if (!handler) return;
  try {
    await handler(freed, now);
  } catch (error) {
    console.error("[appointments] the waiting list could not be offered a freed time:", error);
  }
}
