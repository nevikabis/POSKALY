import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, Money, Quantity } from "./common";

/**
 * BT A shared (D-774; docs/business-types/00-shared-foundations.md F4): how products stand to one another, the
 * `product-relations` API module. compatible_with and alternate read the same from either side; supersedes has a
 * direction (the current part replaced the old one; one replacement per old part, never a circle). Cross-sell is D-771's
 * (`/api/v1/cross-sell`), read here beside the rest. Part numbers (OEM, aftermarket, old, maker's) are looked up typed as
 * written. `products.view` reads (the lookup is the till's too, `pos.access`), `products.edit` writes. Links and numbers
 * are voided, never deleted.
 */

export const RELATION_KINDS = ["compatible_with", "supersedes", "alternate"] as const;
export const PART_NUMBER_KINDS = ["oem", "aftermarket", "old", "maker"] as const;

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: "products.view", rateLimit: { action: "productRelations:read", preset: "browse" }, tags: ["product-relations"] } as const;
const WRITE = { auth: MEMBER, permission: "products.edit", rateLimit: { action: "productRelations:write", preset: "moderate" }, tags: ["product-relations"] } as const;

const Item = z.object({
  id: IdSchema,
  name: z.string(),
  sku: z.string().nullable(),
  price: Money,
  status: z.string(),
  stockHere: Quantity.nullable().describe("Available at the asked branch (on hand less reserved); null when no branch was asked."),
});
const Link = z.object({ id: IdSchema.describe("The link's own id (to void it)."), kind: z.enum(RELATION_KINDS), note: z.string().nullable(), product: Item });
const PartNumber = z.object({ id: IdSchema, kind: z.enum(PART_NUMBER_KINDS), number: z.string(), maker: z.string().nullable() });

const RelationsSchema = z.object({
  productId: IdSchema,
  productName: z.string(),
  compatible: z.array(Link),
  alternates: z.array(Link),
  supersedes: z.array(Link).describe("The old parts this one replaced."),
  supersededBy: Link.nullable().describe("The part that replaced this one; null: it is current."),
  crossSell: z.array(Item).describe("D-771's cross-sell suggestions, in order (written through /api/v1/cross-sell)."),
  partNumbers: z.array(PartNumber),
});

const ProductParams = z.object({ productId: IdSchema });
const IdParams = z.object({ id: IdSchema });
const Branch = z.object({ locationId: IdSchema.optional().describe("A branch: each item's stock there.") });

export const productRelationsGetContract = defineRoute({
  id: "productRelations.get",
  method: "GET",
  path: "/api/v1/product-relations/:productId",
  ...READ,
  params: ProductParams,
  querystring: Branch,
  summary: "A product's relations, every kind, and its part numbers",
  response: RelationsSchema,
});

export const productRelationsAddContract = defineRoute({
  id: "productRelations.add",
  method: "POST",
  path: "/api/v1/product-relations",
  ...WRITE,
  status: 201,
  body: z.object({
    kind: z.enum(RELATION_KINDS),
    productId: IdSchema.describe("supersedes: the current part."),
    relatedProductId: IdSchema.describe("supersedes: the old part it replaces."),
    note: z.string().trim().max(200).nullable().optional(),
    sortOrder: z.number().int().min(0).max(10_000).optional(),
  }),
  summary: "Link two products",
  description: "400 for the product itself, a pair linked this way already, an archived product (except as an old part), an old part that already has a replacement, or a supersession that would go round in a circle.",
  response: RelationsSchema,
});

export const productRelationsVoidContract = defineRoute({
  id: "productRelations.void",
  method: "POST",
  path: "/api/v1/product-relations/links/:id/void",
  ...WRITE,
  params: IdParams,
  summary: "Void a link (kept, no longer counted)",
  response: z.object({ id: IdSchema, status: z.literal("void") }),
});

export const partNumbersAddContract = defineRoute({
  id: "productRelations.partNumbers.add",
  method: "POST",
  path: "/api/v1/product-relations/:productId/part-numbers",
  ...WRITE,
  status: 201,
  params: ProductParams,
  body: z.object({
    number: z.string().trim().min(1).max(60).describe('As written ("04152-YZZA6"); looked up without case, spaces or dashes.'),
    kind: z.enum(PART_NUMBER_KINDS).optional().describe("Default oem."),
    maker: z.string().trim().max(80).nullable().optional(),
  }),
  summary: "Add a number the product is known by",
  description: "400 for the same number on the product twice.",
  response: RelationsSchema,
});

export const partNumbersVoidContract = defineRoute({
  id: "productRelations.partNumbers.void",
  method: "POST",
  path: "/api/v1/product-relations/part-numbers/:id/void",
  ...WRITE,
  params: IdParams,
  summary: "Void a part number",
  response: z.object({ id: IdSchema, status: z.literal("void") }),
});

const LookupResult = z.object({
  matched: Item.extend({ via: z.enum(["sku", "barcode", "part_number"]), partNumber: PartNumber.nullable() }),
  chain: z.array(Item).describe("From the matched part to the part that replaces it now."),
  current: Item,
  alternates: z.array(Item),
  compatible: z.array(Item),
  partNumbers: z.array(PartNumber).describe("The current part's numbers."),
});

export const partLookupContract = defineRoute({
  id: "productRelations.lookup",
  method: "GET",
  path: "/api/v1/product-relations/lookup",
  ...READ,
  permission: ["products.view", "pos.access"],
  querystring: Branch.extend({ number: z.string().trim().min(2).max(80).describe("An SKU, a barcode or a part number, as typed.") }),
  summary: "This number → the current part and its alternates",
  description: "One result per part the number leads to now; empty when nothing matches.",
  response: z.object({ number: z.string(), normalized: z.string(), results: z.array(LookupResult) }),
});

export const PRODUCT_RELATIONS_CONTRACTS = [
  partLookupContract,
  productRelationsGetContract,
  productRelationsAddContract,
  productRelationsVoidContract,
  partNumbersAddContract,
  partNumbersVoidContract,
] as const;
