import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, Money, MoneyIn, QuantityIn, decimalIn } from "./common";

/**
 * BT A shared (D-774; docs/business-types/00-shared-foundations.md "Price floor ও bulk price change", F3): the
 * `price-policy` API module.
 *
 * - Floors: a product's minimum sale price for every branch or one (Settings → POS "Price floor"; hardware and auto parts
 *   start with it on). The till's sale asks a manager below it (`pos.below_floor`); a quotation or an order is refused
 *   without it. `floors/check` tells a screen which lines are under before it sends.
 * - Bulk price change: a category's, a brand's or a supplier's prices moved by a percent or an amount, or set, rounded;
 *   the shelf prices or a price list's. Previewed first; applied through the same writers.
 * - Trade types: a customer's trade apart from the group (Settings → POS "Customer trade type"; wholesale, hardware and
 *   auto parts start with it on), each trade's terms (price list, credit limit, payment terms) and the summary by trade.
 */

const MEMBER = ["member"] as const;
const PRODUCT_READ = { auth: MEMBER, permission: "products.view", rateLimit: { action: "pricePolicy:read", preset: "browse" }, tags: ["price-policy"] } as const;
const PRODUCT_WRITE = { auth: MEMBER, permission: "products.edit", rateLimit: { action: "pricePolicy:write", preset: "moderate" }, tags: ["price-policy"] } as const;
const CUSTOMER_READ = { auth: MEMBER, permission: "customers.view", rateLimit: { action: "tradeTypes:read", preset: "browse" }, tags: ["price-policy"] } as const;
const CUSTOMER_WRITE = { auth: MEMBER, permission: "customers.edit", rateLimit: { action: "tradeTypes:write", preset: "moderate" }, tags: ["price-policy"] } as const;
const ProductParams = z.object({ productId: IdSchema });

const FloorsSchema = z.object({
  productId: IdSchema,
  productName: z.string(),
  price: Money.describe("The shelf price."),
  floors: z.array(
    z.object({
      id: IdSchema,
      locationId: IdSchema.nullable().describe("Null: every branch; a branch's own floor wins there."),
      locationName: z.string().nullable(),
      minPrice: Money,
      note: z.string().nullable(),
      setAt: InstantSchema,
    }),
  ),
});

export const priceFloorsGetContract = defineRoute({
  id: "pricePolicy.floors.get",
  method: "GET",
  path: "/api/v1/price-policy/floors/:productId",
  ...PRODUCT_READ,
  params: ProductParams,
  summary: "A product's minimum sale prices",
  response: FloorsSchema,
});

export const priceFloorsSaveContract = defineRoute({
  id: "pricePolicy.floors.save",
  method: "PUT",
  path: "/api/v1/price-policy/floors/:productId",
  ...PRODUCT_WRITE,
  params: ProductParams,
  body: z.object({
    locationId: IdSchema.nullable().optional().describe("Absent or null: every branch."),
    minPrice: decimalIn("money", { min: 0 }).nullable().describe("Null clears the floor (its row voided)."),
    note: z.string().trim().max(200).nullable().optional(),
  }),
  summary: "Set or clear a product's minimum sale price for every branch or one",
  description: "400 while Settings → POS `priceFloor` is off. The old floor is voided and the change audited.",
  response: FloorsSchema,
});

const Breach = z.object({ index: z.number().int(), productId: IdSchema, name: z.string(), price: Money, floor: Money });

export const priceFloorsCheckContract = defineRoute({
  id: "pricePolicy.floors.check",
  method: "POST",
  path: "/api/v1/price-policy/floors/check",
  auth: MEMBER,
  permission: ["pos.access", "products.view"],
  rateLimit: { action: "pricePolicy:check", preset: "browse" },
  tags: ["price-policy"],
  body: z.object({
    locationId: IdSchema.nullable().optional(),
    lines: z
      .array(
        z.object({
          productId: IdSchema,
          qty: QuantityIn,
          unitPrice: MoneyIn.describe("One unit's price on the line."),
          lineDiscount: MoneyIn.optional().describe("The line's own discount in money, for the whole line."),
          name: z.string().max(200).optional(),
        }),
      )
      .max(500),
  }),
  summary: "Which lines sell under their minimum price at a branch",
  description: "A read: nothing is written. `on` false (and no breaches) while the price floor is off.",
  response: z.object({ on: z.boolean(), breaches: z.array(Breach) }),
});

const BulkBody = z.object({
  target: z.enum(["shelf", "price_list"]),
  priceListId: IdSchema.nullable().optional().describe("With target price_list."),
  categoryId: IdSchema.nullable().optional(),
  brandId: IdSchema.nullable().optional(),
  supplierId: IdSchema.nullable().optional().describe("The products' default supplier."),
  change: z.object({ mode: z.enum(["percent", "amount", "set"]), value: decimalIn("money") }),
  rounding: z
    .object({
      step: decimalIn("money", { min: 0 }).nullable().optional().describe("The step a price lands on (0.05, 1, 5, 10); absent: the currency's cents."),
      direction: z.enum(["nearest", "up", "down"]).optional(),
      ending: decimalIn("money", { min: 0, max: 0.9999 }).nullable().optional().describe("The cents a price ends in (0.99)."),
    })
    .optional(),
  includeVariants: z.boolean().optional().describe("Default true."),
});

const BulkRow = z.object({
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  name: z.string(),
  sku: z.string().nullable(),
  before: Money,
  after: Money,
  floor: Money.nullable(),
  belowFloor: z.boolean(),
});

export const bulkPricePreviewContract = defineRoute({
  id: "pricePolicy.bulk.preview",
  method: "POST",
  path: "/api/v1/price-policy/bulk/preview",
  ...PRODUCT_WRITE,
  body: BulkBody,
  summary: "Preview a catalogue-wide price change",
  description: "A read: every row before and after, those that would fall under their minimum price marked. At most 1,000 rows (`truncated`).",
  response: z.object({ target: z.enum(["shelf", "price_list"]), priceListId: IdSchema.nullable(), currency: z.string(), rows: z.array(BulkRow), changing: z.number().int(), belowFloor: z.number().int(), truncated: z.boolean() }),
});

export const bulkPriceApplyContract = defineRoute({
  id: "pricePolicy.bulk.apply",
  method: "POST",
  path: "/api/v1/price-policy/bulk/apply",
  ...PRODUCT_WRITE,
  body: BulkBody,
  summary: "Apply a catalogue-wide price change",
  description: "Writes what the preview shows; a row under its minimum price is left as it is (`skippedBelowFloor`). 400 past 1,000 rows. Head office's Base price or Quantity prices lock refuses franchise staff. One audit row.",
  response: z.object({ changed: z.number().int(), skippedBelowFloor: z.number().int(), truncated: z.boolean() }),
});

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

export const PRICE_POLICY_CONTRACTS = [
  priceFloorsCheckContract,
  priceFloorsGetContract,
  priceFloorsSaveContract,
  bulkPricePreviewContract,
  bulkPriceApplyContract,
  tradeTypeSummaryContract,
  tradeTypesGetContract,
  tradeTypeTermsSaveContract,
  customerTradeTypeGetContract,
  customerTradeTypeSaveContract,
] as const;
