import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, Money, Quantity } from "./common";

/**
 * BT T2 Electronics (D-770; docs/business-types/03-electronics.md, 00-shared-foundations.md "Model ও release date", F4):
 * models and the accessories that fit them, the `device-models` API module. A shared feature, not a plan's: any shop may
 * switch it on (Settings → Inventory "Models"; both electronics types start with it on); a write while it is off is 400.
 * `products.view` reads, `products.edit` writes; the accessories lookup is also the till's (`pos.access`).
 */

export const DEVICE_MODEL_STATUSES = ["active", "archived"] as const;

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: "products.view", rateLimit: { action: "deviceModels:read", preset: "browse" }, tags: ["device-models"] } as const;
const WRITE = { auth: MEMBER, permission: "products.edit", rateLimit: { action: "deviceModels:write", preset: "moderate" }, tags: ["device-models"] } as const;
const IdParams = z.object({ id: IdSchema });
const ProductParams = z.object({ productId: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const ProductRef = z.object({ id: IdSchema, name: z.string(), sku: z.string().nullable(), status: z.string() });

export const DeviceModelSchema = component(
  "DeviceModel",
  z.object({
    id: IdSchema,
    name: z.string().describe('"Galaxy A15".'),
    code: z.string().nullable().describe('The maker\'s model code, "SM-A155F".'),
    brand: z.object({ id: IdSchema, name: z.string() }).nullable(),
    releasedOn: Day.nullable().describe("The day it came out; null: not said."),
    note: z.string().nullable(),
    status: z.enum(DEVICE_MODEL_STATUSES),
    products: z.array(ProductRef).describe("The SKUs sold as this model."),
    accessories: z.array(ProductRef).describe("The products that fit it."),
    updatedAt: InstantSchema,
  }),
  "A model apart from its SKUs, with its release day and the accessories that fit it (BT T2 Electronics, D-770).",
);

const ModelBody = z.object({
  name: z.string().trim().min(1).max(120),
  code: z.string().trim().max(60).nullable().optional(),
  brandId: IdSchema.nullable().optional(),
  releasedOn: Day.nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  status: z.enum(DEVICE_MODEL_STATUSES).optional().describe("Default active."),
  productIds: z.array(IdSchema).max(200).optional().describe("Replaced whole; a product of another model moves to this one."),
  accessoryIds: z.array(IdSchema).max(500).optional().describe("Replaced whole."),
});

export const deviceModelsFindContract = defineRoute({
  id: "deviceModels.find",
  method: "GET",
  path: "/api/v1/device-models",
  ...READ,
  querystring: z.object({
    q: z.string().trim().max(120).optional().describe("A word of the name or the code."),
    brandId: IdSchema.optional(),
    status: z.enum(["active", "archived", "all"]).optional().describe("Default active."),
    releasedFrom: Day.optional(),
    releasedTo: Day.optional(),
  }),
  summary: "The models",
  description: "Active first, the newest out first (an unsaid day last), then by name; at most 500.",
  response: z.object({ models: z.array(DeviceModelSchema) }),
});

export const deviceModelsCreateContract = defineRoute({
  id: "deviceModels.create",
  method: "POST",
  path: "/api/v1/device-models",
  ...WRITE,
  body: ModelBody,
  status: 201,
  summary: "Make a model",
  description: "One name per brand (400). 400 while Settings → Inventory `deviceModels` is off.",
  response: DeviceModelSchema,
});

export const deviceModelsGetContract = defineRoute({
  id: "deviceModels.get",
  method: "GET",
  path: "/api/v1/device-models/:id",
  ...READ,
  params: IdParams,
  summary: "A model",
  response: DeviceModelSchema,
});

export const deviceModelsUpdateContract = defineRoute({
  id: "deviceModels.update",
  method: "PUT",
  path: "/api/v1/device-models/:id",
  ...WRITE,
  params: IdParams,
  body: ModelBody,
  summary: "Save a model whole (its products and accessories replaced)",
  response: DeviceModelSchema,
});

const ProductModelSchema = z.object({
  productId: IdSchema,
  productName: z.string(),
  model: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable(), releasedOn: Day.nullable(), brand: z.string().nullable() }).nullable().describe("The model it is sold as; null: none."),
  fits: z.array(z.object({ id: IdSchema, name: z.string(), code: z.string().nullable() })).describe("The models it fits as an accessory."),
});

export const productModelGetContract = defineRoute({
  id: "deviceModels.product.get",
  method: "GET",
  path: "/api/v1/device-models/products/:productId",
  ...READ,
  params: ProductParams,
  summary: "A product's model and the models it fits",
  response: ProductModelSchema,
});

export const productModelSaveContract = defineRoute({
  id: "deviceModels.product.save",
  method: "PUT",
  path: "/api/v1/device-models/products/:productId",
  ...WRITE,
  params: ProductParams,
  body: z.object({ modelId: IdSchema.nullable().describe("Null: of no model.") }),
  summary: "Set the model a product is sold as",
  response: ProductModelSchema,
});

export const modelAccessoriesContract = defineRoute({
  id: "deviceModels.accessories",
  method: "GET",
  path: "/api/v1/device-models/accessories",
  ...READ,
  permission: ["pos.access", "products.view"],
  querystring: z.object({
    productId: IdSchema.optional().describe("A device: its model's accessories (one of productId, modelId; 400 without)."),
    modelId: IdSchema.optional(),
    locationId: IdSchema.optional().describe("The branch whose stock is `stockHere` (the till's)."),
  }),
  summary: "The accessories that fit a device's model (the salesman's lookup)",
  description: "Active products for sale, those in stock at `locationId` first, then by name; none for a product of no model.",
  response: z.object({
    model: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable() }).nullable(),
    accessories: z.array(
      z.object({
        productId: IdSchema,
        name: z.string(),
        sku: z.string().nullable(),
        price: Money,
        stockHere: Quantity.nullable().describe("Available at `locationId`; null when none was asked."),
        branches: z.array(z.object({ locationId: IdSchema, name: z.string(), stock: Quantity })).describe("The branches that have some, most first."),
      }),
    ),
  }),
});

/** BT T2 Electronics' models contracts. */
export const DEVICE_MODELS_CONTRACTS = [
  deviceModelsFindContract,
  deviceModelsCreateContract,
  deviceModelsGetContract,
  deviceModelsUpdateContract,
  productModelGetContract,
  productModelSaveContract,
  modelAccessoriesContract,
] as const;
