import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, Money, MoneyIn, Quantity } from "@/lib/contracts/common";

/**
 * HC lane D (D-813, docs/hotel-complete-plan.md HC-13, HC-14). One API module (`hotel-daily`) beside `hotel` and `hotel-ops`,
 * under the same type-only feature: every id starts `hotel.`, so CONTRACT_FEATURES `hotel.` → `hotel.pms` gates it (403
 * MODULE_DISABLED for another type).
 *
 * - The night audit (`/api/v1/hotel/night-audits/*`): where it stands (the last night audited, the night due now, how many
 *   nights behind, runs with failures, bookings in review), a run's failures tried again (only those), the review list
 *   (`/api/v1/hotel/night-audit-reviews`) and a member's decision with a reason. Running a night (catching up every night
 *   before it first) stays `POST /api/v1/hotel/night-audits` (hotel.ts).
 * - The minibar: a room type's minibar and free supply items (`/api/v1/hotel/room-types/:id/minibar`), the check-out sheet of
 *   a stay and the desk's confirmed count (`/api/v1/hotel/stays/:id/minibar`: charged to the folio and out of stock once), a
 *   stay-over task's count (`/api/v1/hotel/housekeeping/tasks/:id/minibar`: shown on the task, supplies out of stock).
 *
 * Keys: the front desk's readers read; `hotel.front_desk` or `hotel.folio` run and retry (a review's decision also needs
 * `hotel.reserve`, a check-out count both `hotel.front_desk` and `hotel.folio`: checked by the service); `hotel.setup` keeps the
 * items; `hotel.housekeeping` counts at a stay-over. Another branch's stay or task is 404. Money is decimal strings out.
 */

const MEMBER = ["member"] as const;
const DESK_READERS = ["hotel.view", "hotel.reserve", "hotel.setup", "hotel.front_desk", "hotel.folio", "hotel.deposits"] as const;
const ALL_READERS = [...DESK_READERS, "hotel.housekeeping"] as [string, ...string[]];
const FRONT_DESK = "hotel.front_desk" as const;
const FOLIO = "hotel.folio" as const;
const SETUP = "hotel.setup" as const;
const HK = "hotel.housekeeping" as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const IdParams = z.object({ id: IdSchema });

const read = (action: string) => ({ action: `hotel:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `hotel:${action}:write`, preset: "moderate" as const });

export const HOTEL_MINIBAR_ITEM_KINDS = ["minibar", "supply"] as const;
export const HOTEL_AUDIT_REVIEW_DECISIONS = ["no_show", "keep", "closed"] as const;

/** A run as `POST /api/v1/hotel/night-audits` answers it (hotel.ts). */
const NightAuditRunSchema = z.object({
  id: IdSchema,
  auditNight: Day,
  trigger: z.enum(["job", "desk"]),
  status: z.enum(["running", "done", "done_with_failures"]),
  stays: z.number().int(),
  nightsPosted: z.number().int(),
  noShows: z.number().int(),
  noShowNumbers: z.array(z.string()),
  failures: z.array(z.object({ number: z.string(), error: z.string(), reservationId: IdSchema.nullable(), step: z.enum(["post", "no_show"]).nullable() })),
  reviewNumbers: z.array(z.string()),
  retries: z.number().int(),
  startedAt: InstantSchema,
  finishedAt: InstantSchema.nullable(),
  runBy: IdSchema.nullable(),
});

// ------------------------------------------------------------------ the night audit

export const nightAuditStatusContract = defineRoute({
  id: "hotel.nightAudits.status",
  method: "GET",
  path: "/api/v1/hotel/night-audits/status",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("front-desk"),
  tags: ["hotel"],
  summary: "Where the night audit stands: the last night audited, the night due now, how many nights behind, runs with failures, bookings in review",
  response: z.object({
    lastNight: Day.nullable(),
    lastRun: NightAuditRunSchema.nullable(),
    dueNight: Day,
    behind: z.number().int().describe("Nights not audited yet up to the night due now (0: up to date)."),
    failedRuns: z.number().int(),
    openReviews: z.number().int(),
    // Hotel port T2 (B7): the outside cron's last /api/cron/port-jobs call; stale after 26 hours or never.
    scheduler: z.object({ lastRunAt: z.string().nullable(), stale: z.boolean() }),
  }),
});

export const nightAuditRetryContract = defineRoute({
  id: "hotel.nightAudits.retry",
  method: "POST",
  path: "/api/v1/hotel/night-audits/:id/retry",
  auth: MEMBER,
  permission: [FRONT_DESK, FOLIO],
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  params: IdParams,
  summary: "Try a run's failures again, and only those: done when none fails any more, else done_with_failures with the new errors",
  description: "409 while the run is running; a run with no failures is answered as it is.",
  response: NightAuditRunSchema,
});

const AuditReviewSchema = z.object({
  id: IdSchema,
  reservationId: IdSchema,
  number: z.string(),
  bookerName: z.string(),
  arrival: Day,
  departure: Day,
  bookingStatus: z.string(),
  locationId: IdSchema,
  auditNight: Day,
  status: z.enum(["open", "resolved"]),
  decision: z.enum(HOTEL_AUDIT_REVIEW_DECISIONS).nullable(),
  note: z.string().nullable(),
  decidedAt: InstantSchema.nullable(),
  createdAt: InstantSchema,
});

export const auditReviewsContract = defineRoute({
  id: "hotel.nightAuditReviews.find",
  method: "GET",
  path: "/api/v1/hotel/night-audit-reviews",
  auth: MEMBER,
  permission: [...DESK_READERS],
  rateLimit: read("front-desk"),
  tags: ["hotel"],
  summary: "The bookings in review (the first catch-up found them more than 3 days past arrival), oldest arrival first; a short list, at most 200",
  response: z.object({ reviews: z.array(AuditReviewSchema) }),
});

export const auditReviewDecideContract = defineRoute({
  id: "hotel.nightAuditReviews.decide",
  method: "POST",
  path: "/api/v1/hotel/night-audit-reviews/:id/decide",
  auth: MEMBER,
  permission: [FRONT_DESK, FOLIO],
  rateLimit: write("front-desk"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ decision: z.enum(["no_show", "keep"]), reason: z.string().trim().min(1).max(300) }),
  summary: "Decide a booking in review with a reason: a no-show now, or keep it (once its arrival was moved after the last audited night)",
  description: "Needs hotel.reserve too. 409 when decided already, or keep while its arrival is still on an audited night.",
  response: AuditReviewSchema,
});

// ------------------------------------------------------------------ the minibar

const MinibarItemSchema = z.object({
  id: IdSchema,
  roomTypeId: IdSchema,
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  name: z.string(),
  kind: z.enum(HOTEL_MINIBAR_ITEM_KINDS),
  parLevel: Quantity,
  unitPrice: Money.describe("The guest's price for one (the item's, else the product's); 0 for a free supply."),
  ownPrice: Money.nullable(),
  sortOrder: z.number().int(),
});

const CountLineSchema = z.object({
  itemId: IdSchema,
  productId: IdSchema,
  variantId: IdSchema.nullable(),
  name: z.string(),
  kind: z.enum(HOTEL_MINIBAR_ITEM_KINDS),
  quantity: Quantity,
  unitPrice: Money,
  amount: Money,
});

const MinibarCountSchema = z.object({
  id: IdSchema,
  reservationId: IdSchema,
  roomId: IdSchema,
  source: z.enum(["check_out", "stay_over"]),
  taskId: IdSchema.nullable(),
  status: z.enum(["counted", "posted", "void"]),
  tag: z.string().describe("The count's mark on its folio lines."),
  lines: z.array(CountLineSchema),
  total: Money,
  folioId: IdSchema.nullable(),
  postedAt: InstantSchema.nullable(),
  createdAt: InstantSchema,
});

const CountedSchema = z.array(z.object({ itemId: IdSchema, quantity: z.number().int().min(0).max(1000) })).max(200);

export const minibarItemsContract = defineRoute({
  id: "hotel.minibar.items",
  method: "GET",
  path: "/api/v1/hotel/room-types/:id/minibar",
  auth: MEMBER,
  permission: ALL_READERS,
  rateLimit: read("minibar"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A room type's minibar and free supply items; a short list",
  response: z.object({ items: z.array(MinibarItemSchema) }),
});

export const minibarItemAddContract = defineRoute({
  id: "hotel.minibar.add",
  method: "POST",
  path: "/api/v1/hotel/room-types/:id/minibar",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("minibar"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    productId: IdSchema,
    variantId: IdSchema.nullable().optional(),
    kind: z.enum(HOTEL_MINIBAR_ITEM_KINDS).optional().describe("minibar (charged when used; the product in the \"Minibar\" category) or supply (free, internal use)."),
    parLevel: z.number().int().min(1).max(1000).optional(),
    unitPrice: MoneyIn.nullable().optional().describe("The guest's price for one; none: the product's selling price."),
    sortOrder: z.number().int().min(0).max(999).optional(),
  }),
  status: 201,
  summary: "Add a stock-tracked product to a room type's minibar or free supplies",
  response: z.object({ items: z.array(MinibarItemSchema) }),
});

export const minibarItemArchiveContract = defineRoute({
  id: "hotel.minibar.archive",
  method: "POST",
  path: "/api/v1/hotel/minibar-items/:id/archive",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("minibar"),
  tags: ["hotel"],
  params: IdParams,
  summary: "Take an item off its room type (archived: past counts keep its name and price)",
  response: z.object({ items: z.array(MinibarItemSchema) }),
});

export const minibarSheetContract = defineRoute({
  id: "hotel.minibar.sheet",
  method: "GET",
  path: "/api/v1/hotel/stays/:id/minibar",
  auth: MEMBER,
  permission: ALL_READERS,
  rateLimit: read("minibar"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A stay's minibar sheet: each room's items (starting from what the stay-over counts found), its check-out count once confirmed",
  response: z.object({
    reservationId: IdSchema,
    number: z.string(),
    status: z.string(),
    rooms: z.array(
      z.object({
        roomId: IdSchema,
        roomNumber: z.string(),
        roomType: z.string(),
        reservationRoomId: IdSchema,
        items: z.array(MinibarItemSchema.extend({ prefill: z.number().int() })),
        checkOut: MinibarCountSchema.nullable(),
        stayOvers: z.array(MinibarCountSchema),
      }),
    ),
  }),
});

export const minibarConfirmContract = defineRoute({
  id: "hotel.minibar.confirm",
  method: "POST",
  path: "/api/v1/hotel/stays/:id/minibar",
  auth: MEMBER,
  permission: [FRONT_DESK, FOLIO],
  rateLimit: write("minibar"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    roomId: IdSchema,
    lines: CountedSchema.describe("How many of each item were used (0: none)."),
    requestKey: z.string().regex(/^[A-Za-z0-9_:-]{8,100}$/).nullable().optional(),
  }),
  summary: "Confirm a room's minibar count at Prepare check-out: the minibar charged to the guest's folio and everything used out of stock, once",
  description: "Needs both hotel.front_desk and hotel.folio. A room counted already answers its count and charges nothing again. 409 once the guest checked out.",
  response: MinibarCountSchema,
});

export const taskMinibarItemsContract = defineRoute({
  id: "hotel.housekeeping.tasks.minibarItems",
  method: "GET",
  path: "/api/v1/hotel/housekeeping/tasks/:id/minibar",
  auth: MEMBER,
  permission: ALL_READERS,
  rateLimit: read("minibar"),
  tags: ["hotel"],
  params: IdParams,
  summary: "The items a task's room is stocked with (its room type's), for the stay-over count",
  response: z.object({ items: z.array(MinibarItemSchema) }),
});

export const taskMinibarCountContract = defineRoute({
  id: "hotel.housekeeping.tasks.minibarCount",
  method: "POST",
  path: "/api/v1/hotel/housekeeping/tasks/:id/minibar",
  auth: MEMBER,
  permission: HK,
  rateLimit: write("minibar"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ lines: CountedSchema }),
  status: 201,
  summary: "Count a room at its stay-over cleaning: shown on the task and on the check-out sheet, the supplies out of stock, nothing charged",
  description: "Once per task (a second count answers the first); 409 for a task that is not a stay-over's.",
  response: MinibarCountSchema,
});

export const HOTEL_DAILY_CONTRACTS = [
  nightAuditStatusContract,
  nightAuditRetryContract,
  auditReviewsContract,
  auditReviewDecideContract,
  minibarItemsContract,
  minibarItemAddContract,
  minibarItemArchiveContract,
  minibarSheetContract,
  minibarConfirmContract,
  taskMinibarItemsContract,
  taskMinibarCountContract,
] as const;
