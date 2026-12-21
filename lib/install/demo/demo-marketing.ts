import "server-only";

import { and, eq, inArray, ne } from "drizzle-orm";
import { audit, auditCreate, createSystemAuditContext, type AuditContext } from "@/lib/audit";
import { addDays, dayStart } from "@/lib/dates/business-time";
import { birthdayColumns, changeCustomerConsent } from "@/lib/customers/customer-marketing";
import { setMarketingConsent } from "@/lib/customers/marketing-consent";
import { recipientsFor, type CampaignAudience } from "@/lib/marketing/audience";
import { loadOfferCustomers, offerSmsBody, offerValues, readerLocale, wordingOf, type SendSettings } from "@/lib/marketing/campaign-send";
import { createCampaign, recipientStateCounts } from "@/lib/marketing/campaigns";
import { createCoupon } from "@/lib/marketing/coupons/coupons";
import type { MessageChannel } from "@/lib/marketing/marketing-values";
import { createSegment, type SegmentViewer } from "@/lib/marketing/segments";
import { createPromotionalTemplate, renderTemplateWith } from "@/lib/marketing/templates";
import { notificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { campaignRecipients, campaigns, coupons, customerMessages, customers, messageTemplates } from "@/lib/pg/schema";
import { runTransaction } from "@/lib/pg/transaction";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { measureSmsText } from "@/lib/sms/sms-text";
import type { DemoCampaign, DemoShop, DemoTemplate } from "@/lib/install/demo/demo-shop";

/**
 * The demo business's marketing (docs/CRM_PLAN.md P22), written on its
 * history's clock (demo-history.ts) so the pages are not empty: what each
 * customer said about offers and their birthdays, three offer templates, two
 * segments, the PLAT10 coupon, and two campaigns that went out with their
 * results.
 *
 * The templates, segments, coupon and the campaigns' drafts go through the
 * services the screens call, with their checks and activity log. The sending
 * does not: the demo has no SMS or email set up, its phone numbers belong to
 * no one and its addresses are example.com, and a demo sends nothing (P22).
 * So a campaign's audience is fixed as the engine fixes it (`recipientsFor`:
 * the same consent, address and frequency rules, the same reasons for leaving
 * someone out), and what the outbox would have reported is written straight
 * into the recipients and the customers' message history: texts delivered
 * (one failed, as happens), emails sent. Nothing goes into the SMS or email
 * outbox, so no worker ever tries to send them.
 */

export interface DemoMarketingActor {
  userId: string;
  audit: AuditContext;
  viewer: SegmentViewer;
}

export interface DemoMarketingIds {
  templates: Record<DemoTemplate["key"], string>;
  segments: Record<string, string>;
  coupons: Record<string, string>;
}

export interface DemoCampaignSent {
  id: string;
  /** The customers it reached on each channel, in id order. */
  reached: Record<MessageChannel, string[]>;
}

/** The text a delivery receipt would carry for the one text that did not arrive. */
const UNDELIVERED = "Undelivered: the phone was switched off or out of reach";

/**
 * What the shop's sign-up sheet held before its first day: each customer's
 * birthday and language, and their "yes" to offers, entered by `actor` from
 * the counter (source "in the shop"). A "no" comes later, in its own event.
 */
export async function writeDemoCustomerMarketing(shop: DemoShop, actor: { id: string }): Promise<void> {
  const db = getDb();
  for (const customer of shop.customers) {
    await db
      .update(customers)
      .set({ ...birthdayColumns(customer.birthday), language: customer.language ?? null })
      .where(eq(customers._id, customer._id));
  }
  for (const customer of shop.customers) {
    for (const channel of ["sms", "email"] as const) {
      if (customer.offers[channel] === "not_asked") continue;
      await changeCustomerConsent(customer._id, { channel, to: "subscribed" }, actor);
    }
  }
}

/** A customer who agreed says no to offers on one channel, at the counter. */
export async function sayNoInShop(customerId: string, channel: MessageChannel, actor: { id: string }): Promise<void> {
  await changeCustomerConsent(customerId, { channel, to: "unsubscribed", note: "Asked at the counter for no more offers" }, actor);
}

/** A customer opens the unsubscribe link of an offer email, as lib/marketing/unsubscribe.ts records it. */
export async function unsubscribeFromLink(customerId: string, channel: MessageChannel): Promise<void> {
  const result = await runTransaction("demo.marketing.unsubscribe", (tx) =>
    setMarketingConsent(tx, { customerId, channel, to: "unsubscribed", source: "unsubscribe_link" }),
  );
  if (!result.changed) return;
  const [row] = await getDb().select({ name: customers.name }).from(customers).where(eq(customers._id, customerId)).limit(1);
  const name = row?.name ?? "A customer";
  const label = channel === "sms" ? "SMS" : "email";
  await audit(createSystemAuditContext(), {
    action: "UPDATE",
    resource: "customer",
    resourceId: customerId,
    resourceName: name,
    changes: {
      summary: `${name} unsubscribed from offers by ${label}, from the link in an offer`,
      before: { [`${channel}Consent`]: result.from },
      after: { [`${channel}Consent`]: result.to },
    },
    metadata: { kind: "marketing_consent", channel, source: "unsubscribe_link" },
  });
}

/**
 * The templates, segments and coupon, made by `actor` at the clock's now.
 * The birthday segment holds the seed's month (`today`, the business's day);
 * the coupon runs from now until `endsAfterDays` after `today`.
 */
export async function writeDemoMarketingSetup(
  shop: DemoShop,
  actor: DemoMarketingActor,
  context: { today: string; timeZone: string },
): Promise<DemoMarketingIds> {
  const db = getDb();
  const settings = await getSettingsLean();
  const now = new Date();
  const ids: DemoMarketingIds = { templates: {} as DemoMarketingIds["templates"], segments: {}, coupons: {} };

  for (const template of shop.marketing.templates) {
    const row = await createPromotionalTemplate({ name: template.name, content: template.content }, { userId: actor.userId, audit: actor.audit, settings });
    // The insert takes the database's clock; the demo's records are dated on its own.
    await db.update(messageTemplates).set({ createdAt: now, updatedAt: now }).where(eq(messageTemplates._id, row.id));
    ids.templates[template.key] = row.id;
  }

  const month = Number(context.today.slice(5, 7));
  const monthName = new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2000, month - 1, 1)));
  for (const segment of shop.marketing.segments) {
    const rules = segment.birthdayThisMonth ? { ...segment.rules, birthdayMonths: [month] } : segment.rules;
    const name = segment.birthdayThisMonth ? `Birthdays in ${monthName}` : segment.name;
    // As POST /api/marketing/segments: the service, then its activity log.
    const row = await createSegment({ name, rules }, { userId: actor.userId }, actor.viewer);
    await auditCreate(actor.audit, "segment", row.id, { name: row.name, rules: row.rules }, row.name);
    ids.segments[segment.key] = row.id;
  }

  for (const coupon of shop.marketing.coupons) {
    const row = await createCoupon(
      {
        code: coupon.code,
        name: coupon.name,
        type: coupon.type,
        value: coupon.value,
        minSpend: coupon.minSpend,
        maxDiscount: coupon.maxDiscount,
        startsAt: now,
        endsAt: dayStart(addDays(context.today, coupon.endsAfterDays + 1), context.timeZone),
        totalLimit: null,
        perCustomerLimit: coupon.perCustomerLimit,
        eligibility: coupon.eligibility,
        isActive: true,
      },
      { userId: actor.userId },
    );
    await db.update(coupons).set({ createdAt: now, updatedAt: now }).where(eq(coupons._id, row.id));
    // As POST /api/marketing/coupons.
    await auditCreate(actor.audit, "coupon", row.id, { code: row.code, type: row.type, value: row.value, eligibility: row.eligibility }, row.code ?? row.name);
    ids.coupons[coupon.key] = row.id;
  }
  return ids;
}

/**
 * One campaign, made, started and finished at the clock's now: the draft
 * through `createCampaign`, the audience fixed by the engine's own rules, and
 * the outcome of each message written where the outbox would have put it.
 */
export async function sendDemoCampaign(
  campaign: DemoCampaign,
  templateId: string,
  actor: DemoMarketingActor,
  options: { failOneText?: boolean } = {},
): Promise<DemoCampaignSent> {
  const db = getDb();
  const madeAt = new Date();
  const audience: CampaignAudience = "everyone" in campaign.audience ? { everyone: true } : { rules: campaign.audience.rules };
  const draft = await createCampaign({ name: campaign.name, channels: campaign.channels, templateId, audience }, actor);

  const settings = (await getSettingsLean()) as SendSettings;
  const startedAt = new Date(madeAt.getTime() + 2 * 60_000);
  const recipients = await recipientsFor({ audience, channels: campaign.channels, viewer: actor.viewer, settings, now: startedAt, campaignId: draft.id });
  const [template] = await db.select({ content: messageTemplates.content }).from(messageTemplates).where(eq(messageTemplates._id, templateId)).limit(1);
  const content = template?.content ?? {};
  // As a business on Twilio sends it: the opt-out line under each text (P18).
  const wording = { ...wordingOf(settings), carrier: "twilio" as const };
  const sent = recipients.filter((recipient) => !recipient.skipReason);
  const people = await loadOfferCustomers([...new Set(sent.map((recipient) => recipient.customerId))], startedAt, draft.id);

  const reached: DemoCampaignSent["reached"] = { sms: [], email: [] };
  let failOne = options.failOneText === true;
  await runTransaction("demo.marketing.campaign", async (tx) => {
    for (const recipient of recipients) {
      const base = { campaignId: draft.id, customerId: recipient.customerId, channel: recipient.channel, to: recipient.to, updatedAt: startedAt };
      if (recipient.skipReason) {
        await tx.insert(campaignRecipients).values({ ...base, status: "skipped", skipReason: recipient.skipReason });
        continue;
      }
      const customer = people.get(recipient.customerId)!;
      const locale = readerLocale(customer.language, wording);
      const rendered = renderTemplateWith({
        t: notificationTranslator(locale),
        defaultLocale: wording.defaultLocale,
        values: offerValues(customer, wording, locale),
        template: { id: templateId, content },
      });
      const sms = recipient.channel === "sms";
      const text = sms ? offerSmsBody(rendered, wording, locale) : rendered.emailSubject;
      if (!text || !recipient.to) throw new Error(`The template "${campaign.template}" has no words for ${recipient.channel}`);
      const failed = sms && failOne;
      if (failed) failOne = false;
      const status = failed ? "failed" : sms ? "delivered" : "sent";
      const [message] = await tx
        .insert(customerMessages)
        .values({
          customerId: recipient.customerId,
          channel: recipient.channel,
          kind: "promotional",
          campaignId: draft.id,
          templateId,
          to: recipient.to,
          bodyOrSubject: text,
          segments: sms ? measureSmsText(text).segments : null,
          status,
          error: failed ? UNDELIVERED : null,
          sentBy: null,
          createdAt: startedAt,
          updatedAt: new Date(startedAt.getTime() + 60_000),
        })
        .returning({ _id: customerMessages._id });
      await tx.insert(campaignRecipients).values({ ...base, status, customerMessageId: message!._id, queuedAt: startedAt });
      if (!failed) reached[recipient.channel].push(recipient.customerId);
    }
  });

  const finishedAt = new Date(startedAt.getTime() + 3 * 60_000);
  const counts = await recipientStateCounts(draft.id);
  await db
    .update(campaigns)
    .set({ status: "sent", contentSnapshot: content, startedAt, finishedAt, counts, createdAt: madeAt, updatedAt: finishedAt })
    .where(and(eq(campaigns._id, draft.id), ne(campaigns.status, "sent")));
  const pending = sent.length;
  const skipped = recipients.length - pending;
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "campaign",
    resourceId: draft.id,
    resourceName: campaign.name,
    changes: { summary: `Started the campaign "${campaign.name}": ${pending} to send, ${skipped} left out`, after: { status: "sending" } },
  });
  await audit(createSystemAuditContext(), {
    action: "STATUS_CHANGE",
    resource: "campaign",
    resourceId: draft.id,
    resourceName: campaign.name,
    changes: { summary: `Finished the campaign "${campaign.name}"`, after: { status: "sent", counts } },
  });
  return { id: draft.id, reached };
}

/** Customers among `ids` whose lifetime points put them at or above `threshold` now. */
export async function customersAtLeast(ids: readonly string[], threshold: number): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({ id: customers._id, lifetime: customers.loyaltyLifetimePoints })
    .from(customers)
    .where(inArray(customers._id, [...ids]));
  return rows.filter((row) => Number(row.lifetime) >= threshold).map((row) => row.id).sort();
}
