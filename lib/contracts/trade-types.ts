import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, Money, decimalIn } from "./common";

/** BT port wave 1: the customer trade type contracts of posmic price-policy.ts (price floors and bulk price wait for wave 2). */

const MEMBER = ["member"] as const;
const CUSTOMER_READ = { auth: MEMBER, permission: "customers.view", rateLimit: { action: "tradeTypes:read", preset: "browse" }, tags: ["price-policy"] } as const;
const CUSTOMER_WRITE = { auth: MEMBER, permission: "customers.edit", rateLimit: { action: "tradeTypes:write", preset: "moderate" }, tags: ["price-policy"] } as const;
const Word = z.object({ key: z.string(), label: z.string() });
const Terms = z.object({
  tradeType: z.string(),
  label: z.string(),
  priceListId: IdSchema.nullable(),
  priceListName: z.string().nullable(),
  creditLimit: Money.nullable(),
  paymentTermsDays: z.number().int().nullable(),
});

export const tradeTypesGetContract = defineRoute({
  id: "tradeTypes.get",
  method: "GET",
  path: "/api/v1/trade-types",
  ...CUSTOMER_READ,
  summary: "The trade type vocabularies by business type and the shop's terms by trade",
  response: z.object({ on: z.boolean(), vocabulary: z.record(z.string(), z.array(Word)), terms: z.array(Terms) }),
});

export const tradeTypeTermsSaveContract = defineRoute({
  id: "tradeTypes.terms.save",
  method: "PUT",
  path: "/api/v1/trade-types/terms/:tradeType",
  ...CUSTOMER_WRITE,
  params: z.object({ tradeType: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) }),
  body: z.object({
    priceListId: IdSchema.nullable().optional(),
    creditLimit: decimalIn("money", { min: 0 }).nullable().optional(),
    paymentTermsDays: z.number().int().min(0).max(3650).nullable().optional(),
  }),
  summary: "Save a trade type's terms (a new trade of the shop's own too)",
  description: "400 while Settings → POS `tradeTypes` is off.",
  response: Terms,
});

const CustomerTradeType = z.object({ customerId: IdSchema, tradeType: z.string().nullable(), label: z.string().nullable(), terms: Terms.nullable() });
const CustomerParams = z.object({ customerId: IdSchema });

export const customerTradeTypeGetContract = defineRoute({
  id: "tradeTypes.customers.get",
  method: "GET",
  path: "/api/v1/trade-types/customers/:customerId",
  ...CUSTOMER_READ,
  params: CustomerParams,
  summary: "A customer's trade type and its terms",
  response: CustomerTradeType,
});

export const customerTradeTypeSaveContract = defineRoute({
  id: "tradeTypes.customers.save",
  method: "PUT",
  path: "/api/v1/trade-types/customers/:customerId",
  ...CUSTOMER_WRITE,
  params: CustomerParams,
  body: z.object({
    tradeType: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/).nullable().describe("A vocabulary word or a trade the shop made terms for; null: none."),
    applyTerms: z.boolean().optional().describe("Also write the trade's credit limit and payment terms on the customer."),
  }),
  summary: "Give a customer a trade type",
  description: "400 while Settings → POS `tradeTypes` is off, or for an unknown trade type. Audited.",
  response: CustomerTradeType,
});

export const tradeTypeSummaryContract = defineRoute({
  id: "tradeTypes.summary",
  method: "GET",
  path: "/api/v1/trade-types/summary",
  ...CUSTOMER_READ,
  summary: "Customers by trade type: how many and what they owe",
  response: z.object({ rows: z.array(z.object({ tradeType: z.string(), label: z.string(), customers: z.number().int(), balanceDue: Money })) }),
});

export const TRADE_TYPE_CONTRACTS = [
  tradeTypeSummaryContract,
  tradeTypesGetContract,
  tradeTypeTermsSaveContract,
  customerTradeTypeGetContract,
  customerTradeTypeSaveContract,
] as const;
