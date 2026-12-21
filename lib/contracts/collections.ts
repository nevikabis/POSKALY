import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, Money, Quantity, decimalIn } from "./common";

/**
 * BT T3 Fashion (D-767; docs/business-types/00-shared-foundations.md "Season ও Collection"): seasons and collections, the
 * `collections` API module. A shared feature, not a plan's: any shop may switch it on (Settings → Inventory
 * "Collections"; a fashion shop starts with it on); a write while it is off is 400. `products.view` reads,
 * `products.edit` writes; a collection-wide offer is a promotion (`marketing.promotions`, the plan's `sales.promotions`).
 */

export const COLLECTION_STATUSES = ["active", "archived"] as const;

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, permission: "products.view", rateLimit: { action: "collections:read", preset: "browse" }, tags: ["collections"] } as const;
const WRITE = { auth: MEMBER, permission: "products.edit", rateLimit: { action: "collections:write", preset: "moderate" }, tags: ["collections"] } as const;
const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const CollectionSchema = component(
  "Collection",
  z.object({
    id: IdSchema,
    name: z.string(),
    season: z.string().nullable().describe('"Eid 2026", "Summer 2027".'),
    startsOn: z.string().nullable(),
    endsOn: z.string().nullable(),
    targetUnits: Quantity.nullable(),
    targetSales: Money.nullable(),
    note: z.string().nullable(),
    status: z.enum(COLLECTION_STATUSES),
    products: z.array(z.object({ id: IdSchema, name: z.string(), sku: z.string().nullable(), status: z.string() })).describe("In the collection's order."),
    updatedAt: InstantSchema,
  }),
  "A season's or a line's styles (BT T3 Fashion, D-767).",
);

const CollectionBody = z.object({
  name: z.string().trim().min(1).max(120),
  season: z.string().trim().max(60).nullable().optional(),
  startsOn: Day.nullable().optional(),
  endsOn: Day.nullable().optional(),
  targetUnits: decimalIn("quantity", { min: 0, max: 1_000_000_000 }).nullable().optional(),
  targetSales: decimalIn("money", { min: 0, max: 1_000_000_000_000 }).nullable().optional(),
  note: z.string().trim().max(500).nullable().optional(),
  status: z.enum(COLLECTION_STATUSES).optional().describe("Default active."),
  productIds: z.array(IdSchema).max(500).optional().describe("In order; replaced whole."),
});

export const collectionsListContract = defineRoute({
  id: "collections.list",
  method: "GET",
  path: "/api/v1/collections",
  ...READ,
  querystring: z.object({ status: z.enum(["active", "archived", "all"]).optional().describe("Default active.") }),
  summary: "The collections",
  description: "Active first, the latest starting first; at most 500.",
  response: z.object({ items: z.array(CollectionSchema) }),
});

export const collectionsCreateContract = defineRoute({
  id: "collections.create",
  method: "POST",
  path: "/api/v1/collections",
  ...WRITE,
  body: CollectionBody,
  summary: "Add a collection",
  description: 'Refused by field (its days in order, its targets 0 or more, a product unknown), or while Settings → Inventory "Collections" is off (400).',
  status: 201,
  response: CollectionSchema,
});

export const collectionsGetContract = defineRoute({
  id: "collections.get",
  method: "GET",
  path: "/api/v1/collections/:id",
  ...READ,
  params: IdParams,
  summary: "A collection",
  description: "With its products in order.",
  response: CollectionSchema,
});

export const collectionsUpdateContract = defineRoute({
  id: "collections.update",
  method: "PUT",
  path: "/api/v1/collections/:id",
  ...WRITE,
  params: IdParams,
  body: CollectionBody,
  summary: "Replace a collection",
  description: "Saved whole, its products too.",
  response: CollectionSchema,
});

export const collectionsOfferContract = defineRoute({
  id: "collections.offer",
  method: "POST",
  path: "/api/v1/collections/:id/offer",
  auth: MEMBER,
  permission: "marketing.promotions",
  rateLimit: { action: "collections:write", preset: "moderate" },
  tags: ["collections"],
  params: IdParams,
  body: z.object({
    percentOff: decimalIn("rate", { gt: 0, max: 100 }),
    name: z.string().trim().max(120).nullable().optional(),
    startsAt: InstantSchema.nullable().optional().describe("Default: the collection's first day, or now."),
    endsAt: InstantSchema.nullable().optional().describe("Default: the end of its last day, or none."),
  }),
  summary: "A collection-wide offer",
  description:
    "An ordinary promotion: a percent off each of the collection's products still on sale. A product added to the collection later is not in an offer already made. 403 MODULE_DISABLED without the plan's `sales.promotions`.",
  status: 201,
  response: z.object({ promotionId: IdSchema, name: z.string(), products: z.number().int() }),
});

export const COLLECTIONS_CONTRACTS = [collectionsListContract, collectionsCreateContract, collectionsGetContract, collectionsUpdateContract, collectionsOfferContract] as const;
