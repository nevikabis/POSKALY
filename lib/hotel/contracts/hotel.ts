import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { ClientRequestIdSchema, decimalIn, IdSchema, InstantSchema, Money, Quantity } from "@/lib/contracts/common";

/**
 * BT H1 Hotel (D-781; docs/business-types/12-hotel.md). The type-only feature `hotel.pms` (F1, D-751), a hotel's alone;
 * another type's shop is 403 MODULE_DISABLED (CONTRACT_FEATURES `hotel.`). A stay is its own record, never an appointment.
 *
 * - Rooms: room types with their inventory (`/api/v1/hotel/room-types`), rooms (`/rooms`) and a room's status
 *   (`/rooms/:id/state`: occupancy, housekeeping, out of order). D-820: the room map (`/room-map`) and its layout.
 * - Rates: rate plans with their meal plan, weekday/weekend, extra and dated prices (`/rate-plans`), the quote (`/quote`).
 * - Reservations by the night (`/reservations`): by room type or a given room, hold or confirmed, amend dates, add or
 *   cancel a room of a group, assign a room, confirm, cancel, no-show, the staying guests; availability (`/availability`)
 *   and the room calendar (`/calendar`).
 * - The guest register with each guest's stays (`/guests`); identity numbers masked without `hotel.guest_ids`.
 * - Settings (`/settings`).
 *
 * BT H2 (D-784): the front desk (`/front-desk` boards and the night audit, `/stays/:id` check-in, a room move, check-out in two
 * steps, `/in-house` for the till's room charge), folios (`/folios`: charges, reversals, transfers, the final bill once, the
 * settlement) and guests' deposits (`/deposits`): `hotel.front_desk`, `hotel.folio`, `hotel.deposits`.
 *
 * Keys: `hotel.view` reads (so do `hotel.reserve` and `hotel.setup`), `hotel.reserve` books and registers guests,
 * `hotel.setup` sets up rooms, rates and settings; a typed rate needs `hotel.rate_override`. Another branch's room or booking
 * is 404; another business's is never seen. Money is a decimal string out, a decimal string or a number in.
 */

const MEMBER = ["member"] as const;
/** POS-155: the front desk's daily work, also at the till: the colleague switched in by PIN, with their own keys. */
const TILL = ["member", "operator"] as const;
const READERS = ["hotel.view", "hotel.reserve", "hotel.setup"] as const;
const RESERVE = "hotel.reserve" as const;
const SETUP = "hotel.setup" as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Text = (max: number) => z.string().trim().max(max);
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const Status = z.enum(["active", "archived"]);
const StatusBody = z.object({ status: Status });
const IdParams = z.object({ id: IdSchema });
const LineParams = z.object({ id: IdSchema, lineId: IdSchema });
const Version = z.number().int().min(1).optional().describe("The booking's version as last read: a stale one is 409.");
const MoneyIn = decimalIn("money", { min: 0 });

export const HOTEL_OCCUPANCY_STATES = ["vacant", "occupied"] as const;
export const HOTEL_HOUSEKEEPING_STATES = ["clean", "dirty", "inspected"] as const;
export const HOTEL_RATE_KINDS = ["standard", "corporate", "agent", "long_stay", "promo"] as const;
export const HOTEL_MEAL_PLANS = ["room_only", "breakfast", "half_board", "full_board"] as const;
export const HOTEL_RESERVATION_STATUSES = ["hold", "confirmed", "cancelled", "no_show", "in_house", "checked_out"] as const;
export const HOTEL_RESERVATION_SOURCES = ["walk_in", "phone", "email", "website", "corporate", "agent", "ota", "other"] as const;
export const HOTEL_ID_KINDS = ["nid", "passport", "birth_certificate", "driving_licence", "other"] as const;
export const HOTEL_GENDERS = ["male", "female", "other"] as const;
export const HOTEL_PRICE_SOURCES = ["weekday", "weekend", "dated", "manual"] as const;
export const HOTEL_EVENT_KINDS = ["created", "confirmed", "amended", "room_added", "room_cancelled", "room_assigned", "guests_changed", "cancelled", "no_show", "hold_expired", "checked_in", "room_moved", "checked_out", "agent_changed"] as const;
// BT H2 (D-784).
export const HOTEL_FOLIO_KINDS = ["guest", "room", "group", "company"] as const;
export const HOTEL_FOLIO_STATUSES = ["open", "billed", "closed"] as const;
// HC lane B (D-811): + fnb (food and drink posted at the desk).
export const HOTEL_FOLIO_LINE_KINDS = ["room_night", "extra", "early_check_in", "late_check_out", "damage", "room_charge", "adjustment", "fnb"] as const;
/** BT H6 (D-790): + `split_out` (a line taken off whole to be split) and `split_in` (its parts: the one moved, the one kept). */
export const HOTEL_FOLIO_ENTRIES = ["charge", "reversal", "transfer_out", "transfer_in", "split_out", "split_in"] as const;
export const HOTEL_DEPOSIT_STATUSES = ["held", "applied", "refunded", "settled"] as const;
export const HOTEL_MONEY_EVENT_KINDS = ["deposit_charge", "deposit_refund", "folio_payment", "folio_refund", "room_charge", "room_charge_void", "final_bill", "transfer", "ota_prepaid", "opening_balance"] as const; // ota_prepaid: BT H4 (D-788), added at the Wave 3 merge; opening_balance: HC lane E (D-814), a balance carried over at go-live
/** The till's tenders a deposit, a folio payment or a refund is taken by (never a balance: store credit, gift card, credit…). */
// BT H5 (D-789): + rocket, a Rocket wallet payment taken by hand at the desk (manual stays "other").
export const HOTEL_DESK_TENDERS = ["cash", "card", "bank", "bkash", "nagad", "manual", "rocket"] as const;

const read = (action: string) => ({ action: `hotel:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `hotel:${action}:write`, preset: "moderate" as const });

// ------------------------------------------------------------------ settings

const SettingsSchema = z.object({
  weekendNights: z.array(z.number().int().min(1).max(7)).describe("ISO weekdays (1 Monday … 7 Sunday) of the nights priced at the weekend price."),
  checkInTime: z.string(),
  checkOutTime: z.string(),
  childMaxAge: z.number().int(),
  holdHours: z.number().int(),
  maxStayNights: z.number().int(),
  // BT H2 (D-784): the early check-in and late check-out policy.
  earlyGraceMinutes: z.number().int().describe("Free within these minutes before the check-in time."),
  earlyPercent: z.number().int().describe("Earlier: this percent of a night at the plan's price."),
  earlyFullNightBefore: z.string().describe("HH:MM: arriving before it costs a whole night."),
  lateGraceMinutes: z.number().int().describe("Free within these minutes after the check-out time."),
  latePercent: z.number().int().describe("Later: this percent of a night at the plan's price."),
  lateFullNightAfter: z.string().describe("HH:MM: leaving at or after it costs a whole night."),
});

export const hotelSettingsGetContract = defineRoute({
  id: "hotel.settings.get",
  method: "GET",
  path: "/api/v1/hotel/settings",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("settings"),
  tags: ["hotel"],
  summary: "The hotel's settings (the defaults while none were saved)",
  response: SettingsSchema,
});

export const hotelSettingsSaveContract = defineRoute({
  id: "hotel.settings.save",
  method: "PUT",
  path: "/api/v1/hotel/settings",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("settings"),
  tags: ["hotel"],
  body: SettingsSchema.partial(),
  summary: "Change the hotel's settings (the fields sent)",
  response: SettingsSchema,
});

// ------------------------------------------------------------------ room types

const RoomTypeSchema = z.object({
  id: IdSchema,
  name: z.string(),
  code: z.string().nullable(),
  description: z.string().nullable(),
  baseAdults: z.number().int(),
  baseChildren: z.number().int(),
  maxAdults: z.number().int(),
  maxChildren: z.number().int(),
  maxExtraBeds: z.number().int(),
  beds: z.string().nullable(),
  bedCount: z.number().int(),
  amenities: z.array(z.string()),
  ac: z.boolean(),
  imageUrls: z.array(z.string()),
  sizeSqft: z.number().int().nullable(),
  sortOrder: z.number().int(),
  status: Status,
  inventory: z.array(z.object({ locationId: IdSchema, rooms: z.number().int(), outOfOrderToday: z.number().int() })).describe("Active rooms of the type at each branch the member sees."),
  roomCount: z.number().int(),
  updatedAt: InstantSchema,
});

const RoomTypeBody = z.object({
  name: Text(80).min(1),
  code: NullableText(12),
  description: NullableText(500),
  baseAdults: z.number().int().optional(),
  baseChildren: z.number().int().optional(),
  maxAdults: z.number().int().optional(),
  maxChildren: z.number().int().optional(),
  maxExtraBeds: z.number().int().optional(),
  beds: NullableText(80),
  bedCount: z.number().int().optional(),
  amenities: z.array(Text(60)).max(40).optional(),
  ac: z.boolean().optional(),
  imageUrls: z.array(Text(500)).max(10).optional(),
  sizeSqft: z.number().int().nullable().optional(),
  sortOrder: z.number().int().optional(),
});

export const roomTypesFindContract = defineRoute({
  id: "hotel.roomTypes.find",
  method: "GET",
  path: "/api/v1/hotel/room-types",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("rooms"),
  tags: ["hotel"],
  querystring: z.object({ status: Status.optional(), locationId: IdSchema.optional() }),
  summary: "The room types, each with its rooms by branch",
  response: z.object({ roomTypes: z.array(RoomTypeSchema) }),
});

export const roomTypeCreateContract = defineRoute({
  id: "hotel.roomTypes.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/room-types",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rooms"),
  tags: ["hotel"],
  body: RoomTypeBody,
  summary: "Add a room type",
  description: "One active type per name and per code (any case): 400 for a second.",
  response: RoomTypeSchema,
});

export const roomTypeUpdateContract = defineRoute({
  id: "hotel.roomTypes.update",
  method: "PUT",
  path: "/api/v1/hotel/room-types/:id",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rooms"),
  tags: ["hotel"],
  params: IdParams,
  body: RoomTypeBody,
  summary: "Change a room type",
  response: RoomTypeSchema,
});

export const roomTypeStatusContract = defineRoute({
  id: "hotel.roomTypes.status",
  method: "POST",
  path: "/api/v1/hotel/room-types/:id/status",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rooms"),
  tags: ["hotel"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive or restore a room type",
  description: "A type with active rooms is not archived: 409.",
  response: RoomTypeSchema,
});

// ------------------------------------------------------------------ rooms

const RoomSchema = z.object({
  id: IdSchema,
  locationId: IdSchema,
  locationName: z.string().nullable(),
  roomType: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable() }),
  number: z.string(),
  floor: z.string().nullable(),
  building: z.string().nullable(),
  beds: z.string().nullable(),
  bedCount: z.number().int(),
  amenities: z.array(z.string()),
  ac: z.boolean(),
  imageUrls: z.array(z.string()),
  maxAdults: z.number().int(),
  maxChildren: z.number().int(),
  maxExtraBeds: z.number().int(),
  own: z
    .object({
      beds: z.string().nullable(),
      bedCount: z.number().int().nullable(),
      ac: z.boolean().nullable(),
      maxAdults: z.number().int().nullable(),
      maxChildren: z.number().int().nullable(),
      amenities: z.array(z.string()),
      imageUrls: z.array(z.string()),
    })
    .describe("What the room sets itself (null: its type's)."),
  note: z.string().nullable(),
  occupancy: z.enum(HOTEL_OCCUPANCY_STATES),
  housekeeping: z.enum(HOTEL_HOUSEKEEPING_STATES),
  outOfOrder: z.boolean(),
  outOfOrderReason: z.string().nullable(),
  outOfOrderFrom: Day.nullable(),
  outOfOrderUntil: Day.nullable().describe("The day it is back (the last night out is the day before)."),
  outOfOrderToday: z.boolean(),
  statusChangedAt: InstantSchema.nullable(),
  sortOrder: z.number().int(),
  status: Status,
  updatedAt: InstantSchema,
});

const RoomBody = z.object({
  locationId: IdSchema,
  roomTypeId: IdSchema,
  number: Text(20).min(1),
  floor: NullableText(20),
  building: NullableText(60),
  beds: NullableText(80),
  bedCount: z.number().int().nullable().optional(),
  amenities: z.array(Text(60)).max(40).optional(),
  ac: z.boolean().nullable().optional(),
  imageUrls: z.array(Text(500)).max(10).optional(),
  maxAdults: z.number().int().nullable().optional(),
  maxChildren: z.number().int().nullable().optional(),
  note: NullableText(500),
  sortOrder: z.number().int().optional(),
});

export const roomsFindContract = defineRoute({
  id: "hotel.rooms.find",
  method: "GET",
  path: "/api/v1/hotel/rooms",
  auth: TILL,
  permission: [...READERS],
  rateLimit: read("rooms"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema.optional(), roomTypeId: IdSchema.optional(), status: Status.optional(), housekeeping: z.enum(HOTEL_HOUSEKEEPING_STATES).optional() }),
  summary: "Rooms, by branch, type, status or cleaning state",
  response: z.object({ rooms: z.array(RoomSchema) }),
});

export const roomCreateContract = defineRoute({
  id: "hotel.rooms.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/rooms",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rooms"),
  tags: ["hotel"],
  body: RoomBody,
  summary: "Add a room",
  description: "One active room per branch and number (any case): 400 for a second.",
  response: RoomSchema,
});

export const roomUpdateContract = defineRoute({
  id: "hotel.rooms.update",
  method: "PUT",
  path: "/api/v1/hotel/rooms/:id",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rooms"),
  tags: ["hotel"],
  params: IdParams,
  body: RoomBody,
  summary: "Change a room",
  response: RoomSchema,
});

export const roomStatusContract = defineRoute({
  id: "hotel.rooms.status",
  method: "POST",
  path: "/api/v1/hotel/rooms/:id/status",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rooms"),
  tags: ["hotel"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive or restore a room",
  description: "A room holding bookings from today on is not archived: 409 naming them.",
  response: RoomSchema,
});

export const roomStateContract = defineRoute({
  id: "hotel.rooms.state",
  method: "POST",
  path: "/api/v1/hotel/rooms/:id/state",
  auth: TILL,
  // BT Wave 2 merge (D-785): housekeeping sets a room's cleaning state alone (core refuses it any other field).
  permission: [RESERVE, SETUP, "hotel.housekeeping"],
  rateLimit: write("rooms"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    occupancy: z.enum(HOTEL_OCCUPANCY_STATES).optional(),
    housekeeping: z.enum(HOTEL_HOUSEKEEPING_STATES).optional(),
    outOfOrder: z.boolean().optional(),
    outOfOrderReason: NullableText(300),
    outOfOrderFrom: Day.nullable().optional(),
    outOfOrderUntil: Day.nullable().optional(),
  }),
  summary: "A room's status: occupancy, housekeeping, out of order",
  description: "Occupancy and housekeeping take `hotel.reserve` (or `hotel.setup`); out of order takes `hotel.setup` and is refused over booked nights (409 naming the bookings).",
  response: RoomSchema,
});

// ------------------------------------------------------------------ rate plans

const RatePriceSchema = z.object({ id: IdSchema, label: z.string().nullable(), fromDate: Day, toDate: Day, price: Money, weekendPrice: Money.nullable() });

const RatePlanSchema = z.object({
  id: IdSchema,
  roomType: z.object({ id: IdSchema, name: z.string() }),
  name: z.string(),
  code: z.string().nullable(),
  kind: z.enum(HOTEL_RATE_KINDS),
  mealPlan: z.enum(HOTEL_MEAL_PLANS),
  customer: z.object({ id: IdSchema, name: z.string() }).nullable(),
  minNights: z.number().int(),
  maxNights: z.number().int().nullable(),
  weekdayPrice: Money,
  weekendPrice: Money.nullable(),
  extraAdultPrice: Money,
  extraChildPrice: Money,
  extraBedPrice: Money,
  validFrom: Day.nullable(),
  validTo: Day.nullable(),
  isDefault: z.boolean(),
  note: z.string().nullable(),
  status: Status,
  prices: z.array(RatePriceSchema).describe("Dated and season prices; the narrowest span covering a night wins."),
  updatedAt: InstantSchema,
});

const RatePlanBody = z.object({
  roomTypeId: IdSchema,
  name: Text(80).min(1),
  code: NullableText(20),
  kind: z.enum(HOTEL_RATE_KINDS).optional(),
  mealPlan: z.enum(HOTEL_MEAL_PLANS).optional(),
  customerId: IdSchema.nullable().optional(),
  minNights: z.number().int().optional(),
  maxNights: z.number().int().nullable().optional(),
  weekdayPrice: MoneyIn,
  weekendPrice: MoneyIn.nullable().optional(),
  extraAdultPrice: MoneyIn.optional(),
  extraChildPrice: MoneyIn.optional(),
  extraBedPrice: MoneyIn.optional(),
  validFrom: Day.nullable().optional(),
  validTo: Day.nullable().optional(),
  isDefault: z.boolean().optional(),
  note: NullableText(300),
  prices: z
    .array(z.object({ label: NullableText(80), fromDate: Day, toDate: Day, price: MoneyIn, weekendPrice: MoneyIn.nullable().optional() }))
    .max(200)
    .optional()
    .describe("Replaces the dated prices whole; left out, they stay."),
});

export const ratePlansFindContract = defineRoute({
  id: "hotel.ratePlans.find",
  method: "GET",
  path: "/api/v1/hotel/rate-plans",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("rates"),
  tags: ["hotel"],
  querystring: z.object({ roomTypeId: IdSchema.optional(), status: Status.optional() }),
  summary: "Rate plans with their dated prices",
  response: z.object({ ratePlans: z.array(RatePlanSchema) }),
});

export const ratePlanCreateContract = defineRoute({
  id: "hotel.ratePlans.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/rate-plans",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rates"),
  tags: ["hotel"],
  body: RatePlanBody,
  summary: "Add a rate plan",
  description: "A plan made default takes the place of the type's old default.",
  response: RatePlanSchema,
});

export const ratePlanUpdateContract = defineRoute({
  id: "hotel.ratePlans.update",
  method: "PUT",
  path: "/api/v1/hotel/rate-plans/:id",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rates"),
  tags: ["hotel"],
  params: IdParams,
  body: RatePlanBody,
  summary: "Change a rate plan (booked nights keep their posted rates)",
  response: RatePlanSchema,
});

export const ratePlanStatusContract = defineRoute({
  id: "hotel.ratePlans.status",
  method: "POST",
  path: "/api/v1/hotel/rate-plans/:id/status",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rates"),
  tags: ["hotel"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive or restore a rate plan",
  response: RatePlanSchema,
});

const NightPriceSchema = z.object({
  night: Day,
  source: z.enum(HOTEL_PRICE_SOURCES),
  rate: Money,
  extraAdults: Money,
  extraChildren: Money,
  extraBeds: Money,
  amount: Money,
});

export const hotelQuoteContract = defineRoute({
  id: "hotel.quote",
  method: "POST",
  path: "/api/v1/hotel/quote",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("rates"),
  tags: ["hotel"],
  body: z.object({
    roomTypeId: IdSchema,
    ratePlanId: IdSchema.nullable().optional(),
    arrival: Day,
    departure: Day,
    adults: z.number().int(),
    children: z.number().int().optional(),
    extraBeds: z.number().int().optional(),
    nightlyRate: MoneyIn.nullable().optional(),
    bookerCustomerId: IdSchema.nullable().optional(),
  }),
  summary: "What a booking would post, night by night (nothing is written)",
  response: z.object({
    roomType: z.object({ id: IdSchema, name: z.string() }),
    ratePlan: z.object({ id: IdSchema, name: z.string(), mealPlan: z.enum(HOTEL_MEAL_PLANS) }).nullable(),
    nights: z.array(NightPriceSchema),
    total: Money,
  }),
});

// ------------------------------------------------------------------ availability and calendar

export const hotelAvailabilityContract = defineRoute({
  id: "hotel.availability",
  method: "GET",
  path: "/api/v1/hotel/availability",
  auth: TILL,
  permission: [...READERS],
  rateLimit: read("availability"),
  tags: ["hotel"],
  querystring: z.object({
    locationId: IdSchema,
    arrival: Day,
    departure: Day,
    adults: z.coerce.number().int().min(1).max(20).optional(),
    children: z.coerce.number().int().min(0).max(20).optional(),
    extraBeds: z.coerce.number().int().min(0).max(10).optional(),
    bookerCustomerId: IdSchema.optional(),
  }),
  summary: "Free rooms by type for a stay, with each plan's price for the people asked",
  response: z.object({
    locationId: IdSchema,
    arrival: Day,
    departure: Day,
    nights: z.array(Day),
    types: z.array(
      z.object({
        roomType: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable(), baseAdults: z.number().int(), baseChildren: z.number().int(), maxAdults: z.number().int(), maxChildren: z.number().int(), maxExtraBeds: z.number().int(), imageUrls: z.array(z.string()) }),
        roomCount: z.number().int(),
        free: z.number().int().describe("The fewest rooms of the type free on any night: how many may be booked by type."),
        perNight: z.array(z.object({ night: Day, free: z.number().int() })),
        outOfOrder: z.number().int().describe("B17: the type's rooms out of order on some night of the stay (closed, not booked)."),
        freeRooms: z.array(z.object({ id: IdSchema, number: z.string(), floor: z.string().nullable(), imageUrls: z.array(z.string()).describe("The room's own pictures.") })).describe("Rooms free on every night."),
        fits: z.boolean(),
        plans: z.array(z.object({ id: IdSchema, name: z.string(), kind: z.enum(HOTEL_RATE_KINDS), mealPlan: z.enum(HOTEL_MEAL_PLANS), isDefault: z.boolean(), total: Money, averageNightly: Money })),
      }),
    ),
  }),
});

export const hotelCalendarContract = defineRoute({
  id: "hotel.calendar",
  method: "GET",
  path: "/api/v1/hotel/calendar",
  auth: TILL,
  permission: [...READERS],
  rateLimit: read("calendar"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema, fromDay: Day, days: z.coerce.number().int().min(1).max(62).optional() }),
  summary: "Rooms × dates of a branch: each night's booking and the nights out of order",
  response: z.object({
    locationId: IdSchema,
    locationName: z.string().nullable(),
    fromDay: Day,
    days: z.array(Day),
    rooms: z.array(
      z.object({
        id: IdSchema,
        number: z.string(),
        floor: z.string().nullable(),
        building: z.string().nullable(),
        roomType: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable() }),
        occupancy: z.enum(HOTEL_OCCUPANCY_STATES),
        housekeeping: z.enum(HOTEL_HOUSEKEEPING_STATES),
        outOfOrderNights: z.array(Day),
        cells: z.array(
          z.object({
            night: Day,
            reservationId: IdSchema,
            number: z.string(),
            status: z.enum(HOTEL_RESERVATION_STATUSES),
            name: z.string(),
            assigned: z.boolean().describe("False: booked by type, the room a placeholder until the desk assigns one."),
            arrival: Day,
            departure: Day,
            groupName: z.string().nullable(),
          }),
        ),
      }),
    ),
  }),
});

// ------------------------------------------------------------------ guests

const GuestSchema = z.object({
  id: IdSchema,
  customer: z.object({ id: IdSchema, name: z.string() }).nullable(),
  fullName: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  gender: z.enum(HOTEL_GENDERS).nullable(),
  dateOfBirth: Day.nullable(),
  nationality: z.string().nullable(),
  idKind: z.enum(HOTEL_ID_KINDS).nullable(),
  idNumber: z.string().nullable().describe("Masked (\"••••3456\") without hotel.guest_ids."),
  idMasked: z.boolean(),
  idCountry: z.string().nullable(),
  idExpiry: Day.nullable(),
  photoUrl: z.string().nullable(),
  idImageUrl: z.string().nullable().describe("Null without hotel.guest_ids."),
  address: z.string().nullable(),
  company: z.string().nullable(),
  vip: z.boolean(),
  vipNote: z.string().nullable(),
  note: z.string().nullable(),
  status: Status,
  updatedAt: InstantSchema,
});

const GuestDetailSchema = z.object({
  guest: GuestSchema,
  stays: z.array(
    z.object({
      reservationId: IdSchema,
      number: z.string(),
      locationId: IdSchema,
      arrival: Day,
      departure: Day,
      nights: z.number().int(),
      status: z.enum(HOTEL_RESERVATION_STATUSES),
      role: z.enum(["stayed", "booked"]),
      roomTotal: Money,
    }),
  ),
  summary: z.object({ stays: z.number().int(), nights: z.number().int(), roomTotal: Money, lastDeparture: Day.nullable() }),
});

const GuestBody = z.object({
  customerId: IdSchema.nullable().optional(),
  fullName: Text(160).min(1),
  phone: NullableText(40),
  email: NullableText(160),
  gender: z.enum(HOTEL_GENDERS).nullable().optional(),
  dateOfBirth: Day.nullable().optional(),
  nationality: NullableText(2),
  idKind: z.enum(HOTEL_ID_KINDS).nullable().optional(),
  idNumber: NullableText(40),
  idCountry: NullableText(2),
  idExpiry: Day.nullable().optional(),
  photoUrl: NullableText(500),
  idImageUrl: NullableText(500),
  address: NullableText(300),
  company: NullableText(160),
  vip: z.boolean().optional(),
  vipNote: NullableText(300),
  note: NullableText(500),
});

export const guestsFindContract = defineRoute({
  id: "hotel.guests.find",
  method: "GET",
  path: "/api/v1/hotel/guests",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("guests"),
  tags: ["hotel"],
  querystring: z.object({ q: z.string().trim().max(80).optional(), vip: z.enum(["true", "false"]).optional(), status: Status.optional() }),
  summary: "The guest register by name, phone, email (or document number with hotel.guest_ids), at most 100",
  response: z.object({ guests: z.array(GuestSchema) }),
});

export const guestCreateContract = defineRoute({
  id: "hotel.guests.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/guests",
  auth: TILL,
  permission: [RESERVE, SETUP],
  rateLimit: write("guests"),
  tags: ["hotel"],
  body: GuestBody,
  summary: "Register a guest",
  description: "An identity document takes hotel.guest_ids; one active guest per document (400 for a second).",
  response: GuestDetailSchema,
});

export const guestGetContract = defineRoute({
  id: "hotel.guests.get",
  method: "GET",
  path: "/api/v1/hotel/guests/:id",
  auth: TILL,
  permission: [...READERS],
  rateLimit: read("guests"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A guest with their stays",
  response: GuestDetailSchema,
});

export const guestUpdateContract = defineRoute({
  id: "hotel.guests.update",
  method: "PUT",
  path: "/api/v1/hotel/guests/:id",
  auth: TILL,
  permission: [RESERVE, SETUP],
  rateLimit: write("guests"),
  tags: ["hotel"],
  params: IdParams,
  body: GuestBody,
  summary: "Change a guest",
  description: "Without hotel.guest_ids the document stays as it was (a masked number sent back is no change; another is 403).",
  response: GuestDetailSchema,
});

export const guestStatusContract = defineRoute({
  id: "hotel.guests.status",
  method: "POST",
  path: "/api/v1/hotel/guests/:id/status",
  auth: MEMBER,
  permission: [RESERVE, SETUP],
  rateLimit: write("guests"),
  tags: ["hotel"],
  params: IdParams,
  body: StatusBody,
  summary: "Archive or restore a guest",
  response: GuestDetailSchema,
});

// ------------------------------------------------------------------ reservations

const ReservationSummarySchema = z.object({
  id: IdSchema,
  number: z.string(),
  locationId: IdSchema,
  status: z.enum(HOTEL_RESERVATION_STATUSES),
  holdUntil: InstantSchema.nullable(),
  holdExpired: z.boolean(),
  source: z.enum(HOTEL_RESERVATION_SOURCES),
  sourceRef: z.string().nullable(),
  agentId: IdSchema.nullable().describe("BT H4 (D-788): the travel agent, company or OTA the booking came through."),
  booker: z.object({ customerId: IdSchema.nullable(), name: z.string(), phone: z.string().nullable(), email: z.string().nullable() }),
  groupName: z.string().nullable(),
  arrival: Day,
  departure: Day,
  nights: z.number().int(),
  adults: z.number().int(),
  children: z.number().int(),
  roomCount: z.number().int(),
  roomTotal: Money,
  version: z.number().int(),
  createdAt: InstantSchema,
});

const ReservationSchema = ReservationSummarySchema.extend({
  locationName: z.string().nullable(),
  specialRequests: z.string().nullable(),
  note: z.string().nullable(),
  confirmedAt: InstantSchema.nullable(),
  cancelledAt: InstantSchema.nullable(),
  cancelReason: z.string().nullable(),
  noShowAt: InstantSchema.nullable(),
  checkedInAt: InstantSchema.nullable(),
  checkedOutAt: InstantSchema.nullable(),
  rooms: z.array(
    z.object({
      id: IdSchema,
      roomType: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable() }),
      ratePlan: z.object({ id: IdSchema, name: z.string(), kind: z.enum(HOTEL_RATE_KINDS) }).nullable(),
      mealPlan: z.enum(HOTEL_MEAL_PLANS),
      adults: z.number().int(),
      children: z.number().int(),
      extraBeds: z.number().int(),
      roomPinned: z.boolean(),
      roomAssigned: z.boolean(),
      nightlyRateOverride: Money.nullable(),
      status: z.enum(["active", "cancelled"]),
      lineTotal: Money,
      room: z.object({ id: IdSchema, number: z.string() }).nullable().describe("Null while booked by type (not assigned)."),
      guest: z.object({ id: IdSchema, fullName: z.string() }).nullable(),
      nights: z.array(NightPriceSchema.omit({ source: true }).extend({ id: IdSchema, room: z.object({ id: IdSchema, number: z.string() }), priceSource: z.enum(HOTEL_PRICE_SOURCES) })),
    }),
  ),
  guests: z.array(z.object({ id: IdSchema, guestId: IdSchema, fullName: z.string(), phone: z.string().nullable(), vip: z.boolean(), kind: z.enum(["adult", "child"]), isPrimary: z.boolean(), reservationRoomId: IdSchema.nullable() })),
  events: z.array(z.object({ kind: z.enum(HOTEL_EVENT_KINDS), at: InstantSchema, actorId: z.string().nullable(), detail: z.record(z.string(), z.unknown()) })),
});

const ReservationRoomBody = z.object({
  roomTypeId: IdSchema.nullable().optional(),
  roomId: IdSchema.nullable().optional(),
  ratePlanId: IdSchema.nullable().optional(),
  adults: z.number().int(),
  children: z.number().int().optional(),
  extraBeds: z.number().int().optional(),
  nightlyRate: MoneyIn.nullable().optional(),
  guestId: IdSchema.nullable().optional(),
});

export const reservationsFindContract = defineRoute({
  id: "hotel.reservations.find",
  method: "GET",
  path: "/api/v1/hotel/reservations",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("reservations"),
  tags: ["hotel"],
  querystring: z.object({
    locationId: IdSchema.optional(),
    fromDay: Day.optional(),
    toDay: Day.optional(),
    arrivalDay: Day.optional(),
    status: z.enum(HOTEL_RESERVATION_STATUSES).optional(),
    q: z.string().trim().max(80).optional(),
  }),
  summary: "Bookings by branch, nights, arrival day, status or a word (held and confirmed unless a status is asked), at most 200",
  response: z.object({ reservations: z.array(ReservationSummarySchema) }),
});

export const reservationCreateContract = defineRoute({
  id: "hotel.reservations.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/reservations",
  auth: TILL,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  body: z.object({
    locationId: IdSchema,
    arrival: Day,
    departure: Day,
    status: z.enum(["hold", "confirmed"]).optional(),
    source: z.enum(HOTEL_RESERVATION_SOURCES).optional(),
    sourceRef: NullableText(80),
    agentId: IdSchema.nullable().optional().describe("BT H4 (D-788): the travel agent, company or OTA (its commission accrues at check-out)."),
    bookerCustomerId: IdSchema.nullable().optional(),
    bookerName: NullableText(160),
    bookerPhone: NullableText(40),
    bookerEmail: NullableText(160),
    groupName: NullableText(120),
    specialRequests: NullableText(1000),
    note: NullableText(1000),
    rooms: z.array(ReservationRoomBody).min(1).max(50),
    clientRequestId: ClientRequestIdSchema.nullable().optional(),
  }),
  summary: "Book rooms for nights, by room type or a given room",
  description: "Never two stays in a room on a night: 409 \"No … room is free on …\" or \"Room … is taken on …\". The same clientRequestId answers the booking it made.",
  response: ReservationSchema,
});

export const reservationGetContract = defineRoute({
  id: "hotel.reservations.get",
  method: "GET",
  path: "/api/v1/hotel/reservations/:id",
  auth: TILL,
  permission: [...READERS],
  rateLimit: read("reservations"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A booking: its rooms and their nights' posted rates, guests and events",
  response: ReservationSchema,
});

export const reservationAmendContract = defineRoute({
  id: "hotel.reservations.amend",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/amend",
  auth: TILL,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ arrival: Day.optional(), departure: Day.optional(), version: Version }),
  summary: "New arrival or departure for the whole booking",
  description: "Kept nights keep their posted rate; removed nights are freed; added nights take the room (assigned) or a free room of the type: 409 when none.",
  response: ReservationSchema,
});

export const reservationConfirmContract = defineRoute({
  id: "hotel.reservations.confirm",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/confirm",
  auth: TILL,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: Version }),
  summary: "Confirm a hold",
  response: ReservationSchema,
});

/**
 * HC lane B (D-811, HC-03): the drawer the desk's money goes into: the register session open at the desk's device (null: none
 * open: the money moves only under `hotel.cash_without_drawer` with `withoutDrawerReason`), and the device's register.
 * `registerSessionId` defaults to null on the wire, so every request from a desk is checked.
 */
export const DESK_DRAWER = {
  registerSessionId: IdSchema.nullable().default(null),
  registerId: IdSchema.nullable().optional(),
  withoutDrawerReason: NullableText(300),
};

export const reservationCancelContract = defineRoute({
  id: "hotel.reservations.cancel",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/cancel",
  auth: MEMBER,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: IdParams,
  // POS-096 (D-822): the advance given back comes out of the desk's drawer.
  body: z.object({ reason: Text(300).min(1), version: Version, ...DESK_DRAWER }),
  summary: "Cancel a booking (its nights are freed)",
  response: ReservationSchema,
});

export const reservationNoShowContract = defineRoute({
  id: "hotel.reservations.noShow",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/no-show",
  auth: MEMBER,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: Version, ...DESK_DRAWER }),
  summary: "Mark a booking a no-show (from its arrival day; its nights are freed)",
  response: ReservationSchema,
});

export const reservationAddRoomContract = defineRoute({
  id: "hotel.reservations.addRoom",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/rooms",
  auth: MEMBER,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: IdParams,
  body: ReservationRoomBody.extend({ version: Version }),
  summary: "Add a room to a booking (a group) for its nights",
  response: ReservationSchema,
});

export const reservationCancelRoomContract = defineRoute({
  id: "hotel.reservations.cancelRoom",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/rooms/:lineId/cancel",
  auth: MEMBER,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: LineParams,
  body: z.object({ version: Version }),
  summary: "Take one room out of a group booking",
  description: "The booking's only room: 409 (cancel the booking instead).",
  response: ReservationSchema,
});

export const reservationAssignRoomContract = defineRoute({
  id: "hotel.reservations.assignRoom",
  method: "POST",
  path: "/api/v1/hotel/reservations/:id/rooms/:lineId/assign",
  auth: TILL,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: LineParams,
  body: z.object({ roomId: IdSchema, version: Version }),
  summary: "Assign a room to one room of a booking (another type: the posted rates kept)",
  description: "Another booking's unassigned nights in that room move to another free room of their type; an assigned one refuses (409).",
  response: ReservationSchema,
});

export const reservationGuestsContract = defineRoute({
  id: "hotel.reservations.guests",
  method: "PUT",
  path: "/api/v1/hotel/reservations/:id/guests",
  auth: TILL,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    guests: z.array(z.object({ guestId: IdSchema, reservationRoomId: IdSchema.nullable().optional(), kind: z.enum(["adult", "child"]).optional(), isPrimary: z.boolean().optional() })).max(200),
    version: Version,
    acceptOverlap: z.boolean().optional().describe("Hotel port T2 (B15): add a guest who stays in another open booking on these nights (400 on acceptOverlap otherwise)."),
  }),
  summary: "The staying guests of a booking, replaced whole",
  response: ReservationSchema,
});

// ------------------------------------------------------------------ BT H2 (D-784): the front desk, folios, deposits

const DESK_READERS = ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] as const;
const FRONT_DESK = "hotel.front_desk" as const;
const FOLIO = "hotel.folio" as const;
const DEPOSITS = "hotel.deposits" as const;
const FolioVersion = z.number().int().min(1).optional().describe("The folio's version as last read: a stale one is 409.");
const PositiveMoney = decimalIn("money", { gt: 0 });
const DeskTender = z.enum(HOTEL_DESK_TENDERS);

const DeskRowSchema = ReservationSummarySchema.extend({
  rooms: z.array(z.object({ lineId: IdSchema, roomType: z.string(), room: z.object({ id: IdSchema, number: z.string() }).nullable(), assigned: z.boolean(), guest: z.string().nullable() })),
  ready: z.boolean().describe("Every room assigned (registration is checked at check-in)."),
  folios: z.object({ open: z.number().int(), billed: z.number().int(), closed: z.number().int() }),
});

const FolioListRowSchema = z.object({
  id: IdSchema,
  number: z.string(),
  kind: z.enum(HOTEL_FOLIO_KINDS),
  status: z.enum(HOTEL_FOLIO_STATUSES),
  locationId: IdSchema,
  reservationId: IdSchema.nullable(),
  reservationNumber: z.string().nullable(),
  reservationRoomId: IdSchema.nullable(),
  payer: z.object({ customerId: IdSchema.nullable(), name: z.string() }),
  version: z.number().int(),
  createdAt: InstantSchema,
  balance: Money.describe("What the payer still owes (below 0: owed back)."),
  charges: Money,
});

const DepositSchema = z.object({
  id: IdSchema,
  reservationId: IdSchema,
  reservationNumber: z.string().nullable(),
  folioId: IdSchema,
  folioNumber: z.string().nullable(),
  locationId: IdSchema,
  customerId: IdSchema.nullable(),
  amount: Money,
  method: z.string(),
  reference: z.string().nullable(),
  appliedAmount: Money,
  keptAmount: Money,
  refundedAmount: Money,
  heldAmount: Money,
  status: z.enum(HOTEL_DEPOSIT_STATUSES),
  settledAt: InstantSchema.nullable(),
  createdAt: InstantSchema,
});

const StayTimeQuoteSchema = z.object({
  lineId: IdSchema,
  roomNumber: z.string().nullable(),
  night: Day,
  nightPrice: Money,
  charge: z.object({ kind: z.enum(["early", "late"]), minutes: z.number().int(), basis: z.enum(["none", "grace", "percent", "full"]), percent: z.number().int(), amount: Money }),
});

const KeyMini = z.object({ id: IdSchema, code: z.string(), issuedAt: InstantSchema });

const StaySchema = z.object({
  reservation: ReservationSchema,
  today: Day,
  folios: z.array(FolioListRowSchema),
  deposits: z.array(DepositSchema),
  depositHeld: Money,
  keys: z.array(z.object({ lineId: IdSchema, roomNumber: z.string().nullable(), keys: z.array(KeyMini) })),
  early: z.array(StayTimeQuoteSchema).nullable().describe("What an early check-in costs now (the arrival day, before check-in)."),
  late: z.array(StayTimeQuoteSchema).nullable().describe("What a late check-out costs now (the departure day, in the house)."),
});

const IssuedKey = z.object({ id: IdSchema, code: z.string(), kind: z.string(), subjectLabel: z.string().nullable(), status: z.string(), issuedAt: InstantSchema });

const FolioSchema = FolioListRowSchema.omit({ balance: true, charges: true }).extend({
  reservation: z.object({ id: IdSchema, number: z.string(), status: z.enum(HOTEL_RESERVATION_STATUSES), arrival: Day, departure: Day, bookerName: z.string() }).nullable(),
  room: z.object({ id: IdSchema, number: z.string() }).nullable(),
  finalSale: z.object({ id: IdSchema, number: z.string().nullable(), total: Money }).nullable().describe("The final bill, once made."),
  billedAt: InstantSchema.nullable(),
  closedAt: InstantSchema.nullable(),
  note: z.string().nullable(),
  lines: z.array(
    z.object({
      id: IdSchema,
      kind: z.enum(HOTEL_FOLIO_LINE_KINDS),
      entry: z.enum(HOTEL_FOLIO_ENTRIES),
      description: z.string(),
      night: Day.nullable(),
      quantity: Quantity,
      unitPrice: Money,
      amount: Money.describe("Signed: a reversal or a line moved out is below 0."),
      ofLineId: IdSchema.nullable(),
      sourceSale: z.object({ id: IdSchema, number: z.string().nullable() }).nullable(),
      billedSaleId: IdSchema.nullable(),
      reason: z.string().nullable(),
      open: z.boolean(),
      postedAt: InstantSchema,
    }),
  ),
  totals: z.object({ billed: Money, unbilled: Money, charges: Money, paid: Money, deposits: Money, balance: Money, byKind: z.record(z.string(), Money) }),
  deposits: z.array(z.object({ id: IdSchema, amount: Money, method: z.string(), appliedAmount: Money, keptAmount: Money, refundedAmount: Money, heldAmount: Money, status: z.enum(HOTEL_DEPOSIT_STATUSES), createdAt: InstantSchema })),
  money: z.array(z.object({ id: IdSchema, kind: z.enum(HOTEL_MONEY_EVENT_KINDS), amount: Money, method: z.string().nullable(), reference: z.string().nullable(), saleId: IdSchema.nullable(), note: z.string().nullable(), posted: z.boolean(), at: InstantSchema })),
  corrections: z
    .array(z.object({ id: IdSchema, kind: z.enum(["credit_note", "supplemental"]), originalSaleId: IdSchema, originalSaleNumber: z.string().nullable(), documentId: IdSchema, documentNumber: z.string().nullable(), amount: Money, reason: z.string(), at: InstantSchema }))
    .optional()
    .describe("HC lane B (D-811, HC-34): the bill's credit notes and supplemental invoices after it was made, each with its original sale."),
});

export const frontDeskBoardContract = defineRoute({
  id: "hotel.frontDesk.board",
  method: "GET",
  path: "/api/v1/hotel/front-desk",
  auth: TILL,
  permission: [...DESK_READERS],
  rateLimit: read("front-desk"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema, day: Day.optional() }),
  summary: "The branch's arrivals, departures and in-house guests for a day (today unless said); short lists, at most 600 bookings",
  response: z.object({ locationId: IdSchema, day: Day, arrivals: z.array(DeskRowSchema), departures: z.array(DeskRowSchema), inHouse: z.array(DeskRowSchema) }),
});

/** D-820: what a room shows on the room map, the first that holds. */
export const HOTEL_ROOM_MAP_STATES = ["out_of_order", "due_out", "occupied", "dirty", "booked", "free"] as const;

const RoomPlaceSchema = z.object({ x: z.number().int().min(0).max(1000), y: z.number().int().min(0).max(1000), width: z.number().int().min(1).max(100), height: z.number().int().min(1).max(100) });

const RoomMapBookingSchema = z.object({
  reservationId: IdSchema,
  number: z.string(),
  version: z.number().int(),
  lineId: IdSchema,
  guest: z.string().describe("The room's primary guest, else who booked."),
  arrival: Day,
  departure: Day,
  stayKind: z.enum(["overnight", "day_use"]),
});

const RoomMapSchema = z.object({
  locationId: IdSchema,
  today: Day.describe("The shop's day the map is read for."),
  floors: z.array(z.object({ key: z.string(), building: z.string().nullable(), floor: z.string().nullable() })).describe("In their order: Ground, 1, 2, 10."),
  rooms: z.array(
    z.object({
      id: IdSchema,
      number: z.string(),
      floorKey: z.string(),
      roomType: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable() }),
      imageUrls: z.array(z.string()).describe("The room's own pictures, then its type's; the first is the cover."),
      maxAdults: z.number().int(),
      place: RoomPlaceSchema.nullable().describe("In grid units; null: not placed, the screen lays the room out."),
      state: z.enum(HOTEL_ROOM_MAP_STATES),
      occupancy: z.enum(HOTEL_OCCUPANCY_STATES),
      housekeeping: z.enum(HOTEL_HOUSEKEEPING_STATES),
      outOfOrder: z.object({ reason: z.string().nullable(), fromDay: Day.nullable(), untilDay: Day.nullable().describe("The day it is back.") }).nullable().describe("Set while the room is out of order today."),
      stay: RoomMapBookingSchema.extend({
        folio: z.object({ id: IdSchema, number: z.string(), status: z.enum(["open", "billed"]), balance: Money.describe("What is still unpaid (below 0: owed back).") }).nullable().describe("The stay's bill; null without hotel.folio, or when every bill is closed."),
      })
        .nullable()
        .describe("The guests in the room now."),
      arrival: RoomMapBookingSchema.extend({ hold: z.boolean().describe("Not confirmed yet.") }).nullable().describe("The booking still to arrive that has the room tonight."),
    }),
  ),
});

export const roomMapGetContract = defineRoute({
  id: "hotel.roomMap.get",
  method: "GET",
  path: "/api/v1/hotel/room-map",
  auth: TILL,
  permission: [...DESK_READERS],
  rateLimit: read("front-desk"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema }),
  summary: "The branch's rooms by floor: each room's place, state, stay, tonight's arrival and unpaid bill",
  response: RoomMapSchema,
});

export const roomMapLayoutContract = defineRoute({
  id: "hotel.roomMap.layout",
  method: "PUT",
  path: "/api/v1/hotel/room-map/layout",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rooms"),
  tags: ["hotel"],
  body: z.object({ locationId: IdSchema, rooms: z.array(z.object({ id: IdSchema, place: RoomPlaceSchema.nullable().describe("Null: not placed any more.") })).min(1).max(1000) }),
  summary: "Place rooms on the room map (the rooms not sent keep their places)",
  description: "400 when a room is not an active room of the branch or is sent twice; nothing is saved then.",
  response: RoomMapSchema,
});

export const nightAuditContract = defineRoute({
  id: "hotel.frontDesk.nightAudit",
  method: "POST",
  path: "/api/v1/hotel/front-desk/night-audit",
  auth: MEMBER,
  permission: [FRONT_DESK, FOLIO],
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  body: z.object({ locationId: IdSchema }),
  summary: "Post every in-house stay's slept nights (before today) to its folios, at their posted amounts, once each",
  response: z.object({ stays: z.number().int(), posted: z.number().int() }),
});

export const inHouseContract = defineRoute({
  id: "hotel.inHouse.find",
  method: "GET",
  path: "/api/v1/hotel/in-house",
  auth: TILL,
  permission: [...DESK_READERS, "pos.access"],
  rateLimit: read("front-desk"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema }),
  summary: "The branch's in-house stays for the till's room charge (number, guest, rooms, guest folio); a short list, at most 500",
  response: z.object({ stays: z.array(z.object({ reservationId: IdSchema, number: z.string(), guest: z.string(), rooms: z.array(z.string()), folioId: IdSchema.nullable(), folioNumber: z.string().nullable() })) }),
});

export const stayGetContract = defineRoute({
  id: "hotel.stays.get",
  method: "GET",
  path: "/api/v1/hotel/stays/:id",
  auth: TILL,
  permission: [...DESK_READERS],
  rateLimit: read("front-desk"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A stay at the front desk: the booking, its folios and balances, deposits, room keys, an early or late charge now",
  response: StaySchema,
});

export const stayCheckInContract = defineRoute({
  id: "hotel.stays.checkIn",
  method: "POST",
  path: "/api/v1/hotel/stays/:id/check-in",
  auth: TILL,
  permission: FRONT_DESK,
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: Version, earlyCharge: z.enum(["policy", "waive"]).optional().describe("waive takes hotel.rate_override."), acceptDirty: z.boolean().optional() }),
  summary: "Check a confirmed booking in: every room assigned, each room's guest registered with a document",
  description: "The guest folio opened, an early arrival charged by the policy, the rooms occupied, a key per room issued (while tags are on). 400 by field (rooms, guests, acceptDirty); 409 for a hold, a booking not due today or a room still occupied.",
  response: z.object({ stay: StaySchema, keys: z.array(IssuedKey) }),
});

export const stayPrepareCheckOutContract = defineRoute({
  id: "hotel.stays.prepareCheckOut",
  method: "POST",
  path: "/api/v1/hotel/stays/:id/prepare-check-out",
  auth: TILL,
  permission: FRONT_DESK,
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: Version, lateCharge: z.enum(["policy", "waive"]).optional().describe("waive takes hotel.rate_override.") }),
  summary: "On the departure day: post the stay's remaining nights and a late check-out's charge to its folios",
  response: StaySchema,
});

export const stayCheckOutContract = defineRoute({
  id: "hotel.stays.checkOut",
  method: "POST",
  path: "/api/v1/hotel/stays/:id/check-out",
  auth: TILL,
  permission: FRONT_DESK,
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: Version }),
  summary: "Check the guest out: every folio settled (an empty one closed), keys retired, the rooms vacant and dirty",
  description: "409 naming the folios still to settle.",
  response: StaySchema,
});

export const stayMoveRoomContract = defineRoute({
  id: "hotel.stays.moveRoom",
  method: "POST",
  path: "/api/v1/hotel/stays/:id/rooms/:lineId/move",
  auth: MEMBER,
  permission: FRONT_DESK,
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  params: LineParams,
  body: z.object({
    roomId: IdSchema,
    version: Version,
    reason: NullableText(300).describe("HC lane C (D-812): why the guest moves."),
    acceptDirty: z.boolean().optional().describe("Hotel port T2 (B13): a room not cleaned yet is fine (400 on acceptDirty otherwise)."),
  }),
  summary: "Move an in-house guest's room from tonight on (the posted rates kept; the key reissued)",
  response: z.object({ stay: StaySchema, key: IssuedKey.nullable() }),
});

export const stayPostNightsContract = defineRoute({
  id: "hotel.stays.postNights",
  method: "POST",
  path: "/api/v1/hotel/stays/:id/post-nights",
  auth: TILL,
  permission: [FRONT_DESK, FOLIO],
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({}),
  summary: "Post an in-house stay's slept nights to its folios, once each",
  response: z.object({ posted: z.number().int() }),
});

export const foliosFindContract = defineRoute({
  id: "hotel.folios.find",
  method: "GET",
  path: "/api/v1/hotel/folios",
  auth: TILL,
  permission: [...DESK_READERS],
  rateLimit: read("folios"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema.optional(), status: z.enum(HOTEL_FOLIO_STATUSES).optional(), kind: z.enum(HOTEL_FOLIO_KINDS).optional(), reservationId: IdSchema.optional(), q: z.string().trim().max(80).optional() }),
  summary: "Folios (open and billed unless a status is asked), newest first; a short list, at most 200",
  response: z.object({ folios: z.array(FolioListRowSchema) }),
});

export const folioOpenContract = defineRoute({
  id: "hotel.folios.open",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/folios",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  body: z.object({
    kind: z.enum(["room", "group", "company"]),
    reservationId: IdSchema.nullable().optional(),
    reservationRoomId: IdSchema.nullable().optional(),
    payerCustomerId: IdSchema.nullable().optional(),
    payerName: NullableText(160),
    locationId: IdSchema.nullable().optional(),
    note: NullableText(500),
  }),
  summary: "Open a room, group or company folio (a guest folio opens at check-in)",
  description: "409 for a room or booking that has one already.",
  response: FolioSchema,
});

export const folioGetContract = defineRoute({
  id: "hotel.folios.get",
  method: "GET",
  path: "/api/v1/hotel/folios/:id",
  auth: TILL,
  permission: [...DESK_READERS],
  rateLimit: read("folios"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A folio: its lines, totals, deposits and money (the proforma, or the final bill once billed)",
  response: FolioSchema,
});

export const folioChargeContract = defineRoute({
  id: "hotel.folios.charge",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/charges",
  auth: TILL,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    kind: z.enum(["extra", "damage", "adjustment", "fnb"]),
    description: Text(200).min(1),
    // Hotel port T6 (L-02): a quantity of 0 is refused in plain words, not zod's "Too small: expected number to be >0".
    quantity: decimalIn("quantity").refine((value) => value > 0, "The quantity must be more than 0").optional(),
    unitPrice: PositiveMoney,
    reason: NullableText(300).describe("Damages say what was damaged."),
    night: Day.nullable().optional(),
    version: FolioVersion,
  }),
  summary: "Post an extra, damages or an adjustment to an open folio",
  response: FolioSchema,
});

export const folioReverseContract = defineRoute({
  id: "hotel.folios.reverse",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/lines/:lineId/reverse",
  auth: TILL,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: LineParams,
  body: z.object({ reason: Text(300).min(1), version: FolioVersion }),
  summary: "Take a line off the folio with a reason (a reversing line; a sale charged to the room is voided instead)",
  response: FolioSchema,
});

export const folioTransferContract = defineRoute({
  id: "hotel.folios.transfer",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/transfer",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ lineIds: z.array(IdSchema).min(1).max(500), toFolioId: IdSchema, version: FolioVersion }),
  summary: "Move open lines to another open folio of the branch (a company's, a group's, a room's)",
  response: FolioSchema,
});

/** BT hotel test fixes (D-796): a discount on the final bill (the sale's own discount: `pos.discount` and the role's limit). */
const FolioDiscount = z
  .object({ type: z.enum(["amount", "percent"]), value: decimalIn("money", { min: 0 }), reason: NullableText(200) })
  .nullish();

export const folioBillContract = defineRoute({
  id: "hotel.folios.bill",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/bill",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: FolioVersion, discount: FolioDiscount }),
  summary: "Make the folio's final bill: one sale of its unbilled lines (its number, tax and journal by the sale path), once",
  description: "409 for a folio billed or closed already, or with nothing to bill.",
  response: FolioSchema,
});

export const folioSettleContract = defineRoute({
  id: "hotel.folios.settle",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/settle",
  auth: TILL,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    payments: z.array(z.object({ method: DeskTender, amount: PositiveMoney, reference: NullableText(120) })).max(10).optional(),
    refundMethod: DeskTender.nullable().optional(),
    refundReference: NullableText(120),
    ...DESK_DRAWER,
    version: FolioVersion,
    discount: FolioDiscount,
  }),
  summary: "Confirm the bill's preview and settle: bill the folio if it still has unbilled lines, then payments for the balance, or the deposits' rest refunded",
  description:
    "HC lane B (D-811, HC-05/HC-08): send the previewed `version` back; a folio changed since (a room charge, a payment) is 409 `FOLIO_CHANGED` with `details.preview`, the new preview to confirm. " +
    "The deposits are applied and the payments (several ways together) must come to the whole balance (400 by field otherwise; Q12). Money that moves goes into the desk's drawer (HC-03: 409 `DRAWER_REQUIRED`/`DRAWER_MISMATCH`). A closed folio is 409.",
  response: FolioSchema,
});

export const depositsFindContract = defineRoute({
  id: "hotel.deposits.find",
  method: "GET",
  path: "/api/v1/hotel/deposits",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("deposits"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema.optional(), status: z.enum([...HOTEL_DEPOSIT_STATUSES, "all"]).optional(), reservationId: IdSchema.optional() }),
  summary: "Guests' deposits (held unless a status is asked, a booking's all), newest first; a short list, at most 200",
  response: z.object({ deposits: z.array(DepositSchema), heldTotal: Money }),
});

/**
 * B3 (hotel QA 10 Dec, posmic POS-096/POS-107 `useShopTenders`): the ways to pay the shop switched on in Settings → Ways to pay,
 * of those the desk records. The desk's forms offer only these (and, by the shop's currency, never another market's wallet).
 */
export const deskPayWaysContract = defineRoute({
  id: "hotel.deskPayWays.get",
  method: "GET",
  path: "/api/v1/hotel/pay-ways",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("deposits"),
  tags: ["hotel"],
  summary: "The ways to pay the front desk may offer: the shop's switched-on tenders that a deposit or a folio payment records",
  response: z.object({ payWays: z.array(DeskTender) }),
});

export const depositTakeContract = defineRoute({
  id: "hotel.deposits.take",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/deposits",
  auth: TILL,
  permission: DEPOSITS,
  rateLimit: write("deposits"),
  tags: ["hotel"],
  body: z.object({
    reservationId: IdSchema,
    amount: PositiveMoney,
    method: DeskTender,
    reference: NullableText(120),
    ...DESK_DRAWER,
    requestKey: z.string().trim().min(8).max(200).nullable().optional().describe("The same key answers the deposit already taken."),
    folioId: IdSchema.nullable().optional().describe("POS-148: the stay's bill it goes on (a room's own, the guest in the house). Absent: the guest's bill."),
  }),
  summary: "Take a guest's security deposit on the booking's guest folio (held on the guest ledger, never revenue)",
  response: DepositSchema,
});

export const depositRefundContract = defineRoute({
  id: "hotel.deposits.refund",
  method: "POST",
  path: "/api/v1/hotel/deposits/:id/refund",
  auth: MEMBER,
  permission: DEPOSITS,
  rateLimit: write("deposits"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ amount: PositiveMoney.nullable().optional(), method: DeskTender.nullable().optional(), reference: NullableText(120), ...DESK_DRAWER }),
  summary: "Give back what is held of a deposit, or part of it (by the tender it was taken by unless told)",
  response: DepositSchema,
});

export const depositKeepContract = defineRoute({
  id: "hotel.deposits.keep",
  method: "POST",
  path: "/api/v1/hotel/deposits/:id/keep",
  auth: MEMBER,
  permission: DEPOSITS,
  rateLimit: write("deposits"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ amount: PositiveMoney, reason: Text(300).min(1) }),
  summary: "Keep part of a held deposit for damages, with a reason (a damage charge on its folio, paid by the deposit)",
  response: DepositSchema,
});

/** BT H1 Hotel's contracts (and BT H2's, after them). */
// BT H5 (D-789): a folio's pay link (and QR) through the business's own merchant account, and a paid link given back.
const FolioPayLinkSchema = z.object({
  requestId: IdSchema,
  reference: z.string(),
  payUrl: z.string().nullable().describe("The link to send and to show as a QR; null when the business has no public address."),
  amount: Money,
  currency: z.string(),
  provider: z.string().describe("The provider the router sent it to: bkash, nagad, rocket, paymate, telebirr, cbe_birr."),
  expiresAt: InstantSchema.nullable(),
  replayed: z.boolean(),
});

export const folioPayLinkContract = defineRoute({
  id: "hotel.folios.payLink",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/folios/:id/pay-link",
  auth: MEMBER,
  permission: FOLIO,
  feature: "payments.online",
  idempotency: "optional",
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    amount: PositiveMoney.nullable().optional().describe("Part of the balance; none = all of it."),
    requestKey: z.string().trim().min(8).max(200).nullable().optional().describe("The same key answers the link already made (by default one per folio version and amount)."),
  }),
  summary: "A pay link and QR for the folio's balance, paid through the business's own bKash, Nagad, Rocket (or other) merchant account",
  description: "Recorded on the folio only when the provider confirms the payment (read back, never the callback alone), once. 409 for a closed folio or one with nothing to pay; 409 ONLINE_PAYMENTS_OFF when no provider is switched on.",
  response: FolioPayLinkSchema,
});

export const folioOnlineRefundContract = defineRoute({
  id: "hotel.folios.onlineRefund",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/online-refund",
  auth: MEMBER,
  permission: FOLIO,
  feature: "payments.online",
  idempotency: "optional",
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    requestId: IdSchema,
    amount: PositiveMoney,
    key: z.string().trim().min(8).max(80).regex(/^[A-Za-z0-9:_.-]+$/).describe("The same key answers the refund already recorded."),
    reason: NullableText(200),
  }),
  summary: "Give back part or all of a folio's paid link through its provider, recorded once",
  description: "The refund is on the folio at once (the guest ledger); the provider's refund follows after the commit. One the provider does not answer, or does not offer by API (Nagad, Rocket), stays on Online payments → Refunds for a person.",
  response: z.object({ outcome: z.enum(["refunded", "refund_pending", "refund_failed", "refund_owed", "not_paid"]), amount: Money, replayed: z.boolean() }),
});

// ------------------------------------------------------------------ BT H6 (D-790): split, on account, night audit, day use

export const folioSplitContract = defineRoute({
  id: "hotel.folios.split",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/lines/:lineId/split",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: LineParams,
  body: z.object({ toFolioId: IdSchema, amount: PositiveMoney.describe("The part moved to the other folio (less than the line)."), version: FolioVersion }),
  summary: "Split one open, unbilled line between this folio and another open folio of the branch (a split-out line and its two parts)",
  description: "A room charge billed by its sale moves whole (409); a line split meanwhile is 409.",
  response: FolioSchema,
});

export const folioOnAccountContract = defineRoute({
  id: "hotel.folios.onAccount",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/on-account",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("folios"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: FolioVersion }),
  summary: "Settle a company folio on account: its final bill one credit sale to the company (receivables, within its credit limit), the folio closed",
  description: "409 for a folio that is not a company's, is billed already, or holds payments, deposits or lines its own sales billed; a refused credit limit leaves it open.",
  response: FolioSchema,
});

const NightAuditRunSchema = z.object({
  id: IdSchema,
  auditNight: Day,
  trigger: z.enum(["job", "desk"]),
  // HC lane D (D-813, HC-13): done_with_failures, a run some stays or bookings failed in (only those are retried).
  status: z.enum(["running", "done", "done_with_failures"]),
  stays: z.number().int(),
  nightsPosted: z.number().int(),
  noShows: z.number().int(),
  noShowNumbers: z.array(z.string()),
  failures: z.array(z.object({ number: z.string(), error: z.string(), reservationId: IdSchema.nullable(), step: z.enum(["post", "no_show"]).nullable() })),
  reviewNumbers: z.array(z.string()).describe("The bookings the first catch-up sent to review instead of marking a no-show."),
  retries: z.number().int(),
  startedAt: InstantSchema,
  finishedAt: InstantSchema.nullable(),
  runBy: IdSchema.nullable(),
});

export const nightAuditRunsContract = defineRoute({
  id: "hotel.nightAudits.find",
  method: "GET",
  path: "/api/v1/hotel/night-audits",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("front-desk"),
  tags: ["hotel"],
  querystring: z.object({ limit: z.coerce.number().int().min(1).max(100).optional() }),
  summary: "The latest night audit runs (the scheduled one and the desk's), newest first; a short list, at most 100",
  response: z.object({ runs: z.array(NightAuditRunSchema) }),
});

export const nightAuditRunContract = defineRoute({
  id: "hotel.nightAudits.run",
  method: "POST",
  path: "/api/v1/hotel/night-audits",
  auth: MEMBER,
  permission: [FRONT_DESK, FOLIO],
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  body: z.object({ night: Day.nullable().optional().describe("The night to close (not after tonight); none: the night the clock closes now.") }),
  status: 201,
  summary: "Run the night audit now for every branch: the night's room nights posted to the folios once, no-shows by the hotel's rule, a run record",
  response: NightAuditRunSchema,
});

const DayUseSchema = z.object({
  id: IdSchema,
  number: z.string(),
  locationId: IdSchema,
  day: Day,
  status: z.enum(HOTEL_RESERVATION_STATUSES),
  roomId: IdSchema,
  roomNumber: z.string(),
  bookerName: z.string(),
  bookerPhone: z.string().nullable(),
  dayRate: Money,
  slot: z.enum(["active", "released"]),
  dayRatePosted: z.boolean(),
  version: z.number().int(),
});

export const dayUsesFindContract = defineRoute({
  id: "hotel.dayUses.find",
  method: "GET",
  path: "/api/v1/hotel/day-uses",
  auth: TILL,
  permission: [...DESK_READERS],
  rateLimit: read("day-uses"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema, day: Day.optional() }),
  summary: "The branch's day-use stays on a day (today unless said); a short list, one per room",
  response: z.object({ dayUses: z.array(DayUseSchema) }),
});

export const dayUseCreateContract = defineRoute({
  id: "hotel.dayUses.create",
  method: "POST",
  path: "/api/v1/hotel/day-uses",
  auth: MEMBER,
  permission: RESERVE,
  rateLimit: write("day-uses"),
  tags: ["hotel"],
  body: z.object({
    locationId: IdSchema,
    roomId: IdSchema,
    day: Day,
    ratePlanId: IdSchema,
    bookerCustomerId: IdSchema.nullable().optional(),
    bookerName: NullableText(160),
    bookerPhone: NullableText(40),
    adults: z.number().int().min(1).max(20).optional(),
    children: z.number().int().min(0).max(20).optional(),
    guestId: IdSchema.nullable().optional(),
    note: NullableText(1000),
  }),
  status: 201,
  summary: "Book a room for one day (arrival and departure the same day) at its rate plan's day rate; no room night is held",
  description: "409 when a guest stays in the room across the day, the room is out of order, or another day use holds it.",
  response: DayUseSchema,
});

export const dayUseGetContract = defineRoute({
  id: "hotel.dayUses.get",
  method: "GET",
  path: "/api/v1/hotel/day-uses/:id",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("day-uses"),
  tags: ["hotel"],
  params: IdParams,
  summary: "One day-use stay",
  response: DayUseSchema,
});

export const dayUseCheckInContract = defineRoute({
  id: "hotel.dayUses.checkIn",
  method: "POST",
  path: "/api/v1/hotel/day-uses/:id/check-in",
  auth: TILL,
  permission: FRONT_DESK,
  rateLimit: write("day-uses"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: z.number().int().min(1).optional(), acceptDirty: z.boolean().optional() }),
  summary: "Check a day use in on its day: the guest folio opened with the day rate on it (once), the room occupied",
  response: DayUseSchema,
});

export const dayUseCheckOutContract = defineRoute({
  id: "hotel.dayUses.checkOut",
  method: "POST",
  path: "/api/v1/hotel/day-uses/:id/check-out",
  auth: TILL,
  permission: FRONT_DESK,
  rateLimit: write("day-uses"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ version: z.number().int().min(1).optional() }),
  summary: "Check a day use out once its folios are settled: the room vacant and dirty",
  response: DayUseSchema,
});

export const dayUseCancelContract = defineRoute({
  id: "hotel.dayUses.cancel",
  method: "POST",
  path: "/api/v1/hotel/day-uses/:id/cancel",
  auth: MEMBER,
  permission: RESERVE,
  rateLimit: write("day-uses"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ reason: Text(300).min(1), version: z.number().int().min(1).optional() }),
  summary: "Cancel a day use before check-in, with a reason; the room is freed for the day",
  response: DayUseSchema,
});

export const dayRatesFindContract = defineRoute({
  id: "hotel.dayRates.find",
  method: "GET",
  path: "/api/v1/hotel/day-rates",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("rates"),
  tags: ["hotel"],
  summary: "The rate plans that sell day use and their day rates; a short list, at most 500",
  response: z.object({ plans: z.array(z.object({ ratePlanId: IdSchema, roomTypeId: IdSchema, name: z.string(), dayRate: Money })) }),
});

export const ratePlanDayRateContract = defineRoute({
  id: "hotel.ratePlans.dayRate",
  method: "PUT",
  path: "/api/v1/hotel/rate-plans/:id/day-rate",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("rates"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ dayRate: decimalIn("money", { min: 0 }).nullable().describe("The day-use price; null: the plan sells no day use.") }),
  summary: "Set or clear a rate plan's day rate (a day-use stay's price)",
  response: z.object({ id: IdSchema, dayRate: Money.nullable() }),
});

export const HOTEL_CONTRACTS = [
  hotelSettingsGetContract,
  hotelSettingsSaveContract,
  roomTypesFindContract,
  roomTypeCreateContract,
  roomTypeUpdateContract,
  roomTypeStatusContract,
  roomsFindContract,
  roomCreateContract,
  roomUpdateContract,
  roomStatusContract,
  roomStateContract,
  ratePlansFindContract,
  ratePlanCreateContract,
  ratePlanUpdateContract,
  ratePlanStatusContract,
  hotelQuoteContract,
  hotelAvailabilityContract,
  hotelCalendarContract,
  guestsFindContract,
  guestCreateContract,
  guestGetContract,
  guestUpdateContract,
  guestStatusContract,
  reservationsFindContract,
  reservationCreateContract,
  reservationGetContract,
  reservationAmendContract,
  reservationConfirmContract,
  reservationCancelContract,
  reservationNoShowContract,
  reservationAddRoomContract,
  reservationCancelRoomContract,
  reservationAssignRoomContract,
  reservationGuestsContract,
  // BT H2 (D-784).
  frontDeskBoardContract,
  roomMapGetContract,
  roomMapLayoutContract,
  nightAuditContract,
  inHouseContract,
  stayGetContract,
  stayCheckInContract,
  stayPrepareCheckOutContract,
  stayCheckOutContract,
  stayMoveRoomContract,
  stayPostNightsContract,
  foliosFindContract,
  folioOpenContract,
  folioGetContract,
  folioChargeContract,
  folioReverseContract,
  folioTransferContract,
  folioBillContract,
  folioSettleContract,
  depositsFindContract,
  deskPayWaysContract,
  depositTakeContract,
  depositRefundContract,
  depositKeepContract,
  // BT H6 (D-790).
  folioSplitContract,
  folioOnAccountContract,
  nightAuditRunsContract,
  nightAuditRunContract,
  dayUsesFindContract,
  dayUseCreateContract,
  dayUseGetContract,
  dayUseCheckInContract,
  dayUseCheckOutContract,
  dayUseCancelContract,
  dayRatesFindContract,
  ratePlanDayRateContract,
] as const;

/** HC lane C (D-812): the guest, guest detail and booking shapes, for the routes of hotel-booking.ts. */
export { GuestSchema as HotelGuestSchema, GuestDetailSchema as HotelGuestDetailSchema, ReservationSchema as HotelReservationSchema };

/**
 * D-871 (POS-167; posmic packages/contracts/src/routes/hotel-guest-documents.ts), hotel port T4: the papers of a hotel guest,
 * served with the hotel module under `hotel.pms`.
 *
 * `hotel.guest_ids` sees every paper and opens one; `hotel.reserve`, `hotel.setup` and `hotel.front_desk` add. Without
 * `hotel.guest_ids` the list holds only what the person added in the last 24 hours, which they may change; nothing is opened.
 * A paper named with another guest's id is 404.
 */
const PAPER_ADDERS = ["hotel.reserve", "hotel.setup", "hotel.front_desk"] as const;
const PAPER_OPENER = "hotel.guest_ids" as const;
/** 10 MB as a `data:` address: base64 is 4 bytes for 3. */
const DOCUMENT_BODY_LIMIT = 14 * 1024 * 1024;
const PAPER_KINDS = ["passport", "nid", "driving_licence", "visa", "other"] as const;
const PAPER_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;

const PaperKind = z.enum(PAPER_KINDS);
const PaperName = z.string().trim().max(120).nullable().describe("What staff call it; null: the kind's words.");
const PaperData = z.string().min(1).max(DOCUMENT_BODY_LIMIT).describe("`data:<type>;base64,<bytes>`: a PDF, JPG or PNG of at most 10 MB.");
const PaperGuestParams = z.object({ id: IdSchema });
const PaperParams = z.object({ id: IdSchema, documentId: IdSchema });

export const HotelGuestDocumentSchema = z.object({
  id: IdSchema,
  kind: PaperKind,
  name: PaperName,
  contentType: z.enum(PAPER_TYPES),
  size: z.number().int().describe("Bytes."),
  addedAt: InstantSchema,
  addedBy: z.string().nullable().describe("The name of who handed the file in."),
  mayChange: z.boolean().describe("Whether this person may rename, replace or remove it."),
});

export const guestDocumentsFindContract = defineRoute({
  id: "hotel.guestDocuments.find",
  method: "GET",
  path: "/api/v1/hotel/guests/:id/documents",
  auth: MEMBER,
  permission: [PAPER_OPENER, ...PAPER_ADDERS],
  rateLimit: read("guest-documents"),
  tags: ["hotel"],
  params: PaperGuestParams,
  summary: "A guest's papers",
  response: z.object({ documents: z.array(HotelGuestDocumentSchema), count: z.number().int(), limit: z.number().int(), mayOpen: z.boolean(), mayAdd: z.boolean() }),
});

export const guestDocumentAddContract = defineRoute({
  id: "hotel.guestDocuments.add",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/guests/:id/documents",
  auth: MEMBER,
  permission: [...PAPER_ADDERS],
  rateLimit: write("guest-documents"),
  tags: ["hotel"],
  params: PaperGuestParams,
  bodyLimit: DOCUMENT_BODY_LIMIT,
  body: z.object({ kind: PaperKind, name: PaperName.optional(), data: PaperData }),
  summary: "Attach a paper to a guest",
  response: HotelGuestDocumentSchema,
});

export const guestDocumentChangeContract = defineRoute({
  id: "hotel.guestDocuments.change",
  method: "PUT",
  path: "/api/v1/hotel/guests/:id/documents/:documentId",
  auth: MEMBER,
  permission: [...PAPER_ADDERS],
  rateLimit: write("guest-documents"),
  tags: ["hotel"],
  params: PaperParams,
  bodyLimit: DOCUMENT_BODY_LIMIT,
  body: z.object({ kind: PaperKind.optional(), name: PaperName.optional(), data: PaperData.optional() }),
  summary: "Rename a guest's paper, change its kind or replace its file",
  response: HotelGuestDocumentSchema,
});

export const guestDocumentRemoveContract = defineRoute({
  id: "hotel.guestDocuments.remove",
  method: "POST",
  path: "/api/v1/hotel/guests/:id/documents/:documentId/remove",
  auth: MEMBER,
  permission: [...PAPER_ADDERS],
  rateLimit: write("guest-documents"),
  tags: ["hotel"],
  params: PaperParams,
  summary: "Remove a guest's paper",
  response: z.object({ removed: z.literal(true), count: z.number().int() }),
});

export const guestDocumentLinkContract = defineRoute({
  id: "hotel.guestDocuments.link",
  method: "POST",
  path: "/api/v1/hotel/guests/:id/documents/:documentId/link",
  auth: MEMBER,
  permission: PAPER_OPENER,
  rateLimit: read("guest-documents"),
  tags: ["hotel"],
  params: PaperParams,
  summary: "Open a guest's paper",
  response: z.object({ url: z.string(), contentType: z.enum(PAPER_TYPES), expiresAt: InstantSchema }),
});

/** The file itself, not the envelope: its handler answers a raw Response (lib/port-shims/contract-routes.ts passes one through). */
export const guestDocumentFileContract = defineRoute({
  id: "hotel.guestDocuments.file",
  method: "GET",
  path: "/api/v1/hotel/guest-files/:token",
  auth: MEMBER,
  permission: PAPER_OPENER,
  rateLimit: read("guest-documents"),
  tags: ["hotel"],
  params: z.object({ token: z.string().min(20).max(400).regex(/^[A-Za-z0-9_.-]+$/) }),
  summary: "A guest's paper's bytes, by its link",
  response: z.string().describe("The file's bytes, in its own type."),
});

export const HOTEL_GUEST_DOCUMENT_CONTRACTS = [
  guestDocumentsFindContract,
  guestDocumentAddContract,
  guestDocumentChangeContract,
  guestDocumentRemoveContract,
  guestDocumentLinkContract,
  guestDocumentFileContract,
] as const;
