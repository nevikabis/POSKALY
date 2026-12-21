import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  primaryKey,
  text,
  uniqueIndex,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import {
  CAMPAIGN_KINDS,
  CAMPAIGN_RECIPIENT_STATUSES,
  CAMPAIGN_SKIP_REASONS,
  CAMPAIGN_STATUSES,
  COUPON_RELEASE_REASONS,
  COUPON_TYPES,
  CUSTOMER_MESSAGE_KINDS,
  CUSTOMER_MESSAGE_STATUSES,
  CUSTOMER_TASK_SOURCES,
  CUSTOMER_TASK_STATUSES,
  MARKETING_AUTOMATION_KEYS,
  MESSAGE_CHANNELS,
  MESSAGE_TEMPLATE_KINDS,
  PROMOTION_TYPES,
  type CampaignKind,
  type CampaignRecipientStatus,
  type CampaignSkipReason,
  type CampaignStatus,
  type CouponEligibility,
  type CouponReleaseReason,
  type CouponType,
  type CustomerMessageKind,
  type CustomerMessageStatus,
  type CustomerTaskSource,
  type CustomerTaskStatus,
  type MarketingAutomationKey,
  type MessageChannel,
  type MessageTemplateKind,
  type PromotionEligibility,
  type PromotionItems,
  type PromotionSchedule,
  type PromotionType,
} from "../../marketing/marketing-values";
import { at, idPk, idRef, money, table, timestamps } from "../columns";
import { locations } from "./catalog";
import { users } from "./identity";
import { customers } from "./parties";
import { sales } from "./sales";

/**
 * The marketing domain (docs/CRM_PLAN.md §4.1): the templates messages are
 * written from, a customer's message history, campaigns and who they went
 * to, segments, automations and coupons. Every table was made by the one
 * `crm` migration (§6.1); the "Phase" in each note says which part of the
 * plan uses it. The customer's own CRM columns, their consent history and
 * their purchase figures are in ./parties.ts.
 *
 * Nothing here sends anything: every message still goes through the SMS and
 * email outboxes (`sms_deliveries`, `email_deliveries`), whose rows carry a
 * `customer_message_id` back to the history row here (P19).
 *
 * Foreign keys: to a customer, a user, a campaign or a sale, NO ACTION, as
 * the rest of the schema (a customer who was sent something has history; a
 * merge moves it). To a template, a segment or a coupon an automation or a
 * message only remembers, SET NULL: the history keeps what was sent
 * (`body_or_subject`, a campaign's `content_snapshot`) and deleting one never
 * waits on it. `campaign_recipients.customer_message_id` is SET NULL too: the
 * history goes after `historyMonths` (P19), a campaign's counts stay.
 *
 * CRM 2 (§13.5, migration `crm2`) adds the automatic offers (`promotions`),
 * a customer's answer after a sale (`customer_feedback`) and the follow-up
 * tasks (`customer_tasks`), and `coupons.exclude_promoted`.
 */

/** `column IN ('a', 'b')` for a CHECK constraint, from one of the value lists. */
function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

/** What a template says in one language (P12): the SMS, the email's subject, paragraphs and optional button. */
export interface MessageTemplateText {
  sms?: string;
  emailSubject?: string;
  emailBody?: string;
  buttonLabel?: string;
  buttonUrl?: string;
}

/** A template's words by locale code (P13). */
export type MessageTemplateContent = Record<string, MessageTemplateText>;

// ---------------------------------------------------------------------------
// Phase 2: templates and the message history

/**
 * A message's words: `automatic` for a message posify sends on an event (one
 * template per event, holding only what the owner changed from the locale
 * files), `promotional` for an offer, named by the owner.
 */
export const messageTemplates = table(
  "message_templates",
  {
    _id: idPk(),
    kind: text().$type<MessageTemplateKind>().notNull(),
    /** automatic: the event it is sent on (a receipt, a due reminder). */
    event: text(),
    /** promotional: the owner's name for it. */
    name: text(),
    content: jsonb().$type<MessageTemplateContent>().notNull().default({}),
    isActive: boolean().notNull().default(true),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "message_templates_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("message_templates_event_key").on(t.event).where(sql`${t.event} is not null`),
    index("message_templates_kind_created_at_idx").on(t.kind, t.createdAt.desc().nullsFirst()),
    check("message_templates_kind_check", oneOf(t.kind, MESSAGE_TEMPLATE_KINDS)),
    // An automatic template is its event's; an offer has none.
    check("message_templates_event_check", sql`(${t.kind} = 'automatic') = (${t.event} is not null)`),
  ],
);

/**
 * One message sent to a customer, on one channel (P19): receipts and
 * reminders as well as offers. The outbox row's `customer_message_id` points
 * here, and a change of its delivery moves `status`. Kept `historyMonths`
 * (Settings → Marketing), then the housekeeping deletes it. The email's HTML
 * is never kept: `body_or_subject` is the SMS text or the email's subject.
 */
export const customerMessages = table(
  "customer_messages",
  {
    _id: idPk(),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "customer_messages_customer_id_fkey" }),
    channel: text().$type<MessageChannel>().notNull(),
    kind: text().$type<CustomerMessageKind>().notNull(),
    /** automatic: the event it went out on. */
    event: text(),
    campaignId: idRef().references((): AnyPgColumn => campaigns._id, { name: "customer_messages_campaign_id_fkey" }),
    templateId: idRef().references(() => messageTemplates._id, { name: "customer_messages_template_id_fkey", onDelete: "set null" }),
    /** The phone number (E.164) or the email address it went to. */
    to: text().notNull(),
    bodyOrSubject: text().notNull(),
    /** SMS: the parts it was billed as. */
    segments: integer(),
    status: text().$type<CustomerMessageStatus>().notNull().default("queued"),
    error: text(),
    /** Who sent it by hand; null: posify itself (a receipt, a campaign's engine). */
    sentBy: idRef().references((): AnyPgColumn => users.id, { name: "customer_messages_sent_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    // The customer's Messages tab, newest first; the frequency cap counts their recent offers.
    index("customer_messages_customer_id_created_at_id_idx").on(
      t.customerId,
      t.createdAt.desc().nullsFirst(),
      t._id.desc().nullsFirst(),
    ),
    index("customer_messages_campaign_id_idx").on(t.campaignId).where(sql`${t.campaignId} is not null`),
    // The housekeeping's sweep of history past `historyMonths`.
    index("customer_messages_created_at_idx").on(t.createdAt),
    check("customer_messages_channel_check", oneOf(t.channel, MESSAGE_CHANNELS)),
    check("customer_messages_kind_check", oneOf(t.kind, CUSTOMER_MESSAGE_KINDS)),
    check("customer_messages_status_check", oneOf(t.status, CUSTOMER_MESSAGE_STATUSES)),
    check("customer_messages_segments_check", sql`${t.segments} is null or ${t.segments} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Phase 3A: campaigns

/**
 * A campaign: a message sent once to an audience (`one_off`), or the row an
 * automation's messages count under (`automation`, Phase 4B). When it starts
 * the words are frozen in `content_snapshot` and its audience in
 * `campaign_recipients`. `counts` is the engine's cache of the recipients'
 * states; the results page counts the recipients themselves.
 */
export const campaigns = table(
  "campaigns",
  {
    _id: idPk(),
    kind: text().$type<CampaignKind>().notNull().default("one_off"),
    name: text().notNull(),
    /** "sms", "email" or both. */
    channels: text().array().$type<MessageChannel[]>().notNull().default(sql`'{}'::text[]`),
    templateId: idRef().references(() => messageTemplates._id, { name: "campaigns_template_id_fkey", onDelete: "set null" }),
    /** The words as they were when it started sending. */
    contentSnapshot: jsonb().$type<MessageTemplateContent>(),
    /** Who it goes to: the wizard's filters, a segment, or picked customers. */
    audience: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    status: text().$type<CampaignStatus>().notNull().default("draft"),
    scheduledAt: at(),
    startedAt: at(),
    finishedAt: at(),
    /** Why it stopped by itself (the daily SMS cap), or was paused by hand. */
    pausedReason: text(),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "campaigns_created_by_fkey" }),
    counts: jsonb().$type<Record<string, number>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    // The engine's pick: the campaigns due to send.
    index("campaigns_status_scheduled_at_idx").on(t.status, t.scheduledAt),
    index("campaigns_kind_created_at_idx").on(t.kind, t.createdAt.desc().nullsFirst()),
    check("campaigns_kind_check", oneOf(t.kind, CAMPAIGN_KINDS)),
    check("campaigns_status_check", oneOf(t.status, CAMPAIGN_STATUSES)),
    check("campaigns_channels_check", sql`${t.channels} <@ array[${sql.raw(MESSAGE_CHANNELS.map((value) => `'${value}'`).join(", "))}]::text[]`),
  ],
);

/**
 * A campaign's audience, fixed when it starts: one row per customer and
 * channel, with why one was left out. Someone who agrees to offers later is
 * not added. The engine moves `pending` rows on, at most a batch a run.
 */
export const campaignRecipients = table(
  "campaign_recipients",
  {
    campaignId: idRef()
      .notNull()
      .references(() => campaigns._id, { name: "campaign_recipients_campaign_id_fkey" }),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "campaign_recipients_customer_id_fkey" }),
    channel: text().$type<MessageChannel>().notNull(),
    /** The number or address when the audience was fixed; null: they had none. */
    to: text(),
    status: text().$type<CampaignRecipientStatus>().notNull().default("pending"),
    skipReason: text().$type<CampaignSkipReason>(),
    customerMessageId: idRef().references(() => customerMessages._id, {
      name: "campaign_recipients_customer_message_id_fkey",
      onDelete: "set null",
    }),
    queuedAt: at(),
    updatedAt: at()
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (t) => [
    primaryKey({ name: "campaign_recipients_pkey", columns: [t.campaignId, t.customerId, t.channel] }),
    // The engine's next batch, and the results page's counts by state.
    index("campaign_recipients_campaign_id_status_idx").on(t.campaignId, t.status),
    index("campaign_recipients_customer_id_idx").on(t.customerId),
    index("campaign_recipients_customer_message_id_idx").on(t.customerMessageId).where(sql`${t.customerMessageId} is not null`),
    check("campaign_recipients_channel_check", oneOf(t.channel, MESSAGE_CHANNELS)),
    check("campaign_recipients_status_check", oneOf(t.status, CAMPAIGN_RECIPIENT_STATUSES)),
    check("campaign_recipients_skip_reason_check", oneOf(t.skipReason, CAMPAIGN_SKIP_REASONS)),
    // A reason only on a skipped row, and every skipped row has one.
    check("campaign_recipients_skipped_check", sql`(${t.status} = 'skipped') = (${t.skipReason} is not null)`),
  ],
);

// ---------------------------------------------------------------------------
// Phase 4A: segments

/** A list of customers by rules (§4.7), worked out when read; only for lists and messages, never prices. */
export const customerSegments = table(
  "customer_segments",
  {
    _id: idPk(),
    name: text().notNull(),
    rules: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "customer_segments_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [index("customer_segments_created_at_idx").on(t.createdAt.desc().nullsFirst())],
);

// ---------------------------------------------------------------------------
// Phase 4B: automations

/**
 * A message posify sends by itself on a customer's day (§4.8): a birthday,
 * a long time since their last visit, their first purchase, a higher tier.
 * One row per kind; its messages count under its own campaign (kind
 * `automation`). Off until the owner switches it on.
 */
export const marketingAutomations = table(
  "marketing_automations",
  {
    key: text().$type<MarketingAutomationKey>().primaryKey(),
    isEnabled: boolean().notNull().default(false),
    channels: text().array().$type<MessageChannel[]>().notNull().default(sql`'{}'::text[]`),
    templateId: idRef().references(() => messageTemplates._id, { name: "marketing_automations_template_id_fkey", onDelete: "set null" }),
    /** Days, hours and the like, as each kind reads them. */
    options: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    /** Only this segment's customers ("Gold and up"); null: everyone with consent. */
    segmentId: idRef().references(() => customerSegments._id, { name: "marketing_automations_segment_id_fkey", onDelete: "set null" }),
    campaignId: idRef().references(() => campaigns._id, { name: "marketing_automations_campaign_id_fkey" }),
    /** Phase 5: a coupon each message carries. */
    couponId: idRef().references((): AnyPgColumn => coupons._id, { name: "marketing_automations_coupon_id_fkey", onDelete: "set null" }),
    ...timestamps(),
  },
  (t) => [
    check("marketing_automations_key_check", oneOf(t.key, MARKETING_AUTOMATION_KEYS)),
    check("marketing_automations_channels_check", sql`${t.channels} <@ array[${sql.raw(MESSAGE_CHANNELS.map((value) => `'${value}'`).join(", "))}]::text[]`),
  ],
);

// ---------------------------------------------------------------------------
// Phase 5: coupons

/**
 * A coupon: a sale-level discount a code unlocks, on the server only (never
 * offline). `code` is one shared code (PLAT10), normalized to A–Z and 0–9;
 * codes made for one person each are `coupon_codes`. The two lists share one
 * set of codes, which the service checks.
 */
export const coupons = table(
  "coupons",
  {
    _id: idPk(),
    /** One code everyone types; null: only the per-person codes. */
    code: text(),
    name: text().notNull(),
    type: text().$type<CouponType>().notNull(),
    /** A percent (0–100) or an amount of money. */
    value: money().notNull(),
    /** The least a sale must come to, gift cards left out; 0: no least. */
    minSpend: money().notNull().default(0),
    /** A percent coupon's most off; null: no most. */
    maxDiscount: money(),
    startsAt: at(),
    endsAt: at(),
    /** Uses in all; null: no limit. */
    totalLimit: integer(),
    /** Uses by one customer; null: no limit (and then no customer is needed for it). */
    perCustomerLimit: integer(),
    eligibility: jsonb().$type<CouponEligibility>().notNull().default({ everyone: true }),
    /** CRM 2 D7: takes nothing off a line an automatic offer already took something off. */
    excludePromoted: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "coupons_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("coupons_code_key").on(t.code).where(sql`${t.code} is not null`),
    index("coupons_is_active_created_at_idx").on(t.isActive, t.createdAt.desc().nullsFirst()),
    check("coupons_type_check", oneOf(t.type, COUPON_TYPES)),
    check("coupons_value_check", sql`${t.value} > 0 and (${t.type} <> 'percent' or ${t.value} <= 100)`),
    check("coupons_amounts_check", sql`${t.minSpend} >= 0 and (${t.maxDiscount} is null or ${t.maxDiscount} >= 0)`),
    check("coupons_limits_check", sql`(${t.totalLimit} is null or ${t.totalLimit} >= 1) and (${t.perCustomerLimit} is null or ${t.perCustomerLimit} >= 1)`),
    check("coupons_dates_check", sql`${t.startsAt} is null or ${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
  ],
);

/** A code made for one customer (a campaign's "a separate code for each person"), normalized as `coupons.code`. */
export const couponCodes = table(
  "coupon_codes",
  {
    code: text().primaryKey(),
    couponId: idRef()
      .notNull()
      .references(() => coupons._id, { name: "coupon_codes_coupon_id_fkey" }),
    /** Only they may use it; null: whoever holds it. */
    customerId: idRef().references(() => customers._id, { name: "coupon_codes_customer_id_fkey" }),
    campaignId: idRef().references(() => campaigns._id, { name: "coupon_codes_campaign_id_fkey" }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("coupon_codes_coupon_id_idx").on(t.couponId),
    index("coupon_codes_customer_id_idx").on(t.customerId).where(sql`${t.customerId} is not null`),
    index("coupon_codes_campaign_id_idx").on(t.campaignId).where(sql`${t.campaignId} is not null`),
  ],
);

/**
 * A coupon used on a sale: one per sale, written in the sale's transaction
 * with the coupon row locked. A void or a full return gives the use back
 * (`released_at`); the money comes back through the return as any discount's.
 */
export const couponRedemptions = table(
  "coupon_redemptions",
  {
    _id: idPk(),
    couponId: idRef()
      .notNull()
      .references(() => coupons._id, { name: "coupon_redemptions_coupon_id_fkey" }),
    /** The code typed: the shared one or a per-person one. */
    code: text().notNull(),
    saleId: idRef()
      .notNull()
      .references((): AnyPgColumn => sales._id, { name: "coupon_redemptions_sale_id_fkey" }),
    customerId: idRef().references(() => customers._id, { name: "coupon_redemptions_customer_id_fkey" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "coupon_redemptions_location_id_fkey" }),
    /** What came off the sale. */
    amount: money().notNull(),
    at: at().notNull().defaultNow(),
    releasedAt: at(),
    releaseReason: text().$type<CouponReleaseReason>(),
  },
  (t) => [
    uniqueIndex("coupon_redemptions_sale_id_key").on(t.saleId),
    // The uses still standing, in all and by one customer.
    index("coupon_redemptions_coupon_id_customer_id_idx").on(t.couponId, t.customerId).where(sql`${t.releasedAt} is null`),
    // The Coupons report: uses in a period.
    index("coupon_redemptions_at_idx").on(t.at.desc().nullsFirst()),
    index("coupon_redemptions_customer_id_idx").on(t.customerId).where(sql`${t.customerId} is not null`),
    check("coupon_redemptions_amount_check", sql`${t.amount} >= 0`),
    check("coupon_redemptions_release_reason_check", oneOf(t.releaseReason, COUPON_RELEASE_REASONS)),
    check("coupon_redemptions_released_check", sql`(${t.releasedAt} is null) = (${t.releaseReason} is null)`),
  ],
);

// ---------------------------------------------------------------------------
// CRM 2 (docs/CRM_PLAN.md §13.5, migration `crm2`)

/**
 * An automatic offer (E, P38–P42): the till and the server work it out with
 * one pure function from these rules, offline too, so it has no use limits
 * (a coupon does). What it takes off sits on the sale's lines
 * (`discount.source` "promotion"), never in a table of its own.
 *
 * `rules` is the type's own (how many to buy, what comes off), `targets` and
 * `excludes` the items it covers, `schedule` the days and hours it holds;
 * lib/marketing/promotions owns their shapes. `location_ids` null: every
 * branch.
 */
export const promotions = table(
  "promotions",
  {
    _id: idPk(),
    name: text().notNull(),
    type: text().$type<PromotionType>().notNull(),
    rules: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    targets: jsonb().$type<PromotionItems>().notNull().default({}),
    excludes: jsonb().$type<PromotionItems>().notNull().default({}),
    locationIds: text().array(),
    eligibility: jsonb().$type<PromotionEligibility>().notNull().default({ everyone: true }),
    startsAt: at(),
    endsAt: at(),
    schedule: jsonb().$type<PromotionSchedule>(),
    /** What the receipt calls it ("Happy hour"). */
    receiptLabel: text().notNull(),
    isActive: boolean().notNull().default(true),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "promotions_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    index("promotions_is_active_created_at_idx").on(t.isActive, t.createdAt.desc().nullsFirst()),
    // The till's catalogue and the sale's pricing: the offers that have not ended.
    index("promotions_is_active_ends_at_idx").on(t.isActive, t.endsAt),
    check("promotions_type_check", oneOf(t.type, PROMOTION_TYPES)),
    check("promotions_dates_check", sql`${t.startsAt} is null or ${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
    check("promotions_names_check", sql`${t.name} <> '' and ${t.receiptLabel} <> ''`),
  ],
);

/**
 * A customer's answer to "how was it?" after a sale (G, P46, P47): one per
 * sale. A rating of 2 or less tells the branch's managers and makes a
 * follow-up task; `handled_at` is when someone saw to it.
 */
export const customerFeedback = table(
  "customer_feedback",
  {
    _id: idPk(),
    saleId: idRef()
      .notNull()
      .references((): AnyPgColumn => sales._id, { name: "customer_feedback_sale_id_fkey" }),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "customer_feedback_customer_id_fkey" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "customer_feedback_location_id_fkey" }),
    /** Who rang the sale up. */
    cashierId: idRef().references((): AnyPgColumn => users.id, { name: "customer_feedback_cashier_id_fkey" }),
    rating: integer().notNull(),
    comment: text(),
    at: at().notNull().defaultNow(),
    handledAt: at(),
    handledBy: idRef().references((): AnyPgColumn => users.id, { name: "customer_feedback_handled_by_fkey" }),
  },
  (t) => [
    uniqueIndex("customer_feedback_sale_id_key").on(t.saleId),
    // The customer's Feedback card, newest first.
    index("customer_feedback_customer_id_at_idx").on(t.customerId, t.at.desc().nullsFirst()),
    // The Feedback report: a period at a branch, by cashier and week.
    index("customer_feedback_location_id_at_idx").on(t.locationId, t.at),
    check("customer_feedback_rating_check", sql`${t.rating} between 1 and 5`),
    check("customer_feedback_comment_check", sql`${t.comment} is null or char_length(${t.comment}) <= 500`),
    check("customer_feedback_handled_check", sql`${t.handledBy} is null or ${t.handledAt} is not null`),
  ],
);

/**
 * A follow-up task with a customer (G, P48): given to one person, due on a
 * business day, made by hand or by posify (a low rating, the last due
 * reminder) or from a quotation. Made only through
 * lib/customers/customer-tasks.ts `createCustomerTask`: from anything but a
 * person, one open task per (`source`, `source_id`), which the partial unique
 * index holds. `location_id` is the branch it belongs to (the customer's, or
 * the one the feedback came from), for the Follow-ups page's branch filter.
 */
export const customerTasks = table(
  "customer_tasks",
  {
    _id: idPk(),
    customerId: idRef()
      .notNull()
      .references(() => customers._id, { name: "customer_tasks_customer_id_fkey" }),
    title: text().notNull(),
    note: text(),
    /** The business day it is due, "YYYY-MM-DD". */
    dueOn: date({ mode: "string" }).notNull(),
    assignedTo: idRef()
      .notNull()
      .references((): AnyPgColumn => users.id, { name: "customer_tasks_assigned_to_fkey" }),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "customer_tasks_location_id_fkey" }),
    status: text().$type<CustomerTaskStatus>().notNull().default("open"),
    source: text().$type<CustomerTaskSource>().notNull(),
    /** What made it: the feedback, the customer whose due, the quotation; null for one made by hand. */
    sourceId: text(),
    /** Who made it; null: posify itself. */
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "customer_tasks_created_by_fkey" }),
    doneAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("customer_tasks_open_source_key")
      .on(t.source, t.sourceId)
      .where(sql`${t.status} = 'open' and ${t.source} <> 'manual'`),
    // "My tasks", soonest first.
    index("customer_tasks_assigned_to_status_due_on_idx").on(t.assignedTo, t.status, t.dueOn),
    // Everyone's tasks and the due-day notice.
    index("customer_tasks_status_due_on_idx").on(t.status, t.dueOn),
    // The customer's page.
    index("customer_tasks_customer_id_created_at_idx").on(t.customerId, t.createdAt.desc().nullsFirst()),
    check("customer_tasks_status_check", oneOf(t.status, CUSTOMER_TASK_STATUSES)),
    check("customer_tasks_source_check", oneOf(t.source, CUSTOMER_TASK_SOURCES)),
    check("customer_tasks_title_check", sql`${t.title} <> ''`),
    check("customer_tasks_source_id_check", sql`${t.source} = 'manual' or ${t.sourceId} is not null`),
    check("customer_tasks_done_check", sql`(${t.status} = 'done') = (${t.doneAt} is not null)`),
  ],
);
