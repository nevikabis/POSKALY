import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, Money } from "./common";

/**
 * BT Wave 2 Lane HP2 (D-750; docs/business-types/08-hardware.md "Contractor, Builder, Engineer", 10-auto-parts.md
 * "Garage/Fleet/Taxi/Insurance এবং price floor"): D-774's customer trade type put to work. One API module (`trade-terms`):
 *
 * - `tradeTerms.policies.*`: a trade's price floor policy (`ask`: below the floor needs `pos.below_floor` or a colleague's
 *   approval; `allow`: the trade's customers are sold under it without asking, a document still audited).
 * - `tradeTerms.till`: what the till shows on a chosen customer: trade, terms (price list), floor policy, credit left, open
 *   projects. `pos.access` reads it.
 * - `tradeTerms.apply`: a trade's credit limit and payment terms written on its customers that have none of their own.
 * - `tradeTerms.sales`: the sales report by trade type over business days.
 *
 * The trade's price list prices the till's sale, a quotation and a sales order (core `hardware/trade-pricing.ts`); a write
 * while Settings → POS "Customer trade type" is off is 400.
 */

const MEMBER = ["member"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const TradeKey = z.string().regex(/^[a-z][a-z0-9_]{0,39}$/);
export const TRADE_FLOOR_POLICY_VALUES = ["ask", "allow"] as const;

const read = (action: string) => ({ action: `tradeTerms:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `tradeTerms:${action}:write`, preset: "moderate" as const });

const PolicySchema = z.object({
  tradeType: z.string(),
  label: z.string(),
  policy: z.enum(TRADE_FLOOR_POLICY_VALUES),
  note: z.string().nullable(),
  updatedAt: InstantSchema.nullable(),
});

const TermsSchema = z.object({
  tradeType: z.string(),
  label: z.string(),
  priceListId: IdSchema.nullable(),
  priceListName: z.string().nullable(),
  creditLimit: Money.nullable(),
  paymentTermsDays: z.number().int().nullable(),
});

/** A customer's trade as the till and a fleet show it. */
export const TillTradeSchema = z.object({
  customerId: IdSchema,
  tradeType: z.string().nullable(),
  label: z.string().nullable(),
  terms: TermsSchema.nullable(),
  floorPolicy: z.enum(TRADE_FLOOR_POLICY_VALUES),
  credit: z.object({ limit: Money, due: Money, available: Money, paymentTermsDays: z.number().int() }),
  openProjects: z.number().int().nullable().describe("Null while customer projects are off."),
});

export const tradePoliciesListContract = defineRoute({
  id: "tradeTerms.policies.list",
  method: "GET",
  path: "/api/v1/trade-terms/policies",
  auth: MEMBER,
  permission: "customers.view",
  rateLimit: read("policies"),
  tags: ["trade-terms"],
  summary: "Every trade type's price floor policy the shop set (a trade not listed asks)",
  response: z.object({ policies: z.array(PolicySchema) }),
});

export const tradePolicySaveContract = defineRoute({
  id: "tradeTerms.policies.save",
  method: "PUT",
  path: "/api/v1/trade-terms/policies/:tradeType",
  auth: MEMBER,
  permission: "settings.pos",
  rateLimit: write("policies"),
  tags: ["trade-terms"],
  params: z.object({ tradeType: TradeKey }),
  body: z.object({ policy: z.enum(TRADE_FLOOR_POLICY_VALUES), note: z.string().max(200).nullable().optional() }),
  summary: "Set a trade type's price floor policy",
  description: "`allow`: the trade's customers are sold under the floor without an approval. Audited. 400 while trade types are off.",
  response: PolicySchema,
});

export const tradeTillContract = defineRoute({
  id: "tradeTerms.till",
  method: "GET",
  path: "/api/v1/trade-terms/customers/:customerId",
  auth: MEMBER,
  permission: ["pos.access", "customers.view"],
  rateLimit: read("till"),
  tags: ["trade-terms"],
  params: z.object({ customerId: IdSchema }),
  summary: "A customer's trade, its price list and floor policy, the credit left and open projects (the till's chip)",
  response: TillTradeSchema,
});

export const tradeApplyContract = defineRoute({
  id: "tradeTerms.apply",
  method: "POST",
  path: "/api/v1/trade-terms/:tradeType/apply",
  auth: MEMBER,
  permission: "customers.edit",
  rateLimit: write("apply"),
  tags: ["trade-terms"],
  params: z.object({ tradeType: TradeKey }),
  summary: "Write a trade's credit limit and payment terms on its customers that have none of their own",
  description: "A limit or terms set by hand are never changed. One BULK_ACTION audit row. 400 when the trade has no terms.",
  response: z.object({ tradeType: z.string(), creditLimitSet: z.number().int(), paymentTermsSet: z.number().int() }),
});

export const tradeSalesContract = defineRoute({
  id: "tradeTerms.sales",
  method: "GET",
  path: "/api/v1/trade-terms/sales",
  auth: MEMBER,
  permission: ["reports.sales", "sales.view"],
  rateLimit: read("sales"),
  tags: ["trade-terms"],
  querystring: z.object({ fromDay: Day, toDay: Day, locationId: IdSchema.optional() }),
  summary: "Sales by the customer's trade type between two business days",
  description: "Voided sales left out; `none`: named customers without a trade; `walk_in`: sales without a customer. Within the viewer's branches.",
  response: z.object({
    fromDay: Day,
    toDay: Day,
    rows: z.array(z.object({ tradeType: z.string(), label: z.string(), customers: z.number().int(), sales: z.number().int(), total: Money, returned: Money, net: Money, due: Money })),
  }),
});

export const TRADE_TERMS_CONTRACTS = [tradePoliciesListContract, tradePolicySaveContract, tradeTillContract, tradeApplyContract, tradeSalesContract] as const;
