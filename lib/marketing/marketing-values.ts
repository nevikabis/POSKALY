/**
 * The values the CRM / marketing columns take (docs/CRM_PLAN.md §4.1), in one
 * place: the schema's CHECK constraints are built from these lists, and the
 * services and screens read the same ones, so the table, the TypeScript
 * unions and the forms cannot drift apart.
 *
 * Client-safe and import-free: drizzle-kit loads it through the schema files
 * by relative path.
 */

// ---------------------------------------------------------------------------
// Consent (Phase 1A, P2)

/** The channels a customer gives or refuses offers on. WhatsApp comes later (D3) as a third. */
export const CONSENT_CHANNELS = ["sms", "email"] as const;
export type ConsentChannel = (typeof CONSENT_CHANNELS)[number];

/**
 * A channel's state. Everyone starts `not_asked`; offers go only to
 * `subscribed`; `unsubscribed` means "agreed once, no longer"; `invalid` (a
 * wrong number or a dead address) is set only by the system.
 */
export const CONSENT_STATES = ["not_asked", "subscribed", "unsubscribed", "invalid"] as const;
export type ConsentState = (typeof CONSENT_STATES)[number];

/** Where a consent change came from. */
export const CONSENT_SOURCES = ["in_store", "pos", "import", "unsubscribe_link", "carrier_stop", "system"] as const;
export type ConsentSource = (typeof CONSENT_SOURCES)[number];

// ---------------------------------------------------------------------------
// Badges (Phase 1B, P8)

/**
 * The colours a tier or a customer group badge may take: a fixed list that
 * reads in the light and the dark theme, never a free hex value.
 */
export const BADGE_COLOURS = ["slate", "red", "amber", "green", "teal", "blue", "violet", "pink"] as const;
export type BadgeColour = (typeof BADGE_COLOURS)[number];

// ---------------------------------------------------------------------------
// Templates and message history (Phase 2, P12–P14, P19)

/** `automatic`: a message posify sends on an event (a receipt, a due reminder); `promotional`: an offer. */
export const MESSAGE_TEMPLATE_KINDS = ["automatic", "promotional"] as const;
export type MessageTemplateKind = (typeof MESSAGE_TEMPLATE_KINDS)[number];

/** The channels a message goes out on: the existing SMS and email outboxes. */
export const MESSAGE_CHANNELS = ["sms", "email"] as const;
export type MessageChannel = (typeof MESSAGE_CHANNELS)[number];

/**
 * A message in a customer's history: `automatic` (a receipt, a reminder),
 * `promotional` (an offer: needs consent) or `service` (one written to them
 * about their own purchase or account: no consent needed, no coupon, P15).
 */
export const CUSTOMER_MESSAGE_KINDS = ["automatic", "promotional", "service"] as const;
export type CustomerMessageKind = (typeof CUSTOMER_MESSAGE_KINDS)[number];

/**
 * Where a message in the history stands, kept in step with its outbox row:
 * `queued` (waiting, sending or retrying), `sent` (the provider took it),
 * `delivered` (the carrier says it arrived; SMS only), `failed`, `cancelled`.
 */
export const CUSTOMER_MESSAGE_STATUSES = ["queued", "sent", "delivered", "failed", "cancelled"] as const;
export type CustomerMessageStatus = (typeof CUSTOMER_MESSAGE_STATUSES)[number];

// ---------------------------------------------------------------------------
// Campaigns (Phase 3A)

/** `one_off`: sent once to an audience; `automation`: the row an automation's messages count under (Phase 4B). */
export const CAMPAIGN_KINDS = ["one_off", "automation"] as const;
export type CampaignKind = (typeof CAMPAIGN_KINDS)[number];

export const CAMPAIGN_STATUSES = ["draft", "scheduled", "sending", "paused", "sent", "cancelled"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];

export const CAMPAIGN_RECIPIENT_STATUSES = ["pending", "queued", "skipped", "sent", "delivered", "failed"] as const;
export type CampaignRecipientStatus = (typeof CAMPAIGN_RECIPIENT_STATUSES)[number];

/** Why a recipient was left out, set when the audience is fixed or when the engine reaches them. */
export const CAMPAIGN_SKIP_REASONS = ["no_consent", "no_address", "invalid", "frequency", "unsubscribed", "daily_cap"] as const;
export type CampaignSkipReason = (typeof CAMPAIGN_SKIP_REASONS)[number];

// ---------------------------------------------------------------------------
// Automations (Phase 4B)

export const MARKETING_AUTOMATION_KEYS = ["birthday", "win_back", "first_purchase", "tier_up"] as const;
export type MarketingAutomationKey = (typeof MARKETING_AUTOMATION_KEYS)[number];

// ---------------------------------------------------------------------------
// Coupons (Phase 5)

export const COUPON_TYPES = ["percent", "amount"] as const;
export type CouponType = (typeof COUPON_TYPES)[number];

/** Why a redemption was given back: the sale voided, or returned in full. */
export const COUPON_RELEASE_REASONS = ["void", "return"] as const;
export type CouponReleaseReason = (typeof COUPON_RELEASE_REASONS)[number];

/**
 * Who may use a coupon: everyone, the customers of some tiers (by name) or
 * groups (by id), a segment's customers, or the customers a campaign sent it to.
 */
export type CouponEligibility =
  | { everyone: true }
  | { tiers: string[] }
  | { groups: string[] }
  | { segmentId: string }
  | { campaignId: string };

// ---------------------------------------------------------------------------
// Promotions (CRM 2, docs/CRM_PLAN.md §13.4 E, P38–P42)

/**
 * An automatic offer: buy X get Y, a discount from a quantity, a discount on
 * what the sale comes to, or a price (or a percent) for some dates.
 */
export const PROMOTION_TYPES = ["buy_x_get_y", "quantity", "spend", "price"] as const;
export type PromotionType = (typeof PROMOTION_TYPES)[number];

/** Who an offer is for (P38): everyone, the customers of some tiers (by name) or groups (by id). */
export type PromotionEligibility = { everyone: true } | { tiers: string[] } | { groups: string[] };

/** The items an offer takes in (`targets`) or leaves out (`excludes`); empty lists: every item. */
export interface PromotionItems {
  productIds?: string[];
  categoryIds?: string[];
  brandIds?: string[];
}

/** When in the week an offer holds (a happy hour), in the business's time zone: days 0 (Sunday) to 6, "HH:mm" to "HH:mm". */
export interface PromotionSchedule {
  days?: number[];
  from?: string;
  to?: string;
}

// ---------------------------------------------------------------------------
// Feedback and follow-up tasks (CRM 2, P46–P48)

/** Who is asked for feedback (P46): those who agreed to offers on the channel, or everyone. */
export const FEEDBACK_AUDIENCES = ["subscribed", "everyone"] as const;
export type FeedbackAudience = (typeof FEEDBACK_AUDIENCES)[number];

export const CUSTOMER_TASK_STATUSES = ["open", "done", "cancelled"] as const;
export type CustomerTaskStatus = (typeof CUSTOMER_TASK_STATUSES)[number];

/**
 * What made a follow-up task (P48, S3): a person on the customer's page, a
 * low rating, the last due reminder, a quotation.
 */
export const CUSTOMER_TASK_SOURCES = ["manual", "feedback", "due", "quotation"] as const;
export type CustomerTaskSource = (typeof CUSTOMER_TASK_SOURCES)[number];
