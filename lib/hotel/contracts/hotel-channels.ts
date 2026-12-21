import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, Money, MoneyIn, Rate, RateIn } from "@/lib/contracts/common";

/**
 * BT Wave 3 Lane H4 Hotel (D-788; docs/business-types/12-hotel.md row "Agent, OTA ও channel manager"). One API module
 * (`hotel-channels`) beside H1's `hotel`, under the same type-only feature: every member route's id starts `hotel.`, so
 * CONTRACT_FEATURES `hotel.` → `hotel.pms` gates it (403 MODULE_DISABLED for another type).
 *
 * - Agents (`/api/v1/hotel/agents`): travel agents, companies and OTAs with their commission (percent of the room revenue or
 *   fixed per room-night) and payment terms; a statement (bookings, room-nights, revenue, commission accrued, paid, due); a
 *   commission payment (201, once per request key). The commission accrues at check-out (no route: H2's check-out).
 * - Channels (`/api/v1/hotel/channels`): channel manager connections (provider, property id, branch, OTA party, on/off; the API
 *   key and webhook secret go in and never come out: only their last four), the webhook address, room-type and rate-plan
 *   mappings, a push now; the inbound review queue (`/api/v1/hotel/channel-reviews`: try again, link a booking, dismiss); an
 *   OTA's prepaid amount on a booking's guest folio and its payouts; the reconciliation.
 * - The channel manager's webhook (`POST /api/v1/public/pay/hotel-channel/:token`, no session: the token names the business,
 *   the provider's signature on the raw body is checked before anything is written).
 *
 * Keys: `hotel.agents` (reading the list also any hotel reader), `hotel.channels`. Another branch's record is 404; another
 * business's is never seen. Money is decimal strings out.
 */

const MEMBER = ["member"] as const;
const AGENTS = "hotel.agents" as const;
const CHANNELS = "hotel.channels" as const;
const AGENT_READ = ["hotel.agents", "hotel.view", "hotel.reserve", "hotel.setup"] as [string, ...string[]];
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const IdParams = z.object({ id: IdSchema });
const RequestKey = z.string().regex(/^[A-Za-z0-9_:-]{8,200}$/).nullable().optional().describe("The caller's key: the same request twice records once.");

const read = (action: string) => ({ action: `hotel:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `hotel:${action}:write`, preset: "moderate" as const });

export const HOTEL_AGENT_KINDS = ["agent", "company", "ota"] as const;
export const HOTEL_COMMISSION_BASES = ["percent", "per_night", "none"] as const;
export const HOTEL_CHANNEL_MAPPING_KINDS = ["room_type", "rate_plan"] as const;
export const HOTEL_CHANNEL_REVIEW_STATUSES = ["open", "resolved", "dismissed"] as const;
export const HOTEL_CHANNEL_RECONCILE_PROBLEMS = ["dates", "amount", "status", "payout_missing", "payout_amount", "prepaid_missing"] as const;

// ------------------------------------------------------------------ agents

const AgentSchema = z.object({
  id: IdSchema,
  kind: z.enum(HOTEL_AGENT_KINDS),
  name: z.string(),
  customerId: IdSchema.nullable(),
  customerName: z.string().nullable(),
  commissionBasis: z.enum(HOTEL_COMMISSION_BASES),
  commissionPercent: Rate,
  commissionPerNight: Money,
  paymentTermsDays: z.number().int(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  note: z.string().nullable(),
  status: z.enum(["active", "archived"]),
  createdAt: InstantSchema,
});

const AgentBody = z.object({
  kind: z.enum(HOTEL_AGENT_KINDS).optional(),
  name: z.string().trim().min(1).max(160),
  customerId: IdSchema.nullable().optional().describe("The customer the rate plans name for this agent or company."),
  commissionBasis: z.enum(HOTEL_COMMISSION_BASES).optional(),
  commissionPercent: RateIn.optional(),
  commissionPerNight: MoneyIn.optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional(),
  phone: NullableText(40),
  email: NullableText(160),
  note: NullableText(500),
});

export const hotelAgentsFindContract = defineRoute({
  id: "hotel.agents.find",
  method: "GET",
  path: "/api/v1/hotel/agents",
  auth: MEMBER,
  permission: AGENT_READ,
  rateLimit: read("agents"),
  tags: ["hotel"],
  querystring: z.object({ q: z.string().max(100).optional(), kind: z.enum(HOTEL_AGENT_KINDS).optional(), status: z.enum(["active", "archived"]).optional() }),
  summary: "Travel agents, companies and OTAs by name (a short list: at most 500)",
  response: z.object({ agents: z.array(AgentSchema) }),
});

export const hotelAgentGetContract = defineRoute({
  id: "hotel.agents.get",
  method: "GET",
  path: "/api/v1/hotel/agents/:id",
  auth: MEMBER,
  permission: AGENT_READ,
  rateLimit: read("agents"),
  tags: ["hotel"],
  params: IdParams,
  summary: "An agent",
  response: AgentSchema,
});

export const hotelAgentCreateContract = defineRoute({
  id: "hotel.agents.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/agents",
  auth: MEMBER,
  permission: AGENTS,
  rateLimit: write("agents"),
  tags: ["hotel"],
  body: AgentBody,
  summary: "Add a travel agent, company or OTA with its commission and terms",
  response: AgentSchema,
});

export const hotelAgentUpdateContract = defineRoute({
  id: "hotel.agents.update",
  method: "PUT",
  path: "/api/v1/hotel/agents/:id",
  auth: MEMBER,
  permission: AGENTS,
  rateLimit: write("agents"),
  tags: ["hotel"],
  params: IdParams,
  body: AgentBody,
  summary: "Change an agent (a commission already accrued keeps its amount)",
  response: AgentSchema,
});

export const hotelAgentStatusContract = defineRoute({
  id: "hotel.agents.status",
  method: "POST",
  path: "/api/v1/hotel/agents/:id/status",
  auth: MEMBER,
  permission: AGENTS,
  rateLimit: write("agents"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ status: z.enum(["active", "archived"]) }),
  summary: "Archive an agent or bring it back",
  response: AgentSchema,
});

const StatementSchema = z.object({
  agent: AgentSchema,
  fromDay: Day.nullable(),
  toDay: Day.nullable(),
  totals: z.object({ bookings: z.number().int(), roomNights: z.number().int(), revenue: Money, accrued: Money, paid: Money, due: Money, credit: Money, overdue: Money }),
  openingDue: Money,
  lines: z.array(
    z.object({
      id: IdSchema,
      kind: z.enum(["accrual", "payment"]),
      at: InstantSchema,
      reservationId: IdSchema.nullable(),
      reservationNumber: z.string().nullable(),
      arrival: Day.nullable(),
      departure: Day.nullable(),
      nights: z.number().int(),
      revenue: Money,
      amount: Money,
      dueDay: Day.nullable(),
      method: z.string().nullable(),
      reference: z.string().nullable(),
    }),
  ),
  upcoming: z.array(z.object({ reservationId: IdSchema, number: z.string(), arrival: Day, departure: Day, status: z.string(), roomTotal: Money })),
});

export const hotelAgentStatementContract = defineRoute({
  id: "hotel.agents.statement",
  method: "GET",
  path: "/api/v1/hotel/agents/:id/statement",
  auth: MEMBER,
  permission: AGENTS,
  rateLimit: read("agents"),
  tags: ["hotel"],
  params: IdParams,
  querystring: z.object({ fromDay: Day.optional(), toDay: Day.optional() }),
  summary: "An agent's statement: bookings, room-nights, revenue, commission accrued, paid and due (a short list: the agent's entries)",
  response: StatementSchema,
});

export const hotelAgentPayContract = defineRoute({
  id: "hotel.agents.pay",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/agents/:id/payments",
  auth: MEMBER,
  permission: AGENTS,
  rateLimit: write("agents"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ locationId: IdSchema, amount: MoneyIn, method: z.string().min(1).max(40), reference: NullableText(120), note: NullableText(500), requestKey: RequestKey }),
  summary: "Record commission paid to the agent (posted after commit: Dr agent commission payable / Cr the tender)",
  response: StatementSchema,
});

// ------------------------------------------------------------------ channels

const MappingSchema = z.object({
  id: IdSchema,
  kind: z.enum(HOTEL_CHANNEL_MAPPING_KINDS),
  roomTypeId: IdSchema,
  roomTypeName: z.string().nullable(),
  ratePlanId: IdSchema.nullable(),
  ratePlanName: z.string().nullable(),
  channelCode: z.string(),
});

const ChannelSchema = z.object({
  id: IdSchema,
  provider: z.string(),
  providerLabel: z.string().nullable(),
  name: z.string(),
  propertyId: z.string(),
  locationId: IdSchema,
  agentId: IdSchema.nullable(),
  enabled: z.boolean(),
  apiKeyLast4: z.string().nullable(),
  webhookSecretLast4: z.string().nullable(),
  webhookPath: z.string().nullable().describe("The path to give the provider (the API's origin in front)."),
  lastWebhookAt: InstantSchema.nullable(),
  lastPushAt: InstantSchema.nullable(),
  lastPushError: z.string().nullable(),
  version: z.number().int(),
  mappings: z.array(MappingSchema),
});

const Secret = z.string().regex(/^[\x21-\x7e]{8,300}$/).nullable().optional().describe("A new value (null removes it; absent keeps it). Never answered back.");

const ChannelBody = z.object({
  provider: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(120),
  propertyId: z.string().trim().min(1).max(80),
  locationId: IdSchema,
  agentId: IdSchema.nullable().optional(),
  enabled: z.boolean().optional(),
  apiKey: Secret,
  webhookSecret: Secret,
});

export const hotelChannelProvidersContract = defineRoute({
  id: "hotel.channels.providers",
  method: "GET",
  path: "/api/v1/hotel/channels/providers",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: read("channels"),
  tags: ["hotel"],
  summary: "The channel managers this server has an adapter for (a short list)",
  response: z.object({ providers: z.array(z.object({ id: z.string(), label: z.string() })) }),
});

export const hotelChannelsFindContract = defineRoute({
  id: "hotel.channels.find",
  method: "GET",
  path: "/api/v1/hotel/channels",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: read("channels"),
  tags: ["hotel"],
  summary: "The business's channel manager connections (a short list)",
  response: z.object({ channels: z.array(ChannelSchema) }),
});

export const hotelChannelGetContract = defineRoute({
  id: "hotel.channels.get",
  method: "GET",
  path: "/api/v1/hotel/channels/:id",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: read("channels"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A connection with its mappings and what waits to be pushed",
  response: ChannelSchema.extend({ backlog: z.object({ waiting: z.number().int(), failing: z.number().int(), lastError: z.string().nullable() }) }),
});

export const hotelChannelCreateContract = defineRoute({
  id: "hotel.channels.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/channels",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  body: ChannelBody,
  summary: "Connect a channel manager (its keys sealed in the tenant secrets; the webhook address made)",
  response: ChannelSchema,
});

export const hotelChannelUpdateContract = defineRoute({
  id: "hotel.channels.update",
  method: "PUT",
  path: "/api/v1/hotel/channels/:id",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: ChannelBody.extend({ version: z.number().int().min(1).optional() }),
  summary: "Change a connection; turning it on needs the webhook secret and pushes the mapped types' next year",
  response: ChannelSchema,
});

export const hotelChannelRenewWebhookContract = defineRoute({
  id: "hotel.channels.renewWebhook",
  method: "POST",
  path: "/api/v1/hotel/channels/:id/webhook",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({}),
  summary: "A new webhook address (the old one stops answering)",
  response: ChannelSchema,
});

export const hotelChannelMapContract = defineRoute({
  id: "hotel.channels.map",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/channels/:id/mappings",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ kind: z.enum(HOTEL_CHANNEL_MAPPING_KINDS), roomTypeId: IdSchema, ratePlanId: IdSchema.nullable().optional(), channelCode: z.string().trim().min(1).max(80) }),
  summary: "Map a room type or a rate plan to the channel's code",
  response: ChannelSchema,
});

export const hotelChannelUnmapContract = defineRoute({
  id: "hotel.channels.unmap",
  method: "POST",
  path: "/api/v1/hotel/channels/:id/mappings/:mappingId/remove",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: z.object({ id: IdSchema, mappingId: IdSchema }),
  body: z.object({}),
  summary: "Remove a mapping (kept, voided)",
  response: ChannelSchema,
});

export const hotelChannelPushContract = defineRoute({
  id: "hotel.channels.push",
  method: "POST",
  path: "/api/v1/hotel/channels/:id/push",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({}),
  summary: "Send what waits now (the job does it after every change; this is the desk's button)",
  response: z.object({ sent: z.number().int(), failed: z.number().int(), backlog: z.object({ waiting: z.number().int(), failing: z.number().int(), lastError: z.string().nullable() }) }),
});

const ReviewSchema = z.object({
  id: IdSchema,
  channelId: IdSchema,
  channelName: z.string(),
  externalId: z.string(),
  action: z.enum(["new", "modify", "cancel"]),
  reason: z.string(),
  status: z.enum(HOTEL_CHANNEL_REVIEW_STATUSES),
  reservationId: IdSchema.nullable(),
  reservationNumber: z.string().nullable(),
  message: z.object({ arrival: Day, departure: Day, guest: z.string(), rooms: z.number().int(), total: Money, version: z.string() }),
  note: z.string().nullable(),
  createdAt: InstantSchema,
  resolvedAt: InstantSchema.nullable(),
});

export const hotelChannelReviewsFindContract = defineRoute({
  id: "hotel.channels.reviews.find",
  method: "GET",
  path: "/api/v1/hotel/channel-reviews",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: read("channels"),
  tags: ["hotel"],
  querystring: z.object({ channelId: IdSchema.optional(), status: z.enum(HOTEL_CHANNEL_REVIEW_STATUSES).optional(), before: IdSchema.optional() }),
  summary: "Channel bookings that did not fit, newest first (a short list: 100 at a time, `before` the last id for more)",
  response: z.object({ reviews: z.array(ReviewSchema) }),
});

export const hotelChannelReviewGetContract = defineRoute({
  id: "hotel.channels.reviews.get",
  method: "GET",
  path: "/api/v1/hotel/channel-reviews/:id",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: read("channels"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A review with the message it came in",
  response: ReviewSchema,
});

export const hotelChannelReviewRetryContract = defineRoute({
  id: "hotel.channels.reviews.retry",
  method: "POST",
  path: "/api/v1/hotel/channel-reviews/:id/retry",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({}),
  summary: "Try the kept message again (409 with the reason when it still does not fit)",
  response: ReviewSchema,
});

export const hotelChannelReviewLinkContract = defineRoute({
  id: "hotel.channels.reviews.link",
  method: "POST",
  path: "/api/v1/hotel/channel-reviews/:id/link",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ reservationId: IdSchema, note: NullableText(500) }),
  summary: "Link a booking made by hand to the channel's reservation; the review is resolved",
  response: ReviewSchema,
});

export const hotelChannelReviewDismissContract = defineRoute({
  id: "hotel.channels.reviews.dismiss",
  method: "POST",
  path: "/api/v1/hotel/channel-reviews/:id/dismiss",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ note: z.string().trim().min(1).max(500) }),
  summary: "Dismiss a review with a note",
  response: ReviewSchema,
});

export const hotelChannelOtaPrepaidContract = defineRoute({
  id: "hotel.channels.otaPrepaid",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/ota-prepaid",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ amount: MoneyIn.optional().describe("Absent: the channel's total."), version: z.number().int().min(1).optional().describe("The guest folio's version.") }),
  summary: "Put the OTA's prepaid amount on the booking's guest folio (once; Dr OTA receivable / Cr the guest ledger)",
  response: z.object({ folioId: IdSchema, number: z.string(), version: z.number().int(), balance: Money }),
});

const PayoutSchema = z.object({
  id: IdSchema,
  channelId: IdSchema,
  channelBookingId: IdSchema.nullable(),
  externalId: z.string().nullable(),
  grossAmount: Money,
  commission: Money,
  netAmount: Money,
  method: z.string(),
  reference: z.string().nullable(),
  receivedOn: Day,
  createdAt: InstantSchema,
});

export const hotelChannelPayoutContract = defineRoute({
  id: "hotel.channels.payouts.record",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/channels/:id/payouts",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: write("channels"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    externalId: NullableText(80),
    grossAmount: MoneyIn,
    commission: MoneyIn.optional(),
    method: z.string().min(1).max(40),
    reference: NullableText(120),
    receivedOn: Day.optional(),
    requestKey: RequestKey,
  }),
  summary: "Record an OTA's payout (posted after commit: Dr the tender net + Dr OTA commission / Cr OTA receivable gross)",
  response: PayoutSchema,
});

export const hotelChannelReconciliationContract = defineRoute({
  id: "hotel.channels.reconciliation",
  method: "GET",
  path: "/api/v1/hotel/channel-reconciliation",
  auth: MEMBER,
  permission: CHANNELS,
  rateLimit: read("channels"),
  tags: ["hotel"],
  querystring: z.object({ fromDay: Day, toDay: Day, channelId: IdSchema.optional(), onlyProblems: z.enum(["true", "false"]).optional() }),
  summary: "Channel bookings against ours by arrival (at most 366 days): dates, amounts, statuses, prepaid and payouts; payouts that matched none",
  response: z.object({
    fromDay: Day,
    toDay: Day,
    matched: z.number().int(),
    mismatched: z.number().int(),
    rows: z.array(
      z.object({
        channelBookingId: IdSchema,
        channelId: IdSchema,
        channelName: z.string(),
        externalId: z.string(),
        reservationId: IdSchema,
        reservationNumber: z.string().nullable(),
        channel: z.object({ arrival: Day, departure: Day, total: Money, status: z.enum(["active", "cancelled"]), prepaid: z.boolean(), commission: Money }),
        ours: z.object({ arrival: Day, departure: Day, roomTotal: Money, status: z.string() }).nullable(),
        otaPrepaid: Money,
        payoutsGross: Money,
        problems: z.array(z.enum(HOTEL_CHANNEL_RECONCILE_PROBLEMS)),
      }),
    ),
    unmatchedPayouts: z.array(z.object({ id: IdSchema, channelId: IdSchema, externalId: z.string().nullable(), grossAmount: Money, commission: Money, receivedOn: Day, reference: z.string().nullable() })),
    totals: z.object({ channelTotal: Money, ourTotal: Money, otaPrepaid: Money, payoutsGross: Money, commission: Money }),
  }),
});

// ------------------------------------------------------------------ the webhook

export const hotelChannelWebhookContract = defineRoute({
  id: "hotelChannels.webhook",
  method: "POST",
  path: "/api/v1/public/pay/hotel-channel/:token",
  auth: ["webhook"],
  tags: ["hotel"],
  params: z.object({ token: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/) }),
  summary: "A channel manager's webhook: a new, modified or cancelled booking",
  description:
    "The address a connection shows (its token names the business). The provider's signature on the raw body is checked with the connection's webhook secret before anything is written: 401 AUTHENTICATION_ERROR when it does not match. 400 for a malformed message; 404 for an address or a property id that is not this business's; 503 while the connection is off or its provider has no adapter (the provider retries). Otherwise 200: applied, kept for review (no room left, a code not mapped), ignored, or a duplicate (the same reservation and version again).",
  body: z.unknown(),
  response: z.object({ received: z.literal(true), outcome: z.string(), reservationId: IdSchema.nullable() }),
  rateLimit: { action: "hotel-channels:webhook", preset: "lenient" },
  bodyLimit: 256 * 1024,
});

export const HOTEL_CHANNELS_CONTRACTS = [
  hotelAgentsFindContract,
  hotelAgentGetContract,
  hotelAgentCreateContract,
  hotelAgentUpdateContract,
  hotelAgentStatusContract,
  hotelAgentStatementContract,
  hotelAgentPayContract,
  hotelChannelProvidersContract,
  hotelChannelsFindContract,
  hotelChannelGetContract,
  hotelChannelCreateContract,
  hotelChannelUpdateContract,
  hotelChannelRenewWebhookContract,
  hotelChannelMapContract,
  hotelChannelUnmapContract,
  hotelChannelPushContract,
  hotelChannelReviewsFindContract,
  hotelChannelReviewGetContract,
  hotelChannelReviewRetryContract,
  hotelChannelReviewLinkContract,
  hotelChannelReviewDismissContract,
  hotelChannelOtaPrepaidContract,
  hotelChannelPayoutContract,
  hotelChannelReconciliationContract,
  hotelChannelWebhookContract,
] as const;
