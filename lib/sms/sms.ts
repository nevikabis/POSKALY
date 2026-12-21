/**
 * SMS delivery: the text-message twin of `lib/email/email.ts`.
 *
 * Every text is written to the `SmsDelivery` outbox first and then sent at
 * once, so a provider hiccup becomes a retry instead of a lost message, and an
 * user can see in Settings → SMS what went out, what the carrier did with it,
 * and why anything failed. The cron that drains the email outbox drains this
 * one too (`/api/cron/email-deliveries`), so stores need no new schedule.
 */

import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { isUniqueViolation } from "@/lib/api/errors";
import { appBaseUrl } from "@/lib/app-url";
import {
  dropCustomerMessage,
  openCustomerMessage,
  syncCustomerMessage,
  syncCustomerMessages,
  type CustomerMessageDraft,
} from "@/lib/marketing/customer-messages";
import { db } from "@/lib/pg/client";
import { smsDeliveries } from "@/lib/pg/schema/identity";
import { resolveSmsSender, type ResolvedSmsSender } from "@/lib/settings/credentials";
import { sendHttpGatewayMessage } from "@/lib/sms/providers/http-gateway";
import { SmsProviderError } from "@/lib/sms/providers/provider-error";
import { getSettings } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import type { SmsDeliveryStatus } from "@/lib/sms/sms-delivery-status";
import { maskPhoneNumber } from "@/lib/sms/phone";
import { isSmsReady } from "@/lib/sms/sms-verification";
import {
  TWILIO_MAX_BODY_LENGTH,
  describeTwilioError,
  sendTwilioMessage,
} from "@/lib/sms/twilio";

/** Where Twilio posts delivery receipts. */
export const TWILIO_WEBHOOK_PATH = "/api/webhooks/twilio";

/** A `sending` row older than this belongs to an attempt that died. */
const STALE_SENDING_MS = 10 * 60_000;
/** Failed rows stay long enough to be read and retried from the log. */
const FAILED_RETENTION_MS = 90 * 24 * 60 * 60 * 1000;

type SmsSettings = Pick<ISettingsData, "sms">;

interface SmsSendResult {
  /** `retrying` is queued for the cron; `duplicate` was already sent once. */
  status: "sent" | "retrying" | "failed" | "duplicate";
  error?: string;
}

/** Whether a text can go out at all: switched on, and the chosen provider fully set up. */
export function isSmsDeliveryConfigured(settings?: SmsSettings | null): boolean {
  return Boolean(resolveSmsSender(settings));
}

/** One text through whichever provider the business picked. */
async function sendThrough(sender: ResolvedSmsSender, message: { to: string; body: string }) {
  if (sender.provider === "http") return sendHttpGatewayMessage(sender.config, message);
  return sendTwilioMessage(sender.config, { ...message, statusCallback: statusCallbackUrl() });
}

/**
 * The receipt URL handed to Twilio with each message. Only a public https
 * origin can receive one — on a localhost or plain-http install the message
 * still goes out, it just stays at "sent" in the log.
 */
function statusCallbackUrl(): string | undefined {
  const base = appBaseUrl();
  return base.startsWith("https://") ? `${base}${TWILIO_WEBHOOK_PATH}` : undefined;
}

function retryDelayMs(attempts: number) {
  const minutes = [1, 5, 30, 120];
  return minutes[Math.min(Math.max(attempts - 1, 0), minutes.length - 1)] * 60_000;
}

// Built where the settings page can build the same text for its preview.
export { buildNotificationSmsBody } from "@/lib/sms/sms-text";

/**
 * Whether Twilio can report what the carrier did with a text. Without a
 * public https address it cannot, and every text stays at "sent".
 */
export function smsDeliveryReceiptsEnabled(): boolean {
  return Boolean(statusCallbackUrl());
}

class SmsNotConfiguredError extends Error {
  constructor() {
    super("SMS is switched off or the SMS provider is not fully configured.");
    this.name = "SmsNotConfiguredError";
  }
}

/** The business's settings, for a send whose caller passed none. */
async function currentSettings() {
  return getSettings();
}

function outcomeOf(status: SmsDeliveryStatus | undefined): SmsSendResult["status"] {
  if (status === "sent" || status === "delivered") return "sent";
  if (status === "queued" || status === "sending" || status === "retrying") {
    return "retrying";
  }
  return "failed";
}

async function deliverSmsJob(
  jobId: string,
  settings?: SmsSettings,
): Promise<SmsSendResult> {
  const staleBefore = new Date(Date.now() - STALE_SENDING_MS);
  // `failed` is deliberately not claimable: a permanent failure only goes out
  // again through `retrySmsDelivery`, which a user asks for.
  const [job] = await db
    .update(smsDeliveries)
    .set({ status: "sending", lastAttemptAt: new Date(), attempts: sql`${smsDeliveries.attempts} + 1` })
    .where(
      and(
        eq(smsDeliveries._id, jobId),
        or(
          inArray(smsDeliveries.status, ["queued", "retrying"]),
          and(eq(smsDeliveries.status, "sending"), lte(smsDeliveries.lastAttemptAt, staleBefore)),
        ),
      ),
    )
    .returning();
  if (!job) {
    const [existing] = await db
      .select({ status: smsDeliveries.status })
      .from(smsDeliveries)
      .where(eq(smsDeliveries._id, jobId))
      .limit(1);
    return { status: outcomeOf(existing?.status) };
  }

  try {
    const resolvedSettings = settings || (await currentSettings());
    const sender = resolveSmsSender(resolvedSettings);
    if (!sender) throw new SmsNotConfiguredError();

    const result = await sendThrough(sender, { to: job.to, body: job.body });

    const sentAt = new Date();
    const retentionDays = resolvedSettings.sms?.logRetentionDays ?? 30;
    // Twilio counts the billable segments; the generic gateway does not.
    const segments = (result as { segments?: number }).segments;
    await db
      .update(smsDeliveries)
      .set({
        status: "sent",
        sentAt,
        provider: sender.provider,
        providerMessageId: result.sid,
        ...(segments ? { segments } : {}),
        expiresAt: new Date(sentAt.getTime() + retentionDays * 24 * 60 * 60 * 1000),
        lastError: null,
        errorCode: null,
        nextAttemptAt: null,
      })
      .where(eq(smsDeliveries._id, job._id));
    await syncCustomerMessage(job.customerMessageId, "sent", { segments });
    return { status: "sent" };
  } catch (error) {
    // Switching SMS off stops the queue rather than retrying into the void,
    // and a refusal the provider will repeat forever is not worth three more tries.
    const permanent =
      error instanceof SmsNotConfiguredError ||
      (error instanceof SmsProviderError && error.permanent);
    const exhausted = permanent || job.attempts >= job.maxAttempts;
    const message = (
      error instanceof Error ? error.message : "SMS delivery failed"
    ).slice(0, 1000);
    const errorCode =
      error instanceof SmsProviderError && error.code ? String(error.code) : undefined;
    const retryAfterMs =
      error instanceof SmsProviderError && error.retryAfterSeconds
        ? error.retryAfterSeconds * 1000
        : 0;

    await db
      .update(smsDeliveries)
      .set({
        status: exhausted ? "failed" : "retrying",
        lastError: message,
        // An earlier attempt's code must not be read as this attempt's.
        errorCode: errorCode ?? null,
        ...(exhausted
          ? { expiresAt: new Date(Date.now() + FAILED_RETENTION_MS), nextAttemptAt: null }
          : {
              nextAttemptAt: new Date(
                Date.now() + Math.max(retryDelayMs(job.attempts), retryAfterMs),
              ),
            }),
      })
      .where(eq(smsDeliveries._id, job._id));
    await syncCustomerMessage(job.customerMessageId, exhausted ? "failed" : "retrying", { error: message });
    // CRM P17: Twilio 21610 is a number that replied STOP. Remembered on the
    // customer's consent, so the next campaign does not pay to be refused again.
    if (error instanceof SmsProviderError && Number(error.code) === 21610 && job.customerMessageId) {
      await import("@/lib/marketing/consent-signals")
        .then(({ recordCarrierStop }) => recordCarrierStop(job.customerMessageId))
        .catch((signalError) => console.error("the STOP reply could not be recorded:", signalError));
    }
    console.error(`SMS to ${maskPhoneNumber(job.to)} failed:`, message);
    return { status: exhausted ? "failed" : "retrying", error: message };
  }
}

/** The one category that goes out before the sender is verified: the test that verifies it. */
export const SMS_TEST_CATEGORY = "sms-test";

/**
 * G8: sign-in and recovery codes. Tried once and never again (a retry would
 * deliver a code that has since been replaced), never resent from the log,
 * and their text is blanked as soon as the attempt is over, so the outbox
 * never holds a working code.
 */
export const SMS_AUTH_CODE_CATEGORY = "auth-otp";

/**
 * Queue a text and try it straight away. Never throws: a notification must
 * not fail the sale, status change or payment that triggered it.
 */
export async function sendSms(options: {
  /** E.164 — normalise with `normalizePhoneNumber` first. */
  to: string;
  body: string;
  category?: string;
  /** See `ISmsDelivery.dedupeKey`. */
  dedupeKey?: string;
  settings?: SmsSettings;
  /** Attempts before the text is given up; 1 means no retry at all. */
  maxAttempts?: number;
  /** What the log keeps instead of the text once the attempt is over (a code is never kept). */
  redactBodyAs?: string;
  /** A message to a customer: kept in their history, its state in step with this one's (docs/CRM_PLAN.md P19). */
  customerMessage?: CustomerMessageDraft;
}): Promise<SmsSendResult> {
  let customerMessageId: string | null = null;
  try {
    // N1: nothing is texted until an admin has switched SMS on AND a test went
    // out through the current sender (lib/sms/sms-verification.ts). Refused
    // before the outbox, so nothing waits to go out the moment it is verified.
    const settings = options.settings || (await currentSettings());
    if (options.category !== SMS_TEST_CATEGORY && !isSmsReady(settings as Parameters<typeof isSmsReady>[0])) {
      return { status: "failed", error: "SMS is not verified: send a test message from Settings → SMS first." };
    }
    // Checked before the insert as well as enforced by the unique index.
    if (options.dedupeKey && (await hasSmsWithKey(options.dedupeKey))) {
      return { status: "duplicate" };
    }
    // What the outbox model refused on insert (models/sms-delivery.model.ts).
    if (!options.to) throw new Error("SmsDelivery validation failed: to: Path `to` is required.");
    if (!options.body) throw new Error("SmsDelivery validation failed: body: Path `body` is required.");
    const body = options.body.slice(0, TWILIO_MAX_BODY_LENGTH);
    if (options.customerMessage) {
      customerMessageId = await openCustomerMessage(options.customerMessage, { channel: "sms", to: options.to, bodyOrSubject: body });
    }
    const [job] = await db
      .insert(smsDeliveries)
      .values({
        to: options.to,
        body,
        category: options.category || "notification",
        dedupeKey: options.dedupeKey ?? null,
        customerMessageId,
        ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
        status: "queued",
        nextAttemptAt: new Date(),
      })
      .returning({ _id: smsDeliveries._id })
      .catch(async (error: unknown) => {
        // Never queued (a repeat lost the race, or a refusal): no history either.
        await dropCustomerMessage(customerMessageId);
        throw error;
      });
    try {
      return await deliverSmsJob(job!._id, settings);
    } finally {
      if (options.redactBodyAs !== undefined) {
        await db
          .update(smsDeliveries)
          .set({ body: options.redactBodyAs })
          .where(eq(smsDeliveries._id, job!._id))
          .catch(() => undefined);
      }
    }
  } catch (error) {
    if (isUniqueViolation(error)) return { status: "duplicate" };
    const message = error instanceof Error ? error.message : "Could not queue the SMS";
    console.error("Failed to queue SMS:", message);
    return { status: "failed", error: message };
  }
}

/** The cron's half: everything due, oldest first. */
export async function processPendingSmsDeliveries(limit = 20) {
  const now = new Date();
  const staleBefore = new Date(now.getTime() - STALE_SENDING_MS);

  // An attempt that died on its last try can never be reclaimed (it is out of
  // attempts), so without this it would sit at "sending" until the clean-up.
  const lastError = "The last attempt never finished, so the message may or may not have been sent.";
  const abandoned = await db
    .update(smsDeliveries)
    .set({
      status: "failed",
      lastError,
      expiresAt: new Date(now.getTime() + FAILED_RETENTION_MS),
    })
    .where(
      and(
        eq(smsDeliveries.status, "sending"),
        lte(smsDeliveries.lastAttemptAt, staleBefore),
        gte(smsDeliveries.attempts, smsDeliveries.maxAttempts),
      ),
    )
    .returning({ customerMessageId: smsDeliveries.customerMessageId });
  await syncCustomerMessages(abandoned, "failed", { error: lastError });

  const jobs = await db
    .select({ _id: smsDeliveries._id })
    .from(smsDeliveries)
    .where(
      and(
        lt(smsDeliveries.attempts, smsDeliveries.maxAttempts),
        or(
          and(
            inArray(smsDeliveries.status, ["queued", "retrying"]),
            or(isNull(smsDeliveries.nextAttemptAt), lte(smsDeliveries.nextAttemptAt, now)),
          ),
          and(eq(smsDeliveries.status, "sending"), lte(smsDeliveries.lastAttemptAt, staleBefore)),
        ),
      ),
    )
    .orderBy(asc(smsDeliveries.createdAt), asc(smsDeliveries._id))
    .limit(Math.min(Math.max(limit, 1), 100));
  if (jobs.length === 0) return { processed: 0, sent: 0 };

  const settings = await currentSettings();
  const results = await Promise.allSettled(
    jobs.map((job) => deliverSmsJob(job._id, settings)),
  );
  return {
    processed: results.length,
    sent: results.filter(
      (result) => result.status === "fulfilled" && result.value.status === "sent",
    ).length,
  };
}

/** A user's "retry now": a fresh set of attempts, sent immediately. */
export async function retrySmsDelivery(jobId: string): Promise<SmsSendResult> {
  const [job] = await db
    .update(smsDeliveries)
    .set({
      status: "queued",
      attempts: 0,
      nextAttemptAt: new Date(),
      // A retried message is a new message to Twilio, with a new SID.
      lastError: null,
      errorCode: null,
      expiresAt: null,
      providerMessageId: null,
    })
    .where(
      and(
        eq(smsDeliveries._id, jobId),
        inArray(smsDeliveries.status, ["failed", "retrying", "undelivered"]),
        // A code is never sent again: its text is gone, and a newer code replaced it.
        ne(smsDeliveries.category, SMS_AUTH_CODE_CATEGORY),
      ),
    )
    .returning({ _id: smsDeliveries._id, customerMessageId: smsDeliveries.customerMessageId });
  if (!job) {
    return { status: "failed", error: "Only failed or waiting messages can be retried." };
  }
  await syncCustomerMessage(job.customerMessageId, "queued");
  return deliverSmsJob(job._id);
}

/** Twilio's final verdicts; everything earlier than delivery changes nothing. */
const RECEIPT_STATUS: Record<string, SmsDeliveryStatus> = {
  delivered: "delivered",
  read: "delivered",
  undelivered: "undelivered",
  failed: "failed",
  canceled: "failed",
};

/**
 * Record a delivery receipt. Only a row still at `sent` moves: receipts can
 * arrive out of order, and a final verdict is never overwritten by a later,
 * less final one.
 */
export async function applySmsDeliveryReceipt(params: {
  messageSid: string;
  messageStatus: string;
  errorCode?: string;
}): Promise<boolean> {
  const status = RECEIPT_STATUS[params.messageStatus.trim().toLowerCase()];
  if (!status) return false;

  const moved = await db
    .update(smsDeliveries)
    .set(
      status === "delivered"
        ? { status, deliveredAt: new Date() }
        : {
            status,
            lastError: describeTwilioError(
              params.errorCode,
              `The carrier reported the message as ${params.messageStatus}.`,
            ).slice(0, 1000),
            ...(params.errorCode ? { errorCode: params.errorCode.slice(0, 20) } : {}),
          },
    )
    .where(and(eq(smsDeliveries.providerMessageId, params.messageSid), eq(smsDeliveries.status, "sent")))
    .returning({ customerMessageId: smsDeliveries.customerMessageId, lastError: smsDeliveries.lastError });
  for (const row of moved) await syncCustomerMessage(row.customerMessageId, status, { error: row.lastError });
  return moved.length > 0;
}

async function hasSmsWithKey(dedupeKey: string): Promise<boolean> {
  const [row] = await db
    .select({ _id: smsDeliveries._id })
    .from(smsDeliveries)
    .where(eq(smsDeliveries.dedupeKey, dedupeKey))
    .limit(1);
  return row !== undefined;
}
