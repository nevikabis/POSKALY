import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, Money } from "@/lib/contracts/common";
import { DESK_DRAWER, HOTEL_DESK_TENDERS, HOTEL_ID_KINDS, HotelGuestDetailSchema, HotelGuestSchema, HotelReservationSchema } from "./hotel";

/**
 * HC lane C (D-812, docs/hotel-complete-plan.md HC-06, HC-07, HC-10, HC-11, HC-36). One API module (`hotel-booking`) beside
 * H1's `hotel`, under the same type-only feature: every id starts `hotel.`, so CONTRACT_FEATURES `hotel.` → `hotel.pms` gates
 * it (403 MODULE_DISABLED for another type).
 *
 * - The booking form's search (`/api/v1/hotel/booking/people`): guests of the register and customers by name, phone or ID.
 * - A booking's agent (`PUT /api/v1/hotel/reservations/:id/agent`), its settlement and its confirmation slip.
 * - The cancellation and no-show policy (`/api/v1/hotel/stay-policy`).
 * - The refund-pending and to-collect list (`/api/v1/hotel/settlements`): retry, record a refund given by hand, bill, take or
 *   waive a fee above the advance.
 * - Old duplicate guests (`/api/v1/hotel/guest-duplicates`) and merging one into another.
 *
 * Money is a decimal string out. Another branch's record is 404; another business's is never seen.
 */

const MEMBER = ["member"] as const;
/** POS-155: the front desk's daily work, also at the till: the colleague switched in by PIN, with their own keys. */
const TILL = ["member", "operator"] as const;
const READERS = ["hotel.view", "hotel.reserve", "hotel.setup"] as const;
const DESK_READERS = ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] as const;
const RESERVE = "hotel.reserve" as const;
const SETUP = "hotel.setup" as const;
const FOLIO = "hotel.folio" as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const IdParams = z.object({ id: IdSchema });
const Version = z.number().int().min(1).optional().describe("The booking's version as last read: a stale one is 409.");
const read = (action: string) => ({ action: `hotel:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `hotel:${action}:write`, preset: "moderate" as const });

export const HOTEL_SETTLEMENT_KINDS = ["cancel", "no_show"] as const;
export const HOTEL_REFUND_STATUSES = ["none", "pending", "failed", "done", "by_hand"] as const;
export const HOTEL_DUE_STATUSES = ["none", "pending", "review", "billed", "paid", "waived"] as const;

// ------------------------------------------------------------------ the booking form's search

export const bookingPeopleContract = defineRoute({
  id: "hotel.booking.people",
  method: "GET",
  path: "/api/v1/hotel/booking/people",
  auth: TILL,
  permission: [RESERVE, "hotel.view"],
  rateLimit: read("booking-people"),
  tags: ["hotel"],
  querystring: z.object({ q: z.string().trim().max(80).optional() }),
  summary: "Guests of the register (with their stays and VIP) and customers by name, phone or ID (the ID with hotel.guest_ids), ten each",
  response: z.object({
    guests: z.array(z.object({ guest: HotelGuestSchema, stays: z.number().int(), nights: z.number().int(), lastDeparture: Day.nullable() })),
    customers: z.array(z.object({ id: IdSchema, name: z.string(), phone: z.string().nullable(), email: z.string().nullable() })),
  }),
});

// ------------------------------------------------------------------ a booking's agent and slip

export const reservationAgentContract = defineRoute({
  id: "hotel.booking.agent",
  method: "PUT",
  path: "/api/v1/hotel/reservations/:id/agent",
  auth: MEMBER,
  permission: RESERVE,
  rateLimit: write("reservations"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ agentId: IdSchema.nullable(), version: Version }),
  summary: "Set or change the travel agent, company or OTA a booking came through (until check-out; null: none)",
  response: HotelReservationSchema,
});

const PolicySchema = z.object({
  freeCancelHours: z.number().int().describe("Cancelled at least this many hours before the arrival day's check-in: no fee."),
  cancelFeePercent: z.number().int(),
  cancelFeeNights: z.number().int(),
  noShowFeePercent: z.number().int(),
  noShowFeeNights: z.number().int(),
  checkInTime: z.string(),
});

export const bookingSlipContract = defineRoute({
  id: "hotel.booking.slip",
  method: "GET",
  path: "/api/v1/hotel/reservations/:id/slip",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("reservations"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A booking's confirmation slip: the shop, the booking, its agent, the advance held and the policy it keeps",
  response: z.object({
    shop: z.object({ name: z.string(), phone: z.string().nullable(), address: z.string().nullable() }),
    reservation: HotelReservationSchema,
    agentName: z.string().nullable(),
    advance: Money,
    policy: PolicySchema,
    printedAt: InstantSchema,
  }),
});

// ------------------------------------------------------------------ the policy

export const stayPolicyGetContract = defineRoute({
  id: "hotel.policy.get",
  method: "GET",
  path: "/api/v1/hotel/stay-policy",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("settings"),
  tags: ["hotel"],
  summary: "The cancellation and no-show policy new bookings take",
  response: PolicySchema,
});

export const stayPolicySaveContract = defineRoute({
  id: "hotel.policy.save",
  method: "PUT",
  path: "/api/v1/hotel/stay-policy",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("settings"),
  tags: ["hotel"],
  body: PolicySchema.omit({ checkInTime: true }).partial(),
  summary: "Change the cancellation and no-show policy (new bookings take it; a booking keeps the one it was made under)",
  response: PolicySchema,
});

// ------------------------------------------------------------------ settlements

const SettlementSchema = z.object({
  id: IdSchema,
  reservationId: IdSchema,
  reservationNumber: z.string(),
  bookerName: z.string(),
  locationId: IdSchema,
  kind: z.enum(HOTEL_SETTLEMENT_KINDS),
  folioId: IdSchema.nullable(),
  fee: Money,
  advance: Money,
  feeFromAdvance: Money,
  refundAmount: Money,
  dueAmount: Money.describe("The fee above the advance: the payer's due, or to collect."),
  payer: z.object({ customerId: IdSchema, name: z.string() }).nullable(),
  refundStatus: z.enum(HOTEL_REFUND_STATUSES),
  refundError: z.string().nullable(),
  refundMethod: z.string().nullable(),
  refundReference: z.string().nullable(),
  dueStatus: z.enum(HOTEL_DUE_STATUSES),
  dueError: z.string().nullable(),
  dueSaleNumber: z.string().nullable(),
  dueNote: z.string().nullable(),
  createdAt: InstantSchema,
  updatedAt: InstantSchema,
});

export const reservationSettlementContract = defineRoute({
  id: "hotel.booking.settlement",
  method: "GET",
  path: "/api/v1/hotel/reservations/:id/settlement",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("settlements"),
  tags: ["hotel"],
  params: IdParams,
  summary: "What a cancelled or no-show booking left to give back or to collect (null: nothing)",
  response: z.object({ settlement: SettlementSchema.nullable() }),
});

export const settlementsPendingContract = defineRoute({
  id: "hotel.settlements.pending",
  method: "GET",
  path: "/api/v1/hotel/settlements",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("settlements"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema.optional() }),
  summary: "Refunds pending or failed and fees to collect, newest first, at most 200",
  response: z.object({ settlements: z.array(SettlementSchema) }),
});

export const settlementRetryContract = defineRoute({
  id: "hotel.settlements.retry",
  method: "POST",
  path: "/api/v1/hotel/settlements/:id/retry",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("settlements"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ ...DESK_DRAWER }),
  summary: "Try again what waits (the refund as it was, a due still pending); once whatever happens twice",
  response: SettlementSchema,
});

export const settlementRefundByHandContract = defineRoute({
  id: "hotel.settlements.refundByHand",
  method: "POST",
  path: "/api/v1/hotel/settlements/:id/refund-by-hand",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("settlements"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ method: z.enum(HOTEL_DESK_TENDERS), reference: z.string().trim().min(1).max(120), ...DESK_DRAWER }),
  summary: "Record the refund as given outside (a wallet's merchant portal, a bank transfer), with its reference",
  response: SettlementSchema,
});

export const settlementCollectContract = defineRoute({
  id: "hotel.settlements.collect",
  method: "POST",
  path: "/api/v1/hotel/settlements/:id/collect",
  auth: MEMBER,
  permission: FOLIO,
  rateLimit: write("settlements"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    action: z.enum(["bill", "pay", "waive"]),
    customerId: IdSchema.nullable().optional().describe("bill: the customer whose account it goes on (default: the booking's payer)."),
    method: z.enum(HOTEL_DESK_TENDERS).nullable().optional().describe("pay: how it is paid."),
    reference: z.string().trim().max(120).nullable().optional(),
    reason: z.string().trim().max(300).nullable().optional().describe("waive: why."),
    ...DESK_DRAWER,
  }),
  summary: "A fee above the advance: bill it on account, take it now or waive it",
  response: SettlementSchema,
});

// ------------------------------------------------------------------ old duplicate guests

export const guestDuplicatesContract = defineRoute({
  id: "hotel.guests.duplicates",
  method: "GET",
  path: "/api/v1/hotel/guest-duplicates",
  auth: MEMBER,
  permission: [RESERVE, SETUP],
  rateLimit: read("guests"),
  tags: ["hotel"],
  summary: "Active guests sharing an identity document (registered before one guest per document), at most 100 groups",
  response: z.object({
    groups: z.array(z.object({ key: z.string(), idKind: z.enum(HOTEL_ID_KINDS), guests: z.array(HotelGuestSchema.extend({ stays: z.number().int(), createdAt: InstantSchema })) })),
  }),
});

export const guestMergeContract = defineRoute({
  id: "hotel.guests.merge",
  method: "POST",
  path: "/api/v1/hotel/guests/:id/merge",
  auth: MEMBER,
  permission: [RESERVE, SETUP],
  rateLimit: write("guests"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ mergeId: IdSchema }),
  summary: "Merge another guest into this one (stays and missing details moved, the other archived); needs hotel.guest_ids too",
  response: HotelGuestDetailSchema,
});

export const HOTEL_BOOKING_CONTRACTS = [
  bookingPeopleContract,
  reservationAgentContract,
  bookingSlipContract,
  stayPolicyGetContract,
  stayPolicySaveContract,
  reservationSettlementContract,
  settlementsPendingContract,
  settlementRetryContract,
  settlementRefundByHandContract,
  settlementCollectContract,
  guestDuplicatesContract,
  guestMergeContract,
] as const;
