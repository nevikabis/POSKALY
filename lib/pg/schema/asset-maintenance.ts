import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, timestamps , table } from "../columns";
import { fixedAssets } from "./accounting";
import { resources } from "./appointments";
import { locations } from "./catalog";
import { ASSET_LINK_STATUSES, DOWNTIME_STATUSES, MAINTENANCE_COST_KINDS, MAINTENANCE_PAID_WITH, MAINTENANCE_PRIORITIES, MAINTENANCE_TICKET_STATUSES, SERVICE_PLAN_STATUSES, type AssetLinkStatus, type DowntimeStatus, type MaintenanceCostKind, type MaintenancePaidWith, type MaintenancePriority, type MaintenanceTicketStatus, type ServicePlanStatus } from "../vocab/asset-maintenance/maintenance-types";

/**
 * BT Wave 1 Lane S (D-778; docs/business-types/00-shared-foundations.md row "maintenance"): the maintenance of the shop's own
 * equipment, on the fixed assets accounting already keeps (core/accounting/fixed-assets.ts): a gym's treadmill, a laundry's
 * washer, a hotel room's air conditioner. A shared feature any shop may switch on (Settings → Inventory "Asset maintenance",
 * plan feature `assets.maintenance`).
 *
 * - `asset_resource_links`: the appointments resource an asset belongs to (the room the air conditioner is in, the court the
 *   machine stands on). While the asset is down, the resource is blocked: each downtime writes one block into the resource's
 *   own `blocks` (the booking and slot rules read them as they read every block) and ends it with the downtime. One active
 *   link per asset; a resource may have many assets. Unlinked, never deleted.
 * - `asset_maintenance_tickets`: a job on one asset (`MT-000014`, numbered in its transaction): the problem, the technician
 *   (a member of staff or someone from outside by name), notes, the cost and how it was paid; open, closed (with its cost),
 *   reopened (open again, the cost taken back), or cancelled. A ticket may open a downtime with it.
 * - `asset_service_plans`: planned service every N days (oil the treadmill every 30, descale the washer every 60); its next
 *   due day moves on when a ticket made from it closes. Paused or ended, never deleted.
 * - `asset_downtimes`: when an asset is out of use, from a time to a time (open while the end is unknown); ended or cancelled.
 *   `assetAvailable(assetId, at)` reads these (core/asset-maintenance/asset-availability.ts).
 * - `asset_maintenance_costs`: the money of a ticket, append-only: a close writes the cost, a reopen its reversal. Each row
 *   posts once through the accounting job (`asset_maintenance`: Dr repairs and maintenance / Cr cash, bank or payable; a
 *   reversal the other way) after the commit, never inline; `posted_at` marks it once its journal exists.
 *
 * BT Wave 2 Lane H3 (D-785) adds:
 * - `asset_warranties`: an asset's warranty (provider, first and last day, terms); one active per asset, a new one voids the
 *   old. A ticket on an asset whose warranty covers its day says so.
 * - `asset_downtimes.notes`: what the downtime ran into when it opened (the bookings already made on the linked resource,
 *   a hotel room it could not take out of order), listed for the ticket and the board, never moved.
 * - `asset_service_plans.reminded_due_day`: the due day the daily reminder last told the staff about, so each due day is
 *   told once.
 */

/** A downtime's note: what it found in its way (listed, not moved). */
export interface DowntimeNote {
  /** `appointments`: bookings of the linked resource in the window; `hotel_room`: a linked room it could not take out of order. */
  kind: "appointments" | "hotel_room";
  /** Words for the screen ("Room 204: bookings hold it on 2026-12-03"). */
  text: string;
  /** The bookings' numbers. */
  refs: string[];
}

export const ASSET_WARRANTY_STATUSES = ["active", "void"] as const;
export type AssetWarrantyStatus = (typeof ASSET_WARRANTY_STATUSES)[number];

export { ASSET_LINK_STATUSES, DOWNTIME_STATUSES, MAINTENANCE_COST_KINDS, MAINTENANCE_PAID_WITH, MAINTENANCE_PRIORITIES, MAINTENANCE_TICKET_STATUSES, SERVICE_PLAN_STATUSES, type AssetLinkStatus, type DowntimeStatus, type MaintenanceCostKind, type MaintenancePaidWith, type MaintenancePriority, type MaintenanceTicketStatus, type ServicePlanStatus } from "../vocab/asset-maintenance/maintenance-types";

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const assetResourceLinks = table(
  "asset_resource_links",
  {
    _id: idPk(),
    assetId: idRef().notNull(),
    resourceId: idRef().notNull(),
    status: text().$type<AssetLinkStatus>().notNull().default("active"),
    createdBy: idRef(),
    unlinkedAt: at(),
    unlinkedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("asset_resource_links_status_check", oneOf(t.status, ASSET_LINK_STATUSES)),
    uniqueIndex("asset_resource_links_active_key").on(t.assetId).where(sql`${t.status} = 'active'`),
    index("asset_resource_links_resource_idx").on(t.resourceId, t.status),
    foreignKey({ name: "asset_resource_links_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
    foreignKey({ name: "asset_resource_links_resource_id_fkey", columns: [t.resourceId], foreignColumns: [resources._id] }),
  ],
);

export const assetServicePlans = table(
  "asset_service_plans",
  {
    _id: idPk(),
    assetId: idRef().notNull(),
    title: varchar({ length: 200 }).notNull(),
    /** Service every this many days. */
    everyDays: integer().notNull(),
    /** The last day it was done (a ticket made from it closed), in the business's calendar; null: never yet. */
    lastDoneDay: date({ mode: "string" }),
    /** The day it is due next: the last done day plus `every_days`, or the start day for a new plan. */
    nextDueDay: date({ mode: "string" }).notNull(),
    /** BT H3 (D-785): the due day the daily reminder last told about (null: not yet). */
    remindedDueDay: date({ mode: "string" }),
    status: text().$type<ServicePlanStatus>().notNull().default("active"),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("asset_service_plans_status_check", oneOf(t.status, SERVICE_PLAN_STATUSES)),
    check("asset_service_plans_every_days_check", sql`${t.everyDays} between 1 and 3650`),
    check("asset_service_plans_title_check", sql`btrim(${t.title}) <> ''`),
    index("asset_service_plans_asset_idx").on(t.assetId, t.status),
    index("asset_service_plans_due_idx").on(t.status, t.nextDueDay),
    foreignKey({ name: "asset_service_plans_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
  ],
);

export const assetMaintenanceTickets = table(
  "asset_maintenance_tickets",
  {
    _id: idPk(),
    /** `MT-000014`, taken inside the opening transaction. */
    number: varchar({ length: 40 }).notNull(),
    assetId: idRef().notNull(),
    /** The asset's branch when opened (null: the asset is the whole business's). */
    locationId: idRef(),
    status: text().$type<MaintenanceTicketStatus>().notNull().default("open"),
    priority: text().$type<MaintenancePriority>().notNull().default("normal"),
    title: varchar({ length: 200 }).notNull(),
    problem: varchar({ length: 2000 }),
    /** A member of staff who does the work, or an outside technician by name (either, both or neither). */
    technicianId: idRef(),
    technicianName: varchar({ length: 200 }),
    notes: varchar({ length: 4000 }),
    /** The planned service it was made from (its next due day moves on when this closes). */
    servicePlanId: idRef(),
    /** The cost at its last close (the money itself is `asset_maintenance_costs`). */
    cost: money().notNull().default(0),
    paidWith: text().$type<MaintenancePaidWith>(),
    vendorName: varchar({ length: 200 }),
    openedBy: idRef(),
    closedAt: at(),
    closedBy: idRef(),
    closeNote: varchar({ length: 1000 }),
    reopenCount: integer().notNull().default(0),
    cancelledAt: at(),
    cancelledBy: idRef(),
    requestKey: varchar({ length: 100 }),
    ...timestamps(),
  },
  (t) => [
    check("asset_maintenance_tickets_status_check", oneOf(t.status, MAINTENANCE_TICKET_STATUSES)),
    check("asset_maintenance_tickets_priority_check", oneOf(t.priority, MAINTENANCE_PRIORITIES)),
    check("asset_maintenance_tickets_paid_with_check", sql`${t.paidWith} is null or ${oneOf(t.paidWith, MAINTENANCE_PAID_WITH)}`),
    check("asset_maintenance_tickets_cost_check", sql`${t.cost} >= 0`),
    check("asset_maintenance_tickets_title_check", sql`btrim(${t.title}) <> ''`),
    check("asset_maintenance_tickets_closed_check", sql`(${t.status} = 'closed') = (${t.closedAt} is not null)`),
    check("asset_maintenance_tickets_reopen_check", sql`${t.reopenCount} >= 0`),
    uniqueIndex("asset_maintenance_tickets_number_key").on(t.number),
    uniqueIndex("asset_maintenance_tickets_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("asset_maintenance_tickets_asset_idx").on(t.assetId, t.createdAt.desc().nullsFirst()),
    index("asset_maintenance_tickets_status_idx").on(t.status, t.createdAt.desc().nullsFirst()),
    index("asset_maintenance_tickets_plan_idx").on(t.servicePlanId).where(sql`${t.servicePlanId} is not null`),
    foreignKey({ name: "asset_maintenance_tickets_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
    foreignKey({ name: "asset_maintenance_tickets_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "asset_maintenance_tickets_service_plan_id_fkey", columns: [t.servicePlanId], foreignColumns: [assetServicePlans._id] }),
  ],
);

export const assetDowntimes = table(
  "asset_downtimes",
  {
    _id: idPk(),
    assetId: idRef().notNull(),
    /** The ticket it was opened with, if any. */
    ticketId: idRef(),
    startsAt: at().notNull(),
    /** Null: down until someone ends it. */
    endsAt: at(),
    reason: varchar({ length: 500 }).notNull(),
    status: text().$type<DowntimeStatus>().notNull().default("open"),
    /** The resource it blocks (the asset's link when it opened) and the id of the block written into its `blocks`. */
    resourceId: idRef(),
    resourceBlockId: varchar({ length: 40 }),
    /** BT H3 (D-785): what it found in its way when it opened (bookings already made, a room it could not take out). */
    notes: jsonb().$type<DowntimeNote[]>().notNull().default(sql`'[]'::jsonb`),
    createdBy: idRef(),
    endedAt: at(),
    endedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("asset_downtimes_status_check", oneOf(t.status, DOWNTIME_STATUSES)),
    check("asset_downtimes_window_check", sql`${t.endsAt} is null or ${t.endsAt} > ${t.startsAt}`),
    check("asset_downtimes_reason_check", sql`btrim(${t.reason}) <> ''`),
    index("asset_downtimes_asset_idx").on(t.assetId, t.startsAt.desc().nullsFirst()),
    index("asset_downtimes_open_idx").on(t.status, t.startsAt),
    index("asset_downtimes_ticket_idx").on(t.ticketId).where(sql`${t.ticketId} is not null`),
    foreignKey({ name: "asset_downtimes_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
    foreignKey({ name: "asset_downtimes_ticket_id_fkey", columns: [t.ticketId], foreignColumns: [assetMaintenanceTickets._id] }),
    foreignKey({ name: "asset_downtimes_resource_id_fkey", columns: [t.resourceId], foreignColumns: [resources._id] }),
  ],
);

export const assetMaintenanceCosts = table(
  "asset_maintenance_costs",
  {
    _id: idPk(),
    ticketId: idRef().notNull(),
    assetId: idRef().notNull(),
    kind: text().$type<MaintenanceCostKind>().notNull(),
    /** Always above 0: a reversal takes back the amount of the cost it reverses. */
    amount: money().notNull(),
    paidWith: text().$type<MaintenancePaidWith>().notNull(),
    /** The branch whose cash paid it, and the journal's branch. */
    locationId: idRef(),
    /** A reversal's cost row. */
    reversesId: idRef(),
    vendorName: varchar({ length: 200 }),
    /** Set once the row's journal exists (the job, or the reconcile's replay). */
    postedAt: at(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("asset_maintenance_costs_kind_check", oneOf(t.kind, MAINTENANCE_COST_KINDS)),
    check("asset_maintenance_costs_paid_with_check", oneOf(t.paidWith, MAINTENANCE_PAID_WITH)),
    check("asset_maintenance_costs_amount_check", sql`${t.amount} > 0`),
    check("asset_maintenance_costs_reversal_check", sql`(${t.kind} = 'reversal') = (${t.reversesId} is not null)`),
    uniqueIndex("asset_maintenance_costs_reverses_key").on(t.reversesId).where(sql`${t.reversesId} is not null`),
    index("asset_maintenance_costs_ticket_idx").on(t.ticketId, t.createdAt),
    index("asset_maintenance_costs_unposted_idx").on(t._id).where(sql`${t.postedAt} is null`),
    foreignKey({ name: "asset_maintenance_costs_ticket_id_fkey", columns: [t.ticketId], foreignColumns: [assetMaintenanceTickets._id] }),
    foreignKey({ name: "asset_maintenance_costs_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
    foreignKey({ name: "asset_maintenance_costs_reverses_id_fkey", columns: [t.reversesId], foreignColumns: [t._id] }),
  ],
);

/** BT H3 (D-785): an asset's warranty. One active per asset (a new one voids the old); never deleted. */
export const assetWarranties = table(
  "asset_warranties",
  {
    _id: idPk(),
    assetId: idRef().notNull(),
    provider: varchar({ length: 200 }).notNull(),
    /** The first and last day it covers (inclusive), in the business's calendar. */
    startsOn: date({ mode: "string" }).notNull(),
    endsOn: date({ mode: "string" }).notNull(),
    terms: varchar({ length: 2000 }),
    /** The provider's reference (a warranty card or contract number). */
    reference: varchar({ length: 100 }),
    status: text().$type<AssetWarrantyStatus>().notNull().default("active"),
    createdBy: idRef(),
    voidedAt: at(),
    voidedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("asset_warranties_status_check", oneOf(t.status, ASSET_WARRANTY_STATUSES)),
    check("asset_warranties_days_check", sql`${t.endsOn} >= ${t.startsOn}`),
    check("asset_warranties_provider_check", sql`btrim(${t.provider}) <> ''`),
    uniqueIndex("asset_warranties_active_key").on(t.assetId).where(sql`${t.status} = 'active'`),
    index("asset_warranties_asset_idx").on(t.assetId, t.createdAt.desc().nullsFirst()),
    foreignKey({ name: "asset_warranties_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
  ],
);
