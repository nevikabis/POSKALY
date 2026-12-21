/**
 * Email Service Configuration
 * Using Nodemailer with SMTP (Gmail compatible)
 */

import { createHash } from "node:crypto";
import { and, asc, eq, gte, inArray, isNull, lt, lte, ne, not, or, sql } from "drizzle-orm";
import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { isUniqueViolation } from "@/lib/api/errors";
import { db } from "@/lib/pg/client";
import { emailDeliveries } from "@/lib/pg/schema/identity";
import { getSettings } from "@/lib/settings/settings-store";
import { DEFAULT_STORE_NAME } from "@/config/branding.config";
import {
  dropCustomerMessage,
  openCustomerMessage,
  syncCustomerMessage,
  syncCustomerMessages,
  type CustomerMessageDraft,
} from "@/lib/marketing/customer-messages";
import {
  resolveSmtpConfig,
  resolveSmtpFromEmail,
  type ResolvedSmtpConfig,
} from "@/lib/settings/credentials";

type EmailConfig = ResolvedSmtpConfig;

/**
 * Build the email "From" header, resolving the sender address from DB settings
 * with a per-field .env fallback (SMTP_FROM). Works with or without settings.
 *
 * If the resolved value is already a full RFC header (e.g. SMTP_FROM is
 * `"Store" <no-reply@example.com>`), it is used verbatim instead of being
 * wrapped again with the display name.
 */
function buildFromHeader(settings?: ISettingsData | null): string {
  // Switched off, the page's login and sender are not in use (.env sends).
  const page = settings?.email?.enabled ? settings.email : undefined;
  const resolved =
    resolveSmtpFromEmail(settings) || page?.smtp?.user || getSenderEmail();

  if (resolved.includes("<") && resolved.includes(">")) return resolved;

  const name = page?.fromName || settings?.general?.storeName || getAppName();
  return `"${name}" <${resolved}>`;
}

/**
 * One pooled transport per SMTP configuration, on a server that keeps running.
 *
 * A transport per email opened a fresh connection — TCP, TLS and a login — for
 * every message, and a busy day sends many (receipts, invitations, alerts).
 * Pooled, they share connections that stay open between messages. A changed
 * configuration gets a new pool; the old one is closed.
 *
 * Not on a serverless host (Vercel): a frozen function wakes to sockets the
 * mail server has long since dropped, and the send would fail on them.
 */
let pooledTransport: { key: string; transporter: Transporter } | null = null;

function getTransporter(config: EmailConfig): Transporter {
  if (process.env.VERCEL) return nodemailer.createTransport(config);
  const key = createHash("sha256").update(JSON.stringify(config)).digest("hex");
  if (pooledTransport?.key !== key) {
    pooledTransport?.transporter.close();
    pooledTransport = {
      key,
      transporter: nodemailer.createTransport({ ...config, pool: true }),
    };
  }
  return pooledTransport.transporter;
}

/**
 * Resolve and create the one SMTP transport used by tests and live email.
 * TLS mode is derived from the port by resolveSmtpConfig:
 * 465 uses implicit TLS; 587 requires STARTTLS.
 */
export function createSmtpTransport(
  settings?: ISettingsData | null,
): { config: EmailConfig; transporter: Transporter } | null {
  const config = resolveSmtpConfig(settings);
  if (!config) return null;
  return { config, transporter: getTransporter(config) };
}

/**
 * Whether an email can actually go out, by the transport's own rule: SMTP
 * switched on in Settings, OR SMTP credentials in `.env`.
 *
 * The one question every "should I bother sending?" gate must ask, so an
 * `.env`-configured deployment and a Settings-configured one both send.
 */
export function isEmailDeliveryConfigured(
  settings?: Pick<ISettingsData, "email"> | null,
): boolean {
  return Boolean(resolveSmtpConfig(settings));
}

/**
 * Get sender email
 */
function getSenderEmail(): string {
  return process.env.SMTP_FROM || process.env.SMTP_USER || "no-reply@example.com";
}

/**
 * Get app name for emails
 */
export function getAppName(): string {
  return process.env.NEXT_PUBLIC_APP_NAME || DEFAULT_STORE_NAME;
}

interface EmailAttachment {
  filename: string;
  content: Buffer;
  contentType?: string;
}

function sanitizeEmailError(error: unknown): string {
  const raw = error instanceof Error ? error.message : "Email delivery failed";
  return raw
    .replace(/(pass(?:word)?|token|secret|authorization)\s*[=:]\s*[^\s,;]+/gi, "$1=[redacted]")
    .replace(/smtp:\/\/[^@\s]+@/gi, "smtp://[redacted]@")
    .slice(0, 1000);
}

/**
 * Attachment bytes as nodemailer needs them. The outbox keeps attachments in
 * a JSON column, which holds no bytes, so `content` is stored as base64
 * (`toStoredAttachments`) and read back into a Buffer here; handed on as the
 * string, nodemailer would mail the base64 text itself.
 */
function toAttachmentContent(content: unknown): Buffer {
  if (typeof content === "string") return Buffer.from(content, "base64");
  throw new Error("Queued email attachment content is unreadable");
}

/** Attachments as the outbox keeps them: the bytes as base64, a PDF unless named otherwise. */
function toStoredAttachments(attachments: EmailAttachment[] | undefined) {
  return (
    attachments?.map((att) => ({
      filename: att.filename,
      content: Buffer.from(att.content).toString("base64"),
      contentType: att.contentType || "application/pdf",
    })) ?? null
  );
}

/**
 * What the outbox model refused on insert (models/email-delivery.model.ts:
 * `to` and `subject` required, a subject of 500 characters at most), checked
 * here now that a table holds the row: such an email is reported unsent, as
 * the model's validation error made it.
 */
function assertQueueable(options: { to: string; subject: string }): void {
  if (!options.to) throw new Error("EmailDelivery validation failed: to: Path `to` is required.");
  if (!options.subject) throw new Error("EmailDelivery validation failed: subject: Path `subject` is required.");
  if (options.subject.length > 500) {
    throw new Error("EmailDelivery validation failed: subject: Path `subject` is longer than the maximum allowed length (500).");
  }
}

/**
 * Whether the mail server refused this recipient for good — the SMTP shape of
 * a hard bounce.
 *
 * Deliberately narrow. A 5xx also covers "relay access denied" and other
 * sender-side misconfiguration, and treating those as dead addresses would
 * give up on every recipient the first time the SMTP credentials lapsed. Only
 * a rejection naming this recipient, or the "no such mailbox" enhanced codes,
 * counts. Exported for the test that pins that line.
 */
export function isHardBounce(error: unknown, recipient: string): boolean {
  const err = error as {
    responseCode?: number;
    response?: string;
    rejected?: unknown[];
  } | null;
  if (!err) return false;
  const code = Number(err.responseCode || 0);
  if (code < 500 || code >= 600) return false;

  const rejected = Array.isArray(err.rejected)
    ? err.rejected.map((value) => String(value).toLowerCase())
    : [];
  if (rejected.includes(recipient.toLowerCase())) return true;

  const response = String(err.response || "");
  return /5\.1\.[0-6]|unknown user|user unknown|no such user|mailbox (?:unavailable|not found)|recipient (?:rejected|not found)|does not exist/i.test(
    response,
  );
}

function retryDelayMs(attempts: number) {
  const minutes = [1, 5, 30, 120];
  return minutes[Math.min(Math.max(attempts - 1, 0), minutes.length - 1)] * 60_000;
}

async function deliverEmailJob(
  jobId: string,
  settings?: ISettingsData,
): Promise<boolean> {
  const staleBefore = new Date(Date.now() - 10 * 60_000);
  const [job] = await db
    .update(emailDeliveries)
    .set({ status: "sending", lastAttemptAt: new Date(), attempts: sql`${emailDeliveries.attempts} + 1` })
    .where(
      and(
        eq(emailDeliveries._id, jobId),
        or(
          inArray(emailDeliveries.status, ["queued", "retrying", "failed"]),
          and(eq(emailDeliveries.status, "sending"), lte(emailDeliveries.lastAttemptAt, staleBefore)),
        ),
      ),
    )
    .returning();
  if (!job) {
    const [existing] = await db
      .select({ status: emailDeliveries.status })
      .from(emailDeliveries)
      .where(eq(emailDeliveries._id, jobId))
      .limit(1);
    return existing?.status === "sent";
  }

  try {
    const resolvedSettings = settings || (await currentSettings());
    const transport = createSmtpTransport(resolvedSettings);
    if (!transport) throw new Error("SMTP is not configured or enabled");

    const from = job.from || buildFromHeader(resolvedSettings);
    if (!job.html) throw new Error("Queued email content is unavailable");
    const info = await transport.transporter.sendMail({
      from,
      to: job.to,
      subject: job.subject,
      replyTo: job.replyTo ?? undefined,
      html: job.html,
      text: job.text || job.html.replace(/<[^>]*>/g, ""),
      // `List-Unsubscribe` and friends: set per message by the caller.
      ...(job.headers ? { headers: job.headers } : {}),
      attachments: job.attachments?.map((attachment) => ({
        filename: attachment.filename,
        contentType: attachment.contentType,
        content: toAttachmentContent(attachment.content),
      })),
    });

    const sentAt = new Date();
    const retentionDays = resolvedSettings.email?.logRetentionDays ?? 30;
    await db
      .update(emailDeliveries)
      .set({
        status: "sent",
        sentAt,
        providerMessageId: info.messageId ?? null,
        lastError: null,
        nextAttemptAt: null,
        expiresAt: new Date(sentAt.getTime() + retentionDays * 24 * 60 * 60 * 1000),
        // A sent message cannot be retried, so retain metadata only.
        html: null,
        text: null,
        attachments: null,
      })
      .where(eq(emailDeliveries._id, job._id));
    await syncCustomerMessage(job.customerMessageId, "sent");
    return true;
  } catch (error) {
    // A refused recipient will be refused again, so it ends the job here
    // rather than after four more attempts: continuing to send to a dead
    // mailbox is what ruins a sender's reputation for the addresses that do
    // work.
    const hardBounce = isHardBounce(error, job.to);
    const exhausted = hardBounce || job.attempts >= job.maxAttempts;
    const lastError = sanitizeEmailError(error);
    await db
      .update(emailDeliveries)
      .set({
        status: exhausted ? "failed" : "retrying",
        ...(hardBounce ? { hardBounce: true } : {}),
        lastError,
        nextAttemptAt: exhausted ? null : new Date(Date.now() + retryDelayMs(job.attempts)),
        ...(exhausted ? { expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000) } : {}),
      })
      .where(eq(emailDeliveries._id, job._id));
    await syncCustomerMessage(job.customerMessageId, exhausted ? "failed" : "retrying", { error: lastError });
    // CRM §4.2: an address the mail server refused for good takes no more offers until it changes.
    if (hardBounce && job.customerMessageId) {
      await import("@/lib/marketing/consent-signals")
        .then(({ recordHardBounce }) => recordHardBounce(job.customerMessageId))
        .catch((signalError) => console.error("the bounce could not be recorded:", signalError));
    }
    console.error("Failed to send email:", lastError);
    return false;
  }
}

/**
 * The business's settings, for a send whose caller passed none.
 */
async function currentSettings(): Promise<ISettingsData> {
  return await getSettings();
}

export async function processPendingEmailDeliveries(limit = 20) {
  const now = new Date();
  const staleBefore = new Date(Date.now() - 10 * 60_000);

  // A send that died on its last try can never be reclaimed (it is out of
  // attempts), so without this it would sit at "sending" for good: never
  // sent, never failed, never reaped. The SMS outbox has the same sweep.
  const lastError = "The last attempt never finished, so the email may or may not have been sent.";
  const abandoned = await db
    .update(emailDeliveries)
    .set({
      status: "failed",
      lastError,
      expiresAt: new Date(now.getTime() + 90 * 24 * 60 * 60 * 1000),
      nextAttemptAt: null,
    })
    .where(
      and(
        eq(emailDeliveries.status, "sending"),
        lte(emailDeliveries.lastAttemptAt, staleBefore),
        gte(emailDeliveries.attempts, emailDeliveries.maxAttempts),
      ),
    )
    .returning({ customerMessageId: emailDeliveries.customerMessageId });
  await syncCustomerMessages(abandoned, "failed", { error: lastError });

  const jobs = await db
    .select({ _id: emailDeliveries._id })
    .from(emailDeliveries)
    .where(
      and(
        lt(emailDeliveries.attempts, emailDeliveries.maxAttempts),
        or(
          and(
            inArray(emailDeliveries.status, ["queued", "retrying"]),
            or(isNull(emailDeliveries.nextAttemptAt), lte(emailDeliveries.nextAttemptAt, now)),
          ),
          and(eq(emailDeliveries.status, "sending"), lte(emailDeliveries.lastAttemptAt, staleBefore)),
        ),
      ),
    )
    .orderBy(asc(emailDeliveries.createdAt), asc(emailDeliveries._id))
    .limit(Math.min(Math.max(limit, 1), 100));

  const results = await Promise.allSettled(
    jobs.map((job) => deliverEmailJob(job._id)),
  );
  return {
    processed: results.length,
    sent: results.filter(
      (result) => result.status === "fulfilled" && result.value,
    ).length,
  };
}

export async function retryEmailDelivery(jobId: string) {
  const [job] = await db
    .update(emailDeliveries)
    .set({ status: "queued", attempts: 0, nextAttemptAt: new Date(), lastError: null })
    .where(and(eq(emailDeliveries._id, jobId), inArray(emailDeliveries.status, ["failed", "retrying"])))
    .returning({ _id: emailDeliveries._id, customerMessageId: emailDeliveries.customerMessageId });
  if (!job) return false;
  await syncCustomerMessage(job.customerMessageId, "queued");
  return deliverEmailJob(job._id);
}

interface SendEmailOptions {
  to: string;
  subject: string;
  html: string;
  text?: string;
  replyTo?: string;
  settings?: ISettingsData;
  attachments?: EmailAttachment[];
  category?: string;
  /** Extra SMTP headers for this one message. */
  headers?: Record<string, string>;
  /**
   * The event this email announces, for this recipient. A second call with
   * the same key queues nothing and reports the first as sent: an event that
   * fires twice must not mail the recipient twice. Checked before the insert
   * as well as enforced by the unique index, so a database whose index was
   * never built still holds.
   */
  dedupeKey?: string;
  /**
   * Tries before the job is marked failed (4 by default). The settings page's
   * test email sends once: a test that failed and then went out by itself
   * half an hour later said nothing about the settings being tested.
   */
  maxAttempts?: number;
  /** An email to a customer: kept in their history by its subject, its state in step with this one's (docs/CRM_PLAN.md P19). */
  customerMessage?: CustomerMessageDraft;
}

/** The history row for an email about to be queued, if it is a customer's. */
function openEmailHistory(options: SendEmailOptions): Promise<string | null> {
  return options.customerMessage
    ? openCustomerMessage(options.customerMessage, { channel: "email", to: options.to, bodyOrSubject: options.subject })
    : Promise.resolve(null);
}

/**
 * Send email helper
 */
export async function sendEmail(options: SendEmailOptions): Promise<boolean> {
  return (await sendEmailWithOutcome(options)).sent;
}

/**
 * `sendEmail`, with the mail server's answer when the send failed: the
 * sanitized error the outbox keeps on the job. The settings page's test email
 * shows it where the admin is looking, instead of pointing at the log.
 */
export async function sendEmailWithOutcome(
  options: SendEmailOptions,
): Promise<{ sent: boolean; error?: string }> {
  let customerMessageId: string | null = null;
  try {
    const settings = options.settings;
    // A business that never set up SMTP has opted out of email: queueing would
    // only log a failure per event and leave rows for the retry cron to chew.
    if (!isEmailDeliveryConfigured(settings ?? (await currentSettings()))) {
      return { sent: false };
    }
    if (options.dedupeKey && (await hasEmailWithKey(options.dedupeKey))) {
      return { sent: true };
    }
    assertQueueable(options);
    customerMessageId = await openEmailHistory(options);
    const [job] = await db
      .insert(emailDeliveries)
      .values({
        to: options.to,
        subject: options.subject,
        from: buildFromHeader(settings),
        replyTo: options.replyTo ?? null,
        html: options.html,
        text: options.text || options.html.replace(/<[^>]*>/g, ""),
        attachments: toStoredAttachments(options.attachments),
        category: options.category || "transactional",
        headers: options.headers ?? null,
        dedupeKey: options.dedupeKey ?? null,
        customerMessageId,
        ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
        status: "queued",
        nextAttemptAt: new Date(),
      })
      .returning({ _id: emailDeliveries._id })
      .catch(async (error: unknown) => {
        // Never queued (a repeat lost the race, or a refusal): no history either.
        await dropCustomerMessage(customerMessageId);
        throw error;
      });
    if (await deliverEmailJob(job!._id, settings)) return { sent: true };
    const [failed] = await db
      .select({ lastError: emailDeliveries.lastError })
      .from(emailDeliveries)
      .where(eq(emailDeliveries._id, job!._id))
      .limit(1);
    return { sent: false, error: failed?.lastError ?? undefined };
  } catch (error) {
    if (isUniqueViolation(error)) return { sent: true };
    const message = sanitizeEmailError(error);
    console.error("Failed to queue email:", message);
    return { sent: false, error: message };
  }
}

/**
 * What became of one outbox email, as evidence: `sent` only once the mail
 * server ACCEPTED it (`sentAt` is that moment), `failed` with whether the
 * address itself was refused, anything else still on its way.
 */
export type EmailDeliveryOutcome = {
  jobId?: string;
  status: "queued" | "sending" | "retrying" | "sent" | "failed" | "cancelled" | "unconfigured";
  sentAt?: Date;
  hardBounce?: boolean;
  error?: string;
};

export async function readEmailDelivery(jobId: string): Promise<EmailDeliveryOutcome | null> {
  const [job] = await db
    .select({
      status: emailDeliveries.status,
      sentAt: emailDeliveries.sentAt,
      hardBounce: emailDeliveries.hardBounce,
      lastError: emailDeliveries.lastError,
    })
    .from(emailDeliveries)
    .where(eq(emailDeliveries._id, jobId))
    .limit(1);
  if (!job) return null;
  return {
    jobId,
    status: job.status,
    ...(job.sentAt ? { sentAt: job.sentAt } : {}),
    ...(job.hardBounce ? { hardBounce: true } : {}),
    ...(job.lastError ? { error: job.lastError } : {}),
  };
}

/**
 * `sendEmail` for a caller that needs evidence rather than a boolean: the
 * outbox job behind the message and what became of it. A message already
 * queued under the same `dedupeKey` is not sent again — its job and its real
 * status are returned, never a blanket "sent" (which `sendEmail` reports for
 * a duplicate, sent or not).
 */
export async function queueEmailWithEvidence(
  options: SendEmailOptions & { dedupeKey: string },
): Promise<EmailDeliveryOutcome> {
  const settings = options.settings;
  if (!isEmailDeliveryConfigured(settings ?? (await currentSettings()))) {
    return { status: "unconfigured" };
  }
  let jobId = await emailIdWithKey(options.dedupeKey);
  if (!jobId) {
    let customerMessageId: string | null = null;
    try {
      assertQueueable(options);
      customerMessageId = await openEmailHistory(options);
      const [job] = await db
        .insert(emailDeliveries)
        .values({
          to: options.to,
          subject: options.subject,
          from: buildFromHeader(settings),
          replyTo: options.replyTo ?? null,
          html: options.html,
          text: options.text || options.html.replace(/<[^>]*>/g, ""),
          category: options.category || "transactional",
          headers: options.headers ?? null,
          dedupeKey: options.dedupeKey,
          customerMessageId,
          ...(options.maxAttempts ? { maxAttempts: options.maxAttempts } : {}),
          status: "queued",
          nextAttemptAt: new Date(),
        })
        .returning({ _id: emailDeliveries._id })
        .catch(async (error: unknown) => {
          await dropCustomerMessage(customerMessageId);
          throw error;
        });
      jobId = job!._id;
      await deliverEmailJob(jobId, settings);
    } catch (error) {
      if (!isUniqueViolation(error)) {
        return { status: "failed", error: sanitizeEmailError(error) };
      }
      jobId = await emailIdWithKey(options.dedupeKey);
    }
  }
  if (!jobId) return { status: "failed", error: "The email could not be queued" };
  return (await readEmailDelivery(jobId)) ?? { jobId, status: "queued" };
}

/** The outbox row queued under a dedupe key, if any. */
async function emailIdWithKey(dedupeKey: string): Promise<string | undefined> {
  const [row] = await db
    .select({ _id: emailDeliveries._id })
    .from(emailDeliveries)
    .where(eq(emailDeliveries.dedupeKey, dedupeKey))
    .limit(1);
  return row?._id;
}

async function hasEmailWithKey(dedupeKey: string): Promise<boolean> {
  return (await emailIdWithKey(dedupeKey)) !== undefined;
}


/**
 * Drop an unsent email's body from the outbox, leaving the row in the log
 * with its failure. For a message whose content must not be retried or read
 * later — a "set your password" link that has been spent.
 */
export async function discardEmailContent(jobId: string): Promise<void> {
  await db
    .update(emailDeliveries)
    .set({ html: null, text: null, attachments: null })
    .where(and(eq(emailDeliveries._id, jobId), ne(emailDeliveries.status, "sent")));
}

/**
 * The addresses among `to` (lower-cased) that were sent an email of one of
 * these categories since `since`, or have one on its way. Rows whose dedupe
 * key starts with `excludeKeyPrefix` — the caller's own earlier tries — do
 * not count.
 */
export async function recentEmailRecipients(params: {
  to: string[];
  categories: string[];
  since: Date;
  excludeKeyPrefix?: string;
}): Promise<Set<string>> {
  if (params.to.length === 0) return new Set();
  if (params.categories.length === 0) return new Set();
  const rows = await db
    .select({ to: emailDeliveries.to })
    .from(emailDeliveries)
    .where(
      and(
        inArray(emailDeliveries.to, params.to),
        inArray(emailDeliveries.category, params.categories),
        gte(emailDeliveries.createdAt, params.since),
        inArray(emailDeliveries.status, ["queued", "sending", "retrying", "sent"]),
        // A row with no key is not one of the caller's tries.
        params.excludeKeyPrefix
          ? or(
              isNull(emailDeliveries.dedupeKey),
              not(sql`starts_with(${emailDeliveries.dedupeKey}, ${params.excludeKeyPrefix})`),
            )
          : undefined,
      ),
    );
  return new Set(rows.map((row) => row.to.toLowerCase()));
}
