import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { Cost, decimalIn, IdSchema, InstantSchema, listPage, listQuery, Money, Quantity, Rate } from "./common";

/**
 * CG3 W2-T4 (G3.3, G4.5, G6.1, G6.5, G6.8; Q39): price lists (packages/core/src/price-lists/*) and the supplier catalogue
 * (packages/core/src/suppliers/supplier-items.ts).
 *
 * A price list is one entity (retail, wholesale, member, branch, promotion, another currency) with dates, weekday and hour
 * windows, quantity tiers per product, an optional rule for products without a row, and who it is for. Order of
 * resolution (the till's and the server's, till-core `priceListCandidates`): the customer's contract price, their own
 * list, their group's list, the group's price or discount, the channel's list, the branch's list, the base price; then the
 * best promotion. Read with `price_lists.view`; every write with `price_lists.manage`. A header write names the `version`
 * read (412) and is audited. The supplier catalogue: read with `suppliers.view` (costs with `products.view_cost`), written
 * with `suppliers.edit`.
 *
 * Plan features: `price_lists` for the first group, `inventory.purchasing` for the second (the join maps the route ids in
 * `features.ts`).
 */

const MEMBER = ["member"] as const;
const LIST_READ = { auth: MEMBER, permission: "price_lists.view", rateLimit: { action: "price-lists:read", preset: "browse" }, tags: ["price-lists"] } as const;
const LIST_WRITE = { auth: MEMBER, permission: "price_lists.manage", rateLimit: { action: "price-lists:write", preset: "moderate" }, tags: ["price-lists"] } as const;
const SUPPLIER_READ = { auth: MEMBER, permission: "suppliers.view", rateLimit: { action: "supplier-items:read", preset: "browse" }, tags: ["suppliers"] } as const;
const SUPPLIER_WRITE = { auth: MEMBER, permission: "suppliers.edit", rateLimit: { action: "supplier-items:write", preset: "moderate" }, tags: ["suppliers"] } as const;
const IdParams = z.object({ id: IdSchema });
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const Currency = z.string().regex(/^[A-Za-z]{3}$/, "An ISO 4217 code").transform((value) => value.toUpperCase());
const Kind = z.enum(["retail", "wholesale", "member", "branch", "promotion", "currency"]);
const Status = z.enum(["active", "off"]);
const State = z.enum(["active", "scheduled", "expired", "off"]);
const Channel = z.enum(["pos", "portal", "b2b", "online"]);
const Version = z.number().int().min(1).nullable().optional().describe("The `version` read: a write since answers 412.");

const WindowSchema = z.object({
  days: z.array(z.number().int().min(1).max(7)).min(1).max(7).describe("ISO weekdays: Monday 1 to Sunday 7."),
  from: z.number().int().min(0).max(1439).describe("Minutes since midnight on the business's clock."),
  to: z.number().int().min(1).max(1440).describe("Minutes since midnight, after `from`; excluded."),
});

const TierSchema = z.object({
  minQty: Quantity.describe("The least quantity of the sale line (in the item's own units) this tier prices."),
  price: Money.nullable().describe("One unit's price; null: `percentOff` prices it."),
  percentOff: Rate.nullable().describe("Percent off the shelf price; null: `price` prices it."),
});

export const PriceListAssignmentsSchema = component(
  "PriceListAssignments",
  z.object({
    customers: z.array(z.object({ id: IdSchema, name: z.string() })),
    groups: z.array(z.object({ id: IdSchema, name: z.string() })),
    channels: z.array(Channel),
    branches: z.array(z.object({ id: IdSchema, name: z.string() })),
  }),
  "Who a price list is for (CG3 W2-T4).",
);

export const PriceListSchema = component(
  "PriceList",
  z.object({
    id: IdSchema,
    name: z.string(),
    kind: Kind,
    currency: z.string(),
    status: Status,
    state: State.describe("`off`; `scheduled` before its first day; `expired` after its last; else `active`."),
    notes: z.string().nullable(),
    validFrom: Day.nullable(),
    validTo: Day.nullable(),
    windows: z.array(WindowSchema).describe("Empty: every day and hour."),
    rulePercentOff: Rate.nullable().describe("Products without a row: this percent off the shelf price; null: none."),
    roundTo: Money.nullable().describe("Round the rule's price to a multiple of this; null: the currency's places."),
    version: z.number().int(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
    assignments: PriceListAssignmentsSchema,
    productsPriced: z.number().int().describe("Every sellable product when the list has a rule, else the products with a row."),
    ownPrices: z.number().int().describe("Products (or variants) with a row of their own."),
    customersReached: z.number().int(),
    inForceNow: z.boolean().describe("On, dated and timed for this moment."),
  }),
  "A price list with who it is for and what it reaches (CG3 W2-T4, Q39).",
);

const ListRowSchema = z.object({
  id: IdSchema,
  name: z.string(),
  kind: Kind,
  currency: z.string(),
  status: Status,
  state: State,
  validFrom: Day.nullable(),
  validTo: Day.nullable(),
  windows: z.array(WindowSchema),
  rulePercentOff: Rate.nullable(),
  roundTo: Money.nullable(),
  products: z.number().int(),
  appliesTo: z.object({ customers: z.number().int(), groups: z.number().int(), channels: z.array(Channel), branches: z.number().int() }),
  updatedAt: InstantSchema,
});

const ItemViewSchema = z.object({
  productId: IdSchema,
  productName: z.string(),
  sku: z.string().nullable(),
  variantId: IdSchema.nullable(),
  variantName: z.string().nullable(),
  basePrice: Money.describe("The shelf price now (the variant's, else the product's)."),
  listPrice: Money.describe("The first tier's price (a percent off worked out from the shelf price)."),
  tiers: z.array(TierSchema),
});

const HeaderBody = z.object({
  name: z.string().trim().min(1).max(120),
  kind: Kind.default("retail"),
  currency: Currency.nullable().optional().describe("Default: the business's currency."),
  notes: z.string().trim().max(1000).nullable().optional(),
  validFrom: Day.nullable().optional(),
  validTo: Day.nullable().optional(),
  windows: z.array(WindowSchema).max(14).optional(),
  rulePercentOff: decimalIn("rate", { min: 0, max: 100 }).nullable().optional(),
  roundTo: decimalIn("money", { gt: 0 }).nullable().optional(),
});

const REFUSALS =
  "Refused: a name already in use (400 on `name`), a last day before the first, a window that ends before it starts, a rule over 100%. 409 `CONFLICT` with `details.priceListRefusal`: `currency_locked` (a list with prices keeps its currency), `item_limit` (a list holds at most 20,000 prices).";

export const priceListListContract = defineRoute({
  id: "priceLists.list",
  method: "GET",
  path: "/api/v1/price-lists",
  ...LIST_READ,
  querystring: listQuery({
    tab: z.enum(["all", "active", "scheduled", "expired", "off"]).default("all"),
    search: z.string().trim().max(200).optional(),
    kind: Kind.optional(),
    currency: Currency.optional(),
  }),
  summary: "The business's price lists, the latest changed first",
  description: "Each with its state, products priced and who it is for counted; `counts` gives the number in each tab.",
  response: listPage(ListRowSchema, { counts: z.object({ all: z.number().int(), active: z.number().int(), scheduled: z.number().int(), expired: z.number().int(), off: z.number().int() }) }),
});

export const priceListGetContract = defineRoute({
  id: "priceLists.get",
  method: "GET",
  path: "/api/v1/price-lists/:id",
  ...LIST_READ,
  params: IdParams,
  summary: "A price list",
  description: "Its header, who it is for, and what it reaches. The rows are read with `priceLists.items`.",
  response: PriceListSchema,
});

export const priceListCreateContract = defineRoute({
  id: "priceLists.create",
  method: "POST",
  path: "/api/v1/price-lists",
  ...LIST_WRITE,
  status: 201,
  body: HeaderBody.extend({
    start: z
      .discriminatedUnion("mode", [
        z.object({ mode: z.literal("empty") }),
        z.object({ mode: z.literal("rule"), percentOff: decimalIn("rate", { min: 0, max: 100 }), roundTo: decimalIn("money", { gt: 0 }).nullable().optional() }),
        z.object({ mode: z.literal("copy"), fromId: IdSchema }),
      ])
      .optional()
      .describe("Starting prices: empty (default), base prices minus a percent (a rule), or a copy of another list in the same currency."),
  }),
  summary: "Make a price list (active, for nobody yet)",
  description: `Assign it afterwards. ${REFUSALS}`,
  response: PriceListSchema,
});

export const priceListUpdateContract = defineRoute({
  id: "priceLists.update",
  method: "PUT",
  path: "/api/v1/price-lists/:id",
  ...LIST_WRITE,
  params: IdParams,
  body: HeaderBody.extend({ version: Version }),
  summary: "Save a price list's name, kind, dates, times and rule",
  description: `Saved whole. Its rows and who it is for are saved on their own routes. ${REFUSALS}`,
  response: PriceListSchema,
});

export const priceListStatusContract = defineRoute({
  id: "priceLists.status",
  method: "POST",
  path: "/api/v1/price-lists/:id/status",
  ...LIST_WRITE,
  params: IdParams,
  body: z.object({ status: Status, version: Version }),
  summary: "Turn a price list on or off",
  description: "A list is never deleted: off, it prices nothing and keeps its rows.",
  response: PriceListSchema,
});

export const priceListDuplicateContract = defineRoute({
  id: "priceLists.duplicate",
  method: "POST",
  path: "/api/v1/price-lists/:id/duplicate",
  ...LIST_WRITE,
  status: 201,
  params: IdParams,
  body: z.object({ name: z.string().trim().min(1).max(120).nullable().optional().describe("Default: the name and the word `copy`.") }),
  summary: "Copy a price list's header, rows and rule (for nobody)",
  description: REFUSALS,
  response: PriceListSchema,
});

export const priceListAssignContract = defineRoute({
  id: "priceLists.assign",
  method: "PUT",
  path: "/api/v1/price-lists/:id/assignments",
  ...LIST_WRITE,
  params: IdParams,
  body: z.object({
    customerIds: z.array(IdSchema).max(1000).optional(),
    groupIds: z.array(IdSchema).max(1000).optional(),
    channels: z.array(Channel).optional(),
    branchIds: z.array(IdSchema).max(1000).optional(),
    version: Version,
  }),
  summary: "Say who a price list is for (saved whole)",
  description:
    "A customer's own list beats their group's, then the channel's, then the branch's. A channel list that also names branches applies only at them; with no branches it applies at all of them. A list naming nobody applies to nobody. One taken off is stamped as ended, not deleted.",
  response: PriceListSchema,
});

export const priceListItemsContract = defineRoute({
  id: "priceLists.items",
  method: "GET",
  path: "/api/v1/price-lists/:id/items",
  ...LIST_READ,
  params: IdParams,
  querystring: listQuery({
    search: z.string().trim().max(200).optional(),
    categoryId: IdSchema.optional(),
    hasTiers: z.enum(["true", "false"]).optional().transform((value) => value === "true"),
  }),
  summary: "A price list's own prices, by product",
  description: "One row per product (or variant) with its tiers; products priced only by the list's rule are not listed.",
  response: listPage(ItemViewSchema),
});

const ItemWrite = z.object({
  productId: IdSchema,
  variantId: IdSchema.nullable().optional(),
  tiers: z
    .array(
      z.object({
        minQty: decimalIn("quantity", { gt: 0 }),
        price: decimalIn("money", { min: 0 }).nullable().optional(),
        percentOff: decimalIn("rate", { gt: 0, max: 100 }).nullable().optional(),
      }),
    )
    .max(12)
    .describe("The item's tiers whole; empty: the item comes off the list."),
});

export const priceListSaveItemsContract = defineRoute({
  id: "priceLists.saveItems",
  method: "PUT",
  path: "/api/v1/price-lists/:id/items",
  ...LIST_WRITE,
  params: IdParams,
  body: z.object({ items: z.array(ItemWrite).min(1).max(1000) }),
  summary: "Save items' tiers (a cell, the tiers sheet, an import)",
  description:
    "Each item's tiers are replaced whole in one transaction. A tier gives a price or a percent off, not both; two tiers never start at the same quantity. Refused: a gift card or a combo, a variant that is not the product's. Does not move the list's `version`.",
  response: z.object({ saved: z.number().int(), removed: z.number().int() }),
});

export const priceListBulkItemsContract = defineRoute({
  id: "priceLists.bulkItems",
  method: "POST",
  path: "/api/v1/price-lists/:id/items/bulk",
  ...LIST_WRITE,
  params: IdParams,
  body: z.object({
    items: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional() })).min(1).max(1000),
    mode: z.enum(["set", "adjust"]),
    value: z.number().describe("`set`: the first tier's price; `adjust`: percent to move it by (from its price, else the shelf price)."),
  }),
  summary: "Set or adjust the first tier of several items",
  description: "The bulk bar's Set price and Adjust by %. Other tiers stay as they are.",
  response: z.object({ saved: z.number().int() }),
});

export const priceListRemoveItemsContract = defineRoute({
  id: "priceLists.removeItems",
  method: "POST",
  path: "/api/v1/price-lists/:id/items/remove",
  ...LIST_WRITE,
  params: IdParams,
  body: z.object({ items: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional() })).min(1).max(1000) }),
  summary: "Take items off a price list (they go back to its rule)",
  response: z.object({ removed: z.number().int() }),
});

export const priceListOfProductContract = defineRoute({
  id: "priceLists.ofProduct",
  method: "GET",
  path: "/api/v1/price-lists/of-product/:id",
  ...LIST_READ,
  params: IdParams,
  summary: "The lists with prices for a product, each with its tiers",
  description: "The product form's Quantity prices card.",
  response: z.object({
    lists: z.array(z.object({ listId: IdSchema, name: z.string(), currency: z.string(), state: State, variantId: IdSchema.nullable(), tiers: z.array(TierSchema) })),
  }),
});

export const priceListCheckContract = defineRoute({
  id: "priceLists.check",
  method: "POST",
  path: "/api/v1/price-lists/check",
  ...LIST_READ,
  body: z.object({
    customerId: IdSchema.nullable().optional(),
    productId: IdSchema,
    variantId: IdSchema.nullable().optional(),
    qty: decimalIn("quantity", { gt: 0 }).optional(),
    locationId: IdSchema.nullable().optional().describe("Default: the business's first branch."),
    channel: Channel.optional(),
    day: Day.nullable().optional().describe("Default: today."),
    minute: z.number().int().min(0).max(1439).nullable().optional().describe("Minutes since midnight; default: now."),
  }),
  summary: "Check a price: what the till would charge, and which list won",
  description:
    "Runs the sale's own pricing (`linePriceFor`) for one customer, product, quantity, branch, channel and moment. A read: nothing is saved. `beaten` lists the other lists that priced it.",
  response: z.object({
    price: Money,
    source: z.string().describe("`list`, `channel`, `group_price`, `group_discount`, `contract` or `price_list`."),
    basePrice: Money,
    currency: z.string(),
    winner: z.object({ listId: IdSchema, name: z.string(), level: z.enum(["customer", "group", "channel", "branch"]), minQty: Quantity.nullable(), via: z.enum(["item", "rule"]) }).nullable(),
    beaten: z.array(z.object({ listId: IdSchema, name: z.string(), level: z.enum(["customer", "group", "channel", "branch"]), price: Money })),
    contract: z.object({ contractId: IdSchema, lineId: IdSchema }).nullable(),
  }),
});

// ---------------------------------------------------------------------------------------------- supplier catalogue

export const SupplierItemSchema = component(
  "SupplierItem",
  z.object({
    id: IdSchema,
    supplierId: IdSchema,
    productId: IdSchema,
    productName: z.string(),
    sku: z.string().nullable().describe("Our SKU."),
    variantId: IdSchema.nullable(),
    variantName: z.string().nullable(),
    supplierSku: z.string().nullable(),
    packQty: Quantity.describe("Units in one pack of theirs; 1: sold by the unit."),
    packLabel: z.string().nullable(),
    cost: Cost.nullable().describe("One unit's cost in `currency`; null without `products.view_cost`."),
    currency: z.string().nullable().describe("The supplier's currency for this item; null: the business's own."),
    breaks: z.array(z.object({ minQty: Quantity, cost: Cost })).describe("Price breaks, ascending; empty without `products.view_cost`."),
    minOrderQty: Quantity.nullable(),
    leadDays: z.number().int().nullable().describe("The item's own lead time; null: the supplier's default."),
    effectiveLeadDays: z.number().int().nullable().describe("What applies: the item's own, else the supplier's `leadDays`."),
    leadIsDefault: z.boolean(),
    isPreferred: z.boolean(),
    lastBoughtAt: InstantSchema.nullable(),
  }),
  "A product in a supplier's catalogue (CG3 W2-T4).",
);

const SupplierItemBody = z.object({
  supplierSku: z.string().trim().max(80).nullable().optional(),
  packQty: decimalIn("quantity", { gt: 0 }).nullable().optional(),
  packLabel: z.string().trim().max(40).nullable().optional(),
  cost: decimalIn("cost", { min: 0 }).nullable().optional(),
  currency: Currency.nullable().optional(),
  breaks: z.array(z.object({ minQty: decimalIn("quantity", { gt: 0 }), cost: decimalIn("cost", { min: 0 }) })).max(12).optional(),
  minOrderQty: decimalIn("quantity", { gt: 0 }).nullable().optional(),
  leadDays: z.number().int().min(0).max(3650).nullable().optional().describe("Null: the supplier's own `leadDays`."),
  isPreferred: z.boolean().optional().describe("Making it preferred takes the mark from the supplier that held it (`replacedPreferred` names them)."),
});

const SupplierItemAnswer = SupplierItemSchema.extend({ replacedPreferred: z.string().nullable().describe("The supplier that lost the preferred mark; null: none.") });

export const supplierItemListContract = defineRoute({
  id: "supplierItems.list",
  method: "GET",
  path: "/api/v1/suppliers/:id/items",
  ...SUPPLIER_READ,
  params: IdParams,
  querystring: listQuery({ search: z.string().trim().max(200).optional(), preferredOnly: z.enum(["true", "false"]).optional().transform((value) => value === "true") }),
  summary: "A supplier's catalogue, by product name",
  description: "Costs and price breaks only for a member who holds `products.view_cost`.",
  response: listPage(SupplierItemSchema),
});

export const supplierItemAddContract = defineRoute({
  id: "supplierItems.add",
  method: "POST",
  path: "/api/v1/suppliers/:id/items",
  ...SUPPLIER_WRITE,
  status: 201,
  params: IdParams,
  body: SupplierItemBody.extend({ productId: IdSchema, variantId: IdSchema.nullable().optional() }),
  summary: "Add a product to a supplier's catalogue",
  description:
    "Refused: a gift card or a combo, a variant that is not the product's, a negative cost. 409 `CONFLICT` with `details.supplierItemRefusal`: `already_listed` (the product is there), `supplier_archived`.",
  response: SupplierItemAnswer,
});

export const supplierItemUpdateContract = defineRoute({
  id: "supplierItems.update",
  method: "PUT",
  path: "/api/v1/supplier-items/:id",
  ...SUPPLIER_WRITE,
  params: IdParams,
  body: SupplierItemBody,
  summary: "Save a catalogue entry (its product stays)",
  response: SupplierItemAnswer,
});

export const supplierItemPreferredContract = defineRoute({
  id: "supplierItems.preferred",
  method: "POST",
  path: "/api/v1/supplier-items/:id/preferred",
  ...SUPPLIER_WRITE,
  params: IdParams,
  body: z.object({ preferred: z.boolean() }),
  summary: "Make a supplier the preferred one for a product, or give it up",
  description: "One preferred supplier per product (and variant): the supplier that held it loses it.",
  response: SupplierItemAnswer,
});

export const supplierItemRemoveContract = defineRoute({
  id: "supplierItems.remove",
  method: "POST",
  path: "/api/v1/supplier-items/:id/remove",
  ...SUPPLIER_WRITE,
  params: IdParams,
  summary: "Take a product out of a supplier's catalogue",
  description: "Kept for what was bought, no longer offered, never preferred.",
  response: z.object({ removed: z.literal(true) }),
});

export const supplierItemLineHintsContract = defineRoute({
  id: "supplierItems.lineHints",
  method: "POST",
  path: "/api/v1/suppliers/:id/items/line-hints",
  auth: MEMBER,
  permission: ["purchasing.create", "suppliers.view"],
  rateLimit: { action: "supplier-items:read", preset: "browse" },
  tags: ["suppliers"],
  params: IdParams,
  body: z.object({ lines: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: decimalIn("quantity", { gt: 0 }).nullable().optional() })).min(1).max(500) }),
  summary: "What a purchase order's lines take from the supplier's catalogue",
  description:
    "Per line: the supplier's SKU, pack, the unit cost for the quantity (a price break when one fits; only with `products.view_cost`), the minimum (`belowMinimum`), the pack hint (`packs`) and the lead time. A product outside the catalogue answers `inCatalogue` false.",
  response: z.object({
    lines: z.array(
      z.object({
        productId: IdSchema,
        variantId: IdSchema.nullable(),
        inCatalogue: z.boolean(),
        supplierSku: z.string().nullable(),
        packQty: Quantity.nullable(),
        packLabel: z.string().nullable(),
        unitCost: Cost.nullable(),
        currency: z.string().nullable(),
        minOrderQty: Quantity.nullable(),
        belowMinimum: z.boolean(),
        packs: z.number().int().nullable(),
        effectiveLeadDays: z.number().int().nullable(),
        isPreferred: z.boolean(),
      }),
    ),
  }),
});

export const PRICE_LISTS_CONTRACTS = [
  priceListListContract,
  priceListOfProductContract,
  priceListCheckContract,
  priceListGetContract,
  priceListCreateContract,
  priceListUpdateContract,
  priceListStatusContract,
  priceListDuplicateContract,
  priceListAssignContract,
  priceListItemsContract,
  priceListSaveItemsContract,
  priceListBulkItemsContract,
  priceListRemoveItemsContract,
  supplierItemListContract,
  supplierItemAddContract,
  supplierItemLineHintsContract,
  supplierItemUpdateContract,
  supplierItemPreferredContract,
  supplierItemRemoveContract,
] as const;
