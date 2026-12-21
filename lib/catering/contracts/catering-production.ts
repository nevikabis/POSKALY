import * as z from "zod";
import { CREATED_OR_REPLAYED, defineRoute } from "@/lib/port-shims/contracts";
import { Cost, decimalIn, IdSchema, InstantSchema, Money, Quantity, Rate } from "@/lib/contracts/common";
import { RequisitionSchema } from "@/lib/contracts/wave3/requisitions";

/**
 * BT Catering C3 (D-807; docs/business-types/19-catering.md §২ rows 9–11 and 16's cost, §৯). One API module
 * (`catering-production`) under the `catering` module; every id starts `catering.production.`, so CONTRACT_FEATURES
 * `catering.production.` → `catering.production` gates it (403 MODULE_DISABLED without the module or the feature).
 *
 * - `status`: whether production planning is open (recipes are the inventory module's: without it the pages say why and stay
 *   closed, and every other route answers 409 with the same words), whether requisitions are on (Settings → Inventory), and
 *   whether the person may plan.
 * - `day`: one branch's plan of a day: the sessions of confirmed (in production, served) events, each dish's portions (guests ×
 *   portion per guest + the buffer) and ingredients, the prep sheet by station (or by category when the branch has no
 *   stations), every ingredient's need, on hand, planned for other events and shortage (a forecast: nothing is reserved).
 * - `event`: an event's sessions with their plans, runs and each its shortages (the event page's production tab).
 * - `requisition`: the shortages (of a day at a branch, or of an event) as one purchase requisition (one click).
 * - `runs.*`: a session's production run: make it from the plan, change its planned quantities or make it again from the plan,
 *   issue (the ingredients leave stock once per idempotency key, `internal_use`, its journal Dr Catering food cost), close
 *   with what came back unused (one gain adjustment; the run's net material cost written to the event's project once), void
 *   a run not issued.
 *
 * Keys: reading takes `catering.view` or `catering.production`; every write `catering.production` (a requisition also the
 * requisitions' own `inventory.view`). Another branch's record is 404. Quantities are in each ingredient's stock unit.
 */

const MEMBER = ["member"] as const;
const READ_KEYS = ["catering.view", "catering.production"] as const;
const PLAN = "catering.production" as const;
const MODULE = "catering" as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const IdParams = z.object({ id: IdSchema });
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();

const read = (action: string) => ({ auth: MEMBER, module: MODULE, permission: READ_KEYS, rateLimit: { action: `catering-production:${action}:read`, preset: "browse" as const }, tags: ["catering"] as ["catering"] });
const write = (action: string) => ({ auth: MEMBER, module: MODULE, permission: PLAN, rateLimit: { action: `catering-production:${action}:write`, preset: "moderate" as const }, tags: ["catering"] as ["catering"] });

export const CATERING_PRODUCTION_RUN_STATUS_VALUES = ["planned", "issued", "closed", "void"] as const;

const ScaledIngredientSchema = z.object({
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  qty: Quantity,
  name: z.string(),
  unitSymbol: z.string(),
});

const ForecastSchema = ScaledIngredientSchema.extend({
  need: Quantity.describe("What the plan needs in all."),
  toIssue: Quantity.describe("What is still to leave stock (sessions not issued yet)."),
  onHand: Quantity,
  plannedForOthers: Quantity.describe("The need of the branch's other sessions from today up to the day, not issued yet."),
  shortage: Quantity.describe("max(0, to issue − (on hand − planned for others)): a forecast, nothing is reserved."),
});

const DishSchema = z.object({
  menuLineId: IdSchema,
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  name: z.string(),
  categoryId: IdSchema.nullable(),
  categoryName: z.string().nullable(),
  portions: Quantity,
  hasRecipe: z.boolean(),
  ingredients: z.array(ScaledIngredientSchema),
});

const SessionPlanSchema = z.object({
  sessionId: IdSchema,
  sessionName: z.string(),
  eventId: IdSchema,
  eventNumber: z.string(),
  eventStatus: z.string(),
  locationId: IdSchema,
  serveDate: Day,
  serveAt: z.string().nullable(),
  sessionStatus: z.string(),
  guests: z.number().int(),
  bufferPercent: Rate,
  dishes: z.array(DishSchema),
  ingredients: z.array(ScaledIngredientSchema),
  run: z.object({ id: IdSchema, status: z.enum(CATERING_PRODUCTION_RUN_STATUS_VALUES) }).nullable(),
  issued: z.boolean(),
  problems: z.array(z.string()),
});

const PrepGroupSchema = z.object({
  key: z.string(),
  name: z.string(),
  by: z.enum(["station", "category"]),
  dishes: z.array(
    z.object({
      productId: IdSchema,
      variantId: IdSchema.nullable(),
      name: z.string(),
      portions: Quantity,
      sessions: z.array(z.object({ sessionId: IdSchema, label: z.string(), portions: Quantity })),
      ingredients: z.array(ScaledIngredientSchema),
      hasRecipe: z.boolean(),
    }),
  ),
});

export const CateringDayPlanSchema = z.object({
  day: Day,
  location: z.object({ id: IdSchema, name: z.string() }),
  bufferPercent: Rate,
  sessions: z.array(SessionPlanSchema),
  prepSheet: z.object({ by: z.enum(["station", "category"]), groups: z.array(PrepGroupSchema) }),
  ingredients: z.array(ForecastSchema),
  shortages: z.array(ForecastSchema),
  problems: z.array(z.string()),
  can: z.object({ plan: z.boolean() }),
});

export const CateringEventProductionSchema = z.object({
  eventId: IdSchema,
  locationId: IdSchema,
  bufferPercent: Rate,
  sessions: z.array(SessionPlanSchema.extend({ forecast: z.array(ForecastSchema), shortages: z.array(ForecastSchema) })),
  forecast: z.array(ForecastSchema).describe("The whole event's ingredients, every session summed (D-817)."),
  shortages: z.array(ForecastSchema),
  can: z.object({ plan: z.boolean() }),
});

export const CateringProductionRunSchema = z.object({
  id: IdSchema,
  eventId: IdSchema,
  eventNumber: z.string(),
  sessionId: IdSchema,
  sessionName: z.string(),
  serveDate: z.string(),
  location: z.object({ id: IdSchema, name: z.string() }),
  status: z.enum(CATERING_PRODUCTION_RUN_STATUS_VALUES),
  guests: z.number().int(),
  bufferPercent: Rate,
  issuedCost: Money.describe("What the issued ingredients cost when they left (known costs only)."),
  returnedCost: Money,
  netCost: Money.describe("Issued less returned: the run's material cost, written to the event's project when the run closes."),
  issueAdjustmentId: IdSchema.nullable(),
  returnAdjustmentId: IdSchema.nullable(),
  note: z.string().nullable(),
  issuedAt: InstantSchema.nullable(),
  closedAt: InstantSchema.nullable(),
  voidedAt: InstantSchema.nullable(),
  voidReason: z.string().nullable(),
  lines: z.array(
    z.object({
      id: IdSchema,
      productId: IdSchema,
      variantId: IdSchema.nullable(),
      name: z.string(),
      unitSymbol: z.string(),
      plannedQty: Quantity,
      issuedQty: Quantity,
      returnedQty: Quantity,
      usedQty: Quantity,
      unitCost: Cost.nullable(),
    }),
  ),
  can: z.object({ change: z.boolean(), issue: z.boolean(), close: z.boolean(), void: z.boolean() }),
  createdAt: InstantSchema,
});

const QtyLines = (bounds: { min?: number; gt?: number }) =>
  z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: decimalIn("quantity", bounds) })).max(200);

// ------------------------------------------------------------------ status and plans

export const cateringProductionStatusContract = defineRoute({
  id: "catering.production.status",
  method: "GET",
  path: "/api/v1/catering/production/status",
  ...read("status"),
  summary: "Whether production planning is open here (the inventory module), requisitions are on, and the person may plan",
  response: z.object({ available: z.boolean(), reason: z.string().nullable(), requisitions: z.boolean(), canPlan: z.boolean() }),
});

export const cateringProductionDayContract = defineRoute({
  id: "catering.production.day",
  method: "GET",
  path: "/api/v1/catering/production/day",
  ...read("day"),
  querystring: z.object({ day: Day, locationId: IdSchema }),
  summary: "A branch's production plan of a day: sessions, prep sheet, ingredients and shortages",
  description: "409 when the plan has no inventory module (recipes are inventory's). 400 for a window of more than 500 sessions.",
  response: CateringDayPlanSchema,
});

export const cateringProductionEventContract = defineRoute({
  id: "catering.production.event",
  method: "GET",
  path: "/api/v1/catering/production/events/:id",
  ...read("event"),
  params: IdParams,
  summary: "An event's sessions with their production plans, runs and shortages",
  response: CateringEventProductionSchema,
});

export const cateringProductionRequisitionContract = defineRoute({
  id: "catering.production.requisition",
  method: "POST",
  path: "/api/v1/catering/production/requisition",
  ...write("requisition"),
  status: CREATED_OR_REPLAYED,
  idempotency: "required",
  body: z.object({
    day: Day.nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    eventId: IdSchema.nullable().optional().describe("An event's shortages instead of a day's at a branch."),
    only: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional() })).max(200).nullable().optional().describe("Only these ingredients; omitted: every shortage."),
  }),
  summary: "Raise one purchase requisition for the shortages",
  description: "400 when Settings → Inventory has requisitions off; 409 when nothing is short. A replay of the same key answers the first requisition.",
  response: RequisitionSchema,
});

// ------------------------------------------------------------------ runs

export const cateringProductionRunsListContract = defineRoute({
  id: "catering.production.runs.list",
  method: "GET",
  path: "/api/v1/catering/production/runs",
  ...read("runs"),
  querystring: z.object({ eventId: IdSchema.optional(), locationId: IdSchema.optional(), day: Day.optional(), status: z.enum(CATERING_PRODUCTION_RUN_STATUS_VALUES).optional() }),
  summary: "Production runs of an event, or of a branch's day (newest first, at most 200)",
  response: z.object({ runs: z.array(CateringProductionRunSchema) }),
});

export const cateringProductionRunGetContract = defineRoute({
  id: "catering.production.runs.get",
  method: "GET",
  path: "/api/v1/catering/production/runs/:id",
  ...read("runs"),
  params: IdParams,
  summary: "One production run with its ingredient lines",
  response: CateringProductionRunSchema,
});

export const cateringProductionRunCreateContract = defineRoute({
  id: "catering.production.runs.create",
  method: "POST",
  path: "/api/v1/catering/production/runs",
  ...write("runs"),
  status: CREATED_OR_REPLAYED,
  idempotency: "required",
  body: z.object({
    sessionId: IdSchema,
    locationId: IdSchema.nullable().optional().describe("The stock location (branch) the ingredients leave; default the event's."),
    note: NullableText(500),
  }),
  summary: "Make a session's production run from its plan",
  description: "The session's run that is not void answers instead (200). 409 for a cancelled session, an event not confirmed, or nothing to cook from.",
  response: z.object({ run: CateringProductionRunSchema, replayed: z.boolean() }),
});

export const cateringProductionRunUpdateContract = defineRoute({
  id: "catering.production.runs.update",
  method: "PUT",
  path: "/api/v1/catering/production/runs/:id",
  ...write("runs"),
  params: IdParams,
  body: z.object({
    lines: QtyLines({ min: 0 }).nullable().optional().describe("Planned quantities typed (0 keeps the line at 0; a new ingredient is added)."),
    replan: z.boolean().nullable().optional().describe("Make the planned quantities again from the session's plan as it is now."),
    note: NullableText(500),
  }),
  summary: "Change a planned run",
  response: CateringProductionRunSchema,
});

export const cateringProductionRunIssueContract = defineRoute({
  id: "catering.production.runs.issue",
  method: "POST",
  path: "/api/v1/catering/production/runs/:id/issue",
  ...write("issue"),
  idempotency: "required",
  params: IdParams,
  body: z.object({
    lines: QtyLines({ gt: 0 }).nullable().optional().describe("What was really given out; omitted: the planned quantities."),
    note: NullableText(500),
  }),
  summary: "Issue the run's ingredients: they leave stock once",
  description:
    "One applied stock adjustment (internal use, source the run) through the single stock writer; its journal (Dr Catering food cost / Cr Inventory) posts after the commit. A retry with the same key answers the run; another key on an issued run is 409. Too little stock refuses (409) unless the shop sells below zero.",
  response: CateringProductionRunSchema,
});

export const cateringProductionRunCloseContract = defineRoute({
  id: "catering.production.runs.close",
  method: "POST",
  path: "/api/v1/catering/production/runs/:id/close",
  ...write("close"),
  params: IdParams,
  body: z.object({
    returns: QtyLines({ min: 0 }).nullable().optional().describe("What came back unused (at most what was issued)."),
    note: NullableText(500),
  }),
  summary: "Close an issued run with what came back unused",
  description: "Unused ingredients come back as one gain adjustment against the run; the run's net material cost is written to the event's project once. A closed run answers as it is.",
  response: CateringProductionRunSchema,
});

export const cateringProductionRunVoidContract = defineRoute({
  id: "catering.production.runs.void",
  method: "POST",
  path: "/api/v1/catering/production/runs/:id/void",
  ...write("void"),
  params: IdParams,
  body: z.object({ reason: z.string().trim().min(1).max(300) }),
  summary: "Void a run not issued",
  response: CateringProductionRunSchema,
});

export const CATERING_PRODUCTION_CONTRACTS = [
  cateringProductionStatusContract,
  cateringProductionDayContract,
  cateringProductionEventContract,
  cateringProductionRequisitionContract,
  cateringProductionRunsListContract,
  cateringProductionRunGetContract,
  cateringProductionRunCreateContract,
  cateringProductionRunUpdateContract,
  cateringProductionRunIssueContract,
  cateringProductionRunCloseContract,
  cateringProductionRunVoidContract,
] as const;
