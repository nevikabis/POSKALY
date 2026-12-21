import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, Money, Quantity } from "./common";
import { SpecFieldSchema, SpecProductSchema } from "./specifications";

/**
 * BT Wave 2 Lane E2 Electronics (D-749; docs/business-types/03-electronics.md): the till's device tools, shared features
 * (any shop with the switches on; not type-only, so not under `electronics.`). Reads only.
 *
 * - `tillDevices.facets` (`GET /api/v1/till-devices/facets`): whether Settings → Inventory "Specifications" is on and the
 *   RAM and storage values the catalogue holds (the till's chips).
 * - `tillDevices.find` (`POST /api/v1/till-devices/find`): the phones meeting the chips (RAM at least, storage exactly) and a
 *   typed word, with the stock at the till's branch; the side by side is `specifications.compare`.
 * - `tillDevices.accessories` (`GET /api/v1/till-devices/accessories`): a device's accessories through the model's list
 *   (D-770) and the `compatible_with` relations of any SKU of its model (D-774), each once with its source.
 * - `tillDevices.suggestions` (`POST /api/v1/till-devices/suggestions`): the cart's cross-sell suggestions in stock at the
 *   branch (`on: false` while Settings → POS "Cross-sell" is off).
 *
 * Another business's product or branch is never seen (a 404 or a 400 "Unknown branch").
 */

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: ["pos.access", "products.view"], rateLimit: { action: "tillDevices:read", preset: "browse" }, tags: ["till-devices"] } as const;

export const TILL_FACET_KEY_VALUES = ["ram_gb", "storage_gb"] as const;

export const tillDeviceFacetsContract = defineRoute({
  id: "tillDevices.facets",
  method: "GET",
  path: "/api/v1/till-devices/facets",
  ...READ,
  summary: "The till's RAM and storage chips",
  description: "`on`: Settings → Inventory `specifications`. A facet per active searchable number field `ram_gb` or `storage_gb`, with the values of active products for sale, smallest first.",
  response: z.object({
    on: z.boolean(),
    facets: z.array(z.object({ key: z.enum(TILL_FACET_KEY_VALUES), label: z.string(), unit: z.string().nullable(), values: z.array(z.number()) })),
  }),
});

export const tillDeviceFindContract = defineRoute({
  id: "tillDevices.find",
  method: "POST",
  path: "/api/v1/till-devices/find",
  ...READ,
  body: z.object({
    q: z.string().trim().max(120).nullable().optional().describe("A word of the name, SKU, brand, model or its code."),
    ramGb: z.number().positive().max(100_000).nullable().optional().describe("RAM: this many GB or more."),
    storageGb: z.number().positive().max(1_000_000).nullable().optional().describe("Storage: exactly this many GB."),
    locationId: IdSchema.describe("The till's branch (its stock is `stockHere`)."),
    inStock: z.boolean().optional().describe("Only those available at `locationId`."),
  }),
  summary: "Find phones at the till by RAM and storage",
  description: "A read. Nothing while Specifications is off. The newest model first, then by name; at most 50.",
  response: z.object({ fields: z.array(SpecFieldSchema), products: z.array(SpecProductSchema) }),
});

const DeviceAccessorySchema = z.object({
  productId: IdSchema,
  name: z.string(),
  sku: z.string().nullable(),
  price: Money,
  stockHere: Quantity.nullable().describe("Available at `locationId`; null when none was asked."),
  branches: z.array(z.object({ locationId: IdSchema, name: z.string(), stock: Quantity })).describe("The branches that have some, most first."),
  source: z.enum(["model", "product", "both"]).describe("model: the model's list; product: a compatible_with link of one of its SKUs; both."),
});

export const tillDeviceAccessoriesContract = defineRoute({
  id: "tillDevices.accessories",
  method: "GET",
  path: "/api/v1/till-devices/accessories",
  ...READ,
  querystring: z.object({
    productId: IdSchema.describe("The device."),
    locationId: IdSchema.optional().describe("The branch whose stock is `stockHere` (the till's)."),
  }),
  summary: "A device's accessories: its model's list and the compatible_with links of its model's SKUs",
  description: "Active products for sale, each once, those in stock at `locationId` first, then by name. 404 for an unknown product.",
  response: z.object({
    productId: IdSchema,
    model: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable() }).nullable(),
    accessories: z.array(DeviceAccessorySchema),
  }),
});

export const tillDeviceSuggestionsContract = defineRoute({
  id: "tillDevices.suggestions",
  method: "POST",
  path: "/api/v1/till-devices/suggestions",
  ...READ,
  body: z.object({
    productIds: z.array(IdSchema).max(60).describe("The cart's items, in the order they were added (the latest last)."),
    locationId: IdSchema.describe("The till's branch."),
  }),
  summary: "The cart's cross-sell suggestions in stock at the branch",
  description: "A read. The latest-added item's suggestions first, each once, none in the cart, in stock here (an item whose stock is not counted always is), at most 8. `on: false` and none while Settings → POS `crossSell` is off.",
  response: z.object({
    on: z.boolean(),
    suggestions: z.array(
      z.object({
        productId: IdSchema,
        name: z.string(),
        sku: z.string().nullable(),
        price: Money,
        stockHere: Quantity.nullable().describe("Null: its stock is not counted."),
        forProductId: IdSchema.describe("The cart item that suggested it."),
        forName: z.string(),
      }),
    ),
  }),
});

/** BT E2 Electronics' till device contracts (D-749). */
export const TILL_DEVICES_CONTRACTS = [tillDeviceFacetsContract, tillDeviceFindContract, tillDeviceAccessoriesContract, tillDeviceSuggestionsContract] as const;
