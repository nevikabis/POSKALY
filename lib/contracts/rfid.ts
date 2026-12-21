import * as z from "zod";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, Quantity } from "./common";

/**
 * BT T3 Fashion (D-767; docs/business-types/00-shared-foundations.md "RFID bulk count ও exit alert"): RFID tags, bulk
 * reads, the exit gate and deactivation at the till, the `rfid` API module. A shared feature, not a plan's: any shop may
 * switch it on (Settings → Inventory "RFID"; a fashion shop starts with it on); a write while it is off is 400. A reader
 * (a handheld, a portal, the till's pad) signs in as a member and posts the EPCs it read, up to 5,000 at once; an EPC is
 * hex (8 to 64 digits; spaces, dashes and colons dropped) and a tag read many times counts once.
 */

export const RFID_TAG_STATUSES = ["in_stock", "sold", "void"] as const;
export const RFID_GATE_OUTCOMES = ["alert", "sold", "unknown", "void"] as const;

const MEMBER = ["member"] as const;
const Epcs = z.array(z.string().max(80)).max(5000);
const tags = ["rfid"] as const;

export const rfidTagsListContract = defineRoute({
  id: "rfid.tags.list",
  method: "GET",
  path: "/api/v1/rfid/tags",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: { action: "rfid:read", preset: "browse" },
  tags,
  querystring: z.object({
    locationId: IdSchema.optional(),
    productId: IdSchema.optional(),
    status: z.enum(RFID_TAG_STATUSES).optional(),
    limit: z.coerce.number().int().min(1).max(500).optional().describe("Default 200."),
  }),
  summary: "RFID tags",
  description: "The viewer's branches' tags (or one branch's, or one item's), the latest changed first; and how many of each item are in stock.",
  response: z.object({
    items: z.array(
      z.object({
        epc: z.string(),
        productId: IdSchema,
        variantId: IdSchema.nullable(),
        name: z.string(),
        sku: z.string().nullable(),
        locationId: IdSchema,
        status: z.enum(RFID_TAG_STATUSES),
        soldAt: InstantSchema.nullable(),
        lastSeenAt: InstantSchema.nullable(),
      }),
    ),
    inStockByItem: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), tags: z.number().int() })),
  }),
});

export const rfidTagsRegisterContract = defineRoute({
  id: "rfid.tags.register",
  method: "POST",
  path: "/api/v1/rfid/tags",
  auth: MEMBER,
  permission: "inventory.adjust",
  rateLimit: { action: "rfid:write", preset: "moderate" },
  tags,
  body: z.object({ locationId: IdSchema, productId: IdSchema, variantId: IdSchema.nullable().optional(), epcs: Epcs.min(1) }),
  summary: "Register tags on pieces of an item",
  description:
    "Refused whole: not a stock item (or not its variant), an EPC that is no EPC (400), one in stock on another piece (409). One already this item's here is skipped; a sold or void tag is reused.",
  status: 201,
  response: z.object({ registered: z.number().int(), skipped: z.number().int(), reused: z.number().int() }),
});

export const rfidTagsVoidContract = defineRoute({
  id: "rfid.tags.void",
  method: "POST",
  path: "/api/v1/rfid/tags/void",
  auth: MEMBER,
  permission: "inventory.adjust",
  rateLimit: { action: "rfid:write", preset: "moderate" },
  tags,
  body: z.object({ epcs: Epcs.min(1) }),
  summary: "Void tags",
  description: "Cut off, lost or damaged: they stop counting and alerting (the viewer's branches' only); they may be registered again.",
  response: z.object({ voided: z.number().int() }),
});

export const rfidTagsSoldContract = defineRoute({
  id: "rfid.tags.sold",
  method: "POST",
  path: "/api/v1/rfid/tags/sold",
  auth: MEMBER,
  permission: "pos.access",
  rateLimit: { action: "rfid:write", preset: "moderate" },
  tags,
  body: z.object({ epcs: Epcs.min(1), saleId: IdSchema.nullable().optional() }),
  summary: "Deactivate tags at the till",
  description: "Each tag in stock becomes sold (with the sale, when given); one not in stock is named and left. The stock itself moves with the sale, as always.",
  response: z.object({ sold: z.number().int(), notInStock: z.array(z.string()) }),
});

export const rfidTagsLookupContract = defineRoute({
  id: "rfid.tags.lookup",
  method: "POST",
  path: "/api/v1/rfid/lookup",
  auth: MEMBER,
  permission: "pos.access",
  rateLimit: { action: "rfid:read", preset: "lenient" },
  tags,
  body: z.object({ locationId: IdSchema, epcs: Epcs.min(1) }),
  summary: "The pieces some tags are, at the till",
  description: "Each tag in stock at the branch is a piece to sell (its product and variant); tags of another branch, sold or void, or never registered are named apart. Nothing moves.",
  response: z.object({
    pieces: z.array(z.object({ epc: z.string(), productId: IdSchema, variantId: IdSchema.nullable() })).describe("The tags in stock at the branch: the pieces to sell."),
    elsewhere: z.array(z.string()),
    notInStock: z.array(z.string()),
    unknown: z.array(z.string()),
  }),
});

const ReadResultSchema = z.object({
  location: z.object({ id: IdSchema, name: z.string() }),
  reads: z.number().int().describe("EPCs, once each."),
  duplicates: z.number().int(),
  lines: z.array(
    z.object({
      productId: IdSchema,
      variantId: IdSchema.nullable(),
      name: z.string(),
      sku: z.string().nullable(),
      onHand: Quantity,
      tagged: z.number().int().describe("Its tags in stock at the branch."),
      read: z.number().int(),
      missing: z.array(z.string()).describe("Tagged and not read (the first 50)."),
    }),
  ),
  elsewhere: z.array(z.object({ epc: z.string(), name: z.string(), status: z.enum(RFID_TAG_STATUSES), locationId: IdSchema })),
  unknown: z.array(z.string()),
  unknownCount: z.number().int(),
  invalid: z.array(z.string()),
});

export const rfidReadsContract = defineRoute({
  id: "rfid.reads.create",
  method: "POST",
  path: "/api/v1/rfid/reads",
  auth: MEMBER,
  permission: "inventory.count",
  rateLimit: { action: "rfid:read", preset: "moderate" },
  tags,
  body: z.object({ locationId: IdSchema, epcs: Epcs }),
  summary: "A bulk read at a branch",
  description:
    "Set against what the branch has: each item's stock, its tags in stock read and missing; tags of another branch, sold or void read here; EPCs never registered. Nothing moves.",
  response: ReadResultSchema,
});

export const rfidCountApplyContract = defineRoute({
  id: "rfid.counts.apply",
  method: "POST",
  path: "/api/v1/rfid/counts/:id",
  auth: MEMBER,
  permission: "inventory.count",
  rateLimit: { action: "rfid:write", preset: "moderate" },
  tags,
  params: z.object({ id: IdSchema.describe("An open stock count.") }),
  body: z.object({ epcs: Epcs.min(1) }),
  summary: "Put a bulk read into an open stock count",
  description: "Each item with tags in stock at the count's branch is counted at the tags read (added to the count when not on it). The count is finished and approved as any.",
  response: z.object({ taken: z.number().int().describe("How many items the count took figures for."), result: ReadResultSchema }),
});

export const rfidGateContract = defineRoute({
  id: "rfid.gate.read",
  method: "POST",
  path: "/api/v1/rfid/gate",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: { action: "rfid:gate", preset: "lenient" },
  tags,
  body: z.object({ locationId: IdSchema, epcs: Epcs }),
  summary: "What the exit gate read",
  description: "One event per EPC; a tag still in stock (not deactivated at the till) is an alert, answered with its item for the door's light and sound.",
  response: z.object({
    alerts: z.array(z.object({ epc: z.string(), name: z.string() })),
    events: z.array(z.object({ epc: z.string(), outcome: z.enum(RFID_GATE_OUTCOMES) })),
  }),
});

export const rfidGateListContract = defineRoute({
  id: "rfid.gate.list",
  method: "GET",
  path: "/api/v1/rfid/gate",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: { action: "rfid:read", preset: "browse" },
  tags,
  querystring: z.object({
    locationId: IdSchema.optional(),
    outcome: z.enum([...RFID_GATE_OUTCOMES, "all"]).optional().describe("Default alert."),
    limit: z.coerce.number().int().min(1).max(200).optional().describe("Default 100."),
  }),
  summary: "The exit gate's events",
  description: "The latest first, at the viewer's branches (or one).",
  response: z.object({ items: z.array(z.object({ epc: z.string(), outcome: z.enum(RFID_GATE_OUTCOMES), name: z.string(), locationId: IdSchema, readAt: InstantSchema })) }),
});

export const RFID_CONTRACTS = [
  rfidTagsListContract,
  rfidTagsRegisterContract,
  rfidTagsVoidContract,
  rfidTagsSoldContract,
  rfidTagsLookupContract,
  rfidReadsContract,
  rfidCountApplyContract,
  rfidGateContract,
  rfidGateListContract,
] as const;
