import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, timestamps , table } from "../columns";
import { locations } from "./catalog";
import { customers } from "./parties";

/**
 * BT H1 Hotel (D-781; docs/business-types/12-hotel.md). The type-only feature `hotel.pms` (F1, D-751), a hotel's alone. A stay
 * is its own record, never an appointment (the appointments' 480-minute service limit stays as it is):
 *
 * - `hotel_room_types`: the shop's room types (Deluxe, Twin…): base and maximum occupancy, extra beds, beds, amenities, AC,
 *   images. Inventory is the count of a branch's active rooms of the type. Archived, never deleted.
 * - `hotel_rooms`: a branch's rooms: number, floor, building, the type, its own beds/amenities/AC/images/occupancy where it
 *   differs from the type's, and its status: occupancy (vacant/occupied), housekeeping (clean/dirty/inspected) and out of
 *   order (with the nights it is out). This lane writes the status fields from the back office; wave 2 (check-in/out,
 *   housekeeping, maintenance) drives them.
 *   D-820: + its place on the room map in grid units (`plan_x`, `plan_y`, `plan_width`, `plan_height`; all null: not placed, the
 *   map lays it out by itself). A floor is the rooms' own building and floor: there is no floor table.
 * - `hotel_guests`: the guest register: name, phone, NID/passport (kind, number, issuing country, expiry), nationality,
 *   photo and ID image, VIP; optionally a customer record. One active guest per document.
 * - `hotel_rate_plans`: a room type's rate plan: kind (standard, corporate, agent, long stay, promo), meal plan (room only,
 *   breakfast, half board, full board), weekday and weekend prices, extra adult/child/bed prices, minimum nights, the days it
 *   is sold, a company or agent it belongs to; one default plan per room type.
 * - `hotel_rate_prices`: a plan's dated and season prices (a day or a span of nights, weekend price optional); the narrowest
 *   span covering a night wins. Replaced is `void`.
 * - `hotel_reservations`: a booking: the booker (a customer or a name and phone), source, group name, arrival and departure
 *   days, status (hold with its expiry, confirmed, cancelled, no-show), the room total. Numbered inside the transaction.
 * - `hotel_reservation_rooms`: the rooms of a booking (a group is many): the room type, rate plan and meal plan, adults,
 *   children, extra beds, whether the guest asked for that very room (`room_pinned`), the primary staying guest.
 * - `hotel_room_nights`: one row per room per night, holding the night's posted rate (room, extra adults, children, beds).
 *   The unique index `hotel_room_nights_room_night_key` (tenant, room, night) over active rows is what keeps two stays out of
 *   the same room on the same night, whatever two requests do at once. A booking by room type takes a free room of the type
 *   for each night (not shown as assigned until the desk assigns one). Released rows stay (amended away, cancelled, no-show).
 * - `hotel_reservation_guests`: the staying guests of a booking (apart from the booker), adult or child, one primary.
 * - `hotel_reservation_events`: what happened to a booking (created, confirmed, amended, rooms added/cancelled/assigned,
 *   guests changed, cancelled, no-show, hold expired), append-only.
 * - `hotel_settings`: one row per shop (absent: the defaults in core).
 */

export const HOTEL_ROW_STATUSES = ["active", "archived"] as const;
export type HotelRowStatus = (typeof HOTEL_ROW_STATUSES)[number];
export const HOTEL_OCCUPANCY_STATES = ["vacant", "occupied"] as const;
export type HotelOccupancyState = (typeof HOTEL_OCCUPANCY_STATES)[number];
export const HOTEL_HOUSEKEEPING_STATES = ["clean", "dirty", "inspected"] as const;
export type HotelHousekeepingState = (typeof HOTEL_HOUSEKEEPING_STATES)[number];
export const HOTEL_GENDERS = ["male", "female", "other"] as const;
export type HotelGender = (typeof HOTEL_GENDERS)[number];
export const HOTEL_ID_KINDS = ["nid", "passport", "birth_certificate", "driving_licence", "other"] as const;
export type HotelIdKind = (typeof HOTEL_ID_KINDS)[number];
/** D-871 (POS-167): what a guest's attached paper is, the types it may have and its greatest size. */
export const HOTEL_GUEST_DOCUMENT_KINDS = ["passport", "nid", "driving_licence", "visa", "other"] as const;
export type HotelGuestDocumentKind = (typeof HOTEL_GUEST_DOCUMENT_KINDS)[number];
export const HOTEL_GUEST_DOCUMENT_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export type HotelGuestDocumentType = (typeof HOTEL_GUEST_DOCUMENT_TYPES)[number];
export const HOTEL_GUEST_DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;
export const HOTEL_RATE_KINDS = ["standard", "corporate", "agent", "long_stay", "promo"] as const;
export type HotelRateKind = (typeof HOTEL_RATE_KINDS)[number];
export const HOTEL_MEAL_PLANS = ["room_only", "breakfast", "half_board", "full_board"] as const;
export type HotelMealPlan = (typeof HOTEL_MEAL_PLANS)[number];
/** BT H2 (D-784): + `in_house` (checked in) and `checked_out`. */
export const HOTEL_RESERVATION_STATUSES = ["hold", "confirmed", "cancelled", "no_show", "in_house", "checked_out"] as const;
export type HotelReservationStatus = (typeof HOTEL_RESERVATION_STATUSES)[number];
export const HOTEL_RESERVATION_SOURCES = ["walk_in", "phone", "email", "website", "corporate", "agent", "ota", "other"] as const;
export type HotelReservationSource = (typeof HOTEL_RESERVATION_SOURCES)[number];
export const HOTEL_LINE_STATUSES = ["active", "cancelled"] as const;
export type HotelLineStatus = (typeof HOTEL_LINE_STATUSES)[number];
export const HOTEL_NIGHT_STATUSES = ["active", "released"] as const;
export type HotelNightStatus = (typeof HOTEL_NIGHT_STATUSES)[number];
/** `moved`: the night moved to another room (the desk assigned one); a new active row holds it there with the same posted rate. */
export const HOTEL_NIGHT_RELEASE_REASONS = ["amended", "cancelled", "no_show", "room_cancelled", "hold_expired", "moved"] as const;
export type HotelNightReleaseReason = (typeof HOTEL_NIGHT_RELEASE_REASONS)[number];
export const HOTEL_PRICE_SOURCES = ["weekday", "weekend", "dated", "manual"] as const;
export type HotelPriceSource = (typeof HOTEL_PRICE_SOURCES)[number];
export const HOTEL_GUEST_KINDS = ["adult", "child"] as const;
export type HotelGuestKind = (typeof HOTEL_GUEST_KINDS)[number];
export const HOTEL_LINK_STATUSES = ["active", "void"] as const;
export type HotelLinkStatus = (typeof HOTEL_LINK_STATUSES)[number];
/** BT H2 (D-784): + `checked_in`, `room_moved` (a move during the stay), `checked_out`. */
export const HOTEL_EVENT_KINDS = ["created", "confirmed", "amended", "room_added", "room_cancelled", "room_assigned", "guests_changed", "cancelled", "no_show", "hold_expired", "checked_in", "room_moved", "checked_out", "agent_changed"] as const;
export type HotelEventKind = (typeof HOTEL_EVENT_KINDS)[number];
/** BT H6 (D-790): an `overnight` stay holds room nights; a `day_use` stay arrives and leaves the same day (no night row, a day-use slot). */
export const HOTEL_STAY_KINDS = ["overnight", "day_use"] as const;
export type HotelStayKind = (typeof HOTEL_STAY_KINDS)[number];
/** HC lane C (D-812): what a cancellation or a no-show left to settle (`hotel_stay_settlements`). */
export const HOTEL_SETTLEMENT_KINDS = ["cancel", "no_show"] as const;
export type HotelSettlementKind = (typeof HOTEL_SETTLEMENT_KINDS)[number];
/** The advance's give-back: none to give, waiting, tried and failed, given back, or given back by hand (a reference written). */
export const HOTEL_REFUND_STATUSES = ["none", "pending", "failed", "done", "by_hand"] as const;
export type HotelRefundStatus = (typeof HOTEL_REFUND_STATUSES)[number];
/** The fee above the advance: none, waiting, needs a decision ("to collect"), billed to the payer's account, paid, or waived. */
export const HOTEL_DUE_STATUSES = ["none", "pending", "review", "billed", "paid", "waived"] as const;
export type HotelDueStatus = (typeof HOTEL_DUE_STATUSES)[number];

/**
 * HC lane C (D-812): the cancellation and no-show policy as it was when the booking was made (HC-11), kept on the booking so a
 * later change of the settings never changes an old booking's fee. A fee is a percent of the first nights' posted amounts.
 */
export interface HotelStayPolicy {
  /** Cancelled at least this many hours before the arrival day's check-in time: no fee. */
  freeCancelHours: number;
  cancelFeePercent: number;
  cancelFeeNights: number;
  noShowFeePercent: number;
  noShowFeeNights: number;
  /** The check-in time the hours count to ("14:00"). */
  checkInTime: string;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
const nullOrOneOf = (column: unknown, values: readonly string[]) => sql`${column} is null or ${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const hotelRoomTypes = table(
  "hotel_room_types",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    /** A short code for the calendar ("DLX"). */
    code: varchar({ length: 12 }),
    description: varchar({ length: 500 }),
    /** The adults and children the plan price covers; more pay the plan's extra adult/child price. */
    baseAdults: smallint().notNull().default(2),
    baseChildren: smallint().notNull().default(0),
    maxAdults: smallint().notNull().default(2),
    maxChildren: smallint().notNull().default(1),
    maxExtraBeds: smallint().notNull().default(0),
    /** "1 king", "2 single". */
    beds: varchar({ length: 80 }),
    bedCount: smallint().notNull().default(1),
    amenities: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    ac: boolean().notNull().default(true),
    imageUrls: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    sizeSqft: integer(),
    sortOrder: smallint().notNull().default(0),
    status: text().$type<HotelRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_room_types_name_check", sql`btrim(${t.name}) <> ''`),
    check("hotel_room_types_status_check", oneOf(t.status, HOTEL_ROW_STATUSES)),
    check(
      "hotel_room_types_occupancy_check",
      sql`${t.maxAdults} between 1 and 20 and ${t.baseAdults} between 1 and ${t.maxAdults} and ${t.maxChildren} between 0 and 20 and ${t.baseChildren} between 0 and ${t.maxChildren} and ${t.maxExtraBeds} between 0 and 10 and ${t.bedCount} between 1 and 20`,
    ),
    check("hotel_room_types_size_check", sql`${t.sizeSqft} is null or ${t.sizeSqft} between 1 and 100000`),
    uniqueIndex("hotel_room_types_name_key").on(sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
    uniqueIndex("hotel_room_types_code_key").on(sql`upper(${t.code})`).where(sql`${t.status} = 'active' and ${t.code} is not null`),
  ],
);

export const hotelRooms = table(
  "hotel_rooms",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    roomTypeId: idRef().notNull(),
    number: varchar({ length: 20 }).notNull(),
    floor: varchar({ length: 20 }),
    building: varchar({ length: 60 }),
    /** Null: the type's. */
    beds: varchar({ length: 80 }),
    bedCount: smallint(),
    /** What this room has beyond its type's amenities. */
    amenities: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Null: the type's. */
    ac: boolean(),
    imageUrls: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Null: the type's. */
    maxAdults: smallint(),
    maxChildren: smallint(),
    note: varchar({ length: 500 }),
    occupancy: text().$type<HotelOccupancyState>().notNull().default("vacant"),
    housekeeping: text().$type<HotelHousekeepingState>().notNull().default("clean"),
    outOfOrder: boolean().notNull().default(false),
    outOfOrderReason: varchar({ length: 300 }),
    /** The first night out of order (null: from now). */
    outOfOrderFrom: date({ mode: "string" }),
    /** The day it is back: the last night out is the day before (null: until set back). */
    outOfOrderUntil: date({ mode: "string" }),
    statusChangedAt: at(),
    statusChangedBy: idRef(),
    sortOrder: smallint().notNull().default(0),
    /** D-820: the room's place on its floor's map, in grid units; all four or none. */
    planX: integer(),
    planY: integer(),
    planWidth: integer(),
    planHeight: integer(),
    status: text().$type<HotelRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_rooms_number_check", sql`btrim(${t.number}) <> ''`),
    check("hotel_rooms_plan_whole_check", sql`num_nulls(${t.planX}, ${t.planY}, ${t.planWidth}, ${t.planHeight}) in (0, 4)`),
    check("hotel_rooms_plan_bounds_check", sql`${t.planX} is null or (${t.planX} between 0 and 1000 and ${t.planY} between 0 and 1000 and ${t.planWidth} between 1 and 100 and ${t.planHeight} between 1 and 100)`),
    check("hotel_rooms_status_check", oneOf(t.status, HOTEL_ROW_STATUSES)),
    check("hotel_rooms_occupancy_check", oneOf(t.occupancy, HOTEL_OCCUPANCY_STATES)),
    check("hotel_rooms_housekeeping_check", oneOf(t.housekeeping, HOTEL_HOUSEKEEPING_STATES)),
    check("hotel_rooms_out_of_order_check", sql`${t.outOfOrder} or (${t.outOfOrderFrom} is null and ${t.outOfOrderUntil} is null)`),
    check("hotel_rooms_out_of_order_days_check", sql`${t.outOfOrderFrom} is null or ${t.outOfOrderUntil} is null or ${t.outOfOrderUntil} > ${t.outOfOrderFrom}`),
    check("hotel_rooms_capacity_check", sql`(${t.maxAdults} is null or ${t.maxAdults} between 1 and 20) and (${t.maxChildren} is null or ${t.maxChildren} between 0 and 20) and (${t.bedCount} is null or ${t.bedCount} between 1 and 20)`),
    uniqueIndex("hotel_rooms_number_key").on(t.locationId, sql`lower(${t.number})`).where(sql`${t.status} = 'active'`),
    index("hotel_rooms_type_idx").on(t.locationId, t.roomTypeId),
    foreignKey({ name: "hotel_rooms_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_rooms_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
  ],
);

export const hotelGuests = table(
  "hotel_guests",
  {
    _id: idPk(),
    /** The customer record this guest is, when there is one. */
    customerId: idRef(),
    fullName: varchar({ length: 160 }).notNull(),
    phone: varchar({ length: 40 }),
    email: varchar({ length: 160 }),
    gender: text().$type<HotelGender>(),
    dateOfBirth: date({ mode: "string" }),
    /** ISO 3166 alpha-2 ("BD"). */
    nationality: varchar({ length: 2 }),
    idKind: text().$type<HotelIdKind>(),
    idNumber: varchar({ length: 40 }),
    /** ISO 3166 alpha-2 of the issuing country. */
    idCountry: varchar({ length: 2 }),
    idExpiry: date({ mode: "string" }),
    photoUrl: varchar({ length: 500 }),
    idImageUrl: varchar({ length: 500 }),
    address: varchar({ length: 300 }),
    company: varchar({ length: 160 }),
    vip: boolean().notNull().default(false),
    vipNote: varchar({ length: 300 }),
    note: varchar({ length: 500 }),
    /**
     * HC lane C (D-812, HC-07): the document's key, `kind:COUNTRY:NUMBER` (the number upper case without spaces or dashes; an NID,
     * birth certificate or driving licence takes the shop's country when none is written, a passport must say its country). One
     * active guest per key. Null on a guest without a document, and on the later ones of an old duplicate (listed to merge).
     */
    idKey: varchar({ length: 80 }),
    /** HC lane C (D-812): the guest this one was merged into (archived then). */
    mergedIntoId: idRef(),
    status: text().$type<HotelRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_guests_name_check", sql`btrim(${t.fullName}) <> ''`),
    check("hotel_guests_status_check", oneOf(t.status, HOTEL_ROW_STATUSES)),
    check("hotel_guests_gender_check", nullOrOneOf(t.gender, HOTEL_GENDERS)),
    check("hotel_guests_id_kind_check", nullOrOneOf(t.idKind, HOTEL_ID_KINDS)),
    check("hotel_guests_id_pair_check", sql`(${t.idKind} is null) = (${t.idNumber} is null)`),
    check("hotel_guests_countries_check", sql`(${t.nationality} is null or ${t.nationality} ~ '^[A-Z]{2}$') and (${t.idCountry} is null or ${t.idCountry} ~ '^[A-Z]{2}$')`),
    // HC lane C (D-812): replaces hotel_guests_document_key (kind, coalesce(country, ''), upper(number)), which a blank
    // "Issued by" or a dash in the number got past.
    uniqueIndex("hotel_guests_id_key_key").on(t.idKey).where(sql`${t.status} = 'active' and ${t.idKey} is not null`),
    index("hotel_guests_phone_idx").on(t.phone),
    index("hotel_guests_name_idx").on(sql`lower(${t.fullName})`),
    index("hotel_guests_customer_idx").on(t.customerId),
    foreignKey({ name: "hotel_guests_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

/**
 * D-871 (POS-167): a guest's papers (passport, visa…). The object at `storage_key` is sealed with `content_key` (AES-256-GCM),
 * which is nowhere else: with the key blanked the bytes are unreadable, whatever happens to the object. A removed one keeps its
 * row, without its keys or its name.
 */
export const hotelGuestDocuments = table(
  "hotel_guest_documents",
  {
    _id: idPk(),
    guestId: idRef().notNull(),
    kind: text().$type<HotelGuestDocumentKind>().notNull(),
    /** What staff call it; null: the screen shows the kind's words. */
    name: varchar({ length: 120 }),
    contentType: text().$type<HotelGuestDocumentType>().notNull(),
    /** The file's own bytes, before sealing. */
    size: integer().notNull(),
    storageKey: varchar({ length: 200 }),
    /** 32 bytes, base64. */
    contentKey: varchar({ length: 44 }),
    addedBy: idRef(),
    addedByName: varchar({ length: 160 }),
    removedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_guest_documents_kind_check", oneOf(t.kind, HOTEL_GUEST_DOCUMENT_KINDS)),
    check("hotel_guest_documents_type_check", oneOf(t.contentType, HOTEL_GUEST_DOCUMENT_TYPES)),
    check("hotel_guest_documents_size_check", sql`${t.size} between 1 and ${sql.raw(String(HOTEL_GUEST_DOCUMENT_MAX_BYTES))}`),
    check("hotel_guest_documents_keys_check", sql`case when ${t.removedAt} is null then ${t.storageKey} is not null and ${t.contentKey} is not null else ${t.contentKey} is null end`),
    index("hotel_guest_documents_guest_idx").on(t.guestId, t.createdAt),
    foreignKey({ name: "hotel_guest_documents_guest_id_fkey", columns: [t.guestId], foreignColumns: [hotelGuests._id] }),
  ],
);

export const hotelRatePlans = table(
  "hotel_rate_plans",
  {
    _id: idPk(),
    roomTypeId: idRef().notNull(),
    name: varchar({ length: 80 }).notNull(),
    code: varchar({ length: 20 }),
    kind: text().$type<HotelRateKind>().notNull().default("standard"),
    mealPlan: text().$type<HotelMealPlan>().notNull().default("room_only"),
    /** The company (corporate) or agent the plan is for; null: anyone. */
    customerId: idRef(),
    minNights: smallint().notNull().default(1),
    maxNights: smallint(),
    /** A room for a night at the base occupancy, meals of the plan included. */
    weekdayPrice: money().notNull(),
    /** Null: the weekday price. */
    weekendPrice: money(),
    extraAdultPrice: money().notNull().default(0),
    extraChildPrice: money().notNull().default(0),
    extraBedPrice: money().notNull().default(0),
    /** The first and last night the plan sells (null: open). */
    validFrom: date({ mode: "string" }),
    validTo: date({ mode: "string" }),
    isDefault: boolean().notNull().default(false),
    /** BT H6 (D-790): the price of a day-use stay (same-day arrival and departure); null: the plan sells no day use. */
    dayRate: money(),
    note: varchar({ length: 300 }),
    status: text().$type<HotelRowStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_rate_plans_name_check", sql`btrim(${t.name}) <> ''`),
    check("hotel_rate_plans_status_check", oneOf(t.status, HOTEL_ROW_STATUSES)),
    check("hotel_rate_plans_kind_check", oneOf(t.kind, HOTEL_RATE_KINDS)),
    check("hotel_rate_plans_meal_plan_check", oneOf(t.mealPlan, HOTEL_MEAL_PLANS)),
    check("hotel_rate_plans_nights_check", sql`${t.minNights} between 1 and 365 and (${t.maxNights} is null or ${t.maxNights} between ${t.minNights} and 365)`),
    check(
      "hotel_rate_plans_prices_check",
      sql`${t.weekdayPrice} >= 0 and (${t.weekendPrice} is null or ${t.weekendPrice} >= 0) and ${t.extraAdultPrice} >= 0 and ${t.extraChildPrice} >= 0 and ${t.extraBedPrice} >= 0`,
    ),
    check("hotel_rate_plans_day_rate_check", sql`${t.dayRate} is null or ${t.dayRate} >= 0`),
    check("hotel_rate_plans_valid_check",sql`${t.validFrom} is null or ${t.validTo} is null or ${t.validTo} >= ${t.validFrom}`),
    uniqueIndex("hotel_rate_plans_name_key").on(t.roomTypeId, sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
    uniqueIndex("hotel_rate_plans_default_key").on(t.roomTypeId).where(sql`${t.isDefault} and ${t.status} = 'active'`),
    foreignKey({ name: "hotel_rate_plans_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
    foreignKey({ name: "hotel_rate_plans_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const hotelRatePrices = table(
  "hotel_rate_prices",
  {
    _id: idPk(),
    ratePlanId: idRef().notNull(),
    /** "Eid", "Winter season", "New Year's Eve". */
    label: varchar({ length: 80 }),
    /** The first and last night the price is for (inclusive). */
    fromDate: date({ mode: "string" }).notNull(),
    toDate: date({ mode: "string" }).notNull(),
    price: money().notNull(),
    /** Null: `price` on a weekend night too. */
    weekendPrice: money(),
    status: text().$type<HotelLinkStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_rate_prices_status_check", oneOf(t.status, HOTEL_LINK_STATUSES)),
    check("hotel_rate_prices_days_check", sql`${t.toDate} >= ${t.fromDate} and ${t.toDate} - ${t.fromDate} <= 366`),
    check("hotel_rate_prices_price_check", sql`${t.price} >= 0 and (${t.weekendPrice} is null or ${t.weekendPrice} >= 0)`),
    index("hotel_rate_prices_plan_idx").on(t.ratePlanId, t.fromDate).where(sql`${t.status} = 'active'`),
    foreignKey({ name: "hotel_rate_prices_rate_plan_id_fkey", columns: [t.ratePlanId], foreignColumns: [hotelRatePlans._id] }),
  ],
);

export const hotelReservations = table(
  "hotel_reservations",
  {
    _id: idPk(),
    number: varchar({ length: 30 }).notNull(),
    locationId: idRef().notNull(),
    status: text().$type<HotelReservationStatus>().notNull().default("confirmed"),
    source: text().$type<HotelReservationSource>().notNull().default("walk_in"),
    /** An outside reference: the agent's voucher, the website's booking id. */
    sourceRef: varchar({ length: 80 }),
    /** Who booked (and pays): a customer, or the name and phone typed in. The staying guests are apart. */
    bookerCustomerId: idRef(),
    bookerName: varchar({ length: 160 }).notNull(),
    bookerPhone: varchar({ length: 40 }),
    bookerEmail: varchar({ length: 160 }),
    /** A group of rooms booked together ("Rahman wedding"). */
    groupName: varchar({ length: 120 }),
    arrival: date({ mode: "string" }).notNull(),
    departure: date({ mode: "string" }).notNull(),
    nights: smallint().notNull(),
    adults: smallint().notNull().default(0),
    children: smallint().notNull().default(0),
    roomCount: smallint().notNull().default(0),
    /** The active nights' posted amounts, summed. */
    roomTotal: money().notNull().default(0),
    /** A hold lapses at this time unless confirmed (its nights are then freed). */
    holdUntil: at(),
    specialRequests: varchar({ length: 1000 }),
    note: varchar({ length: 1000 }),
    /** The caller's key: the same request twice makes one booking. */
    clientRequestId: varchar({ length: 64 }),
    version: integer().notNull().default(1),
    createdBy: idRef(),
    confirmedAt: at(),
    cancelledAt: at(),
    cancelledBy: idRef(),
    cancelReason: varchar({ length: 300 }),
    noShowAt: at(),
    noShowBy: idRef(),
    /** BT H2 (D-784): the front desk's check-in and check-out. */
    checkedInAt: at(),
    checkedInBy: idRef(),
    checkedOutAt: at(),
    checkedOutBy: idRef(),
    /** BT H4 (D-788): the travel agent, company or OTA the booking came through (`hotel_agents`, schema/hotel-channels.ts: no FK
     *  here, that file imports this one; the service checks it); its commission accrues at check-out. */
    agentId: idRef(),
    /** BT H6 (D-790): overnight (room nights) or day use (arrival = departure, no nights). */
    stayKind: text().$type<HotelStayKind>().notNull().default("overnight"),
    /** HC lane C (D-812): the cancellation and no-show policy when it was booked (null: booked before; the settings now apply). */
    policy: jsonb().$type<HotelStayPolicy>(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_reservations_status_check", oneOf(t.status, HOTEL_RESERVATION_STATUSES)),
    check("hotel_reservations_stay_kind_check", oneOf(t.stayKind, HOTEL_STAY_KINDS)),
    check("hotel_reservations_stay_check", sql`(${t.status} in ('in_house', 'checked_out')) = (${t.checkedInAt} is not null) and (${t.status} = 'checked_out') = (${t.checkedOutAt} is not null)`),
    check("hotel_reservations_source_check", oneOf(t.source, HOTEL_RESERVATION_SOURCES)),
    check("hotel_reservations_booker_check", sql`btrim(${t.bookerName}) <> ''`),
    // BT H6 (D-790): widened for a day-use stay (arrival = departure, 0 nights).
    check(
      "hotel_reservations_days_check",
      sql`(${t.stayKind} = 'overnight' and ${t.departure} > ${t.arrival} and ${t.nights} = ${t.departure} - ${t.arrival} and ${t.nights} between 1 and 365) or (${t.stayKind} = 'day_use' and ${t.departure} = ${t.arrival} and ${t.nights} = 0)`,
    ),
    check("hotel_reservations_counts_check", sql`${t.adults} >= 0 and ${t.children} >= 0 and ${t.roomCount} >= 0 and ${t.roomTotal} >= 0`),
    check("hotel_reservations_hold_check", sql`${t.status} <> 'hold' or ${t.holdUntil} is not null`),
    check("hotel_reservations_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check("hotel_reservations_no_show_check", sql`(${t.status} = 'no_show') = (${t.noShowAt} is not null)`),
    uniqueIndex("hotel_reservations_number_key").on(t.number),
    uniqueIndex("hotel_reservations_request_key").on(t.clientRequestId).where(sql`${t.clientRequestId} is not null`),
    index("hotel_reservations_arrival_idx").on(t.locationId, t.arrival),
    index("hotel_reservations_booker_idx").on(t.bookerCustomerId),
    index("hotel_reservations_agent_idx").on(t.agentId).where(sql`${t.agentId} is not null`),
    foreignKey({ name: "hotel_reservations_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_reservations_booker_id_fkey", columns: [t.bookerCustomerId], foreignColumns: [customers._id] }),
  ],
);

export const hotelReservationRooms = table(
  "hotel_reservation_rooms",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    roomTypeId: idRef().notNull(),
    /** Null: priced by hand (`nightly_rate_override`). */
    ratePlanId: idRef(),
    mealPlan: text().$type<HotelMealPlan>().notNull().default("room_only"),
    adults: smallint().notNull().default(1),
    children: smallint().notNull().default(0),
    extraBeds: smallint().notNull().default(0),
    /** The guest asked for this very room: the desk may not move it to another without saying so. */
    roomPinned: boolean().notNull().default(false),
    /** Assigned by the desk (a type booking's rooms are placeholders until then). */
    roomAssigned: boolean().notNull().default(false),
    /** A room rate typed by someone holding `hotel.rate_override`; null: the plan's. */
    nightlyRateOverride: money(),
    /** The primary staying guest. */
    guestId: idRef(),
    status: text().$type<HotelLineStatus>().notNull().default("active"),
    cancelledAt: at(),
    lineTotal: money().notNull().default(0),
    sortOrder: smallint().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    check("hotel_reservation_rooms_status_check", oneOf(t.status, HOTEL_LINE_STATUSES)),
    check("hotel_reservation_rooms_meal_plan_check", oneOf(t.mealPlan, HOTEL_MEAL_PLANS)),
    check("hotel_reservation_rooms_people_check", sql`${t.adults} between 1 and 20 and ${t.children} between 0 and 20 and ${t.extraBeds} between 0 and 10`),
    check("hotel_reservation_rooms_amounts_check", sql`${t.lineTotal} >= 0 and (${t.nightlyRateOverride} is null or ${t.nightlyRateOverride} >= 0)`),
    check("hotel_reservation_rooms_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    index("hotel_reservation_rooms_reservation_idx").on(t.reservationId),
    foreignKey({ name: "hotel_reservation_rooms_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_reservation_rooms_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
    foreignKey({ name: "hotel_reservation_rooms_rate_plan_id_fkey", columns: [t.ratePlanId], foreignColumns: [hotelRatePlans._id] }),
    foreignKey({ name: "hotel_reservation_rooms_guest_id_fkey", columns: [t.guestId], foreignColumns: [hotelGuests._id] }),
  ],
);

export const hotelRoomNights = table(
  "hotel_room_nights",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    reservationRoomId: idRef().notNull(),
    roomTypeId: idRef().notNull(),
    roomId: idRef().notNull(),
    locationId: idRef().notNull(),
    night: date({ mode: "string" }).notNull(),
    ratePlanId: idRef(),
    priceSource: text().$type<HotelPriceSource>().notNull(),
    /** The night's posted room rate (the plan's meals included), kept whatever the plan says later. */
    rate: money().notNull(),
    extraAdults: money().notNull().default(0),
    extraChildren: money().notNull().default(0),
    extraBeds: money().notNull().default(0),
    amount: money().notNull(),
    status: text().$type<HotelNightStatus>().notNull().default("active"),
    releasedAt: at(),
    releaseReason: text().$type<HotelNightReleaseReason>(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_room_nights_status_check", oneOf(t.status, HOTEL_NIGHT_STATUSES)),
    check("hotel_room_nights_price_source_check", oneOf(t.priceSource, HOTEL_PRICE_SOURCES)),
    check("hotel_room_nights_release_reason_check", nullOrOneOf(t.releaseReason, HOTEL_NIGHT_RELEASE_REASONS)),
    check("hotel_room_nights_released_check", sql`(${t.status} = 'released') = (${t.releasedAt} is not null and ${t.releaseReason} is not null)`),
    check(
      "hotel_room_nights_amount_check",
      sql`${t.rate} >= 0 and ${t.extraAdults} >= 0 and ${t.extraChildren} >= 0 and ${t.extraBeds} >= 0 and ${t.amount} = ${t.rate} + ${t.extraAdults} + ${t.extraChildren} + ${t.extraBeds}`,
    ),
    // The overbooking guard: one active stay per room per night, for every writer at once.
    uniqueIndex("hotel_room_nights_room_night_key").on(t.roomId, t.night).where(sql`${t.status} = 'active'`),
    index("hotel_room_nights_location_night_idx").on(t.locationId, t.night).where(sql`${t.status} = 'active'`),
    index("hotel_room_nights_type_night_idx").on(t.roomTypeId, t.night).where(sql`${t.status} = 'active'`),
    index("hotel_room_nights_line_idx").on(t.reservationRoomId),
    index("hotel_room_nights_reservation_idx").on(t.reservationId),
    foreignKey({ name: "hotel_room_nights_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_room_nights_line_id_fkey", columns: [t.reservationRoomId], foreignColumns: [hotelReservationRooms._id] }),
    foreignKey({ name: "hotel_room_nights_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
    foreignKey({ name: "hotel_room_nights_room_id_fkey", columns: [t.roomId], foreignColumns: [hotelRooms._id] }),
    foreignKey({ name: "hotel_room_nights_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_room_nights_rate_plan_id_fkey", columns: [t.ratePlanId], foreignColumns: [hotelRatePlans._id] }),
  ],
);

export const hotelReservationGuests = table(
  "hotel_reservation_guests",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    /** The room of the booking the guest stays in; null: not said yet. */
    reservationRoomId: idRef(),
    guestId: idRef().notNull(),
    kind: text().$type<HotelGuestKind>().notNull().default("adult"),
    isPrimary: boolean().notNull().default(false),
    status: text().$type<HotelLinkStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_reservation_guests_kind_check", oneOf(t.kind, HOTEL_GUEST_KINDS)),
    check("hotel_reservation_guests_status_check", oneOf(t.status, HOTEL_LINK_STATUSES)),
    uniqueIndex("hotel_reservation_guests_guest_key").on(t.reservationId, t.guestId).where(sql`${t.status} = 'active'`),
    index("hotel_reservation_guests_guest_idx").on(t.guestId),
    foreignKey({ name: "hotel_reservation_guests_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_reservation_guests_line_id_fkey", columns: [t.reservationRoomId], foreignColumns: [hotelReservationRooms._id] }),
    foreignKey({ name: "hotel_reservation_guests_guest_id_fkey", columns: [t.guestId], foreignColumns: [hotelGuests._id] }),
  ],
);

export const hotelReservationEvents = table(
  "hotel_reservation_events",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    kind: text().$type<HotelEventKind>().notNull(),
    detail: jsonb().$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    actorId: idRef(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_reservation_events_kind_check", oneOf(t.kind, HOTEL_EVENT_KINDS)),
    index("hotel_reservation_events_reservation_idx").on(t.reservationId, t.createdAt),
    foreignKey({ name: "hotel_reservation_events_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
  ],
);

export const hotelSettings = table(
  "hotel_settings",
  {
    _id: idPk(),
    /** BT port wave 9: one row (posmic kept one per tenant). */
    singleton: boolean().notNull().default(true),
    /** ISO weekdays (1 Monday … 7 Sunday) of the nights priced at the weekend price; Thursday and Friday nights in Bangladesh. */
    weekendNights: jsonb().$type<number[]>().notNull().default(sql`'[4, 5]'::jsonb`),
    checkInTime: varchar({ length: 5 }).notNull().default("14:00"),
    checkOutTime: varchar({ length: 5 }).notNull().default("12:00"),
    /** A guest up to this age is a child. */
    childMaxAge: smallint().notNull().default(11),
    /** How long a hold keeps its rooms before they are freed. */
    holdHours: smallint().notNull().default(24),
    maxStayNights: smallint().notNull().default(90),
    /**
     * BT H2 (D-784): early check-in and late check-out. Within the grace minutes of the check-in (check-out) time: free; else a
     * part of a night at the plan's price (the percent); before `earlyFullNightBefore` (after `lateFullNightAfter`): a whole night.
     */
    earlyGraceMinutes: smallint().notNull().default(60),
    earlyPercent: smallint().notNull().default(50),
    earlyFullNightBefore: varchar({ length: 5 }).notNull().default("06:00"),
    lateGraceMinutes: smallint().notNull().default(60),
    latePercent: smallint().notNull().default(50),
    lateFullNightAfter: varchar({ length: 5 }).notNull().default("18:00"),
    /**
     * HC lane C (D-812, HC-11): the cancellation and no-show policy, snapshotted on each booking. Cancelled at least
     * `cancelFreeHours` before the arrival day's check-in: free; later: `cancelFeePercent` of the first `cancelFeeNights` nights.
     * A no-show: `noShowFeePercent` of the first `noShowFeeNights` nights. To start: 24 hours, then the first night.
     */
    cancelFreeHours: smallint().notNull().default(24),
    cancelFeePercent: smallint().notNull().default(100),
    cancelFeeNights: smallint().notNull().default(1),
    noShowFeePercent: smallint().notNull().default(100),
    noShowFeeNights: smallint().notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    check(
      "hotel_settings_values_check",
      sql`${t.checkInTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.checkOutTime} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.childMaxAge} between 0 and 17 and ${t.holdHours} between 1 and 720 and ${t.maxStayNights} between 1 and 365`,
    ),
    check(
      "hotel_settings_policy_check",
      sql`${t.earlyGraceMinutes} between 0 and 720 and ${t.lateGraceMinutes} between 0 and 720 and ${t.earlyPercent} between 0 and 100 and ${t.latePercent} between 0 and 100 and ${t.earlyFullNightBefore} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and ${t.lateFullNightAfter} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`,
    ),
    check(
      "hotel_settings_cancel_policy_check",
      sql`${t.cancelFreeHours} between 0 and 720 and ${t.cancelFeePercent} between 0 and 100 and ${t.cancelFeeNights} between 1 and 30 and ${t.noShowFeePercent} between 0 and 100 and ${t.noShowFeeNights} between 1 and 30`,
    ),
    uniqueIndex("hotel_settings_tenant_key").on(t.singleton),
  ],
);

/**
 * HC lane C (D-812, HC-11): what a cancellation or a no-show left to settle, written in the same transaction as the
 * cancellation (its fee on the guest folio, up to the advance), one per booking. After the commit the folio is settled through
 * the folio path (the rest of the advance given back by the tender it came by); a refund that fails stays `failed` on the
 * "refund pending" list to retry or record as given back by hand. A fee above the advance is `dueAmount`: billed on account to
 * the payer customer (a credit sale, its key `hotel_stay_fee_<id>`), else to collect (`review`) until staff take it, bill it
 * to a customer or waive it. Never deleted. (No FK to the folio: schema/hotel-folio.ts imports this file.)
 */
export const hotelStaySettlements = table(
  "hotel_stay_settlements",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    locationId: idRef().notNull(),
    kind: text().$type<HotelSettlementKind>().notNull(),
    /** The booking's open guest folio when it held an advance; null: nothing to give back. */
    folioId: idRef(),
    fee: money().notNull().default(0),
    /** The advance held when it was cancelled. */
    advance: money().notNull().default(0),
    /** The part of the fee kept from the advance (posted on the guest folio). */
    feeFromAdvance: money().notNull().default(0),
    refundAmount: money().notNull().default(0),
    dueAmount: money().notNull().default(0),
    payerCustomerId: idRef(),
    refundStatus: text().$type<HotelRefundStatus>().notNull().default("none"),
    refundError: varchar({ length: 300 }),
    refundMethod: varchar({ length: 30 }),
    refundReference: varchar({ length: 120 }),
    refundedAt: at(),
    dueStatus: text().$type<HotelDueStatus>().notNull().default("none"),
    dueError: varchar({ length: 300 }),
    dueSaleId: idRef(),
    dueSaleNumber: varchar({ length: 30 }),
    dueNote: varchar({ length: 300 }),
    resolvedAt: at(),
    resolvedBy: idRef(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_stay_settlements_kind_check", oneOf(t.kind, HOTEL_SETTLEMENT_KINDS)),
    check("hotel_stay_settlements_refund_status_check", oneOf(t.refundStatus, HOTEL_REFUND_STATUSES)),
    check("hotel_stay_settlements_due_status_check", oneOf(t.dueStatus, HOTEL_DUE_STATUSES)),
    check(
      "hotel_stay_settlements_amounts_check",
      sql`${t.fee} >= 0 and ${t.advance} >= 0 and ${t.feeFromAdvance} >= 0 and ${t.refundAmount} >= 0 and ${t.dueAmount} >= 0 and ${t.feeFromAdvance} <= ${t.advance} and ${t.fee} = ${t.feeFromAdvance} + ${t.dueAmount}`,
    ),
    uniqueIndex("hotel_stay_settlements_reservation_key").on(t.reservationId),
    index("hotel_stay_settlements_refund_idx").on(t.refundStatus).where(sql`${t.refundStatus} in ('pending', 'failed')`),
    index("hotel_stay_settlements_due_idx").on(t.dueStatus).where(sql`${t.dueStatus} in ('pending', 'review')`),
    foreignKey({ name: "hotel_stay_settlements_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_stay_settlements_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_stay_settlements_payer_id_fkey", columns: [t.payerCustomerId], foreignColumns: [customers._id] }),
  ],
);

export type HotelRoomTypeRow = typeof hotelRoomTypes.$inferSelect;
export type HotelRoomRow = typeof hotelRooms.$inferSelect;
export type HotelGuestRow = typeof hotelGuests.$inferSelect;
export type HotelGuestDocumentRow = typeof hotelGuestDocuments.$inferSelect;
export type HotelRatePlanRow = typeof hotelRatePlans.$inferSelect;
export type HotelRatePriceRow = typeof hotelRatePrices.$inferSelect;
export type HotelReservationRow = typeof hotelReservations.$inferSelect;
export type HotelReservationRoomRow = typeof hotelReservationRooms.$inferSelect;
export type HotelRoomNightRow = typeof hotelRoomNights.$inferSelect;
export type HotelStaySettlementRow = typeof hotelStaySettlements.$inferSelect;
