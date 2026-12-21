import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, Money, Quantity } from "./common";

/**
 * BT T2 Electronics (D-770; docs/business-types/03-electronics.md, 00-shared-foundations.md "Searchable product
 * specification", F2): the shop's specification fields, a product's values, the finder and the comparison, the
 * `specifications` API module. A shared feature, not a plan's: any shop may switch it on (Settings → Inventory
 * "Specifications"; both electronics types start with it on); a write while it is off is 400. `products.view` reads,
 * `products.edit` writes; the finder and the comparison are also the till's (`pos.access`).
 */

export const SPEC_FIELD_KINDS = ["number", "text", "choice", "yes_no"] as const;
export const SPEC_FIELD_STATUSES = ["active", "archived"] as const;
// BT A shared (D-774): hardware's and auto parts' templates beside electronics.
export const SPEC_TEMPLATE_NAMES = ["electronics", "hardware", "auto_parts"] as const;

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: "products.view", rateLimit: { action: "specifications:read", preset: "browse" }, tags: ["specifications"] } as const;
const FINDER = { ...READ, permission: ["products.view", "pos.access"] } as const;
const WRITE = { auth: MEMBER, permission: "products.edit", rateLimit: { action: "specifications:write", preset: "moderate" }, tags: ["specifications"] } as const;
const IdParams = z.object({ id: IdSchema });
const ProductParams = z.object({ productId: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const SpecValue = z.union([z.number(), z.string(), z.boolean()]);
const SpecValues = z.record(z.string(), SpecValue).describe("By field key: a number (its field's unit), a word, a choice as the field writes it, or true/false.");

export const SpecFieldSchema = component(
  "SpecField",
  z.object({
    id: IdSchema,
    key: z.string().describe('The value\'s name in a product\'s specification ("ram_gb"); fixed once made.'),
    label: z.string(),
    kind: z.enum(SPEC_FIELD_KINDS),
    unit: z.string().nullable().describe('A number\'s unit ("GB").'),
    choices: z.array(z.string()).describe("A choice field's entries, in order."),
    template: z.string().nullable().describe("The template that made it; null: the shop's own."),
    sortOrder: z.number().int(),
    status: z.enum(SPEC_FIELD_STATUSES),
    filterable: z.boolean().describe("BT A shared (D-774): the finder and the till's and catalogue's searches use it."),
    comparable: z.boolean().describe("BT A shared (D-774): the comparison sets it side by side."),
  }),
  "A specification field of the shop (BT T2 Electronics, D-770).",
);

const FieldBody = z.object({
  key: z.string().trim().max(40).nullable().optional().describe("Absent: made from the label."),
  label: z.string().trim().min(1).max(80),
  kind: z.enum(SPEC_FIELD_KINDS),
  unit: z.string().trim().max(16).nullable().optional(),
  choices: z.array(z.string().trim().min(1).max(40)).max(40).optional(),
  sortOrder: z.number().int().min(0).max(10_000).optional(),
  status: z.enum(SPEC_FIELD_STATUSES).optional(),
  filterable: z.boolean().optional().describe("BT A shared (D-774): absent: true (a new field), unchanged (an edit)."),
  comparable: z.boolean().optional().describe("BT A shared (D-774): absent: true (a new field), unchanged (an edit)."),
});

export const specFieldsFindContract = defineRoute({
  id: "specifications.fields.find",
  method: "GET",
  path: "/api/v1/specifications/fields",
  ...FINDER,
  querystring: z.object({ status: z.enum(["active", "archived", "all"]).optional().describe("Default active.") }),
  summary: "The shop's specification fields, in order",
  response: z.object({ fields: z.array(SpecFieldSchema) }),
});

export const specFieldsCreateContract = defineRoute({
  id: "specifications.fields.create",
  method: "POST",
  path: "/api/v1/specifications/fields",
  ...WRITE,
  body: FieldBody,
  status: 201,
  summary: "Make a specification field",
  description: "One field per key (400); at most 100. 400 while Settings → Inventory `specifications` is off.",
  response: SpecFieldSchema,
});

export const specFieldsUpdateContract = defineRoute({
  id: "specifications.fields.update",
  method: "PATCH",
  path: "/api/v1/specifications/fields/:id",
  ...WRITE,
  params: IdParams,
  body: FieldBody.partial(),
  summary: "Change a field's name, unit, choices, order or status (its key and kind stay)",
  response: SpecFieldSchema,
});

export const specTemplateAddContract = defineRoute({
  id: "specifications.templates.add",
  method: "POST",
  path: "/api/v1/specifications/templates/:name",
  ...WRITE,
  params: z.object({ name: z.enum(SPEC_TEMPLATE_NAMES) }),
  summary: "Add a template's fields the shop does not hold yet",
  description: "By key: a field the shop has already stays as it is; again, nothing new (`added` 0).",
  response: z.object({ added: z.number().int(), fields: z.array(SpecFieldSchema) }),
});

const ProductSpecSchema = z.object({ productId: IdSchema, productName: z.string(), values: SpecValues, updatedAt: InstantSchema.nullable() });

export const productSpecGetContract = defineRoute({
  id: "specifications.product.get",
  method: "GET",
  path: "/api/v1/specifications/products/:productId",
  ...FINDER,
  params: ProductParams,
  summary: "A product's specification",
  response: ProductSpecSchema,
});

export const productSpecSaveContract = defineRoute({
  id: "specifications.product.save",
  method: "PUT",
  path: "/api/v1/specifications/products/:productId",
  ...WRITE,
  params: ProductParams,
  body: z.object({ values: z.record(z.string(), SpecValue.nullable()).describe("Whole, for the active fields; an empty value is none. An archived field's value stays.") }),
  summary: "Save a product's specification whole",
  response: ProductSpecSchema,
});

export const SpecProductSchema = z.object({
  productId: IdSchema,
  name: z.string(),
  sku: z.string().nullable(),
  price: Money,
  brand: z.object({ id: IdSchema, name: z.string() }).nullable(),
  model: z.object({ id: IdSchema, name: z.string(), code: z.string().nullable(), releasedOn: Day.nullable() }).nullable(),
  values: SpecValues,
  stockHere: Quantity.nullable().describe("Available at `locationId`; null when none was asked."),
});

const SpecFilterSchema = z.object({
  key: z.string().trim().min(1).max(40),
  min: z.number().nullable().optional().describe("A number field: at least."),
  max: z.number().nullable().optional().describe("A number field: at most."),
  anyOf: z.array(z.string().trim().max(40)).max(40).nullable().optional().describe("A choice field: one of these."),
  is: z.boolean().nullable().optional().describe("A yes/no field."),
  contains: z.string().trim().max(80).nullable().optional().describe("A word field: contains."),
});

export const specFindContract = defineRoute({
  id: "specifications.find",
  method: "POST",
  path: "/api/v1/specifications/find",
  ...FINDER,
  body: z.object({
    q: z.string().trim().max(120).nullable().optional().describe("A word of the name, SKU, brand, model or its code."),
    brandId: IdSchema.nullable().optional(),
    modelId: IdSchema.nullable().optional(),
    releasedFrom: Day.nullable().optional(),
    releasedTo: Day.nullable().optional(),
    filters: z.array(SpecFilterSchema).max(40).optional(),
    locationId: IdSchema.nullable().optional().describe("The branch whose stock is `stockHere`."),
    inStock: z.boolean().optional().describe("Only those available at `locationId`."),
    limit: z.number().int().min(1).max(100).optional().describe("Default 50."),
  }),
  summary: "Find products by their specification, brand, model and release day",
  description:
    "A read (nothing is written). Active products meeting every condition, the newest model first, then by name; without a typed word, only products with a specification or a model. An unknown field key is 400.",
  response: z.object({ fields: z.array(SpecFieldSchema), products: z.array(SpecProductSchema) }),
});

export const specCompareContract = defineRoute({
  id: "specifications.compare",
  method: "GET",
  path: "/api/v1/specifications/compare",
  ...FINDER,
  querystring: z.object({
    ids: z
      .string()
      .regex(/^[0-9a-fA-F]{24}(,[0-9a-fA-F]{24}){1,3}$/, "Two to four product ids, comma separated")
      .describe("Two to four product ids, comma separated, in the order shown."),
    locationId: IdSchema.optional(),
  }),
  summary: "Two to four products side by side",
  description: "The active fields any of them has a value for, in order; each product's values, price, model and stock at `locationId`.",
  response: z.object({ fields: z.array(SpecFieldSchema), products: z.array(SpecProductSchema) }),
});

/** BT T2 Electronics' specification contracts. */
export const SPECIFICATIONS_CONTRACTS = [
  specFieldsFindContract,
  specFieldsCreateContract,
  specFieldsUpdateContract,
  specTemplateAddContract,
  productSpecGetContract,
  productSpecSaveContract,
  specFindContract,
  specCompareContract,
] as const;
