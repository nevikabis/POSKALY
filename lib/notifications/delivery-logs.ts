import { and, count, desc, eq, gte, ilike, inArray, isNotNull, lt, ne, or, sql, type SQL } from "drizzle-orm";
import * as z from "zod";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { likeContains } from "@/lib/api/validate";
import { isValidId } from "@/lib/ids";
import { accountingContextOf } from "@/lib/accounting/accounting-context";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { addDays, dayStart } from "@/lib/dates/business-time";
import { isEmailDeliveryConfigured, retryEmailDelivery } from "@/lib/email/email";
import { db } from "@/lib/pg/client";
import { emailDeliveries, smsDeliveries } from "@/lib/pg/schema/identity";
import { retrySmsDelivery, SMS_AUTH_CODE_CATEGORY, smsDeliveryReceiptsEnabled } from "@/lib/sms/sms";
import { isSmsReady } from "@/lib/sms/sms-verification";
import type { EmailDeliveryStatus } from "@/lib/email/email-delivery-status";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { SMS_DELIVERY_STATUSES } from "@/lib/sms/sms-delivery-status";
import {
  DELIVERY_LOG_GROUPS,
  canResendDelivery,
  countDeliveryLogGroups,
  deliveryLogFilter,
  deliveryLogRange,
  isDeliveryLogGroup,
  statusesInGroup,
  type DeliveryLogCounts,
  type DeliveryLogFilter,
} from "@/lib/notifications/delivery-log-groups";

/**
 * The email and SMS delivery logs (Settings → Email → Delivery log, Settings →
 * SMS → Delivery log): the reads both the pages and the list routes make, and
 * the resends. The outboxes themselves are written by `lib/email/email.ts` and
 * `lib/sms/sms.ts`; a resend goes back through them.
 */

export type DeliveryLogKind = "email" | "sms";

const EMAIL_STATUSES: readonly EmailDeliveryStatus[] = [
  "queued",
  "sending",
  "retrying",
  "sent",
  "failed",
  "cancelled",
];

/** What each log's search looks in. */
const SEARCH_FIELDS: Record<DeliveryLogKind, readonly string[]> = {
  email: ["to", "subject", "category"],
  sms: ["to", "body", "category"],
};

/** Each log's table, and its searched columns by field. */
const OUTBOX = {
  email: {
    table: emailDeliveries,
    columns: { to: emailDeliveries.to, subject: emailDeliveries.subject, category: emailDeliveries.category },
  },
  sms: {
    table: smsDeliveries,
    columns: { to: smsDeliveries.to, body: smsDeliveries.body, category: smsDeliveries.category },
  },
} as const;

/** A log's filter as the query's WHERE: the window, and the search in any of its fields. */
function whereOf(kind: DeliveryLogKind, filter: DeliveryLogFilter): SQL | undefined {
  const { table, columns } = OUTBOX[kind];
  const conditions: Array<SQL | undefined> = [];
  if (filter.window) {
    conditions.push(gte(table.createdAt, filter.window.from), lt(table.createdAt, filter.window.to));
  }
  if (filter.search) {
    const pattern = likeContains(filter.search);
    conditions.push(
      or(...filter.searchFields.map((field) => ilike(columns[field as keyof typeof columns], pattern))),
    );
  }
  return and(...conditions);
}

/**
 * The business's settings; the date range's timezone (`accountingContextOf`)
 * is read from them too.
 */
async function currentSettings() {
  return getSettingsLean();
}

/** The query string of a log page and of its list route. A bad value falls back rather than failing the page. */
export const DeliveryLogQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000).catch(1),
  // The table's page sizes go up to 100.
  limit: z.coerce.number().int().min(5).max(100).catch(10),
  group: z.enum(["all", ...DELIVERY_LOG_GROUPS]).catch("all"),
  // The lists' Date filter value; a hand-edited one reads as the whole log.
  range: z.string().max(40).transform(deliveryLogRange).catch("all"),
  search: z.string().trim().max(200).catch(""),
});
export type DeliveryLogQuery = z.infer<typeof DeliveryLogQuerySchema>;

/** "Resend all failed": the picked rows, or every failed one the log shows by its range and search. */
export const ResendFailedSchema = z.object({
  action: z.literal("retry_failed"),
  ids: z.array(z.string().regex(/^[a-f0-9]{24}$/i)).max(100).optional(),
  // Refused rather than read as the whole log: a bad range must not resend everything.
  range: z.string().max(40).refine((value) => deliveryLogRange(value) === value, "Choose a date range").optional(),
  search: z.string().max(200).optional(),
});
export type ResendFailedInput = z.infer<typeof ResendFailedSchema>;

/** One row of a log, as the screen shows it. */
export interface DeliveryLogRow {
  id: string;
  to: string;
  /** The email's subject, or the text itself (short enough to keep). */
  summary: string;
  category: string;
  status: string;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  /** SMS only: the billable segments, when Twilio counted more than one. */
  segments: number | null;
  createdAt: string;
  /** When the provider accepted it. */
  sentAt: string | null;
  canResend: boolean;
}

export interface DeliveryLogList {
  kind: DeliveryLogKind;
  items: DeliveryLogRow[];
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  /** Rows per tab, over the range and search (not the tab). */
  counts: DeliveryLogCounts;
  /**
   * Whether anything can be sent now: for email, a mail server is set up; for
   * SMS, the sender is verified (`isSmsReady`). A resend is refused otherwise.
   */
  ready: boolean;
  /** SMS only: whether Twilio can post the carrier's verdict back here. */
  receipts: boolean | null;
  /** The server's clock when it read the log (ISO): "today" in the date picker. */
  now: string;
}

function iso(value: unknown): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * The instants a date range covers, counted on the business's calendar like
 * every list's Date filter: from its first day's start to the start of the
 * day after its last. None for the whole log.
 */
async function rangeWindow(range: string | undefined, now: Date): Promise<{ from: Date; to: Date } | null> {
  if (!range || range === "all") return null;
  const { timezone } = accountingContextOf(await currentSettings());
  const days = businessDaysOf(range, now, timezone);
  return days ? { from: dayStart(days.from, timezone), to: dayStart(addDays(days.to, 1), timezone) } : null;
}

/** The rows of a log: the range and search, then the tab. */
async function listFilters(kind: DeliveryLogKind, query: DeliveryLogQuery, now: Date) {
  const base = whereOf(
    kind,
    deliveryLogFilter({
      window: await rangeWindow(query.range, now),
      search: query.search,
      searchFields: SEARCH_FIELDS[kind],
    }),
  );
  if (!isDeliveryLogGroup(query.group)) return { base, filter: base };
  return { base, filter: and(base, statusInGroup(kind, query.group)) };
}

/** The rows of one tab: the statuses its group holds, in the log's outbox. */
function statusInGroup(kind: DeliveryLogKind, group: (typeof DELIVERY_LOG_GROUPS)[number]): SQL {
  return kind === "email"
    ? inArray(emailDeliveries.status, statusesInGroup(group, EMAIL_STATUSES))
    : inArray(smsDeliveries.status, statusesInGroup(group, SMS_DELIVERY_STATUSES));
}

function paging(total: number, query: DeliveryLogQuery) {
  const totalPages = Math.max(1, Math.ceil(total / query.limit));
  return { page: query.page, limit: query.limit, total, totalPages };
}

/** Whether an email's body is still stored: a resend needs it. */
const HAS_CONTENT = sql<boolean>`${emailDeliveries.html} is not null`;

export async function listEmailDeliveries(query: DeliveryLogQuery, now = new Date()): Promise<DeliveryLogList> {
  const settings = await currentSettings();
  const { base, filter } = await listFilters("email", query, now);
  const [docs, total, byStatus] = await Promise.all([
    db
      .select({
        _id: emailDeliveries._id,
        to: emailDeliveries.to,
        subject: emailDeliveries.subject,
        category: emailDeliveries.category,
        status: emailDeliveries.status,
        attempts: emailDeliveries.attempts,
        maxAttempts: emailDeliveries.maxAttempts,
        lastError: emailDeliveries.lastError,
        createdAt: emailDeliveries.createdAt,
        sentAt: emailDeliveries.sentAt,
        hasContent: HAS_CONTENT,
      })
      .from(emailDeliveries)
      .where(filter)
      .orderBy(desc(emailDeliveries.createdAt), desc(emailDeliveries._id))
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.$count(emailDeliveries, filter),
    db
      .select({ _id: emailDeliveries.status, count: count() })
      .from(emailDeliveries)
      .where(base)
      .groupBy(emailDeliveries.status),
  ]);
  return {
    kind: "email",
    items: docs.map((doc) => ({
      id: String(doc._id),
      to: doc.to,
      summary: doc.subject ?? "",
      category: doc.category ?? "transactional",
      status: doc.status,
      attempts: doc.attempts ?? 0,
      maxAttempts: doc.maxAttempts ?? 0,
      lastError: doc.lastError ?? null,
      segments: null,
      createdAt: iso(doc.createdAt) ?? new Date(0).toISOString(),
      sentAt: iso(doc.sentAt),
      canResend: canResendDelivery("email", doc.status, Boolean(doc.hasContent)),
    })),
    ...paging(total, query),
    counts: countDeliveryLogGroups(byStatus),
    ready: isEmailDeliveryConfigured(settings),
    receipts: null,
    now: now.toISOString(),
  };
}

export async function listSmsDeliveries(query: DeliveryLogQuery, now = new Date()): Promise<DeliveryLogList> {
  const settings = await currentSettings();
  const { base, filter } = await listFilters("sms", query, now);
  const [docs, total, byStatus] = await Promise.all([
    db
      .select({
        _id: smsDeliveries._id,
        to: smsDeliveries.to,
        body: smsDeliveries.body,
        category: smsDeliveries.category,
        status: smsDeliveries.status,
        attempts: smsDeliveries.attempts,
        maxAttempts: smsDeliveries.maxAttempts,
        segments: smsDeliveries.segments,
        lastError: smsDeliveries.lastError,
        createdAt: smsDeliveries.createdAt,
        sentAt: smsDeliveries.sentAt,
      })
      .from(smsDeliveries)
      .where(filter)
      .orderBy(desc(smsDeliveries.createdAt), desc(smsDeliveries._id))
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.$count(smsDeliveries, filter),
    db
      .select({ _id: smsDeliveries.status, count: count() })
      .from(smsDeliveries)
      .where(base)
      .groupBy(smsDeliveries.status),
  ]);
  return {
    kind: "sms",
    items: docs.map((doc) => ({
      id: String(doc._id),
      to: doc.to,
      summary: doc.body ?? "",
      category: doc.category ?? "notification",
      status: doc.status,
      attempts: doc.attempts ?? 0,
      maxAttempts: doc.maxAttempts ?? 0,
      lastError: doc.lastError ?? null,
      segments: doc.segments && doc.segments > 1 ? doc.segments : null,
      createdAt: iso(doc.createdAt) ?? new Date(0).toISOString(),
      sentAt: iso(doc.sentAt),
      canResend: canResendDelivery("sms", doc.status),
    })),
    ...paging(total, query),
    counts: countDeliveryLogGroups(byStatus),
    ready: isSmsReady(settings),
    receipts: smsDeliveryReceiptsEnabled(),
    now: now.toISOString(),
  };
}

export const EMAIL_NOT_SET_UP =
  "Email is not set up: switch it on and save a mail server in Settings → Email, then resend.";
export const SMS_NOT_READY =
  "Text messages are not verified yet: send a test message from Settings → SMS, then resend.";

/**
 * Send one email again now. Refused (4xx) for an email that cannot be resent:
 * a sent one keeps no content, a cancelled one lost it; and while no mail
 * server is set up. Resolves with the outcome of the new attempt.
 */
export async function resendEmailDelivery(id: string): Promise<{ sent: boolean; error?: string }> {
  if (!isValidId(id)) throw new ValidationError("Invalid email id");
  if (!isEmailDeliveryConfigured(await currentSettings())) throw new ConflictError(EMAIL_NOT_SET_UP);
  const [row] = await db
    .select({ status: emailDeliveries.status, hasContent: HAS_CONTENT })
    .from(emailDeliveries)
    .where(eq(emailDeliveries._id, id))
    .limit(1);
  if (!row) throw new NotFoundError("Email");
  if (!canResendDelivery("email", row.status, row.hasContent)) {
    throw new ConflictError(
      row.status === "sent"
        ? "This email was sent. A sent email keeps no copy of its content, so it cannot be sent again."
        : row.status === "queued" || row.status === "sending"
          ? "This email is being sent already."
          : "This email's content is no longer kept, so it cannot be sent again.",
    );
  }
  if (await retryEmailDelivery(id)) return { sent: true };
  const [after] = await db
    .select({ lastError: emailDeliveries.lastError })
    .from(emailDeliveries)
    .where(eq(emailDeliveries._id, id))
    .limit(1);
  return { sent: false, error: after?.lastError ?? undefined };
}

/**
 * Send one text again now. Refused (4xx) until the SMS sender is verified —
 * nothing is queued then — and for a text that went out or is going out.
 */
export async function resendSmsDelivery(id: string): Promise<{ sent: boolean; error?: string }> {
  if (!isValidId(id)) throw new ValidationError("Invalid message id");
  if (!isSmsReady(await currentSettings())) throw new ConflictError(SMS_NOT_READY);
  const [row] = await db
    .select({ status: smsDeliveries.status, category: smsDeliveries.category })
    .from(smsDeliveries)
    .where(eq(smsDeliveries._id, id))
    .limit(1);
  if (!row) throw new NotFoundError("Message");
  if (row.category === SMS_AUTH_CODE_CATEGORY) {
    throw new ConflictError("A sign-in or recovery code is never sent again. Ask the person to request a new one.");
  }
  if (!canResendDelivery("sms", row.status)) {
    throw new ConflictError(
      row.status === "queued" || row.status === "sending"
        ? "This message is being sent already."
        : "This message went out already, so it is not sent again.",
    );
  }
  const result = await retrySmsDelivery(id);
  return result.status === "sent" ? { sent: true } : { sent: false, error: result.error };
}

async function failedFilter(kind: DeliveryLogKind, input: ResendFailedInput, now = new Date()) {
  const { table } = OUTBOX[kind];
  const scope = input.ids?.length
    ? inArray(table._id, input.ids)
    : whereOf(
        kind,
        deliveryLogFilter({ window: await rangeWindow(input.range, now), search: input.search, searchFields: SEARCH_FIELDS[kind] }),
      );
  return and(scope, statusInGroup(kind, "failed"));
}

/**
 * "Resend all failed": queue them for a fresh set of tries; the retry job
 * (`/api/cron/email-deliveries`) sends them on its next run. Only emails whose
 * content is still stored.
 */
export async function queueFailedEmailDeliveries(input: ResendFailedInput, now?: Date): Promise<number> {
  if (!isEmailDeliveryConfigured(await currentSettings())) throw new ConflictError(EMAIL_NOT_SET_UP);
  const result = await db
    .update(emailDeliveries)
    .set({ status: "queued", attempts: 0, nextAttemptAt: new Date(), lastError: null, expiresAt: null })
    .where(and(await failedFilter("email", input, now), isNotNull(emailDeliveries.html)));
  return result.rowCount ?? 0;
}

/** The SMS twin. Every resent text is billed again, and nothing is queued until the sender is verified. */
export async function queueFailedSmsDeliveries(input: ResendFailedInput, now?: Date): Promise<number> {
  if (!isSmsReady(await currentSettings())) throw new ConflictError(SMS_NOT_READY);
  const result = await db
    .update(smsDeliveries)
    .set({
      status: "queued",
      attempts: 0,
      nextAttemptAt: new Date(),
      // A resent message is a new message to Twilio, with a new SID.
      lastError: null,
      errorCode: null,
      expiresAt: null,
      providerMessageId: null,
    })
    .where(
      and(
        await failedFilter("sms", input, now),
        // G8: a sign-in or recovery code is never sent again (its text is blanked, a newer code replaced it).
        ne(smsDeliveries.category, SMS_AUTH_CODE_CATEGORY),
      ),
    );
  return result.rowCount ?? 0;
}
