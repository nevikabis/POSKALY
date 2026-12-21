import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { decimalIn, IdSchema, InstantSchema, Money, Quantity } from "@/lib/contracts/common";
import { HOTEL_DESK_TENDERS } from "./hotel";

/**
 * HC lane B (D-811, docs/hotel-complete-plan.md HC-05, HC-08, HC-34): a hotel's bill, under the type-only feature `hotel.pms`.
 *
 * - `GET /api/v1/hotel/billing`: the service charge and the folio tax map (the platform's: read only here).
 * - `PUT /api/v1/hotel/billing/service-charge`: the shop's own service charge (`hotel.setup`).
 * - `POST /api/v1/hotel/folios/:id/preview`: the bill as it will be made (its lines in their tax groups, the discount, the
 *   VAT, the service charge, the deposits, what is due), keyed on the folio's `version`; confirmed by the settlement
 *   (`hotel.folios.settle` with that version: a folio changed since is 409 `FOLIO_CHANGED` with a new preview).
 * - `POST /api/v1/hotel/folios/:id/credit-notes` and `/supplemental-invoices`: a billed folio corrected (`hotel.bill_corrections`,
 *   a reason, the Activity log), never opened again.
 */

const MEMBER = ["member"] as const;
/** POS-155: the front desk's daily work, also at the till: the colleague switched in by PIN, with their own keys. */
const TILL = ["member", "operator"] as const;
const READERS = ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] as const;
const FOLIO = "hotel.folio" as const;
const CORRECTIONS = "hotel.bill_corrections" as const;
const TAGS = ["hotel"] as const;
const IdParams = z.object({ id: IdSchema });
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const read = (action: string) => ({ action: `hotel:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `hotel:${action}:write`, preset: "moderate" as const });
const RequestKey = z.string().trim().regex(/^[A-Za-z0-9_-]{8,64}$/, "A request key of 8 to 64 letters, digits, - or _").describe("The same key answers the correction already made.");

export const HOTEL_SERVICE_CHARGE_SCOPES = ["off", "room", "fnb", "both"] as const;
export const HOTEL_FOLIO_TAX_KEYS = ["room_night", "early_check_in", "late_check_out", "extra", "fnb", "damage", "adjustment", "service_charge"] as const;

export const HotelBillingSchema = z.object({
  folioTaxGroups: z.record(z.string(), z.string()),
  serviceChargePercent: Money,
  serviceChargeOn: z.enum(HOTEL_SERVICE_CHARGE_SCOPES),
  taxMap: z.array(z.object({ key: z.enum(HOTEL_FOLIO_TAX_KEYS), groupId: z.string().nullable(), groupName: z.string().nullable() })).describe("Each kind's tax group: a group, `none` (tax free) or null (the shop's default)."),
});

const FolioDiscount = z.object({ type: z.enum(["amount", "percent"]), value: decimalIn("money", { min: 0 }), reason: NullableText(200) }).nullish();

export const FolioBillPreviewSchema = z.object({
  folioId: IdSchema,
  folioNumber: z.string(),
  version: z.number().int().describe("Send it back with the settlement to confirm this bill."),
  status: z.enum(["open", "billed", "closed"]),
  currency: z.string(),
  lines: z.array(
    z.object({
      lineId: IdSchema.nullable(),
      kind: z.string(),
      label: z.string(),
      qty: Quantity,
      price: Money,
      amount: Money,
      tax: Money,
      taxGroup: z.string().nullable(),
      taxGroupName: z.string().nullable(),
    }),
  ),
  serviceCharge: z.object({ percent: Money, on: z.enum(HOTEL_SERVICE_CHARGE_SCOPES), base: Money, amount: Money }).nullable(),
  subtotal: Money,
  discount: Money,
  tax: Money,
  total: Money,
  pricesIncludeTax: z.boolean(),
  roomCharges: z.array(z.object({ saleNumber: z.string().nullable(), amount: Money })),
  billedBefore: Money,
  paid: Money,
  deposits: Money,
  balance: Money,
});

export const HotelBillCorrectionSchema = z.object({
  id: IdSchema,
  kind: z.enum(["credit_note", "supplemental"]),
  folioId: IdSchema,
  originalSaleId: IdSchema,
  originalSaleNumber: z.string().nullable(),
  documentId: IdSchema,
  documentNumber: z.string().nullable(),
  amount: Money,
  reason: z.string(),
  createdAt: InstantSchema,
});

export const hotelBillingGetContract = defineRoute({
  id: "hotel.billing.get",
  method: "GET",
  path: "/api/v1/hotel/billing",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("billing"),
  tags: TAGS,
  summary: "The hotel's service charge and its folio tax map (the map is the platform's: read only here)",
  response: HotelBillingSchema,
});

export const hotelServiceChargeSaveContract = defineRoute({
  id: "hotel.billing.serviceCharge",
  method: "PUT",
  path: "/api/v1/hotel/billing/service-charge",
  auth: MEMBER,
  permission: "hotel.setup",
  rateLimit: write("billing"),
  tags: TAGS,
  body: z.object({ serviceChargePercent: decimalIn("money", { min: 0 }).optional(), serviceChargeOn: z.enum(HOTEL_SERVICE_CHARGE_SCOPES).optional() }),
  summary: "The shop's service charge: off, or a percent of the room's lines, of food and drink, or both (VAT on the total with it)",
  response: HotelBillingSchema,
});

export const folioPreviewContract = defineRoute({
  id: "hotel.folios.preview",
  method: "POST",
  path: "/api/v1/hotel/folios/:id/preview",
  auth: TILL,
  permission: FOLIO,
  rateLimit: read("folios"),
  tags: TAGS,
  params: IdParams,
  body: z.object({ discount: FolioDiscount }),
  summary: "Preview the folio's bill: its lines in their tax groups, the discount, VAT, service charge, deposits and what is due (no write)",
  description: "Confirm it with `hotel.folios.settle`, sending back `version`.",
  response: FolioBillPreviewSchema,
});

/** Posmic POS-096 (D-824), POS-181: the guest's bill as a document: every amount as the guest is charged it (lib/hotel/folio/guest-bill.ts). */
const GuestBillSchema = z.object({
  shop: z.object({ name: z.string(), phone: z.string().nullable(), address: z.string().nullable() }),
  currency: z.string(),
  number: z.string(),
  receipt: z.string().nullable().describe("The final sale's number; null while the bill is not made."),
  final: z.boolean(),
  taxNumber: z.string().nullable().describe("The shop's tax number with its name (Settings → Tax), when it has one."),
  payer: z.string(),
  stay: z.object({ booking: z.string(), arrival: z.string(), departure: z.string(), rooms: z.array(z.string()) }).nullable(),
  lines: z.array(z.object({ label: z.string(), qty: z.number(), amount: Money })),
  serviceCharge: z.object({ label: z.string(), amount: Money }).nullable(),
  discount: Money,
  tax: Money,
  pricesIncludeTax: z.boolean(),
  total: Money,
  roomCharges: z.array(z.object({ receipt: z.string().nullable(), label: z.string(), amount: Money })),
  payments: z.array(z.object({ kind: z.enum(["deposit", "payment", "refund"]), method: z.string().nullable(), amount: Money, at: InstantSchema })),
  balance: Money,
  printedAt: InstantSchema,
});

export const folioGuestBillContract = defineRoute({
  id: "hotel.folios.guestBill",
  method: "GET",
  path: "/api/v1/hotel/folios/:id/guest-bill",
  auth: TILL,
  permission: [...READERS],
  rateLimit: read("folios"),
  tags: TAGS,
  params: IdParams,
  summary: "The guest's bill to print: the bill so far, or the final one with its sale's number, VAT and payments",
  response: GuestBillSchema,
});

export const folioCreditNoteContract = defineRoute({
  id: "hotel.folios.creditNote",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/folios/:id/credit-notes",
  auth: MEMBER,
  permission: CORRECTIONS,
  rateLimit: write("folios"),
  tags: TAGS,
  params: IdParams,
  body: z.object({
    saleId: IdSchema.describe("The folio's final sale, or a POS sale charged to its room."),
    lines: z.array(z.object({ saleLineId: IdSchema, qty: decimalIn("quantity", { gt: 0 }).nullable().optional(), amount: decimalIn("money", { gt: 0 }).nullable().optional() })).max(100).nullable().optional(),
    amount: decimalIn("money", { gt: 0 }).nullable().optional().describe("Or an amount (tax included) taken off the bill's charges in order."),
    reason: z.string().trim().min(1).max(300),
    refundMethod: z.enum(["cash", "card", "bank", "bkash", "nagad", "manual", "store_credit"]),
    refundReference: NullableText(120),
    registerSessionId: IdSchema.nullable().optional(),
    requestKey: RequestKey,
  }),
  summary: "A credit note after the bill: a return of the final sale or of a POS sale charged to the room (tax, money back, stock once)",
  description: "Needs `hotel.folio` too. A folio not billed yet is 409 (take the line off instead).",
  response: HotelBillCorrectionSchema,
});

export const folioSupplementalContract = defineRoute({
  id: "hotel.folios.supplemental",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/folios/:id/supplemental-invoices",
  auth: MEMBER,
  permission: CORRECTIONS,
  rateLimit: write("folios"),
  tags: TAGS,
  params: IdParams,
  body: z.object({
    lines: z
      .array(z.object({ kind: z.enum(["extra", "damage", "adjustment", "fnb"]), description: z.string().trim().min(1).max(200), quantity: decimalIn("quantity").refine((value) => value > 0, "The quantity must be more than 0").optional(), unitPrice: decimalIn("money", { gt: 0 }) }))
      .min(1)
      .max(50),
    reason: z.string().trim().min(1).max(300),
    payments: z.array(z.object({ method: z.enum(HOTEL_DESK_TENDERS), amount: decimalIn("money", { gt: 0 }), reference: NullableText(120) })).max(10).optional(),
    payMethod: z.enum(HOTEL_DESK_TENDERS).nullable().optional().describe("Paid whole by this way (the server works out the total, tax included)."),
    onAccount: z.boolean().optional(),
    registerSessionId: IdSchema.nullable().optional(),
    registerId: IdSchema.nullable().optional(),
    requestKey: RequestKey,
  }),
  summary: "A supplemental invoice after the bill: a sale of its own for a charge found later, linked to the final bill",
  description: "Paid now (several ways together; cash into the desk's drawer) or put on the payer's account. Needs `hotel.folio` too.",
  response: HotelBillCorrectionSchema,
});

export const hotelFolioTaxGroupsContract = defineRoute({
  id: "hotel.billing.taxGroups", method: "GET", path: "/api/v1/hotel/billing/tax-groups", auth: MEMBER,
  permission: "settings.tax", tags: ["hotel"], summary: "Tax groups available for folio billing",
  response: z.object({ groups: z.array(z.object({ id: IdSchema, name: z.string() })) }),
});

export const hotelFolioTaxMapContract = defineRoute({
  id: "hotel.billing.taxMap", method: "PUT", path: "/api/v1/hotel/billing/tax-map", auth: MEMBER,
  permission: "settings.tax", tags: ["hotel"], summary: "Assign tax groups to folio charges",
  body: z.object({ map: z.partialRecord(z.enum(HOTEL_FOLIO_TAX_KEYS), z.union([IdSchema, z.literal("none")]).nullable()) }), response: HotelBillingSchema,
});

export const HOTEL_BILLING_CONTRACTS = [hotelFolioTaxGroupsContract, hotelFolioTaxMapContract, hotelBillingGetContract, hotelServiceChargeSaveContract, folioPreviewContract, folioGuestBillContract, folioCreditNoteContract, folioSupplementalContract] as const;
