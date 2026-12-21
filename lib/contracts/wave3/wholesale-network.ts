import * as z from "zod";
import { defineRoute } from "@/lib/contracts/wave2/route";
import { IdSchema, InstantSchema, Money, Quantity, QuantityIn } from "./common";

/**
 * BT W1 Wholesale (D-763; docs/business-types/04-wholesale.md "Customer type & terms", "Territory & area", "Dealer/
 * distributor offers", "Customer MOQ"). One API module (`wholesale-network`):
 *
 * - `wholesaleNetwork.*` (the type-only feature `wholesale.network`, CONTRACT_FEATURES; another type is 403
 *   MODULE_DISABLED): territories and areas with their reps, a customer's place (parent Dealer/Distributor, area, rep), the
 *   customer list by trade type / territory / area / rep / parent, the sales orders by the same, an offer kept to some
 *   trades or territories, and sales and gross profit by dealer, distributor, territory, area or rep.
 * - `moq.*` (the shared switch Settings → Inventory "Customer minimum order"; every type): a product's minimum order and
 *   pack per everyone, trade or customer; the check a screen asks before sending; an override (`sales.moq_override` and a
 *   reason); the offline sales flagged under the minimum. A write while the switch is off is 400.
 *
 * Money and quantities go out as decimal strings.
 */

const MEMBER = ["member"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const TradeKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
const StaffId = z.string().min(1).max(64);
export const NETWORK_REPORT_GROUP_VALUES = ["dealer", "distributor", "territory", "area", "rep"] as const;
export const MOQ_DOCUMENT_VALUES = ["quotation", "sales_order", "sale"] as const;

const read = (action: string) => ({ action: `wholesaleNetwork:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `wholesaleNetwork:${action}:write`, preset: "moderate" as const });
const moqRead = (action: string) => ({ action: `moq:${action}:read`, preset: "browse" as const });
const moqWrite = (action: string) => ({ action: `moq:${action}:write`, preset: "moderate" as const });
const NETWORK = { auth: MEMBER, tags: ["wholesale-network"] } as const;
const MOQ = { auth: MEMBER, tags: ["moq"] } as const;

const AreaSchema = z.object({ id: IdSchema, territoryId: IdSchema, name: z.string(), repId: z.string().nullable(), repName: z.string().nullable(), status: z.enum(["active", "closed"]), customers: z.number().int() });
const TerritorySchema = z.object({ id: IdSchema, name: z.string(), code: z.string().nullable(), repId: z.string().nullable(), repName: z.string().nullable(), status: z.enum(["active", "closed"]), areas: z.array(AreaSchema) });
export const CustomerPlaceSchema = z.object({
  customerId: IdSchema,
  name: z.string(),
  tradeType: z.string().nullable(),
  tradeLabel: z.string().nullable(),
  parentId: IdSchema.nullable(),
  parentName: z.string().nullable(),
  areaId: IdSchema.nullable(),
  areaName: z.string().nullable(),
  territoryId: IdSchema.nullable(),
  territoryName: z.string().nullable(),
  repId: z.string().nullable().describe("The customer's own rep, else the area's, else the territory's."),
  repName: z.string().nullable(),
  ownRepId: z.string().nullable(),
  children: z.number().int(),
});
const NetworkFilterQuery = z.object({
  tradeType: TradeKey.optional(),
  territoryId: IdSchema.optional(),
  areaId: IdSchema.optional(),
  repId: StaffId.optional(),
  parentId: IdSchema.optional(),
  search: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
});
const Created = z.object({ id: IdSchema });

export const networkTerritoriesListContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.territories.list",
  method: "GET",
  path: "/api/v1/wholesale-network/territories",
  permission: "customers.view",
  rateLimit: read("territories"),
  querystring: z.object({ includeClosed: z.enum(["true", "false"]).optional() }),
  summary: "Every sales territory with its areas, reps and the customers in each area",
  response: z.object({ territories: z.array(TerritorySchema) }),
});

export const networkTerritoryCreateContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.territories.create",
  method: "POST",
  path: "/api/v1/wholesale-network/territories",
  permission: "customers.edit",
  rateLimit: write("territories"),
  body: z.object({ name: z.string().min(1).max(120), code: z.string().max(30).nullable().optional(), repId: StaffId.nullable().optional() }),
  status: 201,
  summary: "Add a sales territory",
  description: "409 when an open territory has the name. Audited.",
  response: Created,
});

export const networkTerritoryUpdateContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.territories.update",
  method: "PATCH",
  path: "/api/v1/wholesale-network/territories/:id",
  permission: "customers.edit",
  rateLimit: write("territories"),
  params: z.object({ id: IdSchema }),
  body: z.object({ name: z.string().min(1).max(120).optional(), code: z.string().max(30).nullable().optional(), repId: StaffId.nullable().optional(), status: z.enum(["active", "closed"]).optional() }),
  summary: "Rename a territory, change its code or rep, or close it",
  description: "Closing closes its open areas; 409 while customers are in them. Audited.",
  response: Created,
});

export const networkAreaCreateContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.areas.create",
  method: "POST",
  path: "/api/v1/wholesale-network/areas",
  permission: "customers.edit",
  rateLimit: write("areas"),
  body: z.object({ territoryId: IdSchema, name: z.string().min(1).max(120), repId: StaffId.nullable().optional() }),
  status: 201,
  summary: "Add an area to an open territory",
  response: Created,
});

export const networkAreaUpdateContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.areas.update",
  method: "PATCH",
  path: "/api/v1/wholesale-network/areas/:id",
  permission: "customers.edit",
  rateLimit: write("areas"),
  params: z.object({ id: IdSchema }),
  body: z.object({ name: z.string().min(1).max(120).optional(), repId: StaffId.nullable().optional(), status: z.enum(["active", "closed"]).optional() }),
  summary: "Rename an area, change its rep, or close it (409 while customers are in it)",
  response: Created,
});

export const networkPickersContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.pickers",
  method: "GET",
  path: "/api/v1/wholesale-network/pickers",
  permission: "customers.view",
  rateLimit: read("pickers"),
  summary: "The reps (active staff) and the customers that may be a parent (Dealers and Distributors)",
  response: z.object({ reps: z.array(z.object({ id: z.string(), name: z.string() })), parents: z.array(z.object({ id: IdSchema, name: z.string(), tradeType: z.string() })) }),
});

export const networkCustomersListContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.customers.list",
  method: "GET",
  path: "/api/v1/wholesale-network/customers",
  permission: "customers.view",
  rateLimit: read("customers"),
  querystring: NetworkFilterQuery,
  summary: "Customers by trade type, territory, area, rep, parent and words, with their place",
  response: z.object({ customers: z.array(CustomerPlaceSchema) }),
});

export const networkCustomerGetContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.customers.get",
  method: "GET",
  path: "/api/v1/wholesale-network/customers/:customerId",
  permission: "customers.view",
  rateLimit: read("customers"),
  params: z.object({ customerId: IdSchema }),
  summary: "A customer's place in the dealer network",
  response: CustomerPlaceSchema,
});

export const networkCustomerSetContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.customers.set",
  method: "PUT",
  path: "/api/v1/wholesale-network/customers/:customerId",
  permission: "customers.edit",
  rateLimit: write("customers"),
  params: z.object({ customerId: IdSchema }),
  body: z.object({ parentId: IdSchema.nullable().optional(), areaId: IdSchema.nullable().optional(), repId: StaffId.nullable().optional() }),
  summary: "Set a customer's parent Dealer/Distributor, area and own rep",
  description: "400 when the parent's trade may not hold the customer's, or the network would loop. Audited.",
  response: CustomerPlaceSchema,
});

export const networkOrdersListContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.orders.list",
  method: "GET",
  path: "/api/v1/wholesale-network/orders",
  permission: "sales_orders.view",
  rateLimit: read("orders"),
  querystring: NetworkFilterQuery.extend({ status: z.string().max(30).optional(), locationId: IdSchema.optional() }),
  summary: "Sales orders of the customers a network filter names, newest first",
  response: z.object({ orders: z.array(z.object({ id: IdSchema, number: z.string(), status: z.string(), customerId: IdSchema, customerName: z.string(), total: Money, createdAt: InstantSchema })) }),
});

const OfferTermsSchema = z.object({ promotionId: IdSchema, promotionName: z.string(), tradeTypes: z.array(z.object({ key: z.string(), label: z.string() })), territories: z.array(z.object({ id: z.string(), name: z.string() })) });

export const networkOffersListContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.offers.list",
  method: "GET",
  path: "/api/v1/wholesale-network/offers",
  permission: "marketing.promotions",
  rateLimit: read("offers"),
  summary: "The offers kept to some trade types or territories",
  response: z.object({ offers: z.array(OfferTermsSchema) }),
});

export const networkOfferSaveContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.offers.save",
  method: "PUT",
  path: "/api/v1/wholesale-network/offers/:promotionId",
  permission: "marketing.promotions",
  rateLimit: write("offers"),
  params: z.object({ promotionId: IdSchema }),
  body: z.object({ tradeTypes: z.array(TradeKey).max(20), territoryIds: z.array(IdSchema).max(200) }),
  summary: "Keep an automatic offer to some trade types and/or territories (both empty: everyone)",
  response: OfferTermsSchema,
});

export const networkReportContract = defineRoute({
  ...NETWORK,
  id: "wholesaleNetwork.report",
  method: "GET",
  path: "/api/v1/wholesale-network/report",
  permission: ["reports.sales", "sales.view"],
  rateLimit: read("report"),
  querystring: z.object({ by: z.enum(NETWORK_REPORT_GROUP_VALUES), fromDay: Day, toDay: Day, locationId: IdSchema.optional(), territoryId: IdSchema.optional(), areaId: IdSchema.optional() }),
  summary: "Sales and gross profit by dealer (sub-dealers rolled up), distributor, territory, area or rep",
  description: "Voided sales and walk-ins left out; returns come off; `none` holds the customers outside the grouping. Within the viewer's branches.",
  response: z.object({
    by: z.enum(NETWORK_REPORT_GROUP_VALUES),
    fromDay: Day,
    toDay: Day,
    rows: z.array(
      z.object({
        key: z.string(),
        label: z.string(),
        customers: z.number().int(),
        sales: z.number().int(),
        total: Money,
        returned: Money,
        net: Money,
        cost: Money,
        grossProfit: Money,
        margin: z.number().nullable(),
        costCoverage: z.number().nullable(),
      }),
    ),
  }),
});

const MoqRuleSchema = z.object({
  id: IdSchema,
  productId: IdSchema,
  productName: z.string(),
  tradeType: z.string().nullable(),
  tradeLabel: z.string().nullable(),
  customerId: IdSchema.nullable(),
  customerName: z.string().nullable(),
  minQty: Quantity,
  packQty: Quantity.nullable(),
  note: z.string().nullable(),
  updatedAt: InstantSchema,
});

export const moqRulesListContract = defineRoute({
  ...MOQ,
  id: "moq.rules.list",
  method: "GET",
  path: "/api/v1/moq/rules",
  permission: ["products.view", "sales.view"],
  rateLimit: moqRead("rules"),
  querystring: z.object({ productId: IdSchema.optional(), customerId: IdSchema.optional(), tradeType: TradeKey.optional() }),
  summary: "The customer minimum orders (for a product, a customer or a trade type when asked)",
  response: z.object({ on: z.boolean(), rules: z.array(MoqRuleSchema) }),
});

export const moqRuleSaveContract = defineRoute({
  ...MOQ,
  id: "moq.rules.save",
  method: "POST",
  path: "/api/v1/moq/rules",
  permission: "products.edit",
  rateLimit: moqWrite("rules"),
  body: z.object({ productId: IdSchema, tradeType: TradeKey.nullable().optional(), customerId: IdSchema.nullable().optional(), minQty: QuantityIn, packQty: QuantityIn.nullable().optional(), note: z.string().max(200).nullable().optional() }),
  status: 201,
  summary: "Set a product's minimum order for everyone, a trade type or a customer (the old one of that scope is voided)",
  description: "400 while Settings → Inventory `customerMoq` is off. Audited.",
  response: MoqRuleSchema,
});

export const moqRuleVoidContract = defineRoute({
  ...MOQ,
  id: "moq.rules.void",
  method: "POST",
  path: "/api/v1/moq/rules/:id/void",
  permission: "products.edit",
  rateLimit: moqWrite("rules"),
  params: z.object({ id: IdSchema }),
  summary: "Remove a minimum order",
  response: z.object({ id: IdSchema, status: z.literal("void") }),
});

export const moqCheckContract = defineRoute({
  ...MOQ,
  id: "moq.check",
  method: "POST",
  path: "/api/v1/moq/check",
  permission: ["pos.access", "sales.view", "quotations.create", "sales_orders.manage"],
  rateLimit: moqRead("check"),
  body: z.object({ document: z.enum(MOQ_DOCUMENT_VALUES), customerId: IdSchema.nullable().optional(), lines: z.array(z.object({ productId: IdSchema, qty: QuantityIn, packUnitId: IdSchema.nullable().optional() })).min(1).max(500) }),
  summary: "Which lines fall under the customer's minimum order, and which an open override covers",
  response: z.object({
    on: z.boolean(),
    breaches: z.array(z.object({ productId: IdSchema, name: z.string(), qty: Quantity, minQty: Quantity, packQty: Quantity.nullable(), scope: z.enum(["customer", "trade", "everyone"]), kind: z.enum(["below_min", "not_pack"]), overridden: z.boolean() })),
  }),
});

export const moqOverrideContract = defineRoute({
  ...MOQ,
  id: "moq.overrides.grant",
  method: "POST",
  path: "/api/v1/moq/overrides",
  permission: "sales.moq_override",
  rateLimit: moqWrite("overrides"),
  body: z.object({ document: z.enum(MOQ_DOCUMENT_VALUES), customerId: IdSchema.nullable().optional(), productIds: z.array(IdSchema).min(1).max(200), reason: z.string().min(3).max(300) }),
  status: 201,
  summary: "Let the next quotation, sales order or till sale of this customer go under the minimum of these products",
  description: "Lasts two hours; used by the next document that needs it. Audited (APPROVAL, with the reason).",
  response: z.object({ overrides: z.array(z.object({ id: IdSchema, productId: IdSchema, expiresAt: InstantSchema })) }),
});

const MoqFlagSchema = z.object({
  id: IdSchema,
  saleId: IdSchema,
  saleNumber: z.string(),
  productId: IdSchema,
  productName: z.string(),
  customerId: IdSchema.nullable(),
  customerName: z.string().nullable(),
  qty: Quantity,
  minQty: Quantity,
  packQty: Quantity.nullable(),
  status: z.enum(["open", "cleared"]),
  note: z.string().nullable(),
  createdAt: InstantSchema,
});

export const moqFlagsListContract = defineRoute({
  ...MOQ,
  id: "moq.flags.list",
  method: "GET",
  path: "/api/v1/moq/flags",
  permission: "sales.view",
  rateLimit: moqRead("flags"),
  querystring: z.object({ status: z.enum(["open", "cleared"]).optional() }),
  summary: "Offline till sales replayed under the minimum order (accepted, flagged for review)",
  response: z.object({ flags: z.array(MoqFlagSchema) }),
});

export const moqFlagClearContract = defineRoute({
  ...MOQ,
  id: "moq.flags.clear",
  method: "POST",
  path: "/api/v1/moq/flags/:id/clear",
  permission: "sales.edit",
  rateLimit: moqWrite("flags"),
  params: z.object({ id: IdSchema }),
  body: z.object({ note: z.string().max(300).nullable().optional() }),
  summary: "Mark a flagged offline sale as reviewed",
  response: z.object({ id: IdSchema, status: z.literal("cleared") }),
});

export const WHOLESALE_NETWORK_CONTRACTS = [
  networkTerritoriesListContract,
  networkTerritoryCreateContract,
  networkTerritoryUpdateContract,
  networkAreaCreateContract,
  networkAreaUpdateContract,
  networkPickersContract,
  networkCustomersListContract,
  networkCustomerGetContract,
  networkCustomerSetContract,
  networkOrdersListContract,
  networkOffersListContract,
  networkOfferSaveContract,
  networkReportContract,
  moqRulesListContract,
  moqRuleSaveContract,
  moqRuleVoidContract,
  moqCheckContract,
  moqOverrideContract,
  moqFlagsListContract,
  moqFlagClearContract,
] as const;
