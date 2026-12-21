import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, rate, timestamps , table } from "../columns";
import { locations } from "./catalog";
import { hotelRatePlans, hotelReservations, hotelRoomTypes } from "./hotel";
import { customers } from "./parties";

/**
 * BT Wave 3 Lane H4 Hotel (D-788; docs/business-types/12-hotel.md row "Agent, OTA ও channel manager"): travel agents and
 * companies, their commission, and a provider-neutral channel manager beside H1's reservations (schema/hotel.ts).
 *
 * - `hotel_agents`: a travel agent, a company or an OTA as a hotel party: commission (a percent of the room revenue or a fixed
 *   amount per room-night), payment terms, an optional customer (the rate plans' `customer_id` names it). A booking names its
 *   agent (`hotel_reservations.agent_id`).
 * - `hotel_agent_commissions`: append-only. An `accrual` once per booking at check-out (`hotel_agent_commissions_accrual_key`),
 *   a `payment` to the agent (once per request key). Each row posted once after commit (journal source
 *   `hotel_agent_commission`: Dr agent commission expense / Cr agent commission payable; a payment Dr payable / Cr the tender).
 * - `hotel_channels`: a business's connection to a channel manager (provider id, property id, branch, on/off). Its API key, its
 *   webhook secret and the token in its webhook address are tenant secrets (`app.tenant_secrets`, sealed): a row holds only
 *   their references, the last four characters and the token's digest (the read-only role reads no digest).
 * - `hotel_channel_mappings`: a room type or a rate plan to the channel's code.
 * - `hotel_channel_messages`: every verified inbound message, append-only, once per (channel, external id, version)
 *   (`hotel_channel_messages_version_key`: a resend is a duplicate), with what was done.
 * - `hotel_channel_bookings`: an external reservation linked to ours, with what the channel says (dates, status, total,
 *   prepaid and its payout) for the reconciliation.
 * - `hotel_channel_reviews`: an inbound booking that did not fit (no room left, a code not mapped): kept with the reason until
 *   staff resolve it (link a booking they made, try again, dismiss).
 * - `hotel_channel_pushes`: the outbound queue, coalesced: one row per (channel, room type, night) marked dirty by every change
 *   that moves availability, rates or restrictions; the push job sends the dirty rows and marks them pushed.
 * - `hotel_channel_payouts`: what an OTA remitted for its prepaid bookings, append-only, once per request key; each posted once
 *   (journal source `hotel_channel_payout`: Dr the tender (net) + Dr agent commission expense (the OTA's commission) /
 *   Cr OTA receivable (gross)). The guest's side is the folio's `ota_prepaid` money row (schema/hotel-folio.ts).
 */

export const HOTEL_AGENT_KINDS = ["agent", "company", "ota"] as const;
export type HotelAgentKind = (typeof HOTEL_AGENT_KINDS)[number];
export const HOTEL_COMMISSION_BASES = ["percent", "per_night", "none"] as const;
export type HotelCommissionBasis = (typeof HOTEL_COMMISSION_BASES)[number];
export const HOTEL_AGENT_STATUSES = ["active", "archived"] as const;
export type HotelAgentStatus = (typeof HOTEL_AGENT_STATUSES)[number];
export const HOTEL_COMMISSION_ENTRY_KINDS = ["accrual", "payment"] as const;
export type HotelCommissionEntryKind = (typeof HOTEL_COMMISSION_ENTRY_KINDS)[number];
export const HOTEL_CHANNEL_MAPPING_KINDS = ["room_type", "rate_plan"] as const;
export type HotelChannelMappingKind = (typeof HOTEL_CHANNEL_MAPPING_KINDS)[number];
export const HOTEL_CHANNEL_ACTIONS = ["new", "modify", "cancel"] as const;
export type HotelChannelAction = (typeof HOTEL_CHANNEL_ACTIONS)[number];
export const HOTEL_CHANNEL_OUTCOMES = ["applied", "review", "ignored"] as const;
export type HotelChannelOutcome = (typeof HOTEL_CHANNEL_OUTCOMES)[number];
export const HOTEL_CHANNEL_BOOKING_STATUSES = ["active", "cancelled"] as const;
export type HotelChannelBookingStatus = (typeof HOTEL_CHANNEL_BOOKING_STATUSES)[number];
export const HOTEL_CHANNEL_REVIEW_STATUSES = ["open", "resolved", "dismissed"] as const;
export type HotelChannelReviewStatus = (typeof HOTEL_CHANNEL_REVIEW_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const hotelAgents = table(
  "hotel_agents",
  {
    _id: idPk(),
    kind: text().$type<HotelAgentKind>().notNull().default("agent"),
    name: varchar({ length: 160 }).notNull(),
    /** The customer the rate plans name for this agent or company (`hotel_rate_plans.customer_id`); null: none. */
    customerId: idRef(),
    commissionBasis: text().$type<HotelCommissionBasis>().notNull().default("percent"),
    /** Percent of the stay's room revenue (basis `percent`). */
    commissionPercent: rate().notNull().default(0),
    /** Fixed per room-night (basis `per_night`). */
    commissionPerNight: money().notNull().default(0),
    /** Days after check-out the commission is due. */
    paymentTermsDays: smallint().notNull().default(30),
    phone: varchar({ length: 40 }),
    email: varchar({ length: 160 }),
    note: varchar({ length: 500 }),
    status: text().$type<HotelAgentStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_agents_kind_check", oneOf(t.kind, HOTEL_AGENT_KINDS)),
    check("hotel_agents_basis_check", oneOf(t.commissionBasis, HOTEL_COMMISSION_BASES)),
    check("hotel_agents_status_check", oneOf(t.status, HOTEL_AGENT_STATUSES)),
    check("hotel_agents_name_check", sql`btrim(${t.name}) <> ''`),
    check("hotel_agents_commission_check", sql`${t.commissionPercent} between 0 and 100 and ${t.commissionPerNight} >= 0 and ${t.paymentTermsDays} between 0 and 365`),
    uniqueIndex("hotel_agents_name_key").on(sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
    index("hotel_agents_customer_idx").on(t.customerId),
    foreignKey({ name: "hotel_agents_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const hotelAgentCommissions = table(
  "hotel_agent_commissions",
  {
    _id: idPk(),
    agentId: idRef().notNull(),
    kind: text().$type<HotelCommissionEntryKind>().notNull(),
    /** The booking an accrual is for. */
    reservationId: idRef(),
    locationId: idRef().notNull(),
    /** An accrual's room-nights and room revenue (what the commission was worked on). */
    nights: smallint().notNull().default(0),
    revenue: money().notNull().default(0),
    amount: money().notNull(),
    /** When an accrual is due (check-out day + the agent's terms). */
    dueDay: date({ mode: "string" }),
    /** A payment's tender and reference. */
    method: varchar({ length: 40 }),
    reference: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    note: varchar({ length: 500 }),
    postedAt: at(),
    createdBy: idRef(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_agent_commissions_kind_check", oneOf(t.kind, HOTEL_COMMISSION_ENTRY_KINDS)),
    check("hotel_agent_commissions_amount_check", sql`${t.amount} > 0 and ${t.revenue} >= 0 and ${t.nights} >= 0`),
    check("hotel_agent_commissions_shape_check", sql`(${t.kind} = 'accrual' and ${t.reservationId} is not null) or (${t.kind} = 'payment' and ${t.method} is not null)`),
    // The commission accrues once per booking, whoever checks it out twice.
    uniqueIndex("hotel_agent_commissions_accrual_key").on(t.reservationId).where(sql`${t.kind} = 'accrual'`),
    uniqueIndex("hotel_agent_commissions_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("hotel_agent_commissions_agent_idx").on(t.agentId, t.createdAt),
    index("hotel_agent_commissions_unposted_idx").on(t.createdAt).where(sql`${t.postedAt} is null`),
    foreignKey({ name: "hotel_agent_commissions_agent_id_fkey", columns: [t.agentId], foreignColumns: [hotelAgents._id] }),
    foreignKey({ name: "hotel_agent_commissions_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_agent_commissions_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const hotelChannels = table(
  "hotel_channels",
  {
    _id: idPk(),
    /** The adapter's id (`core/hotel/channels/providers/registry.ts`). */
    provider: varchar({ length: 40 }).notNull(),
    name: varchar({ length: 120 }).notNull(),
    /** The hotel's id at the channel manager: an inbound message names it. */
    propertyId: varchar({ length: 80 }).notNull(),
    locationId: idRef().notNull(),
    /** The OTA or channel as a hotel party (its commission on prepaid payouts); null: none. */
    agentId: idRef(),
    enabled: boolean().notNull().default(false),
    /** `tenant-secret:hotel-channels.<id>.api-key#<n>`; never the key itself. */
    apiKeyRef: varchar({ length: 120 }),
    apiKeyLast4: varchar({ length: 4 }),
    webhookSecretRef: varchar({ length: 120 }),
    webhookSecretLast4: varchar({ length: 4 }),
    /** The token in the webhook address (its reference) and its digest (the address is checked against it). */
    webhookTokenRef: varchar({ length: 120 }),
    webhookTokenDigest: varchar({ length: 64 }),
    lastWebhookAt: at(),
    lastPushAt: at(),
    lastPushError: varchar({ length: 500 }),
    version: smallint().notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    check("hotel_channels_name_check", sql`btrim(${t.name}) <> '' and btrim(${t.propertyId}) <> '' and btrim(${t.provider}) <> ''`),
    check("hotel_channels_enabled_check", sql`not ${t.enabled} or (${t.webhookSecretRef} is not null and ${t.webhookTokenDigest} is not null)`),
    uniqueIndex("hotel_channels_property_key").on(t.provider, t.propertyId),
    uniqueIndex("hotel_channels_token_key").on(t.webhookTokenDigest).where(sql`${t.webhookTokenDigest} is not null`),
    foreignKey({ name: "hotel_channels_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_channels_agent_id_fkey", columns: [t.agentId], foreignColumns: [hotelAgents._id] }),
  ],
);

export const hotelChannelMappings = table(
  "hotel_channel_mappings",
  {
    _id: idPk(),
    channelId: idRef().notNull(),
    kind: text().$type<HotelChannelMappingKind>().notNull(),
    roomTypeId: idRef().notNull(),
    ratePlanId: idRef(),
    channelCode: varchar({ length: 80 }).notNull(),
    status: text().$type<"active" | "void">().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_channel_mappings_kind_check", oneOf(t.kind, HOTEL_CHANNEL_MAPPING_KINDS)),
    check("hotel_channel_mappings_status_check", oneOf(t.status, ["active", "void"])),
    check("hotel_channel_mappings_shape_check", sql`btrim(${t.channelCode}) <> '' and ((${t.kind} = 'room_type' and ${t.ratePlanId} is null) or (${t.kind} = 'rate_plan' and ${t.ratePlanId} is not null))`),
    uniqueIndex("hotel_channel_mappings_code_key").on(t.channelId, t.kind, sql`lower(${t.channelCode})`).where(sql`${t.status} = 'active'`),
    uniqueIndex("hotel_channel_mappings_room_type_key").on(t.channelId, t.roomTypeId).where(sql`${t.status} = 'active' and ${t.kind} = 'room_type'`),
    uniqueIndex("hotel_channel_mappings_rate_plan_key").on(t.channelId, t.ratePlanId).where(sql`${t.status} = 'active' and ${t.kind} = 'rate_plan'`),
    foreignKey({ name: "hotel_channel_mappings_channel_id_fkey", columns: [t.channelId], foreignColumns: [hotelChannels._id] }),
    foreignKey({ name: "hotel_channel_mappings_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
    foreignKey({ name: "hotel_channel_mappings_rate_plan_id_fkey", columns: [t.ratePlanId], foreignColumns: [hotelRatePlans._id] }),
  ],
);

export const hotelChannelMessages = table(
  "hotel_channel_messages",
  {
    _id: idPk(),
    channelId: idRef().notNull(),
    externalId: varchar({ length: 80 }).notNull(),
    /** The channel's version of the reservation (a modification number or its timestamp). */
    externalVersion: varchar({ length: 40 }).notNull(),
    action: text().$type<HotelChannelAction>().notNull(),
    outcome: text().$type<HotelChannelOutcome>().notNull(),
    reservationId: idRef(),
    reason: varchar({ length: 500 }),
    /** The message as the adapter read it (never the signature or a key). */
    payload: jsonb().$type<Record<string, unknown>>().notNull(),
    receivedAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_channel_messages_action_check", oneOf(t.action, HOTEL_CHANNEL_ACTIONS)),
    check("hotel_channel_messages_outcome_check", oneOf(t.outcome, HOTEL_CHANNEL_OUTCOMES)),
    // A resend is the same message: kept once.
    uniqueIndex("hotel_channel_messages_version_key").on(t.channelId, t.externalId, t.externalVersion),
    index("hotel_channel_messages_channel_idx").on(t.channelId, t.receivedAt),
    foreignKey({ name: "hotel_channel_messages_channel_id_fkey", columns: [t.channelId], foreignColumns: [hotelChannels._id] }),
    foreignKey({ name: "hotel_channel_messages_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
  ],
);

export const hotelChannelBookings = table(
  "hotel_channel_bookings",
  {
    _id: idPk(),
    channelId: idRef().notNull(),
    externalId: varchar({ length: 80 }).notNull(),
    reservationId: idRef().notNull(),
    lastVersion: varchar({ length: 40 }).notNull(),
    status: text().$type<HotelChannelBookingStatus>().notNull().default("active"),
    /** What the channel last said, for the reconciliation. */
    channelArrival: date({ mode: "string" }).notNull(),
    channelDeparture: date({ mode: "string" }).notNull(),
    channelTotal: money().notNull().default(0),
    /** The guest paid the OTA: the OTA pays the hotel (`ota_prepaid` on the folio, a payout later). */
    prepaid: boolean().notNull().default(false),
    /** What the OTA said it keeps of a prepaid booking. */
    channelCommission: money().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    check("hotel_channel_bookings_status_check", oneOf(t.status, HOTEL_CHANNEL_BOOKING_STATUSES)),
    check("hotel_channel_bookings_amount_check", sql`${t.channelTotal} >= 0 and ${t.channelCommission} >= 0 and ${t.channelDeparture} > ${t.channelArrival}`),
    uniqueIndex("hotel_channel_bookings_external_key").on(t.channelId, t.externalId),
    uniqueIndex("hotel_channel_bookings_reservation_key").on(t.reservationId),
    foreignKey({ name: "hotel_channel_bookings_channel_id_fkey", columns: [t.channelId], foreignColumns: [hotelChannels._id] }),
    foreignKey({ name: "hotel_channel_bookings_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
  ],
);

export const hotelChannelReviews = table(
  "hotel_channel_reviews",
  {
    _id: idPk(),
    channelId: idRef().notNull(),
    messageId: idRef().notNull(),
    externalId: varchar({ length: 80 }).notNull(),
    action: text().$type<HotelChannelAction>().notNull(),
    reason: varchar({ length: 500 }).notNull(),
    status: text().$type<HotelChannelReviewStatus>().notNull().default("open"),
    /** The booking staff linked (made by hand, or by trying again). */
    reservationId: idRef(),
    resolvedBy: idRef(),
    resolvedAt: at(),
    note: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    check("hotel_channel_reviews_action_check", oneOf(t.action, HOTEL_CHANNEL_ACTIONS)),
    check("hotel_channel_reviews_status_check", oneOf(t.status, HOTEL_CHANNEL_REVIEW_STATUSES)),
    check("hotel_channel_reviews_resolved_check", sql`(${t.status} = 'open') = (${t.resolvedAt} is null)`),
    uniqueIndex("hotel_channel_reviews_message_key").on(t.messageId),
    index("hotel_channel_reviews_open_idx").on(t.channelId, t.createdAt).where(sql`${t.status} = 'open'`),
    foreignKey({ name: "hotel_channel_reviews_channel_id_fkey", columns: [t.channelId], foreignColumns: [hotelChannels._id] }),
    foreignKey({ name: "hotel_channel_reviews_message_id_fkey", columns: [t.messageId], foreignColumns: [hotelChannelMessages._id] }),
    foreignKey({ name: "hotel_channel_reviews_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
  ],
);

export const hotelChannelPushes = table(
  "hotel_channel_pushes",
  {
    _id: idPk(),
    channelId: idRef().notNull(),
    roomTypeId: idRef().notNull(),
    night: date({ mode: "string" }).notNull(),
    /** Last marked changed; pushed when `pushed_at` is null or older. */
    dirtyAt: at().notNull().defaultNow(),
    pushedAt: at(),
    attempts: smallint().notNull().default(0),
    lastError: varchar({ length: 500 }),
  },
  (t) => [
    // Coalesced: one row per channel, room type and night, however many changes moved it.
    uniqueIndex("hotel_channel_pushes_night_key").on(t.channelId, t.roomTypeId, t.night),
    index("hotel_channel_pushes_dirty_idx").on(t.channelId, t.dirtyAt),
    foreignKey({ name: "hotel_channel_pushes_channel_id_fkey", columns: [t.channelId], foreignColumns: [hotelChannels._id] }),
    foreignKey({ name: "hotel_channel_pushes_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
  ],
);

export const hotelChannelPayouts = table(
  "hotel_channel_payouts",
  {
    _id: idPk(),
    channelId: idRef().notNull(),
    /** The channel booking the payout is for (null: the OTA's reference matched none yet). */
    channelBookingId: idRef(),
    externalId: varchar({ length: 80 }),
    locationId: idRef().notNull(),
    /** What the guest paid the OTA (the folio's `ota_prepaid`); the OTA's commission; what reached the hotel. */
    grossAmount: money().notNull(),
    commission: money().notNull().default(0),
    netAmount: money().notNull(),
    method: varchar({ length: 40 }).notNull(),
    reference: varchar({ length: 120 }),
    requestKey: varchar({ length: 200 }),
    receivedOn: date({ mode: "string" }).notNull(),
    postedAt: at(),
    createdBy: idRef(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_channel_payouts_amount_check", sql`${t.grossAmount} > 0 and ${t.commission} >= 0 and ${t.netAmount} >= 0 and ${t.netAmount} + ${t.commission} = ${t.grossAmount}`),
    uniqueIndex("hotel_channel_payouts_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("hotel_channel_payouts_channel_idx").on(t.channelId, t.receivedOn),
    index("hotel_channel_payouts_booking_idx").on(t.channelBookingId),
    index("hotel_channel_payouts_unposted_idx").on(t.createdAt).where(sql`${t.postedAt} is null`),
    foreignKey({ name: "hotel_channel_payouts_channel_id_fkey", columns: [t.channelId], foreignColumns: [hotelChannels._id] }),
    foreignKey({ name: "hotel_channel_payouts_booking_id_fkey", columns: [t.channelBookingId], foreignColumns: [hotelChannelBookings._id] }),
    foreignKey({ name: "hotel_channel_payouts_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export type HotelAgentRow = typeof hotelAgents.$inferSelect;
export type HotelAgentCommissionRow = typeof hotelAgentCommissions.$inferSelect;
export type HotelChannelRow = typeof hotelChannels.$inferSelect;
export type HotelChannelMappingRow = typeof hotelChannelMappings.$inferSelect;
export type HotelChannelMessageRow = typeof hotelChannelMessages.$inferSelect;
export type HotelChannelBookingRow = typeof hotelChannelBookings.$inferSelect;
export type HotelChannelReviewRow = typeof hotelChannelReviews.$inferSelect;
export type HotelChannelPushRow = typeof hotelChannelPushes.$inferSelect;
export type HotelChannelPayoutRow = typeof hotelChannelPayouts.$inferSelect;
