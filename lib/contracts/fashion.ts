import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { decimalIn, IdSchema, InstantSchema, Quantity } from "./common";

/**
 * BT T2 Fashion (D-766; docs/business-types/02-fashion.md): a fashion shop's styles and size charts, the `fashion` API
 * module.
 *
 * - A style (a stock product whose variants make a size grid, D-760) read with every branch's stock of it: to buy it by
 *   size ratio (with the order form's rows, `purchasing.create`) and to send it out to the branches by ratio.
 * - A distribution: one transfer from a branch to each branch given pieces, made as any transfer (Idempotency-Key).
 * - Size charts: a table of measurements per size, in cm or inches, for categories and products; a product reads its
 *   own, else its category's (the till shows it to the customer).
 *
 * Plan feature `fashion.sizing` (CONTRACT_FEATURES `fashion.`), type-only: a fashion shop's and no other (403
 * MODULE_DISABLED elsewhere). A core route (no module).
 */

// Copied from @posify/db's schema (contracts depend on nothing); core's test holds the two lists equal.
export const SIZE_CHART_UNITS = ["cm", "in"] as const;
export const SIZE_CHART_STATUSES = ["active", "archived"] as const;

const MEMBER = ["member"] as const;
const IdParams = z.object({ id: IdSchema });

export const FashionStyleSchema = component(
  "FashionStyle",
  z.object({
    productId: IdSchema,
    name: z.string(),
    sku: z.string().nullable(),
    sizeName: z.string().describe('The size option\'s name ("Size", "Shoe size").'),
    rowName: z.string().describe('The other options\' names ("Colour"); empty when it has only a size.'),
    options: z.array(z.object({ _id: z.string(), name: z.string(), values: z.array(z.object({ _id: z.string(), value: z.string() })) })),
    variants: z.array(
      z.object({
        id: IdSchema,
        name: z.string(),
        sku: z.string().nullable(),
        optionValues: z.array(z.object({ optionId: z.string(), value: z.string() })),
      }),
    ),
    branches: z
      .array(
        z.object({
          locationId: IdSchema,
          name: z.string(),
          isDefault: z.boolean(),
          stock: z.record(z.string(), z.object({ onHand: Quantity, available: Quantity })).describe("By variant id; a variant left out has none."),
        }),
      )
      .describe("Every active branch that holds stock, the default first."),
    purchasable: z
      .array(z.record(z.string(), z.unknown()))
      .optional()
      .describe("With `forPurchase`: the order form's row of each variant at `locationId` (as `GET /purchasing/purchasable-items` answers)."),
  }),
  "A style as its size grid, with every branch's stock (BT T2 Fashion, D-766).",
);

export const fashionStyleGetContract = defineRoute({
  id: "fashion.styles.get",
  method: "GET",
  path: "/api/v1/fashion/styles/:id",
  auth: MEMBER,
  permission: ["purchasing.create", "inventory.transfer", "inventory.view"],
  rateLimit: { action: "fashion:read", preset: "browse" },
  tags: ["fashion"],
  params: IdParams.describe("The product's id."),
  querystring: z.object({
    locationId: IdSchema.optional().describe("The order's branch: the order form's rows carry its stock and taxes."),
    forPurchase: z.enum(["1", "true"]).optional().describe("Answer the order form's rows too (`purchasing.create`)."),
  }),
  summary: "A style's size grid and every branch's stock",
  description: "404 for an unknown or archived product; 400 for one that is not kept in stock or whose variants make no size grid (a variant without a size, or two in one cell).",
  response: FashionStyleSchema,
});

/** Whole pieces (the server refuses a fraction: "Whole pieces, 0 or more"). */
const Pieces = decimalIn("quantity", { min: 0, max: 1_000_000 });

export const fashionDistributionCreateContract = defineRoute({
  id: "fashion.distributions.create",
  method: "POST",
  path: "/api/v1/fashion/distributions",
  auth: MEMBER,
  permission: "inventory.transfer",
  idempotency: "optional",
  rateLimit: { action: "fashion:write", preset: "moderate" },
  tags: ["fashion"],
  body: z.object({
    productId: IdSchema,
    fromLocationId: IdSchema.describe("The branch the pieces leave from (one the person works at)."),
    branches: z
      .array(z.object({ locationId: IdSchema, lines: z.array(z.object({ variantId: IdSchema, quantity: Pieces })).max(400) }))
      .min(1)
      .max(40)
      .describe("Each branch's pieces of the style's variants (the screen splits them by the branches' ratio)."),
    status: z.enum(["draft", "ready_to_ship"]).optional().describe("Default draft."),
    note: z.string().trim().max(2000).optional(),
  }),
  summary: "Send a style out to the branches",
  description:
    "One transfer to each branch given pieces, each made, numbered and audited as any transfer. Refused whole before any is made: the source itself or a branch twice, a variant not of the style, more of a size than the source has available. The same Idempotency-Key again makes only the transfers still missing.",
  status: 201,
  response: z.object({
    transfers: z.array(z.object({ id: IdSchema, number: z.string(), toLocationId: IdSchema, status: z.string(), pieces: z.number().int() })),
  }),
});

const Text = (max: number) => z.string().trim().max(max);

export const SizeChartSchema = component(
  "SizeChart",
  z.object({
    id: IdSchema,
    name: z.string(),
    unit: z.enum(SIZE_CHART_UNITS),
    measurements: z.array(z.string()).describe('"Chest", "Waist", "Length".'),
    rows: z.array(z.object({ size: z.string(), values: z.array(z.string().nullable()).describe("One per measurement, as written (\"96–100\"); null: not given.") })),
    note: z.string().nullable(),
    status: z.enum(SIZE_CHART_STATUSES),
    categories: z.array(z.object({ id: IdSchema, name: z.string() })),
    products: z.array(z.object({ id: IdSchema, name: z.string(), sku: z.string().nullable() })),
    updatedAt: InstantSchema,
  }),
  "A customer's size chart (BT T2 Fashion, D-766).",
);

const SizeChartBody = z.object({
  name: Text(120).min(1),
  unit: z.enum(SIZE_CHART_UNITS),
  measurements: z.array(Text(40)).min(1).max(12),
  rows: z.array(z.object({ size: Text(20), values: z.array(Text(20).nullable()).max(12) })).min(1).max(40),
  note: Text(500).nullable().optional(),
  status: z.enum(SIZE_CHART_STATUSES).optional().describe("Default active."),
  categoryIds: z.array(IdSchema).max(100).optional().describe("The categories it is for; one another chart had moves here."),
  productIds: z.array(IdSchema).max(200).optional().describe("The products it is for (over their category's); one another chart had moves here."),
});

const READ = { auth: MEMBER, permission: "products.view", rateLimit: { action: "fashion:read", preset: "browse" }, tags: ["fashion"] } as const;
const WRITE = { auth: MEMBER, permission: "products.edit", rateLimit: { action: "fashion:write", preset: "moderate" }, tags: ["fashion"] } as const;

export const fashionSizeChartsListContract = defineRoute({
  id: "fashion.sizeCharts.list",
  method: "GET",
  path: "/api/v1/fashion/size-charts",
  ...READ,
  querystring: z.object({ status: z.enum(["active", "archived", "all"]).optional().describe("Default active.") }),
  summary: "The size charts",
  description: "Active first, then by name; at most 500.",
  response: z.object({ items: z.array(SizeChartSchema) }),
});

export const fashionSizeChartsCreateContract = defineRoute({
  id: "fashion.sizeCharts.create",
  method: "POST",
  path: "/api/v1/fashion/size-charts",
  ...WRITE,
  body: SizeChartBody,
  summary: "Add a size chart",
  description: "Refused by field: a measurement or a size twice (XXL and 2XL are one size), a row without one value per measurement, an unknown category or product.",
  status: 201,
  response: SizeChartSchema,
});

export const fashionSizeChartsGetContract = defineRoute({
  id: "fashion.sizeCharts.get",
  method: "GET",
  path: "/api/v1/fashion/size-charts/:id",
  ...READ,
  params: IdParams,
  summary: "A size chart",
  description: "With the categories and products it is for.",
  response: SizeChartSchema,
});

export const fashionSizeChartsUpdateContract = defineRoute({
  id: "fashion.sizeCharts.update",
  method: "PUT",
  path: "/api/v1/fashion/size-charts/:id",
  ...WRITE,
  params: IdParams,
  body: SizeChartBody,
  summary: "Replace a size chart",
  description: "Saved whole, its categories and products too. Archived, it is no product's chart.",
  response: SizeChartSchema,
});

export const fashionProductSizeChartContract = defineRoute({
  id: "fashion.products.sizeChart",
  method: "GET",
  path: "/api/v1/fashion/products/:id/size-chart",
  auth: MEMBER,
  permission: ["products.view", "pos.access"],
  rateLimit: { action: "fashion:read", preset: "browse" },
  tags: ["fashion"],
  params: IdParams.describe("The product's id."),
  summary: "A product's size chart",
  description: "Its own, else its category's; null when it has none (an archived chart is no one's). The till shows it to the customer.",
  response: z.object({
    productId: IdSchema,
    productName: z.string(),
    from: z.enum(["product", "category"]).nullable(),
    chart: SizeChartSchema.nullable(),
  }),
});

export const FASHION_SIZE_CONTRACTS = [
  fashionStyleGetContract,
  fashionDistributionCreateContract,
  fashionSizeChartsListContract,
  fashionSizeChartsCreateContract,
  fashionSizeChartsGetContract,
  fashionSizeChartsUpdateContract,
  fashionProductSizeChartContract,
] as const;

// ── BT T3 Fashion (D-767): a style's attributes ─────────────────────────────

// Copied from @posify/db's schema; core's test holds the lists equal.
export const STYLE_FITS = ["slim", "regular", "relaxed", "oversized"] as const;
export const STYLE_NECKLINES = ["round", "v_neck", "collar", "mandarin", "hooded", "boat", "square", "other"] as const;
export const STYLE_SLEEVES = ["sleeveless", "short", "three_quarter", "long"] as const;
export const STYLE_GENDERS = ["men", "women", "unisex", "boys", "girls", "kids"] as const;

export const StyleAttributesSchema = component(
  "StyleAttributes",
  z.object({
    productId: IdSchema,
    productName: z.string(),
    fabric: z.string().nullable().describe('As written ("Cotton", "Linen blend"); null: not said.'),
    fit: z.enum(STYLE_FITS).nullable(),
    neckline: z.enum(STYLE_NECKLINES).nullable(),
    sleeve: z.enum(STYLE_SLEEVES).nullable(),
    gender: z.enum(STYLE_GENDERS).nullable(),
    ageFrom: z.number().int().nullable().describe("Years, 0 to 99."),
    ageTo: z.number().int().nullable(),
    updatedAt: InstantSchema.nullable().describe("Null: never saved."),
  }),
  "A style's attributes, without a variant for any (BT T3 Fashion, D-767).",
);

export const fashionStyleAttributesGetContract = defineRoute({
  id: "fashion.styles.attributes.get",
  method: "GET",
  path: "/api/v1/fashion/styles/:id/attributes",
  ...READ,
  params: IdParams.describe("The product's id."),
  summary: "A style's attributes",
  description: "Its fabric, fit, neckline, sleeve, gender and ages; each null when not said.",
  response: StyleAttributesSchema,
});

export const fashionStyleAttributesSetContract = defineRoute({
  id: "fashion.styles.attributes.set",
  method: "PUT",
  path: "/api/v1/fashion/styles/:id/attributes",
  ...WRITE,
  params: IdParams.describe("The product's id."),
  body: z.object({
    fabric: Text(80).nullable().optional(),
    fit: z.enum(STYLE_FITS).nullable().optional(),
    neckline: z.enum(STYLE_NECKLINES).nullable().optional(),
    sleeve: z.enum(STYLE_SLEEVES).nullable().optional(),
    gender: z.enum(STYLE_GENDERS).nullable().optional(),
    ageFrom: z.number().int().min(0).max(99).nullable().optional(),
    ageTo: z.number().int().min(0).max(99).nullable().optional(),
  }),
  summary: "Replace a style's attributes",
  description: "Saved whole (one left out is not said). Only a stock item; the younger age first. The product list's and the till's searches find it by its fabric or an attribute's word.",
  response: StyleAttributesSchema,
});

export const FASHION_CONTRACTS = [...FASHION_SIZE_CONTRACTS, fashionStyleAttributesGetContract, fashionStyleAttributesSetContract] as const;
