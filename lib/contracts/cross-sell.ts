import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, Money } from "./common";

/**
 * BT T3 Electronics (D-771; docs/business-types/00-shared-foundations.md "Cross-sell suggestions", F4): the optional items
 * the till suggests beside a product in the sale, a shared feature (Settings → POS "Cross-sell"; both electronics types
 * start with it on). `GET`/`PUT /api/v1/cross-sell/:productId`: a product's suggestions in order (and the products that
 * suggest it), saved whole; a save while the switch is off is 400. The till reads them from its catalogue
 * (`POSProduct.crossSell`). Another business's product is 404.
 */

const MEMBER = ["member"] as const;
const ProductParams = z.object({ productId: IdSchema });
const Item = z.object({ id: IdSchema, name: z.string(), sku: z.string().nullable(), price: Money, status: z.string() });
const CrossSellSchema = z.object({
  productId: IdSchema,
  productName: z.string(),
  suggestions: z.array(Item).describe("What the till suggests beside this product, in order."),
  suggestedWith: z.array(Item).describe("The products that suggest this one."),
});

export const crossSellGetContract = defineRoute({
  id: "crossSell.get",
  method: "GET",
  path: "/api/v1/cross-sell/:productId",
  auth: MEMBER,
  permission: "products.view",
  rateLimit: { action: "crossSell:read", preset: "browse" },
  tags: ["cross-sell"],
  params: ProductParams,
  summary: "A product's cross-sell suggestions",
  response: CrossSellSchema,
});

export const crossSellSaveContract = defineRoute({
  id: "crossSell.save",
  method: "PUT",
  path: "/api/v1/cross-sell/:productId",
  auth: MEMBER,
  permission: "products.edit",
  rateLimit: { action: "crossSell:write", preset: "moderate" },
  tags: ["cross-sell"],
  params: ProductParams,
  body: z.object({ productIds: z.array(IdSchema).max(12).describe("Active products, in the order the till shows them; empty clears.") }),
  summary: "Save a product's cross-sell suggestions whole",
  description: "400 while Settings → POS `crossSell` is off, for the product itself, a product twice or one not active.",
  response: CrossSellSchema,
});

export const CROSS_SELL_CONTRACTS = [crossSellGetContract, crossSellSaveContract] as const;
