import { and, desc, eq, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { users } from "@/lib/pg/schema/identity";
import { campaignRecipients, customerMessages } from "@/lib/pg/schema/marketing";
import { customers } from "@/lib/pg/schema/parties";
import type { ConsentState, CustomerMessageKind, CustomerMessageStatus, MessageChannel } from "@/lib/marketing/marketing-values";
import { measureSmsText } from "@/lib/sms/sms-text";

/**
 * A customer's message history (docs/CRM_PLAN.md P19, §4.5): one row per
 * message posify sent them, on one channel — receipts and reminders as well
 * as offers. Kept `historyMonths` (Settings → Marketing), long after the
 * outboxes have forgotten (they keep 90 days at most and know no customer).
 *
 * The outboxes write it (lib/sms/sms.ts, lib/email/email.ts): a send that
 * names a `CustomerMessageDraft` opens the row just before its outbox row,
 * which carries its id (`customer_message_id`); every later change of the
 * outbox row's state moves the history's `status` with it
 * (`syncCustomerMessage`). A send the outbox refuses as a repeat (its
 * dedupe key) or never queues writes no history.
 */

/** Who a message is for and why: what the history keeps besides the words. */
export interface CustomerMessageDraft {
  customerId: string;
  /** `automatic`: posify sent it on its own; `service`: a person sent it about the customer's own purchase or account; `promotional`: an offer. */
  kind: CustomerMessageKind;
  /** The message it is (a receipt, a due reminder), for an automatic or a service one. */
  event?: string | null;
  campaignId?: string | null;
  templateId?: string | null;
  /** Who pressed send; null: posify itself. */
  sentBy?: string | null;
}

const MAX_TEXT = 1000;
const MAX_ERROR = 500;

/**
 * The history's row for a message about to be queued; its id goes on the
 * outbox row. Null when it cannot be written (the customer gone in a merge, a
 * sender who is not an account): the message still goes, without history.
 */
export async function openCustomerMessage(
  draft: CustomerMessageDraft,
  message: { channel: MessageChannel; to: string; bodyOrSubject: string },
): Promise<string | null> {
  try {
    return await insertCustomerMessage(draft, message);
  } catch (error) {
    console.error("customer message history could not be written:", error);
    return null;
  }
}

async function insertCustomerMessage(
  draft: CustomerMessageDraft,
  message: { channel: MessageChannel; to: string; bodyOrSubject: string },
): Promise<string> {
  const [row] = await db
    .insert(customerMessages)
    .values({
      customerId: draft.customerId,
      channel: message.channel,
      kind: draft.kind,
      event: draft.event ?? null,
      campaignId: draft.campaignId ?? null,
      templateId: draft.templateId ?? null,
      to: message.to,
      bodyOrSubject: message.bodyOrSubject.slice(0, MAX_TEXT),
      segments: message.channel === "sms" ? measureSmsText(message.bodyOrSubject).segments : null,
      status: "queued",
      sentBy: draft.sentBy ?? null,
    })
    .returning({ _id: customerMessages._id });
  return row!._id;
}

/** Takes back a history row whose message was never queued (a repeat, a refusal). */
export async function dropCustomerMessage(id: string | null | undefined): Promise<void> {
  if (!id) return;
  await db
    .delete(customerMessages)
    .where(eq(customerMessages._id, id))
    .catch((error) => console.error("customer message could not be taken back:", error));
}

/** An outbox state, as the history reads it: still on its way, gone, arrived, or not. */
export function historyStatusOf(outboxStatus: string): CustomerMessageStatus {
  switch (outboxStatus) {
    case "sent":
      return "sent";
    case "delivered":
      return "delivered";
    case "failed":
    case "undelivered":
      return "failed";
    case "cancelled":
      return "cancelled";
    default:
      return "queued";
  }
}

/**
 * Moves a history row with its outbox row. Never throws: a message's state in
 * the history must not fail its sending.
 */
export async function syncCustomerMessage(
  id: string | null | undefined,
  outboxStatus: string,
  details: { error?: string | null; segments?: number | null } = {},
): Promise<void> {
  if (!id) return;
  const status = historyStatusOf(outboxStatus);
  try {
    await db
      .update(customerMessages)
      .set({
        status,
        error: status === "failed" ? (details.error ?? "").slice(0, MAX_ERROR) || null : null,
        ...(details.segments ? { segments: details.segments } : {}),
        updatedAt: new Date(),
      })
      .where(eq(customerMessages._id, id));
    // A campaign's recipient row moves with it (§4.6 step 6); a row skipped meanwhile (STOP) stays skipped.
    await db
      .update(campaignRecipients)
      .set({ status: status === "cancelled" ? "failed" : status, updatedAt: new Date() })
      .where(and(eq(campaignRecipients.customerMessageId, id), ne(campaignRecipients.status, "skipped")));
  } catch (error) {
    console.error("customer message status could not be kept:", error);
  }
}

/** `syncCustomerMessage` for the rows an outbox update moved together (`returning({ customerMessageId })`). */
export async function syncCustomerMessages(
  rows: ReadonlyArray<{ customerMessageId: string | null }>,
  outboxStatus: string,
  details: { error?: string | null } = {},
): Promise<void> {
  for (const row of rows) await syncCustomerMessage(row.customerMessageId, outboxStatus, details);
}

// ---------------------------------------------------------------------------
// The customer's Messages tab
// ---------------------------------------------------------------------------

export interface CustomerMessageRow {
  id: string;
  at: string;
  channel: MessageChannel;
  kind: CustomerMessageKind;
  event: string | null;
  campaignId: string | null;
  to: string;
  bodyOrSubject: string;
  segments: number | null;
  status: CustomerMessageStatus;
  error: string | null;
  sentByName: string | null;
}

export interface CustomerMessageSummary {
  total: number;
  thisMonth: number;
  lastOfferAt: string | null;
  smsConsent: ConsentState;
  emailConsent: ConsentState;
}

const PAGE = 50;

/** The customer's messages, newest first; `before` = the last row's id of the page shown. */
export async function customerMessageHistory(
  customerId: string,
  options: { before?: string | null; limit?: number } = {},
): Promise<{ rows: CustomerMessageRow[]; next: string | null }> {
  const limit = Math.min(Math.max(options.limit ?? PAGE, 1), 100);
  let after: { createdAt: Date; _id: string } | undefined;
  if (options.before) {
    [after] = await db
      .select({ createdAt: customerMessages.createdAt, _id: customerMessages._id })
      .from(customerMessages)
      .where(and(eq(customerMessages._id, options.before), eq(customerMessages.customerId, customerId)))
      .limit(1);
    if (!after) return { rows: [], next: null };
  }
  const rows = await db
    .select({
      id: customerMessages._id,
      createdAt: customerMessages.createdAt,
      channel: customerMessages.channel,
      kind: customerMessages.kind,
      event: customerMessages.event,
      campaignId: customerMessages.campaignId,
      to: customerMessages.to,
      bodyOrSubject: customerMessages.bodyOrSubject,
      segments: customerMessages.segments,
      status: customerMessages.status,
      error: customerMessages.error,
      sentByName: users.name,
    })
    .from(customerMessages)
    .leftJoin(users, eq(users.id, customerMessages.sentBy))
    .where(
      and(
        eq(customerMessages.customerId, customerId),
        after
          ? or(
              lt(customerMessages.createdAt, after.createdAt),
              and(eq(customerMessages.createdAt, after.createdAt), lt(customerMessages._id, after._id)),
            )
          : undefined,
      ),
    )
    .orderBy(desc(customerMessages.createdAt), desc(customerMessages._id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    rows: page.map(({ createdAt, ...row }) => ({ ...row, at: createdAt.toISOString() })),
    next: rows.length > limit ? page[page.length - 1]!.id : null,
  };
}

/** The Messages tab's figures: how many, this month's, the last offer, and the customer's consent on each channel. */
export async function customerMessageSummary(customerId: string, monthStart: Date): Promise<CustomerMessageSummary | null> {
  const [customer] = await db
    .select({ smsConsent: customers.smsConsent, emailConsent: customers.emailConsent })
    .from(customers)
    .where(eq(customers._id, customerId))
    .limit(1);
  if (!customer) return null;
  const [counts] = await db
    .select({
      total: sql<number>`count(*)::int`,
      thisMonth: sql<number>`(count(*) filter (where ${gte(customerMessages.createdAt, monthStart)}))::int`,
      lastOfferAt: sql<Date | null>`max(${customerMessages.createdAt}) filter (where ${inArray(customerMessages.kind, ["promotional"])})`,
    })
    .from(customerMessages)
    .where(eq(customerMessages.customerId, customerId));
  const lastOfferAt = counts?.lastOfferAt ? new Date(counts.lastOfferAt) : null;
  return {
    total: counts?.total ?? 0,
    thisMonth: counts?.thisMonth ?? 0,
    lastOfferAt: lastOfferAt ? lastOfferAt.toISOString() : null,
    smsConsent: customer.smsConsent,
    emailConsent: customer.emailConsent,
  };
}
