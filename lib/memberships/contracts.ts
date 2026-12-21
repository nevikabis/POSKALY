import * as z from "zod";
import { component } from "@/lib/port-shims/contracts";
import { defineRoute } from "@/lib/port-shims/contracts";
import { decimalIn, IdSchema, InstantSchema, listPage, listQuery, Money, Rate } from "@/lib/port-shims/contracts";

/**
 * CG3 W3-T6 (G8.4, G13.1; Q46, D-526): memberships and prepaid packages (packages/core/src/memberships/*).
 *
 * Plans (what the shop sells): `membershipPlans.*`, read with `memberships.view`, written with `memberships.manage`. A plan is a
 * package (items with uses, an expiry) or a membership (a period, member benefits, items included each period), sold as a
 * service product the plan makes. Holdings (what customers own): `memberships.holdings*`, read with `memberships.view`;
 * `extend`, `pause`, `resume`, `cancel` and `remind` need `memberships.manage`. A customer's own holdings
 * (`memberships.ofCustomer`) are read with `memberships.view` or `memberships.sell` (the till's sheet, a booking's package
 * row, the customer's card). Using a package happens with a sale (the sale line carries the package's id), not through a
 * route of its own.
 *
 * Plan feature `memberships` gates every route here (the join maps the route ids in `features.ts`).
 */

const MEMBER = ["member"] as const;
const PLAN_READ = { auth: MEMBER, permission: "memberships.view", rateLimit: { action: "memberships:read", preset: "browse" }, tags: ["memberships"] } as const;
const PLAN_WRITE = { auth: MEMBER, permission: "memberships.manage", rateLimit: { action: "memberships:write", preset: "moderate" }, idempotency: "optional", tags: ["memberships"] } as const;
const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");

const Kind = z.enum(["package", "membership"]);
const BenefitKind = z.enum(["none", "price_list", "discount"]);
const DiscountScope = z.enum(["services", "categories", "everything"]);
const HoldingState = z.enum(["active", "ending_soon", "paused", "used_up", "expired", "cancelled"]);
const Version = z.number().int().min(1).nullable().optional().describe("The `version` read: a write since answers 412.");

export const PlanItemSchema = component(
  "MembershipPlanItem",
  z.object({
    productId: IdSchema,
    variantId: IdSchema.nullable(),
    name: z.string(),
    uses: z.number().int(),
    price: Money.describe("One use at its full price."),
  }),
  "An item a plan covers (CG3 W3-T6).",
);

export const MembershipPlanSchema = component(
  "MembershipPlan",
  z.object({
    id: IdSchema,
    kind: Kind,
    name: z.string(),
    description: z.string().nullable(),
    productId: IdSchema.nullable().describe("The service product the plan is sold as."),
    sku: z.string().nullable(),
    price: Money,
    isOnSale: z.boolean(),
    sellInPortal: z.boolean(),
    version: z.number().int(),
    items: z.array(PlanItemSchema).describe("A package: what it covers. A membership: what it includes each period."),
    totalUses: z.number().int(),
    validMonths: z.number().int().nullable().describe("A package: months after purchase; null never expires."),
    validDays: z.number().int().nullable().describe("A package: days after purchase instead (a day pass: 1)."),
    categoryId: IdSchema.nullable().describe("The category the plan's product is filed under."),
    lengthMonths: z.number().int().nullable().describe("A membership: the period in months."),
    benefitKind: BenefitKind.nullable(),
    priceListId: IdSchema.nullable(),
    priceListName: z.string().nullable(),
    discountPercent: Rate.nullable(),
    discountScope: DiscountScope.nullable(),
    discountCategoryIds: z.array(IdSchema),
    pointsMultiplier: Rate,
    remindDaysBefore: z.number().int().nullable(),
    fullPrice: Money.describe("A package: its items at full price."),
    visitPrice: Money.describe("A package: what one use costs on the plan."),
    savingPercent: Rate.describe("A package: the saving against full price, percent."),
    holders: z.number().int(),
    soldCount: z.number().int().describe("Plans sold in all; above 0 the kind cannot change."),
    soldThisMonth: Money,
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
  }),
  "A package or membership the shop sells (CG3 W3-T6).",
);

const ItemInput = z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), uses: z.number().int().min(1).max(1000) });

const PlanBody = z.object({
  kind: Kind,
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().max(500).nullable().optional(),
  price: decimalIn("money", { min: 0 }),
  taxGroupId: IdSchema.nullable().optional(),
  items: z.array(ItemInput).max(30).optional().describe("A package: what it covers."),
  validMonths: z.number().int().min(1).max(120).nullable().optional().describe("A package: null never expires."),
  validDays: z.number().int().min(1).max(3650).nullable().optional().describe("A package: days after purchase instead of months (a day pass: 1)."),
  categoryId: IdSchema.nullable().optional().describe("The category the plan's product is filed under."),
  lengthMonths: z.number().int().min(1).max(120).optional().describe("A membership: the period."),
  benefitKind: BenefitKind.optional(),
  priceListId: IdSchema.nullable().optional(),
  discountPercent: decimalIn("rate", { gt: 0, max: 100 }).nullable().optional(),
  discountScope: DiscountScope.nullable().optional(),
  discountCategoryIds: z.array(IdSchema).max(100).optional(),
  pointsMultiplier: decimalIn("rate", { min: 1, max: 10 }).optional(),
  includedItems: z.array(ItemInput).max(30).optional().describe("A membership: items included each period."),
  remindDaysBefore: z.number().int().min(1).max(365).nullable().optional(),
  isOnSale: z.boolean().optional(),
  sellInPortal: z.boolean().optional(),
  version: Version,
});

export const HoldingItemSchema = z.object({ productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), uses: z.number().int(), used: z.number().int(), left: z.number().int() });

export const MemberBenefitsSchema = z.object({
  benefitKind: BenefitKind,
  priceListId: IdSchema.nullable(),
  discountPercent: Rate.nullable(),
  discountScope: DiscountScope.nullable(),
  discountCategoryIds: z.array(IdSchema),
  pointsMultiplier: Rate,
});

export const HoldingSchema = component(
  "MembershipHolding",
  z.object({
    id: IdSchema,
    kind: Kind,
    planId: IdSchema.nullable(),
    planName: z.string(),
    customerId: IdSchema,
    customerName: z.string(),
    status: z.string(),
    state: HoldingState.describe("`ending_soon` is worked out from the end date (14 days)."),
    startsOn: Day,
    endsOn: Day.nullable(),
    left: z.number().int().describe("A package: uses left."),
    total: z.number().int(),
    used: z.number().int(),
    value: Money.describe("What the customer paid, net of tax."),
    valueLeft: Money.describe("A package: what the uses left are worth."),
    saleId: IdSchema,
    saleNumber: z.string(),
    locationId: IdSchema,
    locationName: z.string().nullable(),
    boughtAt: InstantSchema,
    items: z.array(HoldingItemSchema),
    benefits: MemberBenefitsSchema.nullable(),
    savedTotal: Money,
    pointsEarned: z.number().int(),
    visitsThisPeriod: z.number().int(),
  }),
  "A customer's package or membership (CG3 W3-T6).",
);

const UseSchema = z.object({
  id: IdSchema,
  at: InstantSchema,
  kind: z.enum(["use", "give_back"]),
  itemName: z.string(),
  uses: z.number().int(),
  saleId: IdSchema.nullable(),
  saleNumber: z.string().nullable(),
  appointmentId: IdSchema.nullable(),
  byName: z.string().nullable(),
  leftAfter: z.number().int(),
});

const EventSchema = z.object({
  id: IdSchema,
  at: InstantSchema,
  kind: z.enum(["bought", "used", "given_back", "extended", "paused", "resumed", "cancelled", "expired", "reminded"]),
  summary: z.string(),
  reason: z.string().nullable(),
  byName: z.string().nullable(),
});

export const HoldingDetailSchema = component(
  "MembershipHoldingDetail",
  HoldingSchema.extend({ uses: z.array(UseSchema), history: z.array(EventSchema) }),
  "A holding with every use and its history (CG3 W3-T6).",
);

const CustomerHoldingSchema = HoldingSchema.extend({ coversItem: z.boolean().describe("When asked with `productId`: it covers that item and has a use left.") });

const REFUSALS = "409 `CONFLICT` with `details.membershipRefusal`: `kind_locked`, `not_extendable`, `never_expires`, `not_pausable`, `not_active`, `not_paused`, `cancelled`, `not_covered`, `plan_used`.";

export const membershipPlanListContract = defineRoute({
  id: "membershipPlans.list",
  method: "GET",
  path: "/api/v1/membership-plans",
  ...PLAN_READ,
  querystring: listQuery({ kind: Kind.optional(), status: z.enum(["on_sale", "off_sale"]).optional(), search: z.string().trim().max(200).optional() }),
  summary: "The plans the shop sells, the latest changed first",
  response: listPage(MembershipPlanSchema),
});

export const membershipPlanGetContract = defineRoute({
  id: "membershipPlans.get",
  method: "GET",
  path: "/api/v1/membership-plans/:id",
  ...PLAN_READ,
  params: IdParams,
  summary: "A plan",
  response: MembershipPlanSchema,
});

export const membershipPlanCreateContract = defineRoute({
  id: "membershipPlans.create",
  method: "POST",
  path: "/api/v1/membership-plans",
  ...PLAN_WRITE,
  status: 201,
  body: PlanBody,
  summary: "Make a package or a membership (and the service product it is sold as)",
  description: "Refused: a name already used, a package with no items, an item that is a gift card, a membership with no period, a benefit that is not complete.",
  response: MembershipPlanSchema,
});

export const membershipPlanUpdateContract = defineRoute({
  id: "membershipPlans.update",
  method: "PUT",
  path: "/api/v1/membership-plans/:id",
  ...PLAN_WRITE,
  params: IdParams,
  body: PlanBody,
  summary: "Save a plan (new sales only)",
  description: `Customers who hold it keep what they bought. The kind cannot change. 412 when it changed since read. ${REFUSALS}`,
  response: MembershipPlanSchema,
});

export const membershipPlanSaleContract = defineRoute({
  id: "membershipPlans.sale",
  method: "POST",
  path: "/api/v1/membership-plans/:id/sale",
  ...PLAN_WRITE,
  params: IdParams,
  body: z.object({ isOnSale: z.boolean().optional(), sellInPortal: z.boolean().optional(), version: Version }),
  summary: "Put a plan on or off sale, in or out of the portal",
  description: "A plan is never deleted.",
  response: MembershipPlanSchema,
});

export const holdingListContract = defineRoute({
  id: "memberships.holdings",
  method: "GET",
  path: "/api/v1/memberships/holdings",
  ...PLAN_READ,
  querystring: listQuery({
    tab: z.enum(["holders", "ending_soon"]).default("holders"),
    kind: Kind.optional(),
    status: z.string().trim().max(20).optional(),
    planId: IdSchema.optional(),
    customerId: IdSchema.optional(),
    search: z.string().trim().max(200).optional(),
  }),
  summary: "What customers hold, the latest bought first (Ending soon: the soonest ending first)",
  description: "`endingSoon` counts the holdings ending within 30 days.",
  response: listPage(HoldingSchema, { endingSoon: z.number().int() }),
});

export const holdingGetContract = defineRoute({
  id: "memberships.holding",
  method: "GET",
  path: "/api/v1/memberships/holdings/:id",
  ...PLAN_READ,
  params: IdParams,
  summary: "A customer's package or membership with every use and its history",
  response: HoldingDetailSchema,
});

export const holdingExtendContract = defineRoute({
  id: "memberships.extend",
  method: "POST",
  path: "/api/v1/memberships/holdings/:id/extend",
  ...PLAN_WRITE,
  params: IdParams,
  body: z.object({ endsOn: Day.nullable().optional(), days: z.number().int().min(1).max(3650).nullable().optional(), reason: z.string().trim().min(1).max(500) }),
  summary: "Extend the end date (a new date or more days), with a reason",
  description: `Not for a used-up or cancelled one, nor a package that never expires. ${REFUSALS}`,
  response: HoldingDetailSchema,
});

export const holdingPauseContract = defineRoute({
  id: "memberships.pause",
  method: "POST",
  path: "/api/v1/memberships/holdings/:id/pause",
  ...PLAN_WRITE,
  params: IdParams,
  body: z
    .object({
      until: Day.nullable().optional().describe("Gym & Club fixes (C14): the last paused day; it resumes by itself the day after. Absent: until resumed."),
      reason: z.string().trim().max(500).nullable().optional(),
    })
    .optional(),
  summary: "Pause a membership",
  description: REFUSALS,
  response: HoldingDetailSchema,
});

export const holdingResumeContract = defineRoute({
  id: "memberships.resume",
  method: "POST",
  path: "/api/v1/memberships/holdings/:id/resume",
  ...PLAN_WRITE,
  params: IdParams,
  summary: "Resume a paused membership (its end moves by the days it was paused)",
  description: REFUSALS,
  response: HoldingDetailSchema,
});

export const holdingCancelContract = defineRoute({
  id: "memberships.cancel",
  method: "POST",
  path: "/api/v1/memberships/holdings/:id/cancel",
  ...PLAN_WRITE,
  params: IdParams,
  body: z.object({ reason: z.string().trim().min(1).max(500), refunded: z.boolean().optional().describe("The money went back through a till return of its line.") }),
  summary: "Cancel a package or a membership",
  description: `A refund is a till return of the plan's line; without one the customer forfeits what is left and a package's unused value becomes revenue. ${REFUSALS}`,
  response: HoldingDetailSchema,
});

export const holdingRemindContract = defineRoute({
  id: "memberships.remind",
  method: "POST",
  path: "/api/v1/memberships/holdings/remind",
  ...PLAN_WRITE,
  body: z.object({ ids: z.array(IdSchema).min(1).max(200) }),
  summary: "Send the end reminder to the holdings chosen",
  description:
    "P3D (D-672): queues the \"Membership or package ending soon\" notice for each holding (every channel the customer has, through the notice switch, " +
    "the branch's words and the customer's consent; once per holding and business day) and marks it reminded in the same transaction. " +
    "`skipped` counts the holdings not reminded: no phone, email or linked Telegram, the notice switched off, reminded already today, not active.",
  response: z.object({
    marked: z.number().int(),
    queued: z.number().int(),
    skipped: z.object({ noContact: z.number().int(), switchedOff: z.number().int(), remindedToday: z.number().int(), notActive: z.number().int() }),
  }),
});

export const customerHoldingsContract = defineRoute({
  id: "memberships.ofCustomer",
  method: "GET",
  path: "/api/v1/customers/:id/memberships",
  auth: ["member", "operator"] as const, // CG3 W4-J2: the Android till reads a customer's holdings with the cashier's device token
  permission: ["memberships.view", "memberships.sell"],
  rateLimit: { action: "memberships:read", preset: "browse" },
  tags: ["memberships"],
  params: IdParams,
  querystring: z.object({
    productId: IdSchema.optional().describe("Mark the holdings that cover this item."),
    variantId: IdSchema.optional(),
    uses: z.coerce.number().int().min(1).max(1000).optional(),
    includeEnded: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
  }),
  summary: "What one customer holds (the till's sheet, a booking, the customer's card)",
  description: "Live holdings by default (active or paused, the one ending first first); `includeEnded` adds the rest.",
  response: z.object({ holdings: z.array(CustomerHoldingSchema) }),
});

export const MEMBERSHIPS_CONTRACTS = [
  membershipPlanListContract,
  membershipPlanGetContract,
  membershipPlanCreateContract,
  membershipPlanUpdateContract,
  membershipPlanSaleContract,
  holdingListContract,
  holdingRemindContract,
  holdingGetContract,
  holdingExtendContract,
  holdingPauseContract,
  holdingResumeContract,
  holdingCancelContract,
  customerHoldingsContract,
] as const;
