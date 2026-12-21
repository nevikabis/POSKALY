import * as z from "zod";
import { defineRoute } from "@/lib/contracts/wave2/route";
import { IdSchema, InstantSchema, Money, MoneyIn, Quantity, QuantityIn, Rate, RateIn } from "./common";

/**
 * BT W3 Wholesale (D-765; docs/business-types/04-wholesale.md "Free goods & scheme settlement"): supplier schemes, one API
 * module (`wholesale-schemes`), the type-only feature `wholesale.schemes` (CONTRACT_FEATURES `wholesaleSchemes.`: another
 * business type is answered 403 MODULE_DISABLED, and core refuses too):
 *
 * - `wholesaleSchemes.list|get|create|close`: a supplier's buy X get Y free or rate over a period with its funding share;
 *   the till gives it through the offer it owns (stacked on the shop's own offers).
 * - `wholesaleSchemes.claims.*`: claims per supplier and period of what the sales accrued (net of returns), and what the
 *   supplier gave back on one, in part or whole: money into a cash or bank account, or goods into stock.
 * - `wholesaleSchemes.report`: per scheme, given, accrued, claimed, recovered, outstanding.
 *
 * Money, quantities and rates leave as decimal strings. Another business's scheme or claim is 404.
 */

const MEMBER = ["member"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const read = (action: string) => ({ action: `wholesaleSchemes:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `wholesaleSchemes:${action}:write`, preset: "moderate" as const });

export const SUPPLIER_SCHEME_KIND_VALUES = ["free_goods", "rate"] as const;
export const SUPPLIER_SCHEME_STATUS_VALUES = ["active", "ended", "cancelled"] as const;
export const SUPPLIER_SCHEME_CLAIM_STATUS_VALUES = ["open", "partly_settled", "settled", "cancelled"] as const;

export const SupplierSchemeSchema = z.object({
  id: IdSchema,
  name: z.string(),
  supplier: z.object({ id: IdSchema, name: z.string() }),
  kind: z.enum(SUPPLIER_SCHEME_KIND_VALUES),
  buyQty: Quantity.nullable(),
  getQty: Quantity.nullable(),
  ratePercent: Rate.nullable(),
  supplierSharePercent: Rate,
  shopSharePercent: Rate,
  startsOn: Day,
  endsOn: Day,
  status: z.enum(SUPPLIER_SCHEME_STATUS_VALUES),
  promotionId: IdSchema.nullable().describe("The offer the till gives the scheme by."),
  products: z.array(z.object({ id: IdSchema, name: z.string() })),
  note: z.string().nullable(),
  createdAt: InstantSchema,
});

const ClaimHeader = {
  id: IdSchema,
  number: z.string(),
  supplier: z.object({ id: IdSchema, name: z.string() }),
  fromDay: Day,
  toDay: Day,
  amount: Money,
  recoveredAmount: Money,
  outstanding: Money,
  status: z.enum(SUPPLIER_SCHEME_CLAIM_STATUS_VALUES),
  note: z.string().nullable(),
  createdBy: z.string().nullable(),
  createdAt: InstantSchema,
};

export const SupplierSchemeClaimSchema = z.object({
  ...ClaimHeader,
  entries: z.array(z.object({ id: IdSchema, schemeId: IdSchema, schemeName: z.string(), kind: z.enum(["accrual", "reversal"]), saleNumber: z.string(), day: Day, freeQty: Quantity, amount: Money })),
  settlements: z.array(
    z.object({
      id: IdSchema,
      kind: z.enum(["money", "goods"]),
      amount: Money,
      at: InstantSchema,
      accountId: IdSchema.nullable(),
      productId: IdSchema.nullable(),
      qty: Quantity.nullable(),
      locationId: IdSchema.nullable(),
      adjustmentId: IdSchema.nullable(),
      reference: z.string().nullable(),
      by: z.string().nullable(),
    }),
  ),
});

const ReportFigures = { freeQty: Quantity, givenValue: Money, accrued: Money, claimed: Money, recovered: Money, outstanding: Money, unclaimed: Money };

export const wholesaleSchemesListContract = defineRoute({
  id: "wholesaleSchemes.list",
  method: "GET",
  path: "/api/v1/wholesale-schemes",
  auth: MEMBER,
  permission: "purchasing.view",
  rateLimit: read("list"),
  tags: ["wholesale-schemes"],
  querystring: z.object({ supplierId: IdSchema.optional(), status: z.enum([...SUPPLIER_SCHEME_STATUS_VALUES, "all"]).optional() }),
  summary: "Supplier schemes, newest period first",
  response: z.object({ schemes: z.array(SupplierSchemeSchema) }),
});

export const wholesaleSchemesGetContract = defineRoute({
  id: "wholesaleSchemes.get",
  method: "GET",
  path: "/api/v1/wholesale-schemes/:id",
  auth: MEMBER,
  permission: "purchasing.view",
  rateLimit: read("get"),
  tags: ["wholesale-schemes"],
  params: z.object({ id: IdSchema }),
  summary: "One supplier scheme",
  response: SupplierSchemeSchema,
});

export const wholesaleSchemesCreateContract = defineRoute({
  id: "wholesaleSchemes.create",
  method: "POST",
  path: "/api/v1/wholesale-schemes",
  auth: MEMBER,
  permission: "purchasing.approve",
  rateLimit: write("create"),
  tags: ["wholesale-schemes"],
  body: z.object({
    name: z.string().trim().min(1).max(120),
    supplierId: IdSchema,
    kind: z.enum(SUPPLIER_SCHEME_KIND_VALUES),
    buyQty: QuantityIn.nullable().optional(),
    getQty: QuantityIn.nullable().optional(),
    ratePercent: RateIn.nullable().optional(),
    supplierSharePercent: RateIn,
    startsOn: Day,
    endsOn: Day,
    productIds: z.array(IdSchema).min(1).max(200),
    note: z.string().max(500).nullable().optional(),
  }),
  summary: "Make a supplier scheme and the offer the till gives it by",
  description: "Buy X get Y free, or a rate off the price; the supplier's share of it is owed back (free goods at cost). 400 while offers are switched off (Settings → Marketing).",
  response: SupplierSchemeSchema,
});

export const wholesaleSchemesCloseContract = defineRoute({
  id: "wholesaleSchemes.close",
  method: "POST",
  path: "/api/v1/wholesale-schemes/:id/close",
  auth: MEMBER,
  permission: "purchasing.approve",
  rateLimit: write("close"),
  tags: ["wholesale-schemes"],
  params: z.object({ id: IdSchema }),
  body: z.object({ to: z.enum(["ended", "cancelled"]), note: z.string().max(500).nullable().optional() }),
  summary: "End a scheme early or cancel it; its offer stops at once",
  description: "What was already given stays accrued and claimable. 409 once it is not active.",
  response: SupplierSchemeSchema,
});

export const wholesaleSchemesClaimsListContract = defineRoute({
  id: "wholesaleSchemes.claims.list",
  method: "GET",
  path: "/api/v1/wholesale-schemes/claims",
  auth: MEMBER,
  permission: "purchasing.view",
  rateLimit: read("claims"),
  tags: ["wholesale-schemes"],
  querystring: z.object({ supplierId: IdSchema.optional(), status: z.enum([...SUPPLIER_SCHEME_CLAIM_STATUS_VALUES, "all", "open_any"]).optional() }),
  summary: "Scheme claims, newest first",
  response: z.object({ claims: z.array(z.object(ClaimHeader)) }),
});

export const wholesaleSchemesClaimGetContract = defineRoute({
  id: "wholesaleSchemes.claims.get",
  method: "GET",
  path: "/api/v1/wholesale-schemes/claims/:id",
  auth: MEMBER,
  permission: "purchasing.view",
  rateLimit: read("claims"),
  tags: ["wholesale-schemes"],
  params: z.object({ id: IdSchema }),
  summary: "One scheme claim with its entries and settlements",
  response: SupplierSchemeClaimSchema,
});

export const wholesaleSchemesClaimCreateContract = defineRoute({
  id: "wholesaleSchemes.claims.create",
  method: "POST",
  path: "/api/v1/wholesale-schemes/claims",
  auth: MEMBER,
  permission: "purchasing.pay",
  rateLimit: write("claims"),
  tags: ["wholesale-schemes"],
  body: z.object({ supplierId: IdSchema, fromDay: Day, toDay: Day, note: z.string().max(500).nullable().optional(), requestKey: z.string().max(100).optional() }),
  summary: "Claim a supplier's unclaimed scheme entries within a period",
  description: "One claim of every accrual and return reversal not yet claimed. 400 when they come to nothing. A repeated request key returns the first claim.",
  response: SupplierSchemeClaimSchema,
});

export const wholesaleSchemesClaimCancelContract = defineRoute({
  id: "wholesaleSchemes.claims.cancel",
  method: "POST",
  path: "/api/v1/wholesale-schemes/claims/:id/cancel",
  auth: MEMBER,
  permission: "purchasing.pay",
  rateLimit: write("claims"),
  tags: ["wholesale-schemes"],
  params: z.object({ id: IdSchema }),
  body: z.object({ note: z.string().max(500).nullable().optional() }),
  summary: "Cancel a claim nothing was recovered on; its entries are free again",
  response: SupplierSchemeClaimSchema,
});

export const wholesaleSchemesClaimSettleContract = defineRoute({
  id: "wholesaleSchemes.claims.settle",
  method: "POST",
  path: "/api/v1/wholesale-schemes/claims/:id/settlements",
  auth: MEMBER,
  permission: "purchasing.pay",
  rateLimit: write("settle"),
  tags: ["wholesale-schemes"],
  params: z.object({ id: IdSchema }),
  body: z.discriminatedUnion("kind", [
    z.object({
      kind: z.literal("money"),
      amount: MoneyIn,
      locationId: IdSchema,
      accountId: IdSchema.optional(),
      method: z.string().max(30).optional(),
      reference: z.string().max(120).optional(),
      receivedAt: InstantSchema.optional(),
      note: z.string().max(500).optional(),
      requestKey: z.string().max(100).optional(),
    }),
    z.object({
      kind: z.literal("goods"),
      amount: MoneyIn,
      locationId: IdSchema,
      productId: IdSchema,
      variantId: IdSchema.nullable().optional(),
      qty: QuantityIn,
      reference: z.string().max(120).optional(),
      note: z.string().max(500).optional(),
      requestKey: z.string().max(100).optional(),
    }),
  ]),
  summary: "Record what the supplier gave back on a claim: money or goods, in part or whole",
  description: "At most what is left on the claim. Money comes into a cash or bank account; goods into stock at the branch (a stock adjustment). 409 on a cancelled claim.",
  response: SupplierSchemeClaimSchema,
});

export const wholesaleSchemesReportContract = defineRoute({
  id: "wholesaleSchemes.report",
  method: "GET",
  path: "/api/v1/wholesale-schemes/report",
  auth: MEMBER,
  permission: "purchasing.view",
  rateLimit: read("report"),
  tags: ["wholesale-schemes"],
  querystring: z.object({ supplierId: IdSchema.optional(), fromDay: Day.optional(), toDay: Day.optional() }),
  summary: "The scheme report: given, accrued, claimed, recovered and outstanding per scheme",
  response: z.object({
    currency: z.string(),
    rows: z.array(z.object({ schemeId: IdSchema, schemeName: z.string(), supplierId: IdSchema, supplierName: z.string(), status: z.string(), ...ReportFigures })),
    totals: z.object(ReportFigures),
  }),
});

export const WHOLESALE_SCHEMES_CONTRACTS = [
  wholesaleSchemesListContract,
  wholesaleSchemesReportContract,
  wholesaleSchemesClaimsListContract,
  wholesaleSchemesClaimGetContract,
  wholesaleSchemesClaimCreateContract,
  wholesaleSchemesClaimCancelContract,
  wholesaleSchemesClaimSettleContract,
  wholesaleSchemesGetContract,
  wholesaleSchemesCreateContract,
  wholesaleSchemesCloseContract,
] as const;
