import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { ClientRequestIdSchema, decimalIn, IdSchema, Money, Quantity } from "@/lib/contracts/common";

/**
 * Catering C2 (D-806; docs/business-types/19-catering.md §৫, §9): an event's money. Module `catering`, feature
 * `catering.events` (CONTRACT_FEATURES `catering.money.`).
 *
 * - The money tab (`/api/v1/catering/events/:id/payments`): the instalments built from the accepted terms, the payments taken
 *   (several per instalment, each a customer receipt: the customer's advance until the final bill), the links sent, the money
 *   joined to nothing and the refunds owed. Take a payment at the desk, make or send a pay link (paid online, recorded only when
 *   the provider confirms it), change the plan, waive an instalment, pay a refund back.
 * - The cancel dialog's figures (`/cancel-preview`): what Settings → Catering's steps keep and what goes back (C1's cancel
 *   settles it).
 * - The final bill (`/bill` to preview, `/close` to make it): one sale of the whole booking, once its last session is served;
 *   the advance pays first, and the event is closed with it.
 * - The manager's list (`/api/v1/catering/money/attention`).
 *
 * Keys: `catering.view` reads; `catering.payments` takes payments, links, the plan, waivers and refunds; `catering.close`
 * makes the bill. Another branch's event is 404. Money is a decimal string out, a decimal string or a number in.
 */

const MEMBER = ["member"] as const;
const MODULE = "catering" as const;
const VIEW = "catering.view" as const;
const PAYMENTS = "catering.payments" as const;
const CLOSE = "catering.close" as const;
const TAGS = ["catering"] as const;
const write = (action: string) => ({ action: `catering-money:${action}:write`, preset: "moderate" as const });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const PositiveMoney = decimalIn("money", { gt: 0 });
const MoneyIn = decimalIn("money", { min: 0 });
const IdParams = z.object({ id: IdSchema });
const RowParams = z.object({ id: IdSchema, rowId: IdSchema });
const InstalmentParams = z.object({ id: IdSchema, instalmentId: IdSchema });

/** The receivables' ways money comes in (packages/db vocab `MONEY_METHODS`, `paymate` aside: online money comes by a link). */
// Catering port: Posify's receipt methods (MONEY_METHODS); bKash and Nagad go as bank or other.
export const CATERING_DESK_METHODS = ["cash", "card", "bank", "manual"] as const;
const DeskMethod = z.enum(CATERING_DESK_METHODS);

const InstalmentSchema = z.object({
  id: IdSchema,
  seq: z.number().int(),
  label: z.string(),
  dueDay: Day,
  amount: Money,
  received: Money,
  left: Money,
  status: z.enum(["due", "part_paid", "paid", "waived", "closed", "cancelled"]).describe("closed or cancelled once the event is (posmic D-817)."),
  overdue: z.boolean(),
  waivedReason: z.string().nullable(),
  remindedAt: z.string().nullable(),
});

const ReceiptRowSchema = z.object({
  id: IdSchema,
  instalmentId: IdSchema.nullable(),
  kind: z.enum(["receipt", "link"]),
  status: z.enum(["open", "received", "cancelled", "unlinked"]),
  amount: Money,
  method: z.string().nullable(),
  reference: z.string().nullable(),
  receiptId: IdSchema.nullable(),
  receiptNumber: z.string().nullable(),
  requestId: IdSchema.nullable(),
  payUrl: z.string().nullable(),
  linkStatus: z.string().nullable(),
  linkExpiresAt: z.string().nullable(),
  applied: Money,
  kept: Money,
  refundAmount: Money,
  refunded: Money,
  refundStatus: z.enum(["pending", "done", "failed"]).nullable(),
  refundError: z.string().nullable(),
  note: z.string().nullable(),
  createdAt: z.string(),
});

export const EventPaymentsSchema = z.object({
  eventId: IdSchema,
  number: z.string(),
  status: z.string(),
  currency: z.string(),
  contractTotal: Money,
  received: Money,
  held: Money.describe("Still the customer's advance for this event: not applied to the bill, kept or owed back."),
  left: Money,
  minAdvancePercent: z.number(),
  minAdvance: Money,
  advanceMet: z.boolean(),
  billDue: Money.nullable().describe("Posmic D-817: the final bill's due once the event is closed."),
  saleId: IdSchema.nullable(),
  instalments: z.array(InstalmentSchema),
  receipts: z.array(ReceiptRowSchema),
  unlinked: z.array(ReceiptRowSchema),
  refundsOwed: z.array(ReceiptRowSchema),
  can: z.object({ take: z.boolean(), link: z.boolean(), waive: z.boolean(), plan: z.boolean(), cancel: z.boolean(), close: z.boolean() }),
});

export const cateringMoneyGetContract = defineRoute({
  id: "catering.money.get",
  method: "GET",
  path: "/api/v1/catering/events/:id/payments",
  auth: MEMBER,
  permission: VIEW,
  module: MODULE,
  tags: TAGS,
  params: IdParams,
  summary: "An event's money: instalments, payments, links, money joined to nothing and refunds owed",
  response: EventPaymentsSchema,
});

export const cateringMoneyTakeContract = defineRoute({
  id: "catering.money.take",
  method: "POST",
  status: 201,
  path: "/api/v1/catering/events/:id/payments",
  auth: MEMBER,
  permission: PAYMENTS,
  module: MODULE,
  rateLimit: write("payments"),
  tags: TAGS,
  params: IdParams,
  body: z.object({
    instalmentId: IdSchema.nullable().optional().describe("The instalment it pays; none = the next one with money left."),
    amount: PositiveMoney,
    method: DeskMethod,
    reference: NullableText(120),
    accountId: IdSchema.nullable().optional().describe("The cash or bank account; none = where this method's money lands at the branch."),
    day: Day.nullable().optional().describe("The business day it was received; none = today."),
    note: NullableText(500),
    clientRequestId: ClientRequestIdSchema.describe("The same key answers the payment already taken."),
    registerSessionId: IdSchema.nullable().optional().describe("Posmic D-817: the drawer open at the event's branch the money goes into; none = outside a drawer."),
  }),
  summary: "Take a payment for the event: a customer receipt (the customer's advance until the final bill); the event's open links are called off",
  response: EventPaymentsSchema,
});

export const cateringMoneyRefundContract = defineRoute({
  id: "catering.money.refund",
  method: "POST",
  path: "/api/v1/catering/events/:id/payments/:rowId/refund",
  auth: MEMBER,
  permission: PAYMENTS,
  module: MODULE,
  rateLimit: write("payments"),
  tags: TAGS,
  params: RowParams,
  body: z.object({
    method: DeskMethod,
    accountId: IdSchema.nullable().optional(),
    reference: NullableText(120),
    allowOverdraw: z.boolean().optional(),
    clientRequestId: ClientRequestIdSchema,
    registerSessionId: IdSchema.nullable().optional().describe("Posmic D-817: the drawer open at the event's branch the refund leaves; none = outside a drawer."),
  }),
  summary: "Pay back what a cancellation left owed on a payment (or what the provider did not give back), once",
  response: EventPaymentsSchema,
});

// Catering port: posmic's pay-link and send-link routes (catering.money.payLink, catering.money.sendLink) are not ported (online payments).

export const cateringMoneyScheduleContract = defineRoute({
  id: "catering.money.schedule",
  method: "PUT",
  path: "/api/v1/catering/events/:id/schedule",
  auth: MEMBER,
  permission: PAYMENTS,
  module: MODULE,
  rateLimit: write("schedule"),
  tags: TAGS,
  params: IdParams,
  body: z.object({
    instalments: z.array(z.object({ label: NullableText(80), dueDay: Day, amount: MoneyIn })).min(1).max(24),
  }),
  summary: "Lay out the event's instalments by hand (they must add up to the contract); payments already taken move onto them",
  response: EventPaymentsSchema,
});

export const cateringMoneyWaiveContract = defineRoute({
  id: "catering.money.waive",
  method: "POST",
  path: "/api/v1/catering/events/:id/schedule/:instalmentId/waive",
  auth: MEMBER,
  permission: PAYMENTS,
  module: MODULE,
  rateLimit: write("schedule"),
  tags: TAGS,
  params: InstalmentParams,
  body: z.object({ reason: z.string().trim().min(3).max(300) }),
  summary: "Waive what an instalment still asks, with the reason (audited)",
  response: EventPaymentsSchema,
});

export const cateringMoneyCancelPreviewContract = defineRoute({
  id: "catering.money.cancelPreview",
  method: "GET",
  path: "/api/v1/catering/events/:id/cancel-preview",
  auth: MEMBER,
  permission: VIEW,
  module: MODULE,
  tags: TAGS,
  params: IdParams,
  querystring: z.object({ sessionId: IdSchema.optional().describe("One session's cancel; none = the whole booking.") }),
  summary: "What a cancellation would keep (Settings → Catering's steps) and give back; nothing is written",
  response: z.object({
    sessionId: IdSchema.nullable(),
    day: Day,
    daysLeft: z.number().int(),
    percent: z.number(),
    base: Money,
    held: Money,
    alreadyKept: Money,
    proposal: Money,
    refund: Money,
    currency: z.string(),
    canOverride: z.boolean(),
  }),
});

const BillLineSchema = z.object({
  label: z.string(),
  qty: Quantity,
  price: Money,
  amount: Money,
  sessionId: IdSchema.nullable(),
  charge: z.enum(["transport", "loading", "cutting", "other"]).nullable(),
});

export const cateringMoneyBillContract = defineRoute({
  id: "catering.money.bill",
  method: "GET",
  path: "/api/v1/catering/events/:id/bill",
  auth: MEMBER,
  permission: VIEW,
  module: MODULE,
  tags: TAGS,
  params: IdParams,
  summary: "The final bill as it would be made now: its lines, what the advance holds, whether it may be closed",
  response: z.object({
    eventId: IdSchema,
    number: z.string(),
    status: z.string(),
    closable: z.boolean(),
    why: z.string().nullable(),
    lines: z.array(BillLineSchema),
    subtotal: Money,
    advanceHeld: Money,
    tax: Money.describe("Posmic D-817: the VAT on the lines, as the sale will charge it."),
    taxRate: z.number().describe("Posmic D-817: that VAT as a percent of the lines (before tax)."),
    pricesIncludeTax: z.boolean(),
    currency: z.string(),
    saleId: IdSchema.nullable(),
  }),
});

export const cateringMoneyCloseContract = defineRoute({
  id: "catering.money.close",
  method: "POST",
  path: "/api/v1/catering/events/:id/close",
  auth: MEMBER,
  permission: CLOSE,
  module: MODULE,
  rateLimit: write("close"),
  tags: TAGS,
  params: IdParams,
  body: z.object({
    charges: z.array(z.object({ code: z.enum(["transport", "loading", "cutting", "other"]), label: NullableText(120), amount: PositiveMoney })).max(20).optional(),
    serviceCharge: z.object({ percent: z.number().min(0).max(50), taxed: z.boolean().optional() }).nullable().optional(),
    payments: z.array(z.object({ kind: z.string().trim().min(1).max(40), amount: PositiveMoney, reference: NullableText(120) })).max(5).optional(),
    onAccount: z.boolean().optional().describe("What the advance and the payments leave goes on the customer's account."),
    note: NullableText(400),
    registerSessionId: IdSchema.nullable().optional().describe("Posmic D-817: the drawer open at the event's branch the payments go into; none = outside a drawer."),
  }),
  summary: "Make the event's one final bill (a sale) once its last session is served; the advance pays first; the event is closed",
  description: "409 before the last session is served, for a closed or cancelled event, or with nothing to bill. A retry answers the same sale.",
  response: z.object({ eventId: IdSchema, saleId: IdSchema, saleNumber: z.string(), total: Money, advanceApplied: Money, due: Money, replayed: z.boolean() }),
});

export const cateringMoneyAttentionContract = defineRoute({
  id: "catering.money.attention",
  method: "GET",
  path: "/api/v1/catering/money/attention",
  auth: MEMBER,
  permission: PAYMENTS,
  module: MODULE,
  tags: TAGS,
  summary: "Money that came by a called-off link or after a cancel, and refunds owed or failed, in the person's branches",
  response: z.array(ReceiptRowSchema.extend({ eventId: IdSchema, eventNumber: z.string() })),
});

export const CATERING_MONEY_CONTRACTS = [
  cateringMoneyGetContract,
  cateringMoneyTakeContract,
  cateringMoneyRefundContract,
  cateringMoneyScheduleContract,
  cateringMoneyWaiveContract,
  cateringMoneyCancelPreviewContract,
  cateringMoneyBillContract,
  cateringMoneyCloseContract,
  cateringMoneyAttentionContract,
] as const;
