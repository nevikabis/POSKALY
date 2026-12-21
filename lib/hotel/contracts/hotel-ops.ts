import * as z from "zod";
import { defineRoute } from "@/lib/port-shims/contracts";
import { IdSchema, InstantSchema, listPage, listQuery, Money, Quantity, Rate } from "@/lib/contracts/common";

/**
 * BT Wave 2 Lane H3 (D-785; docs/business-types/12-hotel.md rows "Housekeeping ও lost/found", "Maintenance ও room
 * out-of-order", "PMS reports"). One API module (`hotel-ops`) beside H1's `hotel`, under the same type-only feature: every id
 * starts `hotel.`, so CONTRACT_FEATURES `hotel.` → `hotel.pms` gates it (403 MODULE_DISABLED for another type).
 *
 * - Housekeeping (`/api/v1/hotel/housekeeping/*`): the board of one branch by floor (a short list: the branch's rooms), the
 *   housekeepers to assign, the tasks (paged), a task with its events; make a touch-up, assign, start, finish (the room clean),
 *   inspect (not by who cleaned; the room inspected), reopen with a reason (the room dirty), cancel, notes.
 * - Lost and found (`/api/v1/hotel/lost-found`): items (paged), one with its custody; record, move, hand back with a signature,
 *   dispose of or donate after the keep days (409 before).
 * - A room's assets (`/api/v1/hotel/rooms/:id/assets`) and the out-of-order board (`/api/v1/hotel/out-of-order`: a short list,
 *   one branch's current windows and the last 30 days'), a refused window tried again.
 * - The PMS report (`/api/v1/hotel/reports/pms`): occupancy, ADR, RevPAR per branch and night, movement, housekeeping times,
 *   rooms out of order (short lists bounded by the period: at most 366 nights, 200 bookings each).
 * - Settings (`/api/v1/hotel/ops-settings`): keep days, stay-over cleaning, inspection.
 *
 * Keys: `hotel.housekeeping`, `hotel.lost_found`, `hotel.reports` (each needs `hotel.view`); reading the board and the list also
 * any hotel reader; a room's assets, retry and the settings `hotel.setup`. Another branch's record is 404; another business's is
 * never seen. Money and percentages are decimal strings out.
 */

const MEMBER = ["member"] as const;
const READERS = ["hotel.view", "hotel.reserve", "hotel.setup"] as const;
const HK_READ = ["hotel.housekeeping", ...READERS] as [string, ...string[]];
const LF_READ = ["hotel.lost_found", ...READERS] as [string, ...string[]];
const HK = "hotel.housekeeping" as const;
const LF = "hotel.lost_found" as const;
const SETUP = "hotel.setup" as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const NullableText = (max: number) => z.string().trim().max(max).nullable().optional();
const IdParams = z.object({ id: IdSchema });

const read = (action: string) => ({ action: `hotel:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `hotel:${action}:write`, preset: "moderate" as const });

export const HOTEL_HOUSEKEEPING_KINDS = ["turnover", "stay_over", "touch_up"] as const;
export const HOTEL_HOUSEKEEPING_TASK_STATUSES = ["open", "assigned", "in_progress", "done", "inspected", "cancelled"] as const;
export const HOTEL_HOUSEKEEPING_PRIORITIES = ["normal", "rush"] as const;
export const HOTEL_HOUSEKEEPING_EVENT_KINDS = ["created", "assigned", "started", "done", "inspected", "reopened", "cancelled", "noted"] as const;
export const HOTEL_LOST_ITEM_STATUSES = ["stored", "returned", "disposed", "donated"] as const;
export const HOTEL_LOST_ITEM_CATEGORIES = ["electronics", "jewellery", "documents", "money", "clothing", "bag", "keys", "other"] as const;
export const HOTEL_LOST_ITEM_EVENT_KINDS = ["found", "moved", "returned", "disposed", "donated"] as const;
export const HOTEL_ROOM_BLOCK_SOURCES = ["manual", "maintenance"] as const;
export const HOTEL_ROOM_BLOCK_STATUSES = ["active", "ended", "cancelled", "refused"] as const;
/** BT H6 (D-790). */
export const HOTEL_NO_SHOW_RULES = ["at_audit", "off"] as const;
const SUPERVISE = "hotel.housekeeping_supervise" as const;

// ------------------------------------------------------------------ settings

const OpsSettingsSchema = z.object({
  lostKeepDays: z.number().int().describe("Days a found item is kept before it may be disposed of or donated."),
  stayOverCleaning: z.boolean().describe("A stay-over cleaning task each day for every room staying over."),
  inspectionRequired: z.boolean(),
  // BT H6 (D-790): the night audit's hour and no-show rule.
  auditHour: z.number().int().describe("The hour (0–23, the shop's clock) the night audit runs at: at 12 or later it closes that day's night, before 12 the night before."),
  noShowRule: z.enum(HOTEL_NO_SHOW_RULES).describe("at_audit: a confirmed booking not checked in by its first night's audit is a no-show; off: the desk marks them."),
  // HC lane D (D-813, HC-23).
  ownerSelfInspect: z.boolean().describe("The owner may inspect a room they cleaned themselves (a small hotel); off by default."),
});

export const hotelOpsSettingsGetContract = defineRoute({
  id: "hotel.opsSettings.get",
  method: "GET",
  path: "/api/v1/hotel/ops-settings",
  auth: MEMBER,
  permission: ["hotel.housekeeping", "hotel.lost_found", ...READERS],
  rateLimit: read("opsSettings"),
  tags: ["hotel"],
  summary: "Housekeeping and lost-and-found settings (the defaults while none were saved)",
  response: OpsSettingsSchema,
});

export const hotelOpsSettingsSaveContract = defineRoute({
  id: "hotel.opsSettings.save",
  method: "PUT",
  path: "/api/v1/hotel/ops-settings",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("opsSettings"),
  tags: ["hotel"],
  body: z.object({
    lostKeepDays: z.number().int().min(1).max(3650).optional(),
    stayOverCleaning: z.boolean().optional(),
    inspectionRequired: z.boolean().optional(),
    auditHour: z.number().int().min(0).max(23).optional(),
    noShowRule: z.enum(HOTEL_NO_SHOW_RULES).optional(),
    ownerSelfInspect: z.boolean().optional(),
  }),
  summary: "Change the housekeeping and lost-and-found settings (the fields sent)",
  response: OpsSettingsSchema,
});

// ------------------------------------------------------------------ housekeeping

const TaskSchema = z.object({
  id: IdSchema,
  roomId: IdSchema,
  roomNumber: z.string(),
  floor: z.string().nullable(),
  locationId: IdSchema,
  kind: z.enum(HOTEL_HOUSEKEEPING_KINDS),
  day: Day,
  status: z.enum(HOTEL_HOUSEKEEPING_TASK_STATUSES),
  priority: z.enum(HOTEL_HOUSEKEEPING_PRIORITIES),
  reservationId: IdSchema.nullable(),
  assignedTo: IdSchema.nullable(),
  assignedName: z.string().nullable(),
  startedAt: InstantSchema.nullable(),
  doneAt: InstantSchema.nullable(),
  doneBy: IdSchema.nullable(),
  inspectedAt: InstantSchema.nullable(),
  inspectedBy: IdSchema.nullable(),
  reopenCount: z.number().int(),
  lastReopenReason: z.string().nullable(),
  notes: z.string().nullable().describe("Minibar, amenities, anything the next shift needs to read."),
  cleaningMinutes: z.number().int().nullable(),
  createdAt: InstantSchema,
  can: z.object({ assign: z.boolean(), start: z.boolean(), finish: z.boolean(), inspect: z.boolean(), reopen: z.boolean(), cancel: z.boolean() }),
});

const ChecklistItemSchema = z.object({ id: IdSchema, roomTypeId: IdSchema, label: z.string(), sortOrder: z.number().int() });

const TaskDetailSchema = TaskSchema.extend({
  // BT H6 (D-790): the room type's checklist and the latest finish's ticks.
  checklist: z.object({
    items: z.array(ChecklistItemSchema),
    round: z.number().int().nullable(),
    ticks: z.array(z.object({ itemId: IdSchema, label: z.string(), ticked: z.boolean(), note: z.string().nullable(), at: InstantSchema })),
  }),
  events: z.array(z.object({ id: IdSchema, kind: z.enum(HOTEL_HOUSEKEEPING_EVENT_KINDS), note: z.string().nullable(), staffId: IdSchema.nullable(), by: IdSchema.nullable(), byName: z.string().nullable(), at: InstantSchema })),
  // HC lane D (D-813, HC-14): the minibar count taken at this stay-over cleaning (hotel-daily.ts), or null.
  minibar: z
    .object({
      id: IdSchema,
      status: z.enum(["counted", "posted", "void"]),
      tag: z.string(),
      lines: z.array(z.object({ itemId: IdSchema, name: z.string(), kind: z.enum(["minibar", "supply"]), quantity: Quantity })),
      total: Money,
      createdAt: InstantSchema,
    })
    .nullable(),
});

const BoardSchema = z.object({
  locationId: IdSchema,
  day: Day,
  floors: z.array(
    z.object({
      floor: z.string().nullable(),
      rooms: z.array(
        z.object({
          roomId: IdSchema,
          number: z.string(),
          floor: z.string().nullable(),
          roomType: z.string(),
          occupancy: z.enum(["vacant", "occupied"]),
          housekeeping: z.enum(["clean", "dirty", "inspected"]),
          outOfOrderToday: z.boolean(),
          task: TaskSchema.nullable(),
        }),
      ),
    }),
  ),
  counts: z.object({ clean: z.number().int(), dirty: z.number().int(), inspected: z.number().int(), outOfOrder: z.number().int(), open: z.number().int(), assigned: z.number().int(), inProgress: z.number().int(), done: z.number().int(), inspectedTasks: z.number().int() }),
});

export const housekeepingBoardContract = defineRoute({
  id: "hotel.housekeeping.board",
  method: "GET",
  path: "/api/v1/hotel/housekeeping/board",
  auth: MEMBER,
  permission: HK_READ,
  rateLimit: read("housekeeping"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema, floor: z.string().max(20).optional(), status: z.enum(HOTEL_HOUSEKEEPING_TASK_STATUSES).optional(), assignedTo: IdSchema.optional() }),
  summary: "The housekeeping board: one branch's rooms by floor with their cleaning state and task (a short list)",
  response: BoardSchema,
});

export const housekeepingStaffContract = defineRoute({
  id: "hotel.housekeeping.staff",
  method: "GET",
  path: "/api/v1/hotel/housekeeping/staff",
  auth: MEMBER,
  permission: HK_READ,
  rateLimit: read("housekeeping"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema }),
  summary: "The housekeepers of a branch (who holds hotel.housekeeping there): the assign picker, a short list",
  response: z.object({ staff: z.array(z.object({ id: IdSchema, name: z.string() })) }),
});

export const housekeepingTasksListContract = defineRoute({
  id: "hotel.housekeeping.tasks.list",
  method: "GET",
  path: "/api/v1/hotel/housekeeping/tasks",
  auth: MEMBER,
  permission: HK_READ,
  rateLimit: read("housekeeping"),
  tags: ["hotel"],
  querystring: listQuery({ locationId: IdSchema.optional(), roomId: IdSchema.optional(), status: z.enum(HOTEL_HOUSEKEEPING_TASK_STATUSES).optional(), fromDay: Day.optional(), toDay: Day.optional() }),
  summary: "Housekeeping tasks, newest first, a page at a time",
  response: listPage(TaskSchema),
});

export const housekeepingTaskGetContract = defineRoute({
  id: "hotel.housekeeping.tasks.get",
  method: "GET",
  path: "/api/v1/hotel/housekeeping/tasks/:id",
  auth: MEMBER,
  permission: HK_READ,
  rateLimit: read("housekeeping"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A task with its events",
  response: TaskDetailSchema,
});

export const housekeepingTaskCreateContract = defineRoute({
  id: "hotel.housekeeping.tasks.create",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/housekeeping/tasks",
  auth: MEMBER,
  permission: HK,
  rateLimit: write("housekeeping"),
  tags: ["hotel"],
  body: z.object({ roomId: IdSchema, priority: z.enum(HOTEL_HOUSEKEEPING_PRIORITIES).optional(), notes: NullableText(2000), kind: z.enum(HOTEL_HOUSEKEEPING_KINDS).optional() }),
  summary: "Make a task by hand (a touch-up); 409 while the room has one still to finish",
  response: TaskDetailSchema,
});

const step = <B extends z.ZodObject, P extends typeof HK | typeof SUPERVISE = typeof HK>(id: string, path: string, summary: string, body: B, permission: P = HK as P) =>
  defineRoute({ id: `hotel.housekeeping.tasks.${id}`, method: "POST", path: `/api/v1/hotel/housekeeping/tasks/:id/${path}`, auth: MEMBER, permission, rateLimit: write("housekeeping"), tags: ["hotel"] as const, params: IdParams, body, summary, response: TaskDetailSchema });

export const housekeepingTaskAssignContract = step("assign", "assign", "Give the task to a housekeeper", z.object({ staffId: IdSchema }));
export const housekeepingTaskStartContract = step("start", "start", "Start cleaning (the task is the starter's when it had nobody)", z.object({}));
export const housekeepingTaskFinishContract = step(
  "finish",
  "finish",
  "The room is clean: done, the room clean; minibar and amenity notes kept; the room type's checklist ticked (an item not ticked is missing, its note kept)",
  z.object({ notes: NullableText(2000), checks: z.array(z.object({ itemId: IdSchema, ticked: z.boolean(), note: NullableText(300) })).max(100).optional() }),
);
// BT H6 (D-790): inspection and reopening are a housekeeping supervisor's (`hotel.housekeeping_supervise`).
export const housekeepingTaskInspectContract = step("inspect", "inspect", "A housekeeping supervisor passes the room (not who cleaned it): inspected", z.object({ note: NullableText(500) }), SUPERVISE);
export const housekeepingTaskReopenContract = step("reopen", "reopen", "A housekeeping supervisor reopens a done or inspected task with a reason: the room dirty again", z.object({ reason: z.string().trim().min(1).max(300) }), SUPERVISE);
export const housekeepingTaskCancelContract = step("cancel", "cancel", "Cancel a task still to finish", z.object({ reason: NullableText(300) }));

export const housekeepingTaskNoteContract = defineRoute({
  id: "hotel.housekeeping.tasks.note",
  method: "PUT",
  path: "/api/v1/hotel/housekeeping/tasks/:id/notes",
  auth: MEMBER,
  permission: HK,
  rateLimit: write("housekeeping"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ notes: z.string().trim().max(2000).nullable() }),
  summary: "The task's notes (minibar used, amenities short)",
  response: TaskDetailSchema,
});

// ------------------------------------------------------------------ lost and found

const LostItemSchema = z.object({
  id: IdSchema,
  number: z.string(),
  locationId: IdSchema,
  locationName: z.string().nullable(),
  roomId: IdSchema.nullable(),
  roomNumber: z.string().nullable(),
  place: z.string().nullable(),
  description: z.string(),
  category: z.enum(HOTEL_LOST_ITEM_CATEGORIES),
  foundAt: InstantSchema,
  foundDay: Day,
  foundBy: IdSchema.nullable(),
  foundByName: z.string().nullable(),
  photoKey: z.string().nullable(),
  storageSpot: z.string().nullable(),
  holderId: IdSchema.nullable(),
  holderName: z.string().nullable(),
  keepUntil: Day.describe("The first day it may be disposed of or donated."),
  daysToKeep: z.number().int().describe("Days until it may go (0 or less: now)."),
  reservationId: IdSchema.nullable(),
  status: z.enum(HOTEL_LOST_ITEM_STATUSES),
  returnedAt: InstantSchema.nullable(),
  returnedTo: z.string().nullable(),
  returnedToPhone: z.string().nullable(),
  returnedToGuestId: IdSchema.nullable(),
  signature: z.object({ signerName: z.string(), typed: z.boolean(), signedAt: InstantSchema, png: z.string().nullable() }).nullable(),
  closedAt: InstantSchema.nullable(),
  closeNote: z.string().nullable(),
  can: z.object({ move: z.boolean(), giveBack: z.boolean(), letGo: z.boolean() }),
});

const LostItemDetailSchema = LostItemSchema.extend({
  custody: z.array(z.object({ id: IdSchema, kind: z.enum(HOTEL_LOST_ITEM_EVENT_KINDS), fromSpot: z.string().nullable(), toSpot: z.string().nullable(), fromHolderId: IdSchema.nullable(), toHolderId: IdSchema.nullable(), note: z.string().nullable(), by: IdSchema.nullable(), byName: z.string().nullable(), at: InstantSchema })),
});

export const lostFoundListContract = defineRoute({
  id: "hotel.lostFound.list",
  method: "GET",
  path: "/api/v1/hotel/lost-found",
  auth: MEMBER,
  permission: LF_READ,
  rateLimit: read("lostFound"),
  tags: ["hotel"],
  querystring: listQuery({ locationId: IdSchema.optional(), status: z.enum(HOTEL_LOST_ITEM_STATUSES).optional(), q: z.string().max(100).optional(), dueToGo: z.enum(["true", "false"]).optional() }),
  summary: "Lost and found items, newest first, a page at a time",
  response: listPage(LostItemSchema),
});

export const lostFoundGetContract = defineRoute({
  id: "hotel.lostFound.get",
  method: "GET",
  path: "/api/v1/hotel/lost-found/:id",
  auth: MEMBER,
  permission: LF_READ,
  rateLimit: read("lostFound"),
  tags: ["hotel"],
  params: IdParams,
  summary: "An item with its custody",
  response: LostItemDetailSchema,
});

export const lostFoundRecordContract = defineRoute({
  id: "hotel.lostFound.record",
  method: "POST",
  status: 201,
  path: "/api/v1/hotel/lost-found",
  auth: MEMBER,
  permission: LF,
  rateLimit: write("lostFound"),
  tags: ["hotel"],
  body: z.object({
    locationId: IdSchema,
    roomId: IdSchema.nullable().optional(),
    place: NullableText(120),
    description: z.string().trim().min(1).max(500),
    category: z.enum(HOTEL_LOST_ITEM_CATEGORIES).optional(),
    foundAt: InstantSchema.nullable().optional(),
    foundBy: IdSchema.nullable().optional(),
    foundByName: NullableText(160),
    photoKey: NullableText(500),
    storageSpot: NullableText(160),
    holderId: IdSchema.nullable().optional(),
    reservationId: IdSchema.nullable().optional(),
    requestKey: z.string().max(100).nullable().optional().describe("The caller's key: the same request twice records one item."),
  }),
  summary: "Record an item found (LF-…), kept until found day + the keep days",
  response: LostItemDetailSchema,
});

export const lostFoundMoveContract = defineRoute({
  id: "hotel.lostFound.move",
  method: "POST",
  path: "/api/v1/hotel/lost-found/:id/move",
  auth: MEMBER,
  permission: LF,
  rateLimit: write("lostFound"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ storageSpot: NullableText(160), holderId: IdSchema.nullable().optional(), note: NullableText(500) }),
  summary: "A custody change: another shelf or holder",
  response: LostItemDetailSchema,
});

export const lostFoundReturnContract = defineRoute({
  id: "hotel.lostFound.return",
  method: "POST",
  path: "/api/v1/hotel/lost-found/:id/return",
  auth: MEMBER,
  permission: LF,
  rateLimit: write("lostFound"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({
    returnedTo: z.string().trim().min(1).max(160),
    phone: NullableText(40),
    guestId: IdSchema.nullable().optional(),
    signature: z.object({ signerName: z.string().trim().min(1).max(160), png: z.string().max(200_000).nullable().optional(), typed: z.boolean().optional() }),
    note: NullableText(500),
  }),
  summary: "Hand the item back to its owner, who signs (drawn, or the typed name)",
  response: LostItemDetailSchema,
});

export const lostFoundLetGoContract = defineRoute({
  id: "hotel.lostFound.letGo",
  method: "POST",
  path: "/api/v1/hotel/lost-found/:id/let-go",
  auth: MEMBER,
  permission: LF,
  rateLimit: write("lostFound"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ outcome: z.enum(["disposed", "donated"]), note: NullableText(500) }),
  summary: "Dispose of or donate an item once its keep days are over (409 before)",
  response: LostItemDetailSchema,
});

// ------------------------------------------------------------------ a room's assets, out of order

const WarrantySchema = z.object({
  id: IdSchema,
  assetId: IdSchema,
  provider: z.string(),
  startsOn: Day,
  endsOn: Day,
  terms: z.string().nullable(),
  reference: z.string().nullable(),
  status: z.enum(["active", "void"]),
  state: z.enum(["covered", "expired", "not_started"]),
  daysToGo: z.number().int().describe("Days to its last day (negative once expired)."),
  createdAt: InstantSchema,
});

const RoomAssetSchema = z.object({
  linkId: IdSchema,
  assetId: IdSchema,
  assetNumber: z.string(),
  assetName: z.string(),
  assetStatus: z.string(),
  warranty: WarrantySchema.nullable(),
  downNow: z.boolean(),
  openTickets: z.number().int(),
  linkedAt: InstantSchema,
});

export const roomAssetsGetContract = defineRoute({
  id: "hotel.roomAssets.get",
  method: "GET",
  path: "/api/v1/hotel/rooms/:id/assets",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("roomAssets"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A room's fixed assets with their warranty, downtime now and open tickets (a short list)",
  response: z.object({ assets: z.array(RoomAssetSchema) }),
});

export const roomAssetsLinkContract = defineRoute({
  id: "hotel.roomAssets.link",
  method: "POST",
  path: "/api/v1/hotel/rooms/:id/assets",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("roomAssets"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ assetId: IdSchema }),
  summary: "The asset stands in this room (moved from another); down now, the room goes out of order for it",
  response: z.object({ assets: z.array(RoomAssetSchema) }),
});

export const roomAssetsUnlinkContract = defineRoute({
  id: "hotel.roomAssets.unlink",
  method: "POST",
  path: "/api/v1/hotel/rooms/:id/assets/:assetId/unlink",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("roomAssets"),
  tags: ["hotel"],
  params: z.object({ id: IdSchema, assetId: IdSchema }),
  body: z.object({}),
  summary: "The asset leaves the room; the windows its downtimes put on the room end",
  response: z.object({ assets: z.array(RoomAssetSchema) }),
});

const RoomBlockSchema = z.object({
  id: IdSchema,
  roomId: IdSchema,
  roomNumber: z.string(),
  floor: z.string().nullable(),
  locationId: IdSchema,
  locationName: z.string().nullable(),
  source: z.enum(HOTEL_ROOM_BLOCK_SOURCES),
  status: z.enum(HOTEL_ROOM_BLOCK_STATUSES),
  fromDay: Day.nullable(),
  untilDay: Day.nullable().describe("The day the room is back (null: until set back)."),
  reason: z.string().nullable(),
  refusal: z.string().nullable().describe("Why it was refused: the bookings holding the nights."),
  reservations: z.array(z.string()),
  assetId: IdSchema.nullable(),
  assetName: z.string().nullable(),
  ticketId: IdSchema.nullable(),
  ticketNumber: z.string().nullable(),
  technician: z.string().nullable(),
  downtimeOpen: z.boolean(),
  createdAt: InstantSchema,
});

export const outOfOrderBoardContract = defineRoute({
  id: "hotel.outOfOrder.board",
  method: "GET",
  path: "/api/v1/hotel/out-of-order",
  auth: MEMBER,
  permission: [...READERS],
  rateLimit: read("outOfOrder"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema.optional() }),
  summary: "Rooms out of order now, refused (the bookings in the way) and ended in the last 30 days (a short list)",
  response: z.object({ blocks: z.array(RoomBlockSchema) }),
});

export const outOfOrderRetryContract = defineRoute({
  id: "hotel.outOfOrder.retry",
  method: "POST",
  path: "/api/v1/hotel/out-of-order/:id/retry",
  auth: MEMBER,
  permission: SETUP,
  rateLimit: write("outOfOrder"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({}),
  summary: "Try a refused window again once the bookings were moved (its downtime still open)",
  response: RoomBlockSchema,
});

// ------------------------------------------------------------------ the PMS report

const FiguresShape = {
  roomNights: z.number().int(),
  outOfOrderNights: z.number().int(),
  availableNights: z.number().int(),
  soldNights: z.number().int(),
  revenue: Money,
  occupancyPercent: Rate.describe("Sold ÷ available room-nights × 100."),
  adr: Money.describe("Average daily rate: revenue ÷ sold room-nights."),
  revpar: Money.describe("Revenue per available room-night."),
};

const BookingLineSchema = z.object({ id: IdSchema, number: z.string(), locationId: IdSchema, bookerName: z.string(), arrival: Day, departure: Day, status: z.string(), roomTotal: Money });

export const pmsReportContract = defineRoute({
  id: "hotel.reports.pms",
  method: "GET",
  path: "/api/v1/hotel/reports/pms",
  auth: MEMBER,
  permission: "hotel.reports",
  rateLimit: read("reports"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema.optional(), fromDay: Day, toDay: Day.describe("The day after the last night (at most 366 nights).") }),
  summary: "Occupancy, ADR, RevPAR, arrivals and departures, no-shows and cancellations, housekeeping times, rooms out of order",
  response: z.object({
    fromDay: Day,
    toDay: Day,
    nights: z.number().int(),
    branches: z.array(z.object({ locationId: IdSchema, locationName: z.string().nullable(), rooms: z.number().int(), ...FiguresShape })),
    whole: z.object({ rooms: z.number().int(), ...FiguresShape }),
    byNight: z.array(z.object({ night: Day, arrivals: z.number().int(), departures: z.number().int(), ...FiguresShape })),
    movement: z.object({ arrivals: z.number().int(), departures: z.number().int(), noShows: z.number().int(), cancellations: z.number().int(), noShowList: z.array(BookingLineSchema), cancellationList: z.array(BookingLineSchema) }),
    housekeeping: z.object({
      tasksDone: z.number().int(),
      inspected: z.number().int(),
      reopened: z.number().int(),
      averageCleaningMinutes: z.number().int().nullable(),
      averageInspectionWaitMinutes: z.number().int().nullable(),
      byStaff: z.array(z.object({ staffId: IdSchema, name: z.string(), tasksDone: z.number().int(), averageCleaningMinutes: z.number().int().nullable() })),
    }),
    outOfOrder: z.array(z.object({ roomId: IdSchema, number: z.string(), locationId: IdSchema, nights: z.number().int(), reasons: z.array(z.string()) })),
  }),
});

// ------------------------------------------------------------------ BT H6 (D-790): room checklists, the folio reconciliation

export const roomChecklistGetContract = defineRoute({
  id: "hotel.checklists.get",
  method: "GET",
  path: "/api/v1/hotel/room-types/:id/checklist",
  auth: MEMBER,
  permission: [HK, SUPERVISE, ...READERS],
  rateLimit: read("checklists"),
  tags: ["hotel"],
  params: IdParams,
  summary: "A room type's cleaning checklist; a short list, at most 100 items",
  response: z.object({ checklist: z.array(ChecklistItemSchema) }),
});

export const roomChecklistAddContract = defineRoute({
  id: "hotel.checklists.add",
  method: "POST",
  path: "/api/v1/hotel/room-types/:id/checklist",
  auth: MEMBER,
  permission: [SUPERVISE, SETUP],
  rateLimit: write("checklists"),
  tags: ["hotel"],
  params: IdParams,
  body: z.object({ label: z.string().trim().min(1).max(120), sortOrder: z.number().int().min(0).max(999).optional() }),
  status: 201,
  summary: "Add an item to a room type's cleaning checklist (a housekeeping supervisor or hotel set-up)",
  response: z.object({ checklist: z.array(ChecklistItemSchema) }),
});

export const roomChecklistArchiveContract = defineRoute({
  id: "hotel.checklists.archive",
  method: "POST",
  path: "/api/v1/hotel/checklist-items/:id/archive",
  auth: MEMBER,
  permission: [SUPERVISE, SETUP],
  rateLimit: write("checklists"),
  tags: ["hotel"],
  params: IdParams,
  summary: "Take an item off its room type's checklist (archived: past ticks keep its words)",
  response: z.object({ checklist: z.array(ChecklistItemSchema) }),
});

const ReconciliationCheckSchema = z.object({
  key: z.enum(["roomNights", "finalBills", "billedLines", "ledgerVsEvents", "eventsVsFolios"]),
  expected: Money,
  actual: Money,
  difference: Money.describe("actual − expected"),
  matches: z.boolean(),
});

export const folioReconciliationContract = defineRoute({
  id: "hotel.reports.folioReconciliation",
  method: "GET",
  path: "/api/v1/hotel/reports/folio-reconciliation",
  auth: MEMBER,
  permission: "hotel.reports",
  rateLimit: read("reports"),
  tags: ["hotel"],
  querystring: z.object({ locationId: IdSchema.optional(), fromDay: Day, toDay: Day.describe("The day after the last night (at most 366 nights).") }),
  summary: "Room-night revenue posted vs nights sold, folio charges vs their final-bill sales, the guest ledger 2390 vs the money rows, open folios and deposits held; differences listed (a short list, at most 200)",
  response: z.object({
    fromDay: Day,
    toDay: Day,
    locationId: IdSchema.nullable(),
    checks: z.array(ReconciliationCheckSchema),
    ledger: z.object({ journal: Money, events: Money, unposted: Money, unpostedRows: z.number().int(), openFolios: Money, openFolioCount: z.number().int(), heldDeposits: Money }),
    differences: z.array(z.object({ kind: z.enum(["room_night", "final_bill", "billed_lines", "unposted"]), reference: z.string(), detail: z.string(), expected: Money, actual: Money, difference: Money })),
    totalDifferences: z.number().int(),
  }),
});

export const HOTEL_OPS_CONTRACTS = [
  hotelOpsSettingsGetContract,
  hotelOpsSettingsSaveContract,
  housekeepingBoardContract,
  housekeepingStaffContract,
  housekeepingTasksListContract,
  housekeepingTaskGetContract,
  housekeepingTaskCreateContract,
  housekeepingTaskAssignContract,
  housekeepingTaskStartContract,
  housekeepingTaskFinishContract,
  housekeepingTaskInspectContract,
  housekeepingTaskReopenContract,
  housekeepingTaskCancelContract,
  housekeepingTaskNoteContract,
  lostFoundListContract,
  lostFoundGetContract,
  lostFoundRecordContract,
  lostFoundMoveContract,
  lostFoundReturnContract,
  lostFoundLetGoContract,
  roomAssetsGetContract,
  roomAssetsLinkContract,
  roomAssetsUnlinkContract,
  outOfOrderBoardContract,
  outOfOrderRetryContract,
  pmsReportContract,
  // BT H6 (D-790).
  roomChecklistGetContract,
  roomChecklistAddContract,
  roomChecklistArchiveContract,
  folioReconciliationContract,
] as const;
