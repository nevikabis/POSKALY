import * as z from "zod";
import { PosSaleBodySchema } from "@/lib/sales/sale-schemas";

/**
 * The restaurant's API contracts (docs/port-v1.1/PLAN.md W3-T3; Posmic `packages/contracts/src/routes/restaurant.ts`
 * at 2469255c): for each route its method, path, the permission its gate asks, its rate limit, and the zod schemas of
 * its params, query and body. The route handlers under `app/api/restaurant/**` take their gate and their validation
 * from here and nowhere else, and the route tests read the same entries, so a route cannot drift from its contract.
 *
 * What changed from Posmic:
 * - Paths are this app's (`/api/restaurant/...`, no `/v1`); the floor plan is `GET /api/restaurant/floors`, the kitchen
 *   set-up `GET /api/restaurant/stations`, the set-up checklist `GET /api/restaurant/setup`, a product's modifier groups
 *   `/api/restaurant/modifiers/products/:id`, and this app's own change counter `GET /api/restaurant/changes` (D6).
 * - In scope only (D2): no bookings, waitlist, deliveries, tips, service charge, channel fees, packs, seat bills, tab
 *   parts or group pay, menu windows, waiters' sections by period. The kitchen's routes are W3-T2's
 *   (`app/api/restaurant/kitchen/**`), the guest QR's Wave Q's.
 * - Auth is this app's signed-in session (`withApi`); a till's worker is the operator switched in on it
 *   (lib/pos/operator.ts). Posmic's paired-device principal does not exist here, so a till names its register in the
 *   `X-Register-Id` header (`TAB_REGISTER_HEADER`) on every tab write, which holds the write to the tab's owner.
 * - Answers are this app's `{ success, data }` envelope with the services' views (numbers as numbers); requests still
 *   take a decimal as a string or a number (`decimalIn`), as Posmic's do.
 *
 * Zod only: the till's client code reads the same schemas and types.
 */

// ── Shared pieces (Posmic `routes/common.ts`) ────────────────────────────────────────────────

/** This app's 24-hex id, lower-cased (the services compare ids as stored). */
export const IdSchema = z
  .string()
  .regex(/^[0-9a-f]{24}$/i, "Not a valid id")
  .transform((value) => value.toLowerCase());
/** A device's key for one attempt of a write (the outbox key's shape). */
export const ClientRequestIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/, "Not a request key");

/** Decimal places a request may send, by what the column keeps (numeric(19,4) money, (20,6) quantities). */
const DECIMAL_SCALES = { money: 4, quantity: 6 } as const;
type DecimalKind = keyof typeof DECIMAL_SCALES;
/** 14 significant digits round-trip through a JS number at the column's scale. */
const maxForScale = (scale: number) => 10 ** (14 - scale);

function placesOf(value: number): number {
  const text = String(value);
  if (/e/i.test(text)) return Number.POSITIVE_INFINITY;
  const dot = text.indexOf(".");
  return dot === -1 ? 0 : text.length - dot - 1;
}

/** A request decimal: a decimal string or a JSON number with at most the kind's places, handed on as a number. */
export function decimalIn(kind: DecimalKind, bounds: { min?: number; gt?: number; max?: number } = {}) {
  const scale = DECIMAL_SCALES[kind];
  const message = `Expected a decimal string or a number with at most ${scale} decimal places`;
  const pattern = new RegExp(`^-?\\d+(?:\\.\\d{1,${scale}})?$`);
  let target = z.number().refine((value) => Math.abs(value) < maxForScale(scale), message);
  if (bounds.min !== undefined) target = target.refine((value) => value >= bounds.min!, `Must be at least ${bounds.min}`);
  if (bounds.gt !== undefined) target = target.refine((value) => value > bounds.gt!, `Must be more than ${bounds.gt}`);
  if (bounds.max !== undefined) target = target.refine((value) => value <= bounds.max!, `Must be at most ${bounds.max}`);
  return z
    .union([z.string().trim().regex(pattern, message), z.number().refine((value) => Number.isFinite(value) && placesOf(value) <= scale, message)], { error: message })
    .transform((value) => (typeof value === "number" ? value : Number(value)))
    .pipe(target);
}

export const MoneyIn = decimalIn("money");
export const QuantityIn = decimalIn("quantity");

export const LIST_LIMIT_DEFAULT = 50;
export const LIST_LIMIT_MAX = 200;

/** The opaque cursor a list hands out as `nextCursor`. */
export const CursorSchema = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/, "Not a cursor");

/** `?limit=&cursor=` with a route's own filters: limit 1 to 200 (default 50). */
function listQuery<S extends z.ZodRawShape>(filters: S) {
  return z.object({ limit: z.coerce.number().int().min(1).max(LIST_LIMIT_MAX).default(LIST_LIMIT_DEFAULT), cursor: CursorSchema.optional(), ...filters });
}

/** What a list page's cursor holds (encoded by the route, opaque to the client). */
export const TimeCursorKey = z.object({ t: z.string().min(1).max(64), id: z.string().regex(/^[0-9a-f]{24}$/) });
export const PositionCursorKey = z.object({ position: z.number().int(), id: z.string().regex(/^[0-9a-f]{24}$/) });
export const NameCursorKey = z.object({ name: z.string().max(400), id: z.string().regex(/^[0-9a-f]{24}$/) });

export { TAB_REGISTER_HEADER } from "./register-header";

// ── The contract shape ────────────────────────────────────────────────────────────────────────

export type RestaurantMethod = "GET" | "POST" | "PUT" | "PATCH";

export interface RestaurantContract {
  /** Posmic's contract id, kept so the two stay comparable. */
  id: string;
  method: RestaurantMethod;
  /** This app's path, `:name` for a dynamic segment (`app/api/<path with [name]>/route.ts`). */
  path: string;
  /** The keys the gate asks of the signed-in account: any of them, or all with `permissionMode: "all"`. */
  permission: readonly string[];
  permissionMode?: "any" | "all";
  rateLimit: { action: string; preset: "browse" | "lenient" | "moderate" };
  params?: z.ZodType;
  query?: z.ZodType;
  body?: z.ZodType;
  /** The till's sale: one read of the settings and tax tables for the request (withApi `requestScope`). */
  requestScope?: boolean;
}

function defineRoute<const C extends RestaurantContract>(contract: C): C {
  return contract;
}

/** Set-up writes: Restaurant → Floor plan, Stations, Modifiers. */
const MANAGE = { permission: ["restaurant.manage"], rateLimit: { action: "restaurant:manage", preset: "moderate" } } as const;
/** What the floor and the set-up screens read. */
const READ = { rateLimit: { action: "restaurant:read", preset: "browse" } } as const;
const FLOOR_READERS = ["restaurant.tables", "restaurant.manage"] as const;
/** A tab and every write to one: the till's key and the right to take tables' orders (Posmic `tabActor`). */
const TAB_WORK = { permission: ["pos.access", "restaurant.tables"], permissionMode: "all" } as const;
const TAB_READ = { ...TAB_WORK, rateLimit: { action: "restaurant:read", preset: "browse" } } as const;
const TAB_WRITE = { ...TAB_WORK, rateLimit: { action: "restaurant:tabs", preset: "lenient" } } as const;

const IdParams = z.object({ id: IdSchema });
const Name = (max: number) => z.string().trim().min(1).max(max);
const Shape = z.enum(["square", "round", "rectangle"]);
const Place = z.number().int().min(0).max(1000);
const Size = z.number().int().min(1).max(100);
const Rotation = z.number().int().min(0).max(359);
/** The place in a list; lower first. The stations' and the modifier groups' services take it as given. */
const Position = z.number().int().min(0).max(10_000);
const Output = z.enum(["screen", "printer", "both"]);
const PaperWidth = z.union([z.literal(58), z.literal(80)]);
const StationKind = z.enum(["cooking", "bar", "packaging"]);
const IncludeInactive = z.enum(["true", "false"]).optional();
const BranchQuery = z.object({ locationId: IdSchema, includeInactive: IncludeInactive });

// ── The floor plan ────────────────────────────────────────────────────────────────────────────

export const restaurantFloorPlanGetContract = defineRoute({
  id: "restaurant.floorPlan.get",
  method: "GET",
  path: "/api/restaurant/floors",
  ...READ,
  permission: FLOOR_READERS,
  query: BranchQuery,
});

export const restaurantFloorsCreateContract = defineRoute({
  id: "restaurant.floors.create",
  method: "POST",
  path: "/api/restaurant/floors",
  ...MANAGE,
  body: z.object({ locationId: IdSchema, name: Name(60), position: Position.optional() }),
});

export const restaurantFloorsUpdateContract = defineRoute({
  id: "restaurant.floors.update",
  method: "PATCH",
  path: "/api/restaurant/floors/:id",
  ...MANAGE,
  params: IdParams,
  body: z.object({ name: Name(60).optional(), position: Position.optional(), isActive: z.boolean().optional() }),
});

export const restaurantFloorsLayoutContract = defineRoute({
  id: "restaurant.floors.layout",
  method: "PUT",
  path: "/api/restaurant/floors/:id/layout",
  ...MANAGE,
  params: IdParams,
  body: z.object({ tables: z.array(z.object({ id: IdSchema, x: Place, y: Place, width: Size, height: Size, rotation: Rotation.optional() })).max(200) }),
});

export const restaurantTablesCreateContract = defineRoute({
  id: "restaurant.tables.create",
  method: "POST",
  path: "/api/restaurant/tables",
  ...MANAGE,
  body: z.object({
    floorId: IdSchema,
    name: Name(30),
    seats: z.number().int().min(1).max(100).optional(),
    shape: Shape.optional(),
    x: Place.optional(),
    y: Place.optional(),
    width: Size.optional(),
    height: Size.optional(),
    rotation: Rotation.optional(),
    position: Position.optional(),
  }),
});

export const restaurantTablesUpdateContract = defineRoute({
  id: "restaurant.tables.update",
  method: "PATCH",
  path: "/api/restaurant/tables/:id",
  ...MANAGE,
  params: IdParams,
  body: z.object({
    name: Name(30).optional(),
    seats: z.number().int().min(1).max(100).optional(),
    shape: Shape.optional(),
    x: Place.optional(),
    y: Place.optional(),
    width: Size.optional(),
    height: Size.optional(),
    rotation: Rotation.optional(),
    position: Position.optional(),
    isActive: z.boolean().optional(),
    /** Another floor of the same branch. */
    floorId: IdSchema.optional(),
  }),
});

/** RST16 (D-372): the table's "needs clearing" mark goes; a table already clear answers as it is. */
export const restaurantTablesClearContract = defineRoute({
  id: "restaurant.tables.clear",
  method: "POST",
  path: "/api/restaurant/tables/:id/clear",
  ...TAB_WRITE,
  params: IdParams,
});

// ── Sections (CG-47, D-500; no waiters by period in v1.1) ─────────────────────────────────────

export const restaurantSectionsListContract = defineRoute({
  id: "restaurant.sections.list",
  method: "GET",
  path: "/api/restaurant/sections",
  ...READ,
  permission: FLOOR_READERS,
  query: BranchQuery,
});

export const restaurantSectionsCreateContract = defineRoute({
  id: "restaurant.sections.create",
  method: "POST",
  path: "/api/restaurant/sections",
  ...MANAGE,
  body: z.object({ floorId: IdSchema, name: Name(60), position: Position.optional() }),
});

export const restaurantSectionsUpdateContract = defineRoute({
  id: "restaurant.sections.update",
  method: "PATCH",
  path: "/api/restaurant/sections/:id",
  ...MANAGE,
  params: IdParams,
  body: z.object({
    name: Name(60).optional(),
    position: Position.optional(),
    isActive: z.boolean().optional(),
    /** All its tables, on its floor: a table named leaves its other section; one left out leaves this one. */
    tableIds: z.array(IdSchema).max(200).optional(),
  }),
});

// ── Kitchen stations ──────────────────────────────────────────────────────────────────────────

const PrinterInput = z.object({ name: Name(120), paperWidth: PaperWidth.optional() });

/** A branch's stations, with Settings → Restaurant's kitchen rules (the kitchen display reads it too). */
export const restaurantKitchenSetupGetContract = defineRoute({
  id: "restaurant.kitchenSetup.get",
  method: "GET",
  path: "/api/restaurant/stations",
  ...READ,
  permission: ["restaurant.tables", "restaurant.kitchen", "restaurant.manage"],
  query: BranchQuery,
});

export const restaurantStationsCreateContract = defineRoute({
  id: "restaurant.stations.create",
  method: "POST",
  path: "/api/restaurant/stations",
  ...MANAGE,
  body: z.object({
    locationId: IdSchema,
    name: Name(60),
    output: Output.optional(),
    kind: StationKind.optional(),
    printer: PrinterInput.nullable().optional(),
    isDefault: z.boolean().optional(),
    position: Position.optional(),
    categoryIds: z.array(IdSchema).max(200).optional(),
  }),
});

export const restaurantStationsUpdateContract = defineRoute({
  id: "restaurant.stations.update",
  method: "PATCH",
  path: "/api/restaurant/stations/:id",
  ...MANAGE,
  params: IdParams,
  body: z.object({
    name: Name(60).optional(),
    output: Output.optional(),
    kind: StationKind.optional(),
    printer: PrinterInput.nullable().optional(),
    isDefault: z.boolean().optional(),
    position: Position.optional(),
    isActive: z.boolean().optional(),
    /** Replaces the station's categories. */
    categoryIds: z.array(IdSchema).max(200).optional(),
  }),
});

// ── Modifiers ─────────────────────────────────────────────────────────────────────────────────

const OptionInput = z.object({
  /** An option the group has (changed in place); none for a new option. */
  id: IdSchema.nullable().optional(),
  name: Name(60),
  priceDelta: decimalIn("money", { min: -1_000_000_000, max: 1_000_000_000 }).optional(),
  isActive: z.boolean().optional(),
  /** The group's usual option, which one tap adds; at most one option of a group is. */
  isDefault: z.boolean().optional(),
});

const GroupInput = z.object({
  name: Name(60),
  minSelect: z.number().int().min(0).max(50).optional(),
  maxSelect: z.number().int().min(1).max(50).nullable().optional(),
  position: Position.optional(),
  isActive: z.boolean().optional(),
  /** In order; on a change, an option the group has that is left out is switched off. */
  options: z
    .array(OptionInput)
    .min(1)
    .max(50)
    .refine((options) => options.filter((option) => option.isDefault === true).length <= 1, { message: "A group has at most one usual option" }),
});

export const restaurantModifierGroupsListContract = defineRoute({
  id: "restaurant.modifierGroups.list",
  method: "GET",
  path: "/api/restaurant/modifiers",
  ...READ,
  permission: FLOOR_READERS,
  query: listQuery({ search: z.string().trim().max(60).optional(), active: z.enum(["true", "false"]).optional() }),
});

export const restaurantModifierGroupsCreateContract = defineRoute({
  id: "restaurant.modifierGroups.create",
  method: "POST",
  path: "/api/restaurant/modifiers",
  ...MANAGE,
  body: GroupInput,
});

export const restaurantModifierGroupsGetContract = defineRoute({
  id: "restaurant.modifierGroups.get",
  method: "GET",
  path: "/api/restaurant/modifiers/:id",
  ...READ,
  permission: FLOOR_READERS,
  params: IdParams,
});

export const restaurantModifierGroupsUpdateContract = defineRoute({
  id: "restaurant.modifierGroups.update",
  method: "PUT",
  path: "/api/restaurant/modifiers/:id",
  ...MANAGE,
  params: IdParams,
  body: GroupInput,
});

/** RST13 (RG-08): the "Add to items" dialog's checklist, by name, a page at a time. */
export const restaurantModifierGroupCandidatesContract = defineRoute({
  id: "restaurant.modifierGroups.candidates",
  method: "GET",
  path: "/api/restaurant/modifiers/:id/products",
  ...READ,
  permission: ["restaurant.manage"],
  params: IdParams,
  query: listQuery({ categoryId: IdSchema.optional(), search: z.string().trim().max(60).optional() }),
});

/** RST13 (RG-08): a group put on many items at once, or taken off. */
export const restaurantModifierGroupProductsContract = defineRoute({
  id: "restaurant.modifierGroups.products",
  method: "POST",
  path: "/api/restaurant/modifiers/:id/products",
  ...MANAGE,
  params: IdParams,
  body: z
    .object({
      action: z.enum(["attach", "detach"]),
      productIds: z.array(IdSchema).min(1).max(500).optional(),
      categoryId: IdSchema.optional(),
    })
    .refine((body) => (body.productIds === undefined) !== (body.categoryId === undefined), { message: "Name the items or a category, not both", path: ["productIds"] }),
});

export const restaurantProductModifiersGetContract = defineRoute({
  id: "restaurant.productModifiers.get",
  method: "GET",
  path: "/api/restaurant/modifiers/products/:id",
  ...READ,
  permission: FLOOR_READERS,
  params: IdParams,
});

export const restaurantProductModifiersSetContract = defineRoute({
  id: "restaurant.productModifiers.set",
  method: "PUT",
  path: "/api/restaurant/modifiers/products/:id",
  ...MANAGE,
  params: IdParams,
  /** In the order the till asks them; an empty list offers none. */
  body: z.object({ groupIds: z.array(IdSchema).max(10) }),
});

// ── Settings → Restaurant's set-up checklist (RST13, RG-08) ───────────────────────────────────

/** Read on Settings → Restaurant too, so the key that opens that page opens this (the Owner's `settings.restaurant`). */
export const restaurantSetupStatusContract = defineRoute({
  id: "restaurant.setupStatus.get",
  method: "GET",
  path: "/api/restaurant/setup",
  ...READ,
  permission: ["restaurant.manage", "settings.restaurant"],
});

// ── The branch's change counter (this app's own, D6) ────────────────────────────────────────────

/** The tables view and the kitchen display poll it every 4 s and reload when `seq` moved past `since`. */
export const restaurantChangesContract = defineRoute({
  id: "restaurant.changes.get",
  method: "GET",
  path: "/api/restaurant/changes",
  permission: ["restaurant.tables", "restaurant.kitchen", "restaurant.manage"],
  rateLimit: { action: "restaurant:changes", preset: "browse" },
  query: z.object({ locationId: IdSchema, since: z.coerce.number().int().min(0).optional() }),
});

// ── Tabs (RST3, D-328) ────────────────────────────────────────────────────────────────────────

/** The tab's version you read; another answers 409 CONFLICT with the version it has. */
const Version = z.number().int().min(1);
/** One key per attempt: the same key again answers the first answer and does nothing twice. */
const TabRequestKey = ClientRequestIdSchema.nullable().optional();
const Guests = z.number().int().min(1).max(500);
/** Deliveries are not in v1.1 (D2). */
const TabKind = z.enum(["table", "dine_in", "pickup"]);
const TabParams = z.object({ id: IdSchema });
const ModifierChoices = z
  .array(z.object({ optionId: IdSchema }))
  .max(50)
  .nullable()
  .optional();
const TabLineInput = z.object({
  productId: IdSchema,
  variantId: IdSchema.nullable().optional(),
  qty: QuantityIn,
  modifiers: ModifierChoices,
  note: z.string().max(1000).nullable().optional(),
  /** CG-17 (D-463): the seat it is for, 1 to the tab's guests; absent or null: the table shares it. */
  seat: z.number().int().min(1).max(500).nullable().optional(),
  /** CG-47 (D-500): the course it is in, 1 to the business's courses; absent or null: none. */
  course: z.number().int().min(1).max(10).nullable().optional(),
});
const LinesQty = z
  .array(z.object({ lineId: IdSchema, qty: decimalIn("quantity", { gt: 0 }).nullable().optional() }))
  .min(1)
  .max(500);
const ApprovalInput = z.object({ userId: z.string().max(64), pin: z.string().min(1).max(16) }).nullable().optional();

export const restaurantTabsListContract = defineRoute({
  id: "restaurant.tabs.list",
  method: "GET",
  path: "/api/restaurant/tabs",
  // CG-TB (D-464): the floor's tabs are read without the till's key (a host who follows the floor); a tab itself keeps it.
  permission: ["restaurant.tables"],
  rateLimit: { action: "restaurant:read", preset: "browse" },
  query: listQuery({ locationId: IdSchema, tableId: IdSchema.optional() }),
});

export const restaurantTabsGetContract = defineRoute({
  id: "restaurant.tabs.get",
  method: "GET",
  path: "/api/restaurant/tabs/:id",
  ...TAB_READ,
  params: TabParams,
});

export const restaurantTabsOpenContract = defineRoute({
  id: "restaurant.tabs.open",
  method: "POST",
  path: "/api/restaurant/tabs",
  ...TAB_WRITE,
  body: z.object({
    locationId: IdSchema,
    registerId: IdSchema.nullable().optional(),
    kind: TabKind.optional(),
    tableId: IdSchema.nullable().optional(),
    label: z.string().trim().max(60).nullable().optional(),
    guests: Guests.nullable().optional(),
    serverId: IdSchema.nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    notes: z.string().max(4000).nullable().optional(),
    lines: z.array(TabLineInput).max(500).optional(),
    clientRequestId: ClientRequestIdSchema.nullable().optional(),
  }),
});

export const restaurantTabsUpdateContract = defineRoute({
  id: "restaurant.tabs.update",
  method: "PATCH",
  path: "/api/restaurant/tabs/:id",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({
    version: Version,
    label: z.string().trim().min(1).max(60).optional(),
    guests: Guests.nullable().optional(),
    serverId: IdSchema.nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    notes: z.string().max(4000).nullable().optional(),
    clientRequestId: TabRequestKey,
  }),
});

export const restaurantTabsAddContract = defineRoute({
  id: "restaurant.tabs.add",
  method: "POST",
  path: "/api/restaurant/tabs/:id/lines",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({ version: Version, lines: z.array(TabLineInput).min(1).max(500), clientRequestId: TabRequestKey }),
});

export const restaurantTabsChangeLineContract = defineRoute({
  id: "restaurant.tabs.changeLine",
  method: "PATCH",
  path: "/api/restaurant/tabs/:id/lines/:lineId",
  ...TAB_WRITE,
  params: z.object({ id: IdSchema, lineId: IdSchema }),
  body: z.object({
    version: Version,
    qty: QuantityIn.optional(),
    modifiers: ModifierChoices,
    note: z.string().max(1000).nullable().optional(),
    /** RST11 (RG-10, D-374): true holds the item to send later; false clears the mark. */
    held: z.boolean().optional(),
    course: z.number().int().min(1).max(10).nullable().optional(),
    clientRequestId: TabRequestKey,
  }),
});

export const restaurantTabsVoidContract = defineRoute({
  id: "restaurant.tabs.void",
  method: "POST",
  path: "/api/restaurant/tabs/:id/void",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({ version: Version, lines: LinesQty, reason: z.string().trim().max(500).nullable().optional(), approval: ApprovalInput, clientRequestId: TabRequestKey }),
});

export const restaurantTabsSendContract = defineRoute({
  id: "restaurant.tabs.send",
  method: "POST",
  path: "/api/restaurant/tabs/:id/send",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({
    version: Version,
    /** The items to send; every item not yet sent when absent, except those held to send later. */
    lineIds: z.array(IdSchema).max(500).nullable().optional(),
    clientRequestId: ClientRequestIdSchema.nullable().optional(),
    priority: z.enum(["normal", "rush"]).optional(),
    /** CG-47 (D-500): fire this course ("call away"). Not with `lineIds`. */
    course: z.number().int().min(1).max(10).nullable().optional(),
    holdLaterCourses: z.boolean().nullable().optional(),
  }),
});

export const restaurantTabsTransferContract = defineRoute({
  id: "restaurant.tabs.transfer",
  method: "POST",
  path: "/api/restaurant/tabs/:id/transfer",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({ version: Version, tableId: IdSchema.nullable().optional(), kind: TabKind.optional(), clientRequestId: TabRequestKey }),
});

export const restaurantTabsMergeContract = defineRoute({
  id: "restaurant.tabs.merge",
  method: "POST",
  path: "/api/restaurant/tabs/:id/merge",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({ version: Version, from: z.array(z.object({ tabId: IdSchema, version: Version })).min(1).max(20), clientRequestId: TabRequestKey }),
});

export const restaurantTabsSplitContract = defineRoute({
  id: "restaurant.tabs.split",
  method: "POST",
  path: "/api/restaurant/tabs/:id/split",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({
    version: Version,
    lines: LinesQty,
    label: z.string().trim().max(60).nullable().optional(),
    guests: Guests.nullable().optional(),
    tableId: IdSchema.nullable().optional(),
    clientRequestId: TabRequestKey,
  }),
});

/**
 * `reason` is asked by the service, which knows where the write comes from (the body does not): once the kitchen has an
 * item, and always from no till (a manager's override), a cancel without one is 400.
 */
export const restaurantTabsCancelContract = defineRoute({
  id: "restaurant.tabs.cancel",
  method: "POST",
  path: "/api/restaurant/tabs/:id/cancel",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({ version: Version, reason: z.string().trim().max(500).nullable().optional(), approval: ApprovalInput }),
});

/**
 * W7 (F3): this register becomes the tab's owner. Online only: never an outbox kind. From no till (Restaurant → Tables) a
 * manager names the register that takes it, and says why (`reason`, kept in the Activity log): the service refuses a
 * take-over from no till without one (400); a till taking an order to itself sends none.
 */
export const restaurantTabsTakeOverContract = defineRoute({
  id: "restaurant.tabs.takeOver",
  method: "POST",
  path: "/api/restaurant/tabs/:id/take-over",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({ version: Version, registerId: IdSchema.nullable().optional(), reason: z.string().trim().max(500).nullable().optional() }),
});

/**
 * The till's sale of a tab (`createSale` with the tab as its `draftId`, the version read as its `draftVersion`): the
 * POS sale's body without the offline replay's, the kiosk's and the quotation's fields (a tab is paid online only, D7),
 * its `lines` optional (the tab's are sold; when sent they must hold the same items). The path's id is the tab (its
 * draft). The service holds the rest: the right, the owning register, every item sent (409 TAB_HAS_UNSENT).
 */
export const TabPayBodySchema = PosSaleBodySchema.omit({
  localReceiptNumber: true,
  offlinePass: true,
  soldAt: true,
  cashierId: true,
  kioskOrderId: true,
  kioskClaimToken: true,
  kioskCartSessionId: true,
  quotationId: true,
}).extend({
  lines: PosSaleBodySchema.shape.lines.default([]),
  /** The tab's version the till read: a tab changed since is refused (409), not sold from stale lines. */
  version: Version,
  /**
   * What the tab's bill came to when the till showed it (`totals.total` of `POST /api/restaurant/tabs/:id/bill`, before
   * cash rounding): a sale that now comes to another sum is refused (409 TAB_BILL_STALE), and the till reads the bill again.
   */
  billTotal: z.number().finite().min(0),
  /** rst-t3 (RST15, D-351): the tip on top of the bill; the tenders pay both. Owed to the tab's waiter, else the cashier. */
  tip: MoneyIn.nullable().optional(),
});

/**
 * A tab's bill as its sale will charge it (lib/restaurant/tab-bill.ts): a read, by POST because it takes what the sale's
 * body takes of its pricing (the customer the till names, a new one named at the counter, tax-free on request). The till's
 * review shows it, and its payment charges it and says so (`billTotal`).
 */
export const restaurantTabsBillContract = defineRoute({
  id: "restaurant.tabs.bill",
  method: "POST",
  path: "/api/restaurant/tabs/:id/bill",
  ...TAB_READ,
  // A read: one picture of the settings and the catalogue for the whole request, as a GET has.
  requestScope: true,
  params: TabParams,
  body: z.object({ customerId: IdSchema.nullable().optional(), customer: PosSaleBodySchema.shape.customer, taxExempt: PosSaleBodySchema.shape.taxExempt }),
});

export const restaurantTabsPayContract = defineRoute({
  id: "restaurant.tabs.pay",
  method: "POST",
  path: "/api/restaurant/tabs/:id/pay",
  ...TAB_WORK,
  // The sale's own bucket, as Posmic's pay and the till's POST /api/pos/sales share it.
  rateLimit: { action: "pos:sales", preset: "lenient" },
  requestScope: true,
  params: TabParams,
  body: TabPayBodySchema,
});

/** Every route this file defines, in the order above. */
export const RESTAURANT_CONTRACTS: readonly RestaurantContract[] = [
  restaurantFloorPlanGetContract,
  restaurantFloorsCreateContract,
  restaurantFloorsUpdateContract,
  restaurantFloorsLayoutContract,
  restaurantTablesCreateContract,
  restaurantTablesUpdateContract,
  restaurantTablesClearContract,
  restaurantSectionsListContract,
  restaurantSectionsCreateContract,
  restaurantSectionsUpdateContract,
  restaurantKitchenSetupGetContract,
  restaurantStationsCreateContract,
  restaurantStationsUpdateContract,
  restaurantModifierGroupsListContract,
  restaurantModifierGroupsCreateContract,
  restaurantModifierGroupsGetContract,
  restaurantModifierGroupsUpdateContract,
  restaurantModifierGroupCandidatesContract,
  restaurantModifierGroupProductsContract,
  restaurantProductModifiersGetContract,
  restaurantProductModifiersSetContract,
  restaurantSetupStatusContract,
  restaurantChangesContract,
  restaurantTabsListContract,
  restaurantTabsGetContract,
  restaurantTabsOpenContract,
  restaurantTabsUpdateContract,
  restaurantTabsAddContract,
  restaurantTabsChangeLineContract,
  restaurantTabsVoidContract,
  restaurantTabsSendContract,
  restaurantTabsTransferContract,
  restaurantTabsMergeContract,
  restaurantTabsSplitContract,
  restaurantTabsCancelContract,
  restaurantTabsTakeOverContract,
  restaurantTabsBillContract,
  restaurantTabsPayContract,
];

// --- rst-t5 ---
// RST16 (D-372) bookings, CG-18 (D-463) their deposits, CG-16 (D-463) the waitlist (Posmic routes/restaurant.ts).
const BookingPartySize = z.number().int().min(1).max(500);
const BookingDuration = z.number().int().min(15).max(720);
const BookingInstant = z.string().trim().min(1).max(40).refine((value) => !Number.isNaN(Date.parse(value)), "Not a date and time");
const BookingMoneyMethod = z.enum(["cash", "card", "bank", "manual"]);
const PartyName = z.string().trim().min(1).max(80);
const QuotedMinutes = z.number().int().min(0).max(600);
const BOOKINGS = { permission: ["restaurant.tables"] } as const;
const BOOKING_READ = { ...BOOKINGS, rateLimit: { action: "restaurant:read", preset: "browse" } } as const;
const BOOKING_WRITE = { ...BOOKINGS, rateLimit: { action: "restaurant:bookings", preset: "moderate" } } as const;

export const restaurantBookingsListContract = defineRoute({
  id: "restaurant.bookings.list",
  method: "GET",
  path: "/api/restaurant/bookings",
  ...BOOKING_READ,
  query: listQuery({
    locationId: IdSchema,
    from: BookingInstant,
    to: BookingInstant,
    status: z.enum(["booked", "seated", "cancelled", "no_show"]).optional(),
    tableId: IdSchema.optional(),
  }),
});

export const restaurantBookingsGetContract = defineRoute({ id: "restaurant.bookings.get", method: "GET", path: "/api/restaurant/bookings/:id", ...BOOKING_READ, params: z.object({ id: IdSchema }) });

export const restaurantBookingsCreateContract = defineRoute({
  id: "restaurant.bookings.create",
  method: "POST",
  path: "/api/restaurant/bookings",
  ...BOOKING_WRITE,
  body: z.object({
    locationId: IdSchema,
    tableId: IdSchema.nullable().optional(),
    name: PartyName,
    phone: z.string().trim().max(30).nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    partySize: BookingPartySize,
    startsAt: BookingInstant,
    durationMinutes: BookingDuration.nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
    allowOverlap: z.boolean().optional(),
  }),
});

export const restaurantBookingsUpdateContract = defineRoute({
  id: "restaurant.bookings.update",
  method: "PATCH",
  path: "/api/restaurant/bookings/:id",
  ...BOOKING_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({
    tableId: IdSchema.nullable().optional(),
    name: PartyName.optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    partySize: BookingPartySize.optional(),
    startsAt: BookingInstant.optional(),
    durationMinutes: BookingDuration.nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
    allowOverlap: z.boolean().optional(),
  }),
});

export const restaurantBookingsCancelContract = defineRoute({
  id: "restaurant.bookings.cancel",
  method: "POST",
  path: "/api/restaurant/bookings/:id/cancel",
  ...BOOKING_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({ reason: z.string().trim().max(500).nullable().optional() }),
});

export const restaurantBookingsNoShowContract = defineRoute({ id: "restaurant.bookings.noShow", method: "POST", path: "/api/restaurant/bookings/:id/no-show", ...BOOKING_WRITE, params: z.object({ id: IdSchema }) });

export const restaurantBookingsSeatContract = defineRoute({
  id: "restaurant.bookings.seat",
  method: "POST",
  path: "/api/restaurant/bookings/:id/seat",
  ...TAB_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({ registerId: IdSchema.nullable().optional(), tableId: IdSchema.nullable().optional(), guests: Guests.nullable().optional() }),
});

export const restaurantBookingsDepositContract = defineRoute({
  id: "restaurant.bookings.deposit",
  method: "POST",
  path: "/api/restaurant/bookings/:id/deposit",
  ...BOOKING_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({
    amount: decimalIn("money", { gt: 0 }),
    method: BookingMoneyMethod,
    reference: z.string().trim().max(120).nullable().optional(),
    registerId: IdSchema.nullable().optional(),
    registerSessionId: z.string().max(64).nullable().optional(),
    registerSessionKey: z.string().max(64).nullable().optional(),
    clientRequestId: ClientRequestIdSchema,
  }),
});

export const restaurantBookingsDepositRefundContract = defineRoute({
  id: "restaurant.bookings.depositRefund",
  method: "POST",
  path: "/api/restaurant/bookings/:id/deposit/refund",
  ...BOOKING_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({
    method: BookingMoneyMethod,
    accountId: IdSchema.nullable().optional(),
    reference: z.string().trim().max(120).nullable().optional(),
    reason: z.string().trim().min(1).max(500),
    allowOverdraw: z.boolean().optional(),
    clientRequestId: ClientRequestIdSchema,
  }),
});

export const restaurantWaitlistListContract = defineRoute({
  id: "restaurant.waitlist.list",
  method: "GET",
  path: "/api/restaurant/waitlist",
  ...BOOKING_READ,
  query: listQuery({ locationId: IdSchema, status: z.enum(["waiting", "all"]).optional() }),
});

export const restaurantWaitlistTablesContract = defineRoute({
  id: "restaurant.waitlist.tables",
  method: "GET",
  path: "/api/restaurant/waitlist/tables",
  ...BOOKING_READ,
  query: z.object({ locationId: IdSchema, partySize: z.coerce.number().int().min(1).max(500) }),
});

export const restaurantWaitlistCreateContract = defineRoute({
  id: "restaurant.waitlist.create",
  method: "POST",
  path: "/api/restaurant/waitlist",
  ...BOOKING_WRITE,
  body: z.object({
    locationId: IdSchema,
    name: PartyName,
    phone: z.string().trim().max(30).nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    partySize: BookingPartySize,
    quotedMinutes: QuotedMinutes.nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
  }),
});

export const restaurantWaitlistUpdateContract = defineRoute({
  id: "restaurant.waitlist.update",
  method: "PATCH",
  path: "/api/restaurant/waitlist/:id",
  ...BOOKING_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({
    name: PartyName.optional(),
    phone: z.string().trim().max(30).nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    partySize: BookingPartySize.optional(),
    quotedMinutes: QuotedMinutes.nullable().optional(),
    note: z.string().max(1000).nullable().optional(),
  }),
});

export const restaurantWaitlistCloseContract = defineRoute({
  id: "restaurant.waitlist.close",
  method: "POST",
  path: "/api/restaurant/waitlist/:id/close",
  ...BOOKING_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({ status: z.enum(["left", "cancelled"]), reason: z.string().trim().max(500).nullable().optional() }),
});

export const restaurantWaitlistSeatContract = defineRoute({
  id: "restaurant.waitlist.seat",
  method: "POST",
  path: "/api/restaurant/waitlist/:id/seat",
  ...TAB_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({ tableId: IdSchema.nullable().optional(), registerId: IdSchema.nullable().optional(), guests: Guests.nullable().optional() }),
});

/** rst-t5's routes (kept apart from RESTAURANT_CONTRACTS so the tabs merge without conflicts; the merge folds them in). */
export const RST_T5_CONTRACTS: readonly RestaurantContract[] = [
  restaurantBookingsListContract,
  restaurantBookingsGetContract,
  restaurantBookingsCreateContract,
  restaurantBookingsUpdateContract,
  restaurantBookingsCancelContract,
  restaurantBookingsNoShowContract,
  restaurantBookingsSeatContract,
  restaurantBookingsDepositContract,
  restaurantBookingsDepositRefundContract,
  restaurantWaitlistListContract,
  restaurantWaitlistTablesContract,
  restaurantWaitlistCreateContract,
  restaurantWaitlistUpdateContract,
  restaurantWaitlistCloseContract,
  restaurantWaitlistSeatContract,
];
// --- end rst-t5 ---

/** A contract's parsed input, for the till's client code. */
export type ContractBody<C extends RestaurantContract> = C["body"] extends z.ZodType ? z.input<C["body"]> : never;
export type ContractQuery<C extends RestaurantContract> = C["query"] extends z.ZodType ? z.input<C["query"]> : never;

// --- rst-t2 --- (posmic packages/contracts/src/routes/recipes.ts, restaurant option ingredients): a product's recipe
// and a modifier option's ingredients, over lib/recipes/recipe-store.ts. Paths are this app's; a restaurant shop only.
const RecipeLineInputSchema = z.object({
  productId: IdSchema,
  variantId: IdSchema.nullable().optional(),
  qty: z.number().finite().gt(0),
  unitId: IdSchema.nullable().optional(),
  wastePercent: z.number().finite().min(0).max(500).nullable().optional(),
});

export const restaurantRecipesGetContract = defineRoute({
  id: "restaurant.recipes.get",
  method: "GET",
  path: "/api/restaurant/recipes/:id",
  ...READ,
  permission: ["products.view"],
  params: IdParams,
});

export const restaurantRecipesSetContract = defineRoute({
  id: "restaurant.recipes.set",
  method: "PUT",
  path: "/api/restaurant/recipes/:id",
  permission: ["products.edit"],
  rateLimit: { action: "restaurant:manage", preset: "moderate" },
  params: IdParams,
  body: z.object({
    recipes: z
      .array(
        z.object({
          variantId: IdSchema.nullable().optional(),
          yieldQty: z.number().finite().gt(0).max(1_000_000).nullable().optional(),
          lines: z.array(RecipeLineInputSchema).min(1).max(50),
        }),
      )
      .max(501),
    version: z.number().int().min(0).nullable().optional(),
  }),
});

export const restaurantRecipeIngredientsContract = defineRoute({
  id: "restaurant.recipes.ingredients",
  method: "GET",
  path: "/api/restaurant/recipes/ingredients",
  ...READ,
  permission: ["products.view", "restaurant.manage"],
  query: z.object({
    search: z.string().trim().max(60).optional(),
    ids: z.string().max(2000).optional(),
    limit: z.coerce.number().int().min(1).max(50).optional(),
  }),
});

export const restaurantOptionIngredientsGetContract = defineRoute({
  id: "restaurant.modifierGroups.ingredients.get",
  method: "GET",
  path: "/api/restaurant/modifiers/:id/ingredients",
  ...READ,
  permission: ["restaurant.manage"],
  params: IdParams,
});

export const restaurantOptionIngredientsSetContract = defineRoute({
  id: "restaurant.modifierGroups.ingredients.set",
  method: "PUT",
  path: "/api/restaurant/modifiers/:id/ingredients",
  ...MANAGE,
  params: IdParams,
  body: z.object({ options: z.array(z.object({ optionId: IdSchema, lines: z.array(RecipeLineInputSchema).max(50) })).min(1).max(100) }),
});
// --- end rst-t2 ---
// --- rst-t3 ---
// Tips, the service charge's waiver, the bill split (parts, seats, pay together) and the tips report (Posmic RST8, RST15,
// CG-17, CG-47). Rights: Posmic's `restaurant.waive_service_charge` and `restaurant.tips_payout` are `restaurant.manage` here.

const PartTender = z.object({
  kind: z.enum(["cash", "card", "bkash", "nagad", "bank", "manual"]),
  amount: z.number().finite().min(0),
  tendered: z.number().finite().min(0).optional(),
  reference: z.string().max(120).optional(),
});
const TipsWindow = z.object({ from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional(), locationId: IdSchema.optional() });

export const restaurantTabsServiceChargeContract = defineRoute({
  id: "restaurant.tabs.serviceCharge",
  method: "POST",
  path: "/api/restaurant/tabs/:id/service-charge",
  permission: ["restaurant.manage"],
  rateLimit: { action: "restaurant:tabs", preset: "lenient" },
  params: TabParams,
  body: z.object({ version: Version, waived: z.boolean() }),
});

export const restaurantTabsPartsContract = defineRoute({
  id: "restaurant.tabs.parts",
  method: "GET",
  path: "/api/restaurant/tabs/:id/parts",
  ...TAB_READ,
  params: TabParams,
});

export const restaurantTabsPayPartContract = defineRoute({
  id: "restaurant.tabs.payPart",
  method: "POST",
  path: "/api/restaurant/tabs/:id/parts",
  ...TAB_WORK,
  rateLimit: { action: "pos:sales", preset: "lenient" },
  params: TabParams,
  body: z.object({
    version: Version,
    registerId: IdSchema,
    registerSessionId: IdSchema.nullable().optional(),
    amount: z.number().finite().min(0),
    tip: MoneyIn.nullable().optional(),
    seat: z.number().int().min(1).max(500).nullable().optional(),
    tenders: z.array(PartTender).max(10).default([]),
    clientRequestId: ClientRequestIdSchema,
    approval: ApprovalInput,
    note: z.string().max(2000).nullable().optional(),
  }),
});

export const restaurantTabsVoidPartContract = defineRoute({
  id: "restaurant.tabs.voidPart",
  method: "POST",
  path: "/api/restaurant/tabs/:id/parts/:partId/void",
  ...TAB_WRITE,
  params: z.object({ id: IdSchema, partId: IdSchema }),
  body: z.object({ version: Version, reason: z.string().trim().min(1).max(500) }),
});

export const restaurantTabsSeatsContract = defineRoute({
  id: "restaurant.tabs.seats",
  method: "POST",
  path: "/api/restaurant/tabs/:id/seats",
  ...TAB_WRITE,
  params: TabParams,
  body: z.object({
    version: Version,
    lines: z.array(z.object({ lineId: IdSchema, seat: z.number().int().min(1).max(500).nullable() })).min(1).max(500),
    clientRequestId: TabRequestKey,
  }),
});

export const restaurantTabsSeatBillsContract = defineRoute({
  id: "restaurant.tabs.seatBills",
  method: "GET",
  path: "/api/restaurant/tabs/:id/seat-bills",
  ...TAB_READ,
  params: TabParams,
  query: z.object({ sharedSeats: z.string().regex(/^\d{1,3}(,\d{1,3})*$/).optional() }),
});

export const restaurantTabGroupsBillContract = defineRoute({
  id: "restaurant.tabGroups.bill",
  method: "GET",
  path: "/api/restaurant/tab-groups/bill",
  ...TAB_READ,
  query: z.object({ tabIds: z.string().min(1).max(260) }),
});

export const restaurantTabGroupsPayContract = defineRoute({
  id: "restaurant.tabGroups.pay",
  method: "POST",
  path: "/api/restaurant/tab-groups/pay",
  ...TAB_WORK,
  rateLimit: { action: "pos:sales", preset: "lenient" },
  body: z.object({
    tabIds: z.array(IdSchema).min(2).max(10),
    registerId: IdSchema,
    registerSessionId: IdSchema.nullable().optional(),
    tenders: z.array(PartTender).min(1).max(10),
    clientRequestId: ClientRequestIdSchema,
  }),
});

export const restaurantTipsReportContract = defineRoute({
  id: "restaurant.tips.report",
  method: "GET",
  path: "/api/restaurant/tips/report",
  permission: ["restaurant.manage", "reports.sales"],
  rateLimit: { action: "restaurant:read", preset: "browse" },
  query: TipsWindow,
});

export const restaurantTipsOwedContract = defineRoute({
  id: "restaurant.tips.owed",
  method: "GET",
  path: "/api/restaurant/tips/owed",
  permission: ["restaurant.manage"],
  rateLimit: { action: "restaurant:read", preset: "browse" },
});

export const restaurantTipsPayoutsListContract = defineRoute({
  id: "restaurant.tips.payouts.list",
  method: "GET",
  path: "/api/restaurant/tips/payouts",
  permission: ["restaurant.manage", "reports.sales"],
  rateLimit: { action: "restaurant:read", preset: "browse" },
  query: z.object({ staffId: IdSchema.optional(), limit: z.coerce.number().int().min(1).max(200).optional() }),
});

export const restaurantTipsPayoutsCreateContract = defineRoute({
  id: "restaurant.tips.payouts.create",
  method: "POST",
  path: "/api/restaurant/tips/payouts",
  permission: ["restaurant.manage"],
  rateLimit: { action: "restaurant:manage", preset: "moderate" },
  body: z.object({
    staffId: IdSchema,
    amount: MoneyIn,
    registerSessionId: IdSchema.nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    note: z.string().max(300).nullable().optional(),
    clientRequestId: ClientRequestIdSchema,
  }),
});

export const restaurantTipsPayoutsVoidContract = defineRoute({
  id: "restaurant.tips.payouts.void",
  method: "POST",
  path: "/api/restaurant/tips/payouts/:id/void",
  permission: ["restaurant.manage"],
  rateLimit: { action: "restaurant:manage", preset: "moderate" },
  params: IdParams,
  body: z.object({ reason: z.string().trim().min(1).max(300) }),
});

export const RST_T3_CONTRACTS: readonly RestaurantContract[] = [
  restaurantTabsServiceChargeContract,
  restaurantTabsPartsContract,
  restaurantTabsPayPartContract,
  restaurantTabsVoidPartContract,
  restaurantTabsSeatsContract,
  restaurantTabsSeatBillsContract,
  restaurantTabGroupsBillContract,
  restaurantTabGroupsPayContract,
  restaurantTipsReportContract,
  restaurantTipsOwedContract,
  restaurantTipsPayoutsListContract,
  restaurantTipsPayoutsCreateContract,
  restaurantTipsPayoutsVoidContract,
];

// --- rst-t4 ---
// Posmic CG-35 (D-469): delivery orders, pickups taken ahead, riders and the hand-in (lib/restaurant/deliveries.ts).
const DELIVERY_DISPATCH = { permission: ["restaurant.tables"] } as const;
const DELIVERY_TILL = { permission: ["pos.access", "restaurant.tables"], permissionMode: "all" } as const;
const DELIVERY_SEE = { permission: ["restaurant.tables", "restaurant.deliver"] } as const;
const DELIVERY_READ = { action: "restaurant:read", preset: "browse" } as const;
const DELIVERY_WRITE = { action: "restaurant:deliveries", preset: "lenient" } as const;
const DeliveryText = (max: number) => z.string().trim().max(max).nullable().optional();
const DeliveryFee = z.number().min(0).max(1_000_000).nullable().optional();
const DeliveryWhen = z.string().max(40).nullable().optional();

export const restaurantDeliveriesBoardContract = defineRoute({
  id: "restaurant.deliveries.board",
  method: "GET",
  path: "/api/restaurant/deliveries",
  ...DELIVERY_DISPATCH,
  rateLimit: DELIVERY_READ,
  query: z.object({ locationId: IdSchema }),
});

export const restaurantDeliveriesCreateContract = defineRoute({
  id: "restaurant.deliveries.create",
  method: "POST",
  path: "/api/restaurant/deliveries",
  ...DELIVERY_TILL,
  rateLimit: DELIVERY_WRITE,
  body: z.object({
    locationId: IdSchema,
    registerId: IdSchema.nullable().optional(),
    kind: z.enum(["delivery", "pickup"]).nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    name: DeliveryText(80),
    phone: DeliveryText(30),
    address: DeliveryText(500),
    landmark: DeliveryText(200),
    note: DeliveryText(500),
    deliveryFee: DeliveryFee,
    scheduledFor: DeliveryWhen,
    lines: z.array(TabLineInput).max(500).nullable().optional(),
    clientRequestId: ClientRequestIdSchema.nullable().optional(),
  }),
});

export const restaurantDeliveriesMineContract = defineRoute({
  id: "restaurant.deliveries.mine",
  method: "GET",
  path: "/api/restaurant/deliveries/mine",
  permission: ["restaurant.deliver"],
  rateLimit: DELIVERY_READ,
});

export const restaurantDeliveriesRidersContract = defineRoute({
  id: "restaurant.deliveries.riders",
  method: "GET",
  path: "/api/restaurant/deliveries/riders",
  ...DELIVERY_DISPATCH,
  rateLimit: DELIVERY_READ,
  query: z.object({ locationId: IdSchema }),
});

export const restaurantDeliveriesLastAddressContract = defineRoute({
  id: "restaurant.deliveries.lastAddress",
  method: "GET",
  path: "/api/restaurant/deliveries/customers/:id",
  ...DELIVERY_DISPATCH,
  rateLimit: DELIVERY_READ,
  params: z.object({ id: IdSchema }),
});

export const restaurantDeliveriesGetContract = defineRoute({
  id: "restaurant.deliveries.get",
  method: "GET",
  path: "/api/restaurant/deliveries/:id",
  ...DELIVERY_SEE,
  rateLimit: DELIVERY_READ,
  params: z.object({ id: IdSchema }),
});

export const restaurantDeliveriesUpdateContract = defineRoute({
  id: "restaurant.deliveries.update",
  method: "PATCH",
  path: "/api/restaurant/deliveries/:id",
  ...DELIVERY_DISPATCH,
  rateLimit: DELIVERY_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({
    version: z.number().int().min(1),
    name: DeliveryText(80),
    phone: DeliveryText(30),
    address: DeliveryText(500),
    landmark: DeliveryText(200),
    note: DeliveryText(500),
    deliveryFee: DeliveryFee,
    scheduledFor: DeliveryWhen,
  }),
});

export const restaurantDeliveriesRiderContract = defineRoute({
  id: "restaurant.deliveries.rider",
  method: "POST",
  path: "/api/restaurant/deliveries/:id/rider",
  ...DELIVERY_DISPATCH,
  rateLimit: DELIVERY_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({ version: z.number().int().min(1), riderId: IdSchema.nullable() }),
});

export const restaurantDeliveriesMoveContract = defineRoute({
  id: "restaurant.deliveries.move",
  method: "POST",
  path: "/api/restaurant/deliveries/:id/move",
  ...DELIVERY_SEE,
  rateLimit: DELIVERY_WRITE,
  params: z.object({ id: IdSchema }),
  body: z.object({
    version: z.number().int().min(1),
    to: z.enum(["ready", "out_for_delivery", "delivered", "failed", "cancelled"]),
    reason: DeliveryText(300),
    method: z.string().max(32).nullable().optional(),
    riderId: IdSchema.nullable().optional(),
    approval: ApprovalInput,
  }),
});

export const restaurantDeliveriesFireContract = defineRoute({
  id: "restaurant.deliveries.fire",
  method: "POST",
  path: "/api/restaurant/deliveries/:id/fire",
  ...DELIVERY_TILL,
  rateLimit: DELIVERY_WRITE,
  params: z.object({ id: IdSchema }),
});

export const restaurantDeliveriesToHandInContract = defineRoute({
  id: "restaurant.deliveries.toHandIn",
  method: "GET",
  path: "/api/restaurant/deliveries/hand-in",
  ...DELIVERY_TILL,
  rateLimit: DELIVERY_READ,
  query: z.object({ locationId: IdSchema, riderId: IdSchema.optional() }),
});

export const restaurantDeliveriesHandInContract = defineRoute({
  id: "restaurant.deliveries.handIn",
  method: "POST",
  path: "/api/restaurant/deliveries/hand-in",
  ...DELIVERY_TILL,
  // The sale's own bucket, as a tab's pay.
  rateLimit: { action: "pos:sales", preset: "lenient" },
  requestScope: true,
  body: z.object({
    registerId: IdSchema,
    registerSessionId: z.string().max(64).nullable().optional(),
    registerSessionKey: z.string().max(64).nullable().optional(),
    ids: z.array(IdSchema).min(1).max(50),
  }),
});

export const RESTAURANT_DELIVERY_CONTRACTS: readonly RestaurantContract[] = [
  restaurantDeliveriesBoardContract,
  restaurantDeliveriesCreateContract,
  restaurantDeliveriesMineContract,
  restaurantDeliveriesRidersContract,
  restaurantDeliveriesLastAddressContract,
  restaurantDeliveriesGetContract,
  restaurantDeliveriesUpdateContract,
  restaurantDeliveriesRiderContract,
  restaurantDeliveriesMoveContract,
  restaurantDeliveriesFireContract,
  restaurantDeliveriesToHandInContract,
  restaurantDeliveriesHandInContract,
];

// --- rst-t6 --- QR ordering at a table (posmic restaurant-qr). The guest's routes take no sign-in: the table's code is
// their key (lib/restaurant/table-qr-token.ts), rate limited per address by `withApi` and per table by the services.

const QrToken = z.string().regex(/^q[A-Za-z0-9_-]{27}$/, "Not a table code");

export const QrGuestParams = z.object({ token: QrToken });

export const QrGuestOrderBody = z.object({
  clientRequestId: ClientRequestIdSchema,
  lines: z
    .array(
      z.object({
        productId: IdSchema,
        variantId: IdSchema.nullable().optional(),
        qty: z.number().int().min(1).max(20),
        modifiers: z.array(z.object({ optionId: IdSchema })).max(30).nullable().optional(),
        note: z.string().max(200).nullable().optional(),
      }),
    )
    .min(1)
    .max(30),
});

export const QrGuestOrdersQuery = z.object({ ids: z.string().max(400) });

export const QrGuestCallBody = z.object({ kind: z.enum(["waiter", "bill"]) });

export const restaurantQrFloorContract = defineRoute({
  id: "restaurant.qr.floor",
  method: "GET",
  path: "/api/restaurant/qr/floor",
  ...READ,
  permission: FLOOR_READERS,
  query: z.object({ locationId: IdSchema }),
});

export const restaurantQrConfirmContract = defineRoute({
  id: "restaurant.qr.confirm",
  method: "POST",
  path: "/api/restaurant/qr/orders/:id/confirm",
  ...TAB_WRITE,
  params: IdParams,
});

export const restaurantQrRejectContract = defineRoute({
  id: "restaurant.qr.reject",
  method: "POST",
  path: "/api/restaurant/qr/orders/:id/reject",
  ...TAB_WRITE,
  params: IdParams,
  body: z.object({ reason: z.string().trim().min(1).max(300) }),
});

export const restaurantQrAcknowledgeCallContract = defineRoute({
  id: "restaurant.qr.acknowledgeCall",
  method: "POST",
  path: "/api/restaurant/qr/calls/:id/acknowledge",
  permission: ["restaurant.tables"],
  rateLimit: { action: "restaurant:tabs", preset: "lenient" },
  params: IdParams,
});

export const restaurantQrCodesContract = defineRoute({
  id: "restaurant.qr.codes",
  method: "GET",
  path: "/api/restaurant/qr/codes",
  ...MANAGE,
  rateLimit: { action: "restaurant:read", preset: "browse" },
  query: z.object({ locationId: IdSchema, floorId: IdSchema.optional(), tableId: IdSchema.optional() }),
});

export const restaurantQrRotateContract = defineRoute({
  id: "restaurant.qr.rotate",
  method: "POST",
  path: "/api/restaurant/tables/:id/qr",
  ...MANAGE,
  params: IdParams,
});

// --- restaurant gap port (merge) --- rst-t2's and rst-t6's routes as lists, and every route the gap port added in one
// list (tests/restaurant-routes-permissions.test.ts holds each handler to a contract). The reviewed role matrix there
// covers RESTAURANT_CONTRACTS only. The guest's QR routes (/api/restaurant/qr/menu/:token/**) take no sign-in: no contract.
export const RST_T2_CONTRACTS: readonly RestaurantContract[] = [
  restaurantRecipesGetContract,
  restaurantRecipesSetContract,
  restaurantRecipeIngredientsContract,
  restaurantOptionIngredientsGetContract,
  restaurantOptionIngredientsSetContract,
];

export const RST_T6_CONTRACTS: readonly RestaurantContract[] = [
  restaurantQrFloorContract,
  restaurantQrConfirmContract,
  restaurantQrRejectContract,
  restaurantQrAcknowledgeCallContract,
  restaurantQrCodesContract,
  restaurantQrRotateContract,
];

export const RESTAURANT_GAP_CONTRACTS: readonly RestaurantContract[] = [
  ...RST_T2_CONTRACTS,
  ...RST_T3_CONTRACTS,
  ...RESTAURANT_DELIVERY_CONTRACTS,
  ...RST_T5_CONTRACTS,
  ...RST_T6_CONTRACTS,
];
