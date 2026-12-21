import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, timestamps , table } from "../columns";
import { fixedAssets } from "./accounting";
import { assetDowntimes } from "./asset-maintenance";
import { locations, products } from "./catalog";
import { hotelReservations, hotelRooms, hotelRoomTypes } from "./hotel";

/**
 * BT Wave 2 Lane H3 (D-785; docs/business-types/12-hotel.md rows "Housekeeping ও lost/found", "Maintenance ও room
 * out-of-order", "PMS reports"). A hotel's own operations beside H1's rooms and reservations, under the same type-only
 * feature `hotel.pms`:
 *
 * - `hotel_housekeeping_tasks`: a room to clean. One is made when the room turns dirty (rooms.ts `setRoomState`, so the
 *   check-out makes it without asking) and each day for a room staying over (the daily job). One live task per room (open,
 *   assigned or in progress: a partial unique index), so a second dirty mark or the day's job never makes two. Assigned to a
 *   housekeeper, started, done (the room `clean`), inspected by someone else (`inspected`), reopened with a reason (the room
 *   `dirty` again), or cancelled. Minibar and amenity notes as text.
 * - `hotel_housekeeping_events`: what happened to a task (made, assigned, started, done, inspected, reopened, cancelled,
 *   noted), append-only; the housekeeping times are read from them.
 * - `hotel_lost_items`: an item found (`LF-000001`, numbered in its transaction): where (a room or a place), who found it, a
 *   photo's stored key, where it is kept, the day it may go (found day + the hotel's keep days); handed back to a guest with a
 *   signature, or disposed or donated once the keep days are over. Never deleted.
 * - `hotel_lost_item_events`: its custody, append-only: found, moved (another spot or holder), returned, disposed, donated.
 * - `hotel_room_assets`: the fixed assets in a room (its air conditioner, TV, geyser). One active room per asset. A
 *   maintenance downtime on a linked asset takes the room out of order (core/hotel/rooms/room-downtime.ts).
 * - `hotel_room_blocks`: each out-of-order window a room had, by hand or from a maintenance downtime, with what came of it:
 *   active, ended, cancelled, or refused (bookings hold the nights: the bookings' numbers kept, the ticket left open). The
 *   room's own fields stay the availability's truth (D-781); these rows are the history the board and the reports read.
 * - `hotel_ops_settings`: one row per shop (absent: the defaults): keep days for lost items, the daily stay-over cleaning.
 *
 * HC lane D (D-813, docs/hotel-complete-plan.md HC-13, HC-14, HC-23):
 * - `hotel_room_type_minibar_items`: what a room of a type is stocked with: `minibar` items (products in the "Minibar"
 *   category, stock-tracked) charged to the guest when used, and free room `supply` items (soap, water) taken out of stock as
 *   internal use, never charged. One active row per type and product (and variant).
 * - `hotel_minibar_counts`: a room's count, at Prepare check-out (`check_out`: charged to the folio and out of stock once:
 *   one live count per booking and room) or at a stay-over cleaning (`stay_over`: shown on the task, its supplies out of
 *   stock, no charge). `counted` until its charges are on the folio, then `posted`; a count's charges are found again by
 *   the tag in their description, so a retry never charges twice.
 * - `hotel_audit_reviews`: a confirmed booking the first catch-up of the night audit found more than 3 days past its
 *   arrival: kept out of every audit (no no-show) until an authorised member decides with a reason (one open per booking).
 * - `hotel_ops_settings.owner_self_inspect`: the owner may inspect a room they cleaned themselves (off by default, HC-23);
 *   `audit_caught_up_at`: when the night audit's first catch-up finished (null: the next run is the first catch-up).
 */

export const HOTEL_HOUSEKEEPING_KINDS = ["turnover", "stay_over", "touch_up"] as const;
export type HotelHousekeepingKind = (typeof HOTEL_HOUSEKEEPING_KINDS)[number];
export const HOTEL_HOUSEKEEPING_TASK_STATUSES = ["open", "assigned", "in_progress", "done", "inspected", "cancelled"] as const;
export type HotelHousekeepingTaskStatus = (typeof HOTEL_HOUSEKEEPING_TASK_STATUSES)[number];
/** The statuses of a task still to be finished: one per room. */
export const HOTEL_HOUSEKEEPING_LIVE_STATUSES = ["open", "assigned", "in_progress"] as const;
export const HOTEL_HOUSEKEEPING_PRIORITIES = ["normal", "rush"] as const;
export type HotelHousekeepingPriority = (typeof HOTEL_HOUSEKEEPING_PRIORITIES)[number];
export const HOTEL_HOUSEKEEPING_EVENT_KINDS = ["created", "assigned", "started", "done", "inspected", "reopened", "cancelled", "noted"] as const;
export type HotelHousekeepingEventKind = (typeof HOTEL_HOUSEKEEPING_EVENT_KINDS)[number];
export const HOTEL_LOST_ITEM_STATUSES = ["stored", "returned", "disposed", "donated"] as const;
export type HotelLostItemStatus = (typeof HOTEL_LOST_ITEM_STATUSES)[number];
export const HOTEL_LOST_ITEM_CATEGORIES = ["electronics", "jewellery", "documents", "money", "clothing", "bag", "keys", "other"] as const;
export type HotelLostItemCategory = (typeof HOTEL_LOST_ITEM_CATEGORIES)[number];
export const HOTEL_LOST_ITEM_EVENT_KINDS = ["found", "moved", "returned", "disposed", "donated"] as const;
export type HotelLostItemEventKind = (typeof HOTEL_LOST_ITEM_EVENT_KINDS)[number];
export const HOTEL_ROOM_ASSET_STATUSES = ["active", "void"] as const;
export type HotelRoomAssetStatus = (typeof HOTEL_ROOM_ASSET_STATUSES)[number];
export const HOTEL_ROOM_BLOCK_SOURCES = ["manual", "maintenance"] as const;
export type HotelRoomBlockSource = (typeof HOTEL_ROOM_BLOCK_SOURCES)[number];
export const HOTEL_ROOM_BLOCK_STATUSES = ["active", "ended", "cancelled", "refused"] as const;
export type HotelRoomBlockStatus = (typeof HOTEL_ROOM_BLOCK_STATUSES)[number];
/** BT H6 (D-790): the night audit's no-show rule (hotel_ops_settings.no_show_rule). */
export const HOTEL_NO_SHOW_RULES = ["at_audit", "off"] as const;
export type HotelNoShowRule = (typeof HOTEL_NO_SHOW_RULES)[number];
/** HC lane D (D-813): a room type's stocked item, charged (`minibar`) or free (`supply`). */
export const HOTEL_MINIBAR_ITEM_KINDS = ["minibar", "supply"] as const;
export type HotelMinibarItemKind = (typeof HOTEL_MINIBAR_ITEM_KINDS)[number];
export const HOTEL_MINIBAR_ITEM_STATUSES = ["active", "archived"] as const;
export type HotelMinibarItemStatus = (typeof HOTEL_MINIBAR_ITEM_STATUSES)[number];
export const HOTEL_MINIBAR_COUNT_SOURCES = ["check_out", "stay_over"] as const;
export type HotelMinibarCountSource = (typeof HOTEL_MINIBAR_COUNT_SOURCES)[number];
export const HOTEL_MINIBAR_COUNT_STATUSES = ["counted", "posted", "void"] as const;
export type HotelMinibarCountStatus = (typeof HOTEL_MINIBAR_COUNT_STATUSES)[number];
export const HOTEL_AUDIT_REVIEW_STATUSES = ["open", "resolved"] as const;
export type HotelAuditReviewStatus = (typeof HOTEL_AUDIT_REVIEW_STATUSES)[number];
/** `no_show` marked by the member, `keep` (its arrival moved past the audited nights), `closed` (it left `confirmed` meanwhile). */
export const HOTEL_AUDIT_REVIEW_DECISIONS = ["no_show", "keep", "closed"] as const;
export type HotelAuditReviewDecision = (typeof HOTEL_AUDIT_REVIEW_DECISIONS)[number];

/** One counted line of a minibar count (the item's name and price as they were). */
export interface HotelMinibarCountLine {
  itemId: string;
  productId: string;
  variantId: string | null;
  name: string;
  kind: HotelMinibarItemKind;
  quantity: number;
  unitPrice: number;
  amount: number;
}

/** A guest's signature on a handed-back item (a drawn PNG as a data URL, or the typed name). */
export interface HotelSignatureJson {
  signerName: string;
  png?: string;
  typed?: boolean;
  signedAt: string;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const hotelHousekeepingTasks = table(
  "hotel_housekeeping_tasks",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    roomId: idRef().notNull(),
    kind: text().$type<HotelHousekeepingKind>().notNull(),
    /** The business day it is for (the stay-over job's day; the day the room turned dirty). */
    day: date({ mode: "string" }).notNull(),
    status: text().$type<HotelHousekeepingTaskStatus>().notNull().default("open"),
    priority: text().$type<HotelHousekeepingPriority>().notNull().default("normal"),
    /** The booking whose check-out or stay made it, when known. */
    reservationId: idRef(),
    assignedTo: idRef(),
    assignedAt: at(),
    startedAt: at(),
    startedBy: idRef(),
    doneAt: at(),
    doneBy: idRef(),
    inspectedAt: at(),
    inspectedBy: idRef(),
    cancelledAt: at(),
    cancelledBy: idRef(),
    reopenCount: smallint().notNull().default(0),
    lastReopenReason: varchar({ length: 300 }),
    /** Minibar, amenities, anything the next shift needs to read. */
    notes: varchar({ length: 2000 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_housekeeping_tasks_kind_check", oneOf(t.kind, HOTEL_HOUSEKEEPING_KINDS)),
    check("hotel_housekeeping_tasks_status_check", oneOf(t.status, HOTEL_HOUSEKEEPING_TASK_STATUSES)),
    check("hotel_housekeeping_tasks_priority_check", oneOf(t.priority, HOTEL_HOUSEKEEPING_PRIORITIES)),
    check("hotel_housekeeping_tasks_assigned_check", sql`${t.status} <> 'assigned' or ${t.assignedTo} is not null`),
    check("hotel_housekeeping_tasks_done_check", sql`${t.status} not in ('done', 'inspected') or ${t.doneAt} is not null`),
    check("hotel_housekeeping_tasks_inspected_check", sql`(${t.status} = 'inspected') = (${t.inspectedAt} is not null)`),
    check("hotel_housekeeping_tasks_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check("hotel_housekeeping_tasks_reopen_check", sql`${t.reopenCount} >= 0`),
    // One task still to finish per room: the dirty hook and the day's job insert with ON CONFLICT DO NOTHING on it.
    uniqueIndex("hotel_housekeeping_tasks_live_key").on(t.roomId).where(sql`${t.status} in ('open', 'assigned', 'in_progress')`),
    index("hotel_housekeeping_tasks_board_idx").on(t.locationId, t.status, t.day),
    index("hotel_housekeeping_tasks_room_idx").on(t.roomId, t.createdAt.desc().nullsFirst()),
    index("hotel_housekeeping_tasks_assignee_idx").on(t.assignedTo, t.status).where(sql`${t.assignedTo} is not null`),
    index("hotel_housekeeping_tasks_done_idx").on(t.locationId, t.doneAt).where(sql`${t.doneAt} is not null`),
    foreignKey({ name: "hotel_housekeeping_tasks_room_id_fkey", columns: [t.roomId], foreignColumns: [hotelRooms._id] }),
    foreignKey({ name: "hotel_housekeeping_tasks_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const hotelHousekeepingEvents = table(
  "hotel_housekeeping_events",
  {
    _id: idPk(),
    taskId: idRef().notNull(),
    kind: text().$type<HotelHousekeepingEventKind>().notNull(),
    note: varchar({ length: 2000 }),
    /** Who it was given to (an assignment). */
    staffId: idRef(),
    by: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_housekeeping_events_kind_check", oneOf(t.kind, HOTEL_HOUSEKEEPING_EVENT_KINDS)),
    index("hotel_housekeeping_events_task_idx").on(t.taskId, t.createdAt),
    foreignKey({ name: "hotel_housekeeping_events_task_id_fkey", columns: [t.taskId], foreignColumns: [hotelHousekeepingTasks._id] }),
  ],
);

export const hotelLostItems = table(
  "hotel_lost_items",
  {
    _id: idPk(),
    /** `LF-000001`, taken inside the transaction that records it. */
    number: varchar({ length: 40 }).notNull(),
    locationId: idRef().notNull(),
    /** The room it was found in, or null with `place` ("Lobby", "Pool"). */
    roomId: idRef(),
    place: varchar({ length: 120 }),
    description: varchar({ length: 500 }).notNull(),
    category: text().$type<HotelLostItemCategory>().notNull().default("other"),
    foundAt: at().notNull(),
    /** The business day it was found: the keep days count from it. */
    foundDay: date({ mode: "string" }).notNull(),
    /** A member of staff, or a name (a guest who handed it in). */
    foundBy: idRef(),
    foundByName: varchar({ length: 160 }),
    /** A stored file's key (the photo). */
    photoKey: varchar({ length: 500 }),
    /** Where it is kept now ("Front office safe, shelf 2"). */
    storageSpot: varchar({ length: 160 }),
    /** Who holds it now (a member of staff). */
    holderId: idRef(),
    /** The first day it may be disposed of or donated (found day + the keep days when it was found). */
    keepUntil: date({ mode: "string" }).notNull(),
    /** The booking of the room's guest, when the desk knows it. */
    reservationId: idRef(),
    status: text().$type<HotelLostItemStatus>().notNull().default("stored"),
    returnedAt: at(),
    returnedTo: varchar({ length: 160 }),
    returnedToPhone: varchar({ length: 40 }),
    /** The hotel guest it went back to (hotel_guests), when registered. */
    returnedToGuestId: idRef(),
    returnSignature: jsonb().$type<HotelSignatureJson>(),
    closedAt: at(),
    closedBy: idRef(),
    closeNote: varchar({ length: 500 }),
    requestKey: varchar({ length: 100 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_lost_items_status_check", oneOf(t.status, HOTEL_LOST_ITEM_STATUSES)),
    check("hotel_lost_items_category_check", oneOf(t.category, HOTEL_LOST_ITEM_CATEGORIES)),
    check("hotel_lost_items_where_check", sql`${t.roomId} is not null or btrim(coalesce(${t.place}, '')) <> ''`),
    check("hotel_lost_items_description_check", sql`btrim(${t.description}) <> ''`),
    check("hotel_lost_items_keep_check", sql`${t.keepUntil} >= ${t.foundDay}`),
    check("hotel_lost_items_returned_check", sql`(${t.status} = 'returned') = (${t.returnedAt} is not null and ${t.returnSignature} is not null)`),
    check("hotel_lost_items_closed_check", sql`(${t.status} = 'stored') = (${t.closedAt} is null)`),
    uniqueIndex("hotel_lost_items_number_key").on(t.number),
    uniqueIndex("hotel_lost_items_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("hotel_lost_items_location_idx").on(t.locationId, t.status, t.foundAt.desc().nullsFirst()),
    index("hotel_lost_items_room_idx").on(t.roomId).where(sql`${t.roomId} is not null`),
    foreignKey({ name: "hotel_lost_items_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_lost_items_room_id_fkey", columns: [t.roomId], foreignColumns: [hotelRooms._id] }),
  ],
);

export const hotelLostItemEvents = table(
  "hotel_lost_item_events",
  {
    _id: idPk(),
    itemId: idRef().notNull(),
    kind: text().$type<HotelLostItemEventKind>().notNull(),
    fromSpot: varchar({ length: 160 }),
    toSpot: varchar({ length: 160 }),
    fromHolderId: idRef(),
    toHolderId: idRef(),
    note: varchar({ length: 500 }),
    by: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_lost_item_events_kind_check", oneOf(t.kind, HOTEL_LOST_ITEM_EVENT_KINDS)),
    index("hotel_lost_item_events_item_idx").on(t.itemId, t.createdAt),
    foreignKey({ name: "hotel_lost_item_events_item_id_fkey", columns: [t.itemId], foreignColumns: [hotelLostItems._id] }),
  ],
);

export const hotelRoomAssets = table(
  "hotel_room_assets",
  {
    _id: idPk(),
    roomId: idRef().notNull(),
    assetId: idRef().notNull(),
    status: text().$type<HotelRoomAssetStatus>().notNull().default("active"),
    createdBy: idRef(),
    voidedAt: at(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_room_assets_status_check", oneOf(t.status, HOTEL_ROOM_ASSET_STATUSES)),
    check("hotel_room_assets_void_check", sql`(${t.status} = 'void') = (${t.voidedAt} is not null)`),
    // An asset stands in one room at a time.
    uniqueIndex("hotel_room_assets_asset_key").on(t.assetId).where(sql`${t.status} = 'active'`),
    index("hotel_room_assets_room_idx").on(t.roomId, t.status),
    foreignKey({ name: "hotel_room_assets_room_id_fkey", columns: [t.roomId], foreignColumns: [hotelRooms._id] }),
    foreignKey({ name: "hotel_room_assets_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
  ],
);

export const hotelRoomBlocks = table(
  "hotel_room_blocks",
  {
    _id: idPk(),
    roomId: idRef().notNull(),
    locationId: idRef().notNull(),
    source: text().$type<HotelRoomBlockSource>().notNull(),
    /** The maintenance downtime (and its ticket) it came from. */
    downtimeId: idRef(),
    ticketId: idRef(),
    assetId: idRef(),
    /** The first night out (null: from when it was set) and the day the room is back (null: until set back). */
    fromDay: date({ mode: "string" }),
    untilDay: date({ mode: "string" }),
    reason: varchar({ length: 300 }),
    status: text().$type<HotelRoomBlockStatus>().notNull().default("active"),
    /** Why it was refused ("Bookings hold this room on 2026-12-03"), and the bookings' numbers. */
    refusal: varchar({ length: 300 }),
    reservations: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    createdBy: idRef(),
    endedAt: at(),
    endedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_room_blocks_source_check", oneOf(t.source, HOTEL_ROOM_BLOCK_SOURCES)),
    check("hotel_room_blocks_status_check", oneOf(t.status, HOTEL_ROOM_BLOCK_STATUSES)),
    check("hotel_room_blocks_days_check", sql`${t.fromDay} is null or ${t.untilDay} is null or ${t.untilDay} > ${t.fromDay}`),
    check("hotel_room_blocks_downtime_check", sql`${t.source} <> 'maintenance' or ${t.downtimeId} is not null`),
    // A refused window says why (and keeps it once cancelled after a retry).
    check("hotel_room_blocks_refused_check", sql`${t.status} <> 'refused' or ${t.refusal} is not null`),
    // A downtime holds a room once at a time (a refused window tried again is cancelled first).
    uniqueIndex("hotel_room_blocks_downtime_key").on(t.downtimeId, t.roomId).where(sql`${t.downtimeId} is not null and ${t.status} in ('active', 'refused')`),
    index("hotel_room_blocks_room_idx").on(t.roomId, t.status),
    index("hotel_room_blocks_location_idx").on(t.locationId, t.status, t.fromDay),
    foreignKey({ name: "hotel_room_blocks_room_id_fkey", columns: [t.roomId], foreignColumns: [hotelRooms._id] }),
    foreignKey({ name: "hotel_room_blocks_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_room_blocks_downtime_id_fkey", columns: [t.downtimeId], foreignColumns: [assetDowntimes._id] }),
  ],
);

export const hotelOpsSettings = table(
  "hotel_ops_settings",
  {
    _id: idPk(),
    /** BT port wave 9: one row (posmic kept one per tenant). */
    singleton: boolean().notNull().default(true),
    /** Days a found item is kept before it may be disposed of or donated. */
    lostKeepDays: integer().notNull().default(90),
    /** Make a stay-over cleaning task each day for every occupied room. */
    stayOverCleaning: boolean().notNull().default(true),
    /** An inspection is wanted after every cleaning (the board shows done rooms waiting for it). */
    inspectionRequired: boolean().notNull().default(true),
    /** BT H6 (D-790): the hour (0–23, the shop's clock) the night audit runs at; at 12 or later it closes that day's night, before 12 the night before. */
    auditHour: smallint().notNull().default(2),
    /** BT H6 (D-790): `at_audit` marks a confirmed booking not checked in by its first night's audit a no-show; `off` leaves it to the desk. */
    noShowRule: text().$type<HotelNoShowRule>().notNull().default("at_audit"),
    /** HC lane D (D-813, HC-23): the owner may inspect a room they cleaned themselves (a small hotel); off by default. */
    ownerSelfInspect: boolean().notNull().default(false),
    /** HC lane D (D-813, HC-13): when the night audit's first catch-up finished; null: the next run is the first catch-up. */
    auditCaughtUpAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_ops_settings_keep_days_check", sql`${t.lostKeepDays} between 1 and 3650`),
    check("hotel_ops_settings_audit_hour_check", sql`${t.auditHour} between 0 and 23`),
    check("hotel_ops_settings_no_show_rule_check", oneOf(t.noShowRule, HOTEL_NO_SHOW_RULES)),
    uniqueIndex("hotel_ops_settings_tenant_key").on(t.singleton),
  ],
);

export const hotelRoomTypeMinibarItems = table(
  "hotel_room_type_minibar_items",
  {
    _id: idPk(),
    roomTypeId: idRef().notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    kind: text().$type<HotelMinibarItemKind>().notNull().default("minibar"),
    /** How many a room of the type is stocked with (the count sheet's start). */
    parLevel: qty().notNull().default(1),
    /** The guest's price for one; null: the product's selling price. A supply is never charged. */
    unitPrice: money(),
    sortOrder: smallint().notNull().default(0),
    status: text().$type<HotelMinibarItemStatus>().notNull().default("active"),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_room_type_minibar_items_kind_check", oneOf(t.kind, HOTEL_MINIBAR_ITEM_KINDS)),
    check("hotel_room_type_minibar_items_status_check", oneOf(t.status, HOTEL_MINIBAR_ITEM_STATUSES)),
    check("hotel_room_type_minibar_items_par_check", sql`${t.parLevel} > 0`),
    check("hotel_room_type_minibar_items_price_check", sql`${t.unitPrice} is null or ${t.unitPrice} >= 0`),
    uniqueIndex("hotel_room_type_minibar_items_product_key").on(t.roomTypeId, t.productId, sql`coalesce(${t.variantId}, '')`).where(sql`${t.status} = 'active'`),
    index("hotel_room_type_minibar_items_type_idx").on(t.roomTypeId, t.status),
    foreignKey({ name: "hotel_room_type_minibar_items_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
    foreignKey({ name: "hotel_room_type_minibar_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const hotelMinibarCounts = table(
  "hotel_minibar_counts",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    roomId: idRef().notNull(),
    locationId: idRef().notNull(),
    source: text().$type<HotelMinibarCountSource>().notNull(),
    /** The stay-over task it was counted at. */
    taskId: idRef(),
    status: text().$type<HotelMinibarCountStatus>().notNull().default("counted"),
    lines: jsonb().$type<HotelMinibarCountLine[]>().notNull().default(sql`'[]'::jsonb`),
    /** What the minibar lines come to (supplies are never charged). */
    total: money().notNull().default(0),
    /** The folio its charges went to, and the stock adjustment (internal use) that took the items out. */
    folioId: idRef(),
    adjustmentId: idRef(),
    countedBy: idRef(),
    postedAt: at(),
    requestKey: varchar({ length: 100 }),
    ...timestamps(),
  },
  (t) => [
    check("hotel_minibar_counts_source_check", oneOf(t.source, HOTEL_MINIBAR_COUNT_SOURCES)),
    check("hotel_minibar_counts_status_check", oneOf(t.status, HOTEL_MINIBAR_COUNT_STATUSES)),
    check("hotel_minibar_counts_total_check", sql`${t.total} >= 0`),
    check("hotel_minibar_counts_posted_check", sql`(${t.status} = 'posted') = (${t.postedAt} is not null)`),
    // Prepare check-out counts a room once: a second prepare finds it and charges nothing again.
    uniqueIndex("hotel_minibar_counts_check_out_key").on(t.reservationId, t.roomId).where(sql`${t.source} = 'check_out' and ${t.status} <> 'void'`),
    uniqueIndex("hotel_minibar_counts_task_key").on(t.taskId).where(sql`${t.taskId} is not null and ${t.status} <> 'void'`),
    uniqueIndex("hotel_minibar_counts_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("hotel_minibar_counts_reservation_idx").on(t.reservationId, t.roomId),
    foreignKey({ name: "hotel_minibar_counts_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_minibar_counts_room_id_fkey", columns: [t.roomId], foreignColumns: [hotelRooms._id] }),
    foreignKey({ name: "hotel_minibar_counts_task_id_fkey", columns: [t.taskId], foreignColumns: [hotelHousekeepingTasks._id] }),
  ],
);

export const hotelAuditReviews = table(
  "hotel_audit_reviews",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    /** The night whose audit put it here. */
    auditNight: date({ mode: "string" }).notNull(),
    /** The booking's arrival when found (it was more than 3 days before the shop's business date). */
    arrival: date({ mode: "string" }).notNull(),
    status: text().$type<HotelAuditReviewStatus>().notNull().default("open"),
    decision: text().$type<HotelAuditReviewDecision>(),
    note: varchar({ length: 300 }),
    decidedBy: idRef(),
    decidedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_audit_reviews_status_check", oneOf(t.status, HOTEL_AUDIT_REVIEW_STATUSES)),
    check("hotel_audit_reviews_decision_check", sql`${t.decision} is null or ${oneOf(t.decision, HOTEL_AUDIT_REVIEW_DECISIONS)}`),
    check("hotel_audit_reviews_resolved_check", sql`(${t.status} = 'resolved') = (${t.decidedAt} is not null and ${t.decision} is not null)`),
    // One open review per booking: a second catch-up run leaves the first.
    uniqueIndex("hotel_audit_reviews_open_key").on(t.reservationId).where(sql`${t.status} = 'open'`),
    index("hotel_audit_reviews_status_idx").on(t.status, t.createdAt),
    foreignKey({ name: "hotel_audit_reviews_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
  ],
);

