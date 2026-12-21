import "server-only";

import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, notInArray, sql, type SQL } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { isValidLocale } from "@/config/i18n.config";
import { ApiError, NotFoundError, ValidationError } from "@/lib/api/errors";
import type { LocationScope } from "@/lib/access/scope";
import { audit, createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { createCustomerTask } from "@/lib/customers/customer-tasks";
import { FEEDBACK_COMMENT_MAX, LOW_RATING, type CustomerFeedbackSummary, type FeedbackPage, type FeedbackRow } from "@/lib/customers/feedback-values";
import { feedbackLinkFor } from "@/lib/customers/portal-link";
import { readFeedbackToken } from "@/lib/customers/portal-token";
import { addDays, businessDay, dayStart, resolveTimeZone } from "@/lib/dates/business-time";
import { isDemoModeEnabled } from "@/lib/demo-mode";
import { brandedEmailHtml } from "@/lib/email/email-layout";
import { isEmailDeliveryConfigured, queueEmailWithEvidence } from "@/lib/email/email";
import { resolveLocaleRouting } from "@/lib/i18n/locale-prefix";
import { isValidId } from "@/lib/ids";
import { channelAddress, recentOffersSql } from "@/lib/marketing/audience";
import { offerTextsLeftToday } from "@/lib/marketing/campaign-send";
import { feedbackSwitchedOn } from "@/lib/marketing/feedback-switch";
import type { ConsentState, FeedbackAudience, MessageChannel } from "@/lib/marketing/marketing-values";
import { inQuietHours, businessDayStart } from "@/lib/marketing/send-limits";
import { commonTemplateValues, loadAutomaticTemplate, renderTemplateWith } from "@/lib/marketing/templates";
import { dispatchEvent } from "@/lib/notifications/dispatch";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { partyDefaultsFrom } from "@/lib/parties/party-settings";
import { getDb } from "@/lib/pg/client";
import { customerFeedback, customerMessages, customers, locations, sales, users } from "@/lib/pg/schema";
import { runTransaction } from "@/lib/pg/transaction";
import { normalizeMarketingSettings } from "@/lib/settings/sections/marketing";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { isSmsReady } from "@/lib/sms/sms-verification";
import { sendSms } from "@/lib/sms/sms";
import { buildNotificationSmsBody, smsStoreName } from "@/lib/sms/sms-text";

/**
 * Asking customers how it was (docs/CRM_PLAN.md P46, P47):
 *
 * - **The ask.** The day after a sale, on the digest's hour
 *   (lib/notifications/scheduled-events.ts), one text or one email with a
 *   link to `/f/<token>`. Only while Settings → Marketing → Feedback is on;
 *   never for a voided or wholly returned sale, an archived customer, or one
 *   who said "don't ask me again"; once in 30 days a customer; one sale a
 *   customer (their last of the day). It goes on a channel where they agreed
 *   to offers (`subscribed`), or, if the owner chose everyone, where they
 *   were never asked (`not_asked`) too: never to someone who said no to
 *   offers there, or whose number or address is marked not working. It obeys
 *   the offers' limits: nothing in the quiet hours (the next hourly run after
 *   them sends it), nothing to a customer the frequency cap has reached, and
 *   texts only while the day's offer texts have room (a feedback text counts
 *   against what is left, beside the offers). A text first; email when no
 *   text can go.
 * - **The answer.** 1 to 5 and an optional comment (500 characters), once a
 *   sale. A rating of 2 or less tells the managers of the sale's branch
 *   (`lowFeedback`) and makes a follow-up task for that branch through
 *   `createCustomerTask`, source `feedback`, due the same day.
 * - **The answers stay** when the switch goes off: on the customer's page,
 *   the sale's page and the Feedback report. The page then takes no new one.
 *
 * Kept in the customer's message history as an automatic `feedbackRequest`;
 * the 30 days are counted from there. The dedupe key `feedback_request:<sale>`
 * keeps the hourly runs, a retried run and two schedulers to one message.
 */

/** A customer is asked once in this many days (P46). */
export const FEEDBACK_ASK_EVERY_DAYS = 30;
/** The most sales one run asks about; the rest go at the next hourly run. */
const FEEDBACK_BATCH = 500;
const DAY_MS = 86_400_000;

type Settings = ISettingsData & { marketing?: unknown };

// ---------------------------------------------------------------------------
// The ask
// ---------------------------------------------------------------------------

/** Whether a customer's consent on a channel lets the ask go there, for the owner's audience. */
export function feedbackConsentAllows(consent: ConsentState, audience: FeedbackAudience): boolean {
  return consent === "subscribed" || (audience === "everyone" && consent === "not_asked");
}

/** The language a customer reads the ask in: their own when the business serves it, else the business's. */
function readerLocale(settings: Settings, language: string | null): string {
  const routing = resolveLocaleRouting(settings.general);
  return language && isValidLocale(language) && routing.enabled.includes(language) ? language : routing.storeDefault;
}

/** Feedback texts queued today, which share the day's offer texts (failed ones cost nothing). */
async function feedbackTextsToday(now: Date, timeZone: string): Promise<number> {
  const [row] = await getDb()
    .select({ n: sql<string>`count(*)` })
    .from(customerMessages)
    .where(
      and(
        eq(customerMessages.event, "feedbackRequest"),
        eq(customerMessages.channel, "sms"),
        gte(customerMessages.createdAt, businessDayStart(now, timeZone)),
        notInArray(customerMessages.status, ["failed", "cancelled"]),
      ),
    );
  return Number(row?.n ?? 0);
}

/**
 * Sends the asks for the sales of the business day before `today`. Safe to
 * run every hour: each sale is asked about once, and a customer asked in the
 * last 30 days is left out.
 */
export async function sendFeedbackRequests(params: { now: Date; settings: Settings; timezone: string; today: string }): Promise<{ sent: number }> {
  const { now, settings, timezone, today } = params;
  // A demo sends nothing to anyone, as the offers do not.
  if (isDemoModeEnabled() || !(await feedbackSwitchedOn(settings))) return { sent: 0 };
  const marketing = normalizeMarketingSettings(settings.marketing);
  if (inQuietHours(now, timezone, marketing.quietHours)) return { sent: 0 };
  const smsReady = isSmsReady(settings);
  const emailReady = isEmailDeliveryConfigured(settings);
  if (!smsReady && !emailReady) return { sent: 0 };

  const from = dayStart(addDays(today, -1), timezone);
  const to = dayStart(today, timezone);
  const offersSince = new Date(now.getTime() - marketing.frequencyCap.days * DAY_MS);
  const askedSince = new Date(now.getTime() - FEEDBACK_ASK_EVERY_DAYS * DAY_MS);
  const askedRecently = sql`exists (select 1 from ${customerMessages} where ${customerMessages.customerId} = ${customers._id}
    and ${customerMessages.event} = 'feedbackRequest' and ${customerMessages.createdAt} >= ${askedSince}
    and ${customerMessages.status} not in ('failed', 'cancelled'))`;
  const answered = sql`exists (select 1 from ${customerFeedback} where ${customerFeedback.saleId} = ${sales._id})`;

  const rows = await getDb()
    .select({
      saleId: sales._id,
      number: sales.number,
      customerId: customers._id,
      name: customers.name,
      phone: customers.phone,
      email: customers.email,
      language: customers.language,
      smsConsent: customers.smsConsent,
      emailConsent: customers.emailConsent,
      recentOffers: recentOffersSql(offersSince),
    })
    .from(sales)
    .innerJoin(customers, eq(customers._id, sales.customerId))
    .where(
      and(
        isNotNull(sales.customerId),
        inArray(sales.status, ["completed", "partially_returned"]),
        gte(sales.soldAt, from),
        lt(sales.soldAt, to),
        eq(customers.isActive, true),
        eq(customers.feedbackOptOut, false),
        sql`not ${askedRecently}`,
        sql`not ${answered}`,
      ),
    )
    // A customer's last sale of the day first: the one they are asked about.
    .orderBy(desc(sales.soldAt), desc(sales._id))
    .limit(FEEDBACK_BATCH);
  if (rows.length === 0) return { sent: 0 };

  const template = await loadAutomaticTemplate("feedbackRequest");
  const defaultCountry = partyDefaultsFrom(settings).defaultCountry ?? null;
  const storeName = smsStoreName(settings.general?.storeName);
  let textsLeft = smsReady ? (await offerTextsLeftToday(marketing, now, timezone)) - (await feedbackTextsToday(now, timezone)) : 0;
  const seen = new Set<string>();
  let sent = 0;

  for (const row of rows) {
    if (seen.has(row.customerId)) continue;
    seen.add(row.customerId);
    if (marketing.frequencyCap.count > 0 && Number(row.recentOffers) >= marketing.frequencyCap.count) continue;
    const reachable = (channel: MessageChannel): string | null => {
      const consent = channel === "sms" ? row.smsConsent : row.emailConsent;
      if (!feedbackConsentAllows(consent, marketing.feedbackAudience)) return null;
      return channelAddress(channel, row, defaultCountry);
    };
    const phone = smsReady && textsLeft > 0 ? reachable("sms") : null;
    const email = phone ? null : emailReady ? reachable("email") : null;
    if (!phone && !email) continue;

    const locale = readerLocale(settings, row.language);
    const t = notificationTranslator(locale);
    const link = feedbackLinkFor(row.saleId, locale, settings, now);
    if (!link) return { sent };
    const words = renderTemplateWith({
      event: "feedbackRequest",
      t,
      defaultLocale: settings.general?.defaultLanguage,
      values: { ...commonTemplateValues({ settings, customerName: row.name }), sale_number: row.number, feedback_link: link },
      template,
    });
    const customerMessage = { customerId: row.customerId, kind: "automatic" as const, event: "feedbackRequest", templateId: words.templateId };
    const dedupeKey = `feedback_request:${row.saleId}`;
    try {
      if (phone) {
        if (!words.sms?.trim()) continue;
        const result = await sendSms({
          to: phone,
          body: buildNotificationSmsBody({ storeName, message: words.sms }),
          category: "feedback_request",
          dedupeKey: `${dedupeKey}:sms`,
          settings,
          customerMessage,
        });
        if (result.status === "sent" || result.status === "retrying") {
          sent += 1;
          textsLeft -= 1;
        }
      } else if (email) {
        if (!words.emailSubject?.trim()) continue;
        const result = await queueEmailWithEvidence({
          to: email,
          subject: words.emailSubject,
          html: brandedEmailHtml({
            settings,
            t,
            title: words.emailSubject,
            greeting: t("notifications.customers.greeting", "Hello {name},", { name: row.name }),
            paragraphs: words.emailParagraphs ?? [],
            // The owner's own button if they gave one, else the rating page's.
            action: words.button ?? { label: t("feedback.email.button", "Rate your visit"), url: link },
          }),
          category: "feedback_request",
          dedupeKey: `${dedupeKey}:email`,
          settings,
          customerMessage,
        });
        if (result.status !== "unconfigured") sent += 1;
      }
    } catch (error) {
      console.error(`the feedback request for sale ${row.saleId} failed:`, error);
    }
  }
  return { sent };
}

// ---------------------------------------------------------------------------
// The page
// ---------------------------------------------------------------------------

async function saleOf(token: string, now: Date) {
  const target = readFeedbackToken(token, now);
  if (!target) return null;
  const [row] = await getDb()
    .select({
      saleId: sales._id,
      number: sales.number,
      soldAt: sales.soldAt,
      status: sales.status,
      locationId: sales.locationId,
      cashierId: sales.cashierId,
      customerId: customers._id,
      customerName: customers.name,
      isActive: customers.isActive,
      optedOut: customers.feedbackOptOut,
    })
    .from(sales)
    .innerJoin(customers, eq(customers._id, sales.customerId))
    .where(eq(sales._id, target.saleId))
    .limit(1);
  // A voided sale, or an archived customer: the link opens as nothing.
  if (!row || row.status === "voided" || !row.isActive) return null;
  return row;
}

async function givenFor(saleId: string) {
  const [row] = await getDb()
    .select({ rating: customerFeedback.rating, comment: customerFeedback.comment })
    .from(customerFeedback)
    .where(eq(customerFeedback.saleId, saleId))
    .limit(1);
  return row ?? null;
}

/** What the feedback page shows for a link, changing nothing. */
export async function feedbackPage(token: string, now = new Date()): Promise<FeedbackPage> {
  const sale = await saleOf(token, now);
  if (!sale) return { valid: false };
  return {
    valid: true,
    saleNumber: sale.number,
    soldAt: sale.soldAt.toISOString(),
    open: await feedbackSwitchedOn(await getSettingsLean()),
    given: await givenFor(sale.saleId),
    optedOut: sale.optedOut,
  };
}

/** The ask was switched off since the link went out: 409 `FEEDBACK_CLOSED`. */
export class FeedbackClosedError extends ApiError {
  constructor() {
    super("This business is not taking feedback now", 409, "FEEDBACK_CLOSED");
    this.name = "FeedbackClosedError";
  }
}

export interface FeedbackAnswer {
  rating: number;
  comment?: string | null;
}

function cleanAnswer(input: FeedbackAnswer): { rating: number; comment: string | null } {
  const rating = Number(input?.rating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw new ValidationError({ rating: ["Choose from 1 to 5"] });
  const comment = typeof input?.comment === "string" ? input.comment.replace(/\r\n?/g, "\n").trim() : "";
  if (comment.length > FEEDBACK_COMMENT_MAX) throw new ValidationError({ comment: [`At most ${FEEDBACK_COMMENT_MAX} characters`] });
  return { rating, comment: comment || null };
}

/**
 * Takes the customer's answer for the link's sale, once. A second answer
 * changes nothing and gets the first back. A low one tells the branch's
 * managers and makes a follow-up task (P47).
 */
export async function submitFeedback(token: string, input: FeedbackAnswer, request?: NextRequest, now = new Date()): Promise<FeedbackPage> {
  const sale = await saleOf(token, now);
  if (!sale) return { valid: false };
  const answer = cleanAnswer(input);
  const settings = await getSettingsLean();
  if (!(await feedbackSwitchedOn(settings))) throw new FeedbackClosedError();
  const today = businessDay(now, resolveTimeZone(settings.general?.timezone));
  const t = notificationTranslator(settings.general?.defaultLanguage);

  const made = await runTransaction("customers.feedback", async (tx) => {
    const [row] = await tx
      .insert(customerFeedback)
      .values({
        saleId: sale.saleId,
        customerId: sale.customerId,
        locationId: sale.locationId,
        cashierId: sale.cashierId,
        rating: answer.rating,
        comment: answer.comment,
        at: now,
      })
      .onConflictDoNothing({ target: customerFeedback.saleId })
      .returning({ _id: customerFeedback._id });
    if (!row) return null;
    if (answer.rating <= LOW_RATING) {
      await createCustomerTask(tx, {
        customerId: sale.customerId,
        title: t("feedback.lowTask.title", "Call {name}: rated {number} {rating} out of 5", {
          name: sale.customerName,
          number: sale.number,
          rating: answer.rating,
        }),
        note: answer.comment,
        dueOn: today,
        source: "feedback",
        sourceId: row._id,
        locationId: sale.locationId,
      });
    }
    return row._id;
  });
  if (!made) return feedbackPage(token, now);

  await audit(
    { ...createSystemAuditContext(), ...(request ? { request } : {}) },
    {
      action: "CREATE",
      resource: "customerFeedback",
      resourceId: made,
      resourceName: sale.number,
      changes: {
        summary: `${sale.customerName} rated sale ${sale.number} ${answer.rating} out of 5${answer.comment ? " with a comment" : ""}`,
        after: { saleId: sale.saleId, rating: answer.rating, comment: answer.comment },
      },
      metadata: { customerId: sale.customerId, saleId: sale.saleId, locationId: sale.locationId },
    },
  );
  if (answer.rating <= LOW_RATING) {
    await dispatchEvent({
      event: "lowFeedback",
      locationId: sale.locationId,
      settings,
      link: `/sales/${sale.saleId}`,
      data: { feedbackId: made, saleId: sale.saleId, customerId: sale.customerId, rating: answer.rating },
      dedupeKey: `low_feedback:${made}`,
      render: (tr) => ({
        title: tr("feedback.lowNotice.title", "A customer rated a sale {rating} out of 5", { rating: answer.rating }),
        message: answer.comment
          ? tr("feedback.lowNotice.messageWithComment", "{name} rated {number} {rating} out of 5: “{comment}”", {
              name: sale.customerName,
              number: sale.number,
              rating: answer.rating,
              comment: answer.comment,
            })
          : tr("feedback.lowNotice.message", "{name} rated {number} {rating} out of 5.", { name: sale.customerName, number: sale.number, rating: answer.rating }),
        actionLabel: tr("feedback.lowNotice.action", "Open the sale"),
      }),
    });
  }
  return feedbackPage(token, now);
}

/** "Don't ask me again" on the feedback page (or "Ask me again"): the customer's `feedback_opt_out`. */
export async function setFeedbackOptOut(token: string, optOut: boolean, request?: NextRequest, now = new Date()): Promise<FeedbackPage> {
  const sale = await saleOf(token, now);
  if (!sale) return { valid: false };
  if (sale.optedOut !== optOut) {
    await getDb().update(customers).set({ feedbackOptOut: optOut, updatedAt: now }).where(eq(customers._id, sale.customerId));
    await audit(
      { ...createSystemAuditContext(), ...(request ? { request } : {}) },
      {
        action: "UPDATE",
        resource: "customer",
        resourceId: sale.customerId,
        resourceName: sale.customerName,
        changes: {
          summary: optOut
            ? `${sale.customerName} asked not to be asked for feedback again, from a feedback link`
            : `${sale.customerName} agreed to be asked for feedback again, from a feedback link`,
          before: { feedbackOptOut: sale.optedOut },
          after: { feedbackOptOut: optOut },
        },
        metadata: { kind: "feedback_opt_out", saleId: sale.saleId },
      },
    );
  }
  return feedbackPage(token, now);
}

// ---------------------------------------------------------------------------
// What the staff see
// ---------------------------------------------------------------------------

const handler = users;

async function feedbackRows(where: SQL | undefined, limit: number): Promise<FeedbackRow[]> {
  const rows = await getDb()
    .select({
      id: customerFeedback._id,
      saleId: customerFeedback.saleId,
      saleNumber: sales.number,
      rating: customerFeedback.rating,
      comment: customerFeedback.comment,
      at: customerFeedback.at,
      locationName: locations.name,
      cashierId: customerFeedback.cashierId,
      handledAt: customerFeedback.handledAt,
      handledBy: customerFeedback.handledBy,
    })
    .from(customerFeedback)
    .innerJoin(sales, eq(sales._id, customerFeedback.saleId))
    .leftJoin(locations, eq(locations._id, customerFeedback.locationId))
    .where(where)
    .orderBy(desc(customerFeedback.at), desc(customerFeedback._id))
    .limit(limit);
  const people = [...new Set(rows.flatMap((row) => [row.cashierId, row.handledBy]).filter((id): id is string => Boolean(id)))];
  const names = people.length
    ? new Map((await getDb().select({ id: handler.id, name: handler.name }).from(handler).where(inArray(handler.id, people))).map((row) => [row.id, row.name]))
    : new Map<string, string>();
  return rows.map((row) => ({
    id: row.id,
    saleId: row.saleId,
    saleNumber: row.saleNumber,
    rating: row.rating,
    comment: row.comment,
    at: row.at.toISOString(),
    locationName: row.locationName ?? null,
    cashierName: row.cashierId ? (names.get(row.cashierId) ?? null) : null,
    handledAt: row.handledAt ? row.handledAt.toISOString() : null,
    handledByName: row.handledBy ? (names.get(row.handledBy) ?? null) : null,
  }));
}

function inScope(scope: LocationScope): SQL | undefined {
  if (scope.locationIds === null) return undefined;
  return scope.locationIds.length > 0 ? inArray(customerFeedback.locationId, [...scope.locationIds]) : sql`false`;
}

/** A customer's answers at the viewer's branches, newest first, and how they add up (the customer's Feedback card). */
export async function customerFeedbackSummary(customerId: string, scope: LocationScope, limit = 20): Promise<CustomerFeedbackSummary> {
  if (!isValidId(customerId)) throw new NotFoundError("Customer");
  const where = and(eq(customerFeedback.customerId, customerId.toLowerCase()), inScope(scope));
  const [totals] = await getDb()
    .select({
      count: sql<string>`count(*)`,
      average: sql<string | null>`avg(${customerFeedback.rating})`,
      low: sql<string>`count(*) filter (where ${customerFeedback.rating} <= ${LOW_RATING})`,
    })
    .from(customerFeedback)
    .where(where);
  const count = Number(totals?.count ?? 0);
  return {
    count,
    average: count > 0 && totals?.average != null ? Math.round(Number(totals.average) * 10) / 10 : null,
    low: Number(totals?.low ?? 0),
    rows: count > 0 ? await feedbackRows(where, limit) : [],
  };
}

/** The answer given for a sale, or null (the sale's page; the page has checked the viewer's branch). */
export async function saleFeedback(saleId: string): Promise<FeedbackRow | null> {
  if (!isValidId(saleId)) return null;
  const [row] = await feedbackRows(eq(customerFeedback.saleId, saleId.toLowerCase()), 1);
  return row ?? null;
}

/** Marks an answer seen to (or not), by someone who may edit customers at its branch. */
export async function setFeedbackHandled(
  id: string,
  handled: boolean,
  actor: { userId: string; scope: LocationScope; audit: AuditContext },
): Promise<FeedbackRow> {
  if (!isValidId(id)) throw new NotFoundError("Feedback");
  const key = id.toLowerCase();
  const [row] = await getDb()
    .select({ id: customerFeedback._id, locationId: customerFeedback.locationId, handledAt: customerFeedback.handledAt, saleId: customerFeedback.saleId })
    .from(customerFeedback)
    .where(and(eq(customerFeedback._id, key), inScope(actor.scope)))
    .limit(1);
  if (!row) throw new NotFoundError("Feedback");
  if (Boolean(row.handledAt) !== handled) {
    await getDb()
      .update(customerFeedback)
      .set(handled ? { handledAt: new Date(), handledBy: isValidId(actor.userId) ? actor.userId : null } : { handledAt: null, handledBy: null })
      .where(and(eq(customerFeedback._id, key), handled ? isNull(customerFeedback.handledAt) : isNotNull(customerFeedback.handledAt)));
    await audit(actor.audit, {
      action: "UPDATE",
      resource: "customerFeedback",
      resourceId: key,
      changes: {
        summary: handled ? "Marked a customer's feedback as seen to" : "Marked a customer's feedback as not seen to yet",
        before: { handled: Boolean(row.handledAt) },
        after: { handled },
      },
      metadata: { saleId: row.saleId },
    });
  }
  const [after] = await feedbackRows(eq(customerFeedback._id, key), 1);
  return after!;
}
