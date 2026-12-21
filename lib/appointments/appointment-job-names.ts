import * as z from "zod";

// BT port wave 5: posmic's job catalogue for appointments (packages/jobs/src/catalog-appointments.ts); a job is its name and payload schema.
const defineJob = <S extends z.ZodType>(input: { name: string; schema: S; [key: string]: unknown }) => ({ name: input.name, schema: input.schema });
const KINDS = [
  "confirmation",
  "held",
  "confirmed_by_deposit",
  "reminder24",
  "reminder2",
  "moved",
  "cancelled",
  "request_accepted",
  "request_declined",
  "request_expired",
  "waitlist_offer",
  "deposit_released",
] as const;

/**
 * One message to a customer, queued in the transaction of the write that caused it (so a rolled-back write sends nothing).
 * The message's own claims (`*_sent_at`) make a run twice send once; a failed send is retried a few times.
 */
export const APPOINTMENT_MESSAGE = defineJob({
  name: "appointments.message",
  scope: "tenant",
  description: "Sends a customer one appointment message (confirmation, reminder, moved, cancelled, an offer) by the channels the shop chose.",
  schema: z.object({
    v: z.literal(1),
    /** The appointment the message is about; a waiting-list offer names the waiting-list entry instead. */
    appointmentId: z.string().regex(/^[0-9a-f]{24}$/).optional(),
    waitlistId: z.string().regex(/^[0-9a-f]{24}$/).optional(),
    kind: z.enum(KINDS),
    extra: z
      .object({
        until: z.string().optional(),
        amount: z.number().optional(),
        message: z.string().max(500).optional(),
        token: z.string().max(60).optional(),
        startsAt: z.string().optional(),
      })
      .optional(),
  }),
  queue: { retryLimit: 3, retryDelay: 30, retryBackoff: true, expireInSeconds: 120, notify: true },
  concurrency: 4,
});

/**
 * Every five minutes, per business that runs: the reminders now due (24 h and 2 h before), the unpaid online deposits
 * past their hold (the time is released), the reschedule requests past their answer time, the waiting-list offers past
 * their hold (the next match is offered), and the deposits still owed back after a close (retried).
 */
export const APPOINTMENT_SWEEP = defineJob({
  name: "appointments.sweep",
  scope: "tenant",
  description: "Sends due appointment reminders, releases unpaid deposit holds, expires requests and offers, and retries deposit refunds.",
  schema: z.object({ v: z.literal(1).optional(), at: z.string().datetime(), timezone: z.string().min(1).optional() }), // BT port: the cron route sends `at` alone.
  queue: { retryLimit: 1, retryDelay: 60, retryBackoff: true, expireInSeconds: 240 },
  concurrency: 2,
});
