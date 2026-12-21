import { sql, type SQL, type SQLWrapper } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, table, timestamps } from "../columns";
import { categories, locations, products, productVariants, registers } from "./catalog";
import { users } from "./identity";
import { customers } from "./parties";
import { ACTOR_KINDS, saleDraftLines, saleDrafts, saleLines, sales, type ActorKind, type SaleLineModifierJson } from "./sales";
import { registerSessions } from "./sales"; // rst-t3
import { customerReceipts } from "./sales"; // rst-t5

/**
 * The restaurant module's tables (docs/port-v1.1/PLAN.md §2, W1-T3), ported
 * from Posmic's `packages/db/src/schema/restaurant.ts` at the pinned sha
 * (src-map/POSMIC.json) for one business: every key and foreign key is on the
 * row id alone, and the keys that hold a row to its branch or floor keep
 * their branch or floor column. Table, column, index and CHECK names are
 * Posmic's, so a later sync stays a diff; foreign keys are named this app's way,
 * `<table>_<columns>_fkey` (tests/pg-schema.pg.test.ts holds every key to
 * another domain's table to it).
 *
 * A branch's floors, sections and tables; the modifier groups a product
 * offers; the kitchen stations its items go to; tabs (a `sale_drafts` row
 * each), their sends and the kitchen tickets they make; "sold out"; guests'
 * QR orders and calls; and a change counter per branch the screens poll
 * (`rst_change_counters`, this app's own: Posmic pushes events instead).
 *
 * Not ported in v1.1 (PLAN.md D2): bookings, the waitlist, deliveries and
 * branch channels, menu windows, tips, seat bills, tab parts, waiters per
 * section, guests' online payments, and the stock a modifier option takes.
 * Columns of the ported tables that serve those (a tab's service charge and
 * fees waivers, a table's booking guard) are kept so the tables match
 * Posmic's; nothing writes them yet.
 *
 * The status and kind lists below are the CHECKs' values; the restaurant
 * services (lib/restaurant) keep the same lists. The `CG-…`, `RST…` and `D-…`
 * marks in the comments are Posmic's decision ids.
 */

export const RST_TABLE_SHAPES = ["square", "round", "rectangle"] as const;
export type RstTableShape = (typeof RST_TABLE_SHAPES)[number];

/** Where a station's tickets go: its screen (the kitchen display), its printer, or both. */
export const RST_STATION_OUTPUTS = ["screen", "printer", "both"] as const;
export type RstStationOutput = (typeof RST_STATION_OUTPUTS)[number];

/** What a station makes: food (`cooking`), drinks (`bar`) or a counter that packs whole orders (`packaging`). */
export const RST_STATION_KINDS = ["cooking", "bar", "packaging"] as const;
export type RstStationKind = (typeof RST_STATION_KINDS)[number];

/** A station's printer as the ordering till reaches it (QZ Tray's printer name, the paper width). */
export interface RstStationPrinter {
  name: string;
  paperWidth?: 58 | 80;
}

/** `column IN (…)`, the values inlined (constants of this file, never input). NULL passes, as it should for an optional column. */
function oneOf(column: SQLWrapper, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

/** A branch's floors or rooms ("Ground floor", "Roof"). */
export const rstFloors = table(
  "rst_floors",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_floors_location_id_fkey" }),
    name: varchar({ length: 60 }).notNull(),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_floors_location_name_key").on(t.locationId, sql`lower(${t.name})`),
    // The target of the keys that hold a section and a table to their floor's branch.
    uniqueIndex("rst_floors_id_location_key").on(t._id, t.locationId),
    index("rst_floors_location_position_idx").on(t.locationId, t.position),
  ],
);

/**
 * CG-47 (D-500): a floor's tables grouped for service ("Terrace", "Hall A"): a
 * table is in one section at most (`rst_tables.section_id`, on the same
 * floor). Switched off, never deleted.
 */
export const rstSections = table(
  "rst_sections",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_sections_location_id_fkey" }),
    floorId: idRef().notNull(),
    name: varchar({ length: 60 }).notNull(),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_sections_floor_name_key").on(t.floorId, sql`lower(${t.name})`),
    // The target of the key that holds a table's section to the table's floor.
    uniqueIndex("rst_sections_id_floor_key").on(t._id, t.floorId),
    index("rst_sections_location_position_idx").on(t.locationId, t.position),
    // A section is on a floor of its own branch.
    foreignKey({ name: "rst_sections_floor_id_location_id_fkey", columns: [t.floorId, t.locationId], foreignColumns: [rstFloors._id, rstFloors.locationId] }),
  ],
);

/**
 * A table on a floor: its label, seats, shape and place on the floor plan
 * (grid units), and the QR code a guest scans at it.
 */
export const rstTables = table(
  "rst_tables",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    floorId: idRef().notNull(),
    name: varchar({ length: 30 }).notNull(),
    seats: integer().notNull().default(4),
    shape: text().$type<RstTableShape>().notNull().default("square"),
    x: integer().notNull().default(0),
    y: integer().notNull().default(0),
    width: integer().notNull().default(2),
    height: integer().notNull().default(2),
    /** How far the floor plan turns the table, in whole degrees clockwise (0 to 359) about its centre; the editor uses 45° steps. */
    rotation: integer().notNull().default(0),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    /** Two tills opened a tab here while both were offline; both are kept until a manager merges them. */
    needsMerge: boolean().notNull().default(false),
    /** Why the table cannot be seated ("Broken chair"), and until when; null: not blocked. */
    blockedReason: varchar({ length: 120 }),
    blockedUntil: at(),
    /** The guard row of the table's bookings (bookings are not in v1.1; kept so the table matches Posmic's). */
    bookingVersion: integer().notNull().default(0),
    /** When the table's last open tab closed, while Settings → Restaurant's "clear tables" is on; null once cleared or a tab opens. */
    needsClearingSince: at(),
    /**
     * The table's QR code: the guest's menu at `/t/{token}`. Made in code with
     * the table (lib/restaurant's table-qr token, unguessable random bytes),
     * never by the database; replaced (rotated) by a manager, when the old code
     * stops working at once. Null: none yet; rotating gives it one.
     */
    qrToken: varchar({ length: 40 }),
    /** When the code was last replaced; null since the table was made. */
    qrRotatedAt: at(),
    /** The section of its floor it is served in; null: none. */
    sectionId: idRef(),
    ...timestamps(),
  },
  (t) => [
    // A waiter says "table 5": a label is the branch's own, whatever the floor.
    uniqueIndex("rst_tables_location_name_key").on(t.locationId, sql`lower(${t.name})`),
    // A guest's code opens one table.
    uniqueIndex("rst_tables_qr_token_key").on(t.qrToken).where(sql`${t.qrToken} is not null`),
    index("rst_tables_floor_position_idx").on(t.floorId, t.position),
    index("rst_tables_section_idx").on(t.sectionId).where(sql`${t.sectionId} is not null`),
    check("rst_tables_shape_check", oneOf(t.shape, RST_TABLE_SHAPES)),
    check("rst_tables_seats_check", sql`${t.seats} between 1 and 100`),
    check(
      "rst_tables_place_check",
      sql`${t.x} between 0 and 1000 and ${t.y} between 0 and 1000 and ${t.width} between 1 and 100 and ${t.height} between 1 and 100`,
    ),
    check("rst_tables_rotation_check", sql`${t.rotation} >= 0 and ${t.rotation} < 360`),
    // A table is on a floor of its own branch, and its section is one of its own floor's.
    foreignKey({ name: "rst_tables_floor_id_location_id_fkey", columns: [t.floorId, t.locationId], foreignColumns: [rstFloors._id, rstFloors.locationId] }),
    foreignKey({ name: "rst_tables_section_id_floor_id_fkey", columns: [t.sectionId, t.floorId], foreignColumns: [rstSections._id, rstSections.floorId] }),
  ],
);

/** A choice offered with items ("Spice level", "Add-ons"): how few and how many options may be taken. */
export const rstModifierGroups = table(
  "rst_modifier_groups",
  {
    _id: idPk(),
    name: varchar({ length: 60 }).notNull(),
    /** The fewest options a line must take; 1 or more makes the group required. */
    minSelect: integer().notNull().default(0),
    /** The most options a line may take; null for no limit. */
    maxSelect: integer(),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_modifier_groups_name_key").on(sql`lower(${t.name})`),
    index("rst_modifier_groups_position_idx").on(t.position, t._id),
    check(
      "rst_modifier_groups_select_check",
      sql`${t.minSelect} between 0 and 50 and (${t.maxSelect} is null or (${t.maxSelect} between 1 and 50 and ${t.maxSelect} >= ${t.minSelect}))`,
    ),
  ],
);

/** An option in a group ("Extra cheese"), with the change it makes to a unit's price (none, more or less). */
export const rstModifierOptions = table(
  "rst_modifier_options",
  {
    _id: idPk(),
    groupId: idRef()
      .notNull()
      .references(() => rstModifierGroups._id, { name: "rst_modifier_options_group_id_fkey" }),
    name: varchar({ length: 60 }).notNull(),
    priceDelta: money().notNull().default(0),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    /** The group's usual option, which one tap adds; at most one per group. */
    isDefault: boolean().notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_modifier_options_group_name_key").on(t.groupId, sql`lower(${t.name})`),
    uniqueIndex("rst_modifier_options_group_default_key").on(t.groupId).where(sql`${t.isDefault}`),
    index("rst_modifier_options_group_position_idx").on(t.groupId, t.position),
    check("rst_modifier_options_price_delta_check", sql`${t.priceDelta} between -1000000000 and 1000000000`),
  ],
);

/** The groups a product offers, in the order the till asks them. */
export const rstProductModifierGroups = table(
  "rst_product_modifier_groups",
  {
    productId: idRef()
      .notNull()
      .references((): AnyPgColumn => products._id, { name: "rst_product_modifier_groups_product_id_fkey", onDelete: "cascade" }),
    groupId: idRef()
      .notNull()
      .references(() => rstModifierGroups._id, { name: "rst_product_modifier_groups_group_id_fkey" }),
    position: integer().notNull().default(0),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "rst_product_modifier_groups_pkey", columns: [t.productId, t.groupId] }),
    index("rst_product_modifier_groups_group_idx").on(t.groupId),
  ],
);

/** A branch's kitchen stations ("Kitchen", "Bar"); an item no station names goes to the default one. */
export const rstStations = table(
  "rst_stations",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_stations_location_id_fkey" }),
    name: varchar({ length: 60 }).notNull(),
    output: text().$type<RstStationOutput>().notNull().default("screen"),
    kind: text().$type<RstStationKind>().notNull().default("cooking"),
    printer: jsonb().$type<RstStationPrinter>(),
    isDefault: boolean().notNull().default(false),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_stations_location_name_key").on(t.locationId, sql`lower(${t.name})`),
    // One default station a branch's unrouted items go to.
    uniqueIndex("rst_stations_location_default_key").on(t.locationId).where(sql`${t.isDefault} and ${t.isActive}`),
    index("rst_stations_location_position_idx").on(t.locationId, t.position),
    check("rst_stations_output_check", oneOf(t.output, RST_STATION_OUTPUTS)),
    check("rst_stations_kind_check", oneOf(t.kind, RST_STATION_KINDS)),
    check("rst_stations_printer_check", sql`${t.output} = 'screen' or ${t.printer} is not null`),
  ],
);

/** The categories a station makes: their items' tickets go to it. */
export const rstStationCategories = table(
  "rst_station_categories",
  {
    stationId: idRef()
      .notNull()
      .references(() => rstStations._id, { name: "rst_station_categories_station_id_fkey", onDelete: "cascade" }),
    categoryId: idRef()
      .notNull()
      .references((): AnyPgColumn => categories._id, { name: "rst_station_categories_category_id_fkey", onDelete: "cascade" }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: "rst_station_categories_pkey", columns: [t.stationId, t.categoryId] }),
    index("rst_station_categories_category_idx").on(t.categoryId),
  ],
);

// ---------------------------------------------------------------------------
// Tabs and kitchen tickets (Posmic RST3, D-328).

/** A kitchen ticket's state: on the board, seen (the accept step), being made, ready at the pass, served; a void ticket is a cancellation. */
export const RST_TICKET_STATUSES = ["new", "accepted", "preparing", "ready", "served", "void"] as const;
export type RstTicketStatus = (typeof RST_TICKET_STATUSES)[number];

/**
 * An order ticket asks for items; a void ticket says items sent before are
 * cancelled; a re-fire ticket asks again for items already sent (made wrong,
 * dropped, sent back), changing neither the bill nor the stock.
 */
export const RST_TICKET_KINDS = ["order", "void", "refire"] as const;
export type RstTicketKind = (typeof RST_TICKET_KINDS)[number];

/** How soon the kitchen makes a ticket: in its turn, or before the rest. */
export const RST_TICKET_PRIORITIES = ["normal", "rush"] as const;
export type RstTicketPriority = (typeof RST_TICKET_PRIORITIES)[number];

/** Why items are made again. */
export const RST_REFIRE_REASONS = ["wrong", "dropped", "returned", "cold", "other"] as const;
export type RstRefireReason = (typeof RST_REFIRE_REASONS)[number];

/** A ticket's paper: `none` (its station prints nothing), `waiting` (no till has printed it yet), `printed`. */
export const RST_TICKET_PRINT_STATUSES = ["none", "waiting", "printed"] as const;
export type RstTicketPrintStatus = (typeof RST_TICKET_PRINT_STATUSES)[number];

/** A ticket item's state: to make, ready, or cancelled. */
export const RST_TICKET_ITEM_STATUSES = ["new", "ready", "void"] as const;
export type RstTicketItemStatus = (typeof RST_TICKET_ITEM_STATUSES)[number];

/**
 * A tab's restaurant facts beside its sale draft (same id): the table it sits
 * at (none for a pickup), how many guests, the server (waiter), its label.
 * Open while its draft is open.
 */
export const rstTabs = table(
  "rst_tabs",
  {
    draftId: idRef()
      .primaryKey()
      .references((): AnyPgColumn => saleDrafts._id, { name: "rst_tabs_draft_id_fkey" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_tabs_location_id_fkey" }),
    tableId: idRef().references(() => rstTables._id, { name: "rst_tabs_table_id_fkey" }),
    label: varchar({ length: 60 }).notNull(),
    guests: integer(),
    serverId: idRef().references((): AnyPgColumn => users.id, { name: "rst_tabs_server_id_fkey", onDelete: "set null" }),
    serviceChargeWaived: boolean().notNull().default(false),
    /** The register that owns the tab (the opening one until a take-over); only it writes. Null: opened without one. */
    ownerRegisterId: idRef().references((): AnyPgColumn => registers._id, { name: "rst_tabs_owner_register_id_fkey" }),
    /** Who waived the service charge and when; null while it is charged (service charge is not in v1.1). */
    serviceChargeWaivedBy: idRef().references((): AnyPgColumn => users.id, {
      name: "rst_tabs_service_charge_waived_by_fkey",
      onDelete: "set null",
    }),
    serviceChargeWaivedAt: at(),
    /** The tab's channel fees are waived, by whom and when (channel fees are not in v1.1). */
    feesWaived: boolean().notNull().default(false),
    feesWaivedBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_tabs_fees_waived_by_fkey", onDelete: "set null" }),
    feesWaivedAt: at(),
    /** Posmic D-817: a delivery's own charge, changed on its tab, billed in place of the branch's fee; null: the branch's fee (delivery tabs are not in v1.1). */
    deliveryFee: money(),
    /** The section of its table when it was opened or moved there (sales by section); null: none. */
    sectionId: idRef().references(() => rstSections._id, { name: "rst_tabs_section_id_fkey" }),
    ...timestamps(),
  },
  (t) => [
    index("rst_tabs_location_table_idx").on(t.locationId, t.tableId),
    // The open tabs at a table (a tab opened, moved or paid there), and the keys' checks when a table or a waiter goes.
    index("rst_tabs_table_idx").on(t.tableId).where(sql`${t.tableId} is not null`),
    index("rst_tabs_server_idx").on(t.serverId).where(sql`${t.serverId} is not null`),
    check("rst_tabs_guests_check", sql`${t.guests} is null or ${t.guests} between 1 and 500`),
  ],
);

/**
 * One row per send of a tab's items to the kitchen, with the device's request
 * key when it sent one and the tab's version after the send. The send's
 * tickets (one per station) name it by `send_id`, so the same key again
 * answers that send's tickets without making new ones. Never deleted.
 */
export const rstTabSends = table(
  "rst_tab_sends",
  {
    _id: idPk(),
    draftId: idRef()
      .notNull()
      .references((): AnyPgColumn => saleDrafts._id, { name: "rst_tab_sends_draft_id_fkey" }),
    clientRequestId: varchar({ length: 64 }),
    /** The tab's version once the send committed. */
    version: integer().notNull(),
    sentBy: idRef(),
    sentAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rst_tab_sends_request_key").on(t.draftId, t.clientRequestId),
    check("rst_tab_sends_version_check", sql`${t.version} >= 1`),
  ],
);

/**
 * One re-fire, items already sent made again: from a kitchen ticket on the
 * display, or from a tab's lines at the till. Its tickets name it by
 * `refire_id`; the device's request key makes a retry answer those tickets
 * without new ones. Never deleted.
 */
export const rstKitchenRefires = table(
  "rst_kitchen_refires",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_kitchen_refires_location_id_fkey" }),
    /** The ticket re-fired from the display; none from the till. */
    ticketId: idRef().references((): AnyPgColumn => rstKitchenTickets._id, { name: "rst_kitchen_refires_ticket_id_fkey" }),
    /** The tab it is for, from the till or from a tab's ticket. */
    draftId: idRef().references((): AnyPgColumn => saleDrafts._id, { name: "rst_kitchen_refires_draft_id_fkey" }),
    clientRequestId: varchar({ length: 64 }),
    reason: text().$type<RstRefireReason>().notNull(),
    note: varchar({ length: 200 }),
    refiredBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_kitchen_refires_refired_by_fkey" }),
    refiredAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rst_kitchen_refires_request_key").on(t.clientRequestId).where(sql`${t.clientRequestId} is not null`),
    index("rst_kitchen_refires_location_at_idx").on(t.locationId, t.refiredAt),
    check("rst_kitchen_refires_reason_check", oneOf(t.reason, RST_REFIRE_REASONS)),
  ],
);

/**
 * A ticket to one station: the branch's order number for the day (one send's
 * tickets share it), the tab or the counter sale it came from, its state and
 * when it moved. Never deleted: a cancellation is a void ticket, a served one
 * stays on the record.
 *
 * Its paper: a printing station's ticket waits to be printed; a till claims it
 * before printing (`print_claimed_by`, its register, and when), so two tills
 * never print it; a failed print gives the claim back. Printed, it names the
 * till and the time; `print_attempts` counts the claims.
 */
export const rstKitchenTickets = table(
  "rst_kitchen_tickets",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_kitchen_tickets_location_id_fkey" }),
    stationId: idRef()
      .notNull()
      .references(() => rstStations._id, { name: "rst_kitchen_tickets_station_id_fkey" }),
    businessDay: date().notNull(),
    number: integer().notNull(),
    kind: text().$type<RstTicketKind>().notNull().default("order"),
    status: text().$type<RstTicketStatus>().notNull().default("new"),
    draftId: idRef().references((): AnyPgColumn => saleDrafts._id, { name: "rst_kitchen_tickets_draft_id_fkey" }),
    saleId: idRef().references((): AnyPgColumn => sales._id, { name: "rst_kitchen_tickets_sale_id_fkey" }),
    /** The tab's send that made it (none for a counter sale's or a void ticket). */
    sendId: idRef().references(() => rstTabSends._id, { name: "rst_kitchen_tickets_send_id_fkey" }),
    /** Rush tickets are made first; set at the send, changed on the kitchen display. */
    priority: text().$type<RstTicketPriority>().notNull().default("normal"),
    /** The re-fire that made it (a `refire` ticket only), with its reason as the kitchen reads it. */
    refireId: idRef().references(() => rstKitchenRefires._id, { name: "rst_kitchen_tickets_refire_id_fkey" }),
    refireReason: text().$type<RstRefireReason>(),
    refireNote: varchar({ length: 200 }),
    /** The table or the order as the kitchen calls it ("T5", "Pickup · Rahim"). */
    label: varchar({ length: 60 }).notNull(),
    firedBy: idRef(),
    firedAt: at().notNull().defaultNow(),
    /** When the kitchen accepted it (the accept step on); null: not accepted, or the step off. */
    acceptedAt: at(),
    preparingAt: at(),
    readyAt: at(),
    servedAt: at(),
    printStatus: text().$type<RstTicketPrintStatus>().notNull().default("none"),
    printClaimedBy: idRef().references((): AnyPgColumn => registers._id, { name: "rst_kitchen_tickets_print_claimed_by_fkey" }),
    printClaimedAt: at(),
    printedAt: at(),
    printedBy: idRef().references((): AnyPgColumn => registers._id, { name: "rst_kitchen_tickets_printed_by_fkey" }),
    printAttempts: smallint().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_kitchen_tickets_number_key").on(t.locationId, t.businessDay, t.number, t.stationId),
    // A branch's tickets waiting for paper, for the printing till and the "not printed" marks.
    index("rst_kitchen_tickets_print_queue_idx").on(t.locationId, t.firedAt).where(sql`${t.printStatus} = 'waiting'`),
    index("rst_kitchen_tickets_board_idx").on(t.stationId, t.status, t.firedAt),
    index("rst_kitchen_tickets_draft_idx").on(t.draftId).where(sql`${t.draftId} is not null`),
    index("rst_kitchen_tickets_sale_idx").on(t.saleId).where(sql`${t.saleId} is not null`),
    index("rst_kitchen_tickets_send_idx").on(t.sendId).where(sql`${t.sendId} is not null`),
    index("rst_kitchen_tickets_refire_idx").on(t.refireId).where(sql`${t.refireId} is not null`),
    check("rst_kitchen_tickets_print_status_check", oneOf(t.printStatus, RST_TICKET_PRINT_STATUSES)),
    check("rst_kitchen_tickets_printed_check", sql`(${t.printStatus} = 'printed') = (${t.printedAt} is not null)`),
    check("rst_kitchen_tickets_print_claim_check", sql`(${t.printClaimedBy} is null) = (${t.printClaimedAt} is null)`),
    check("rst_kitchen_tickets_print_attempts_check", sql`${t.printAttempts} >= 0`),
    check("rst_kitchen_tickets_kind_check", oneOf(t.kind, RST_TICKET_KINDS)),
    check("rst_kitchen_tickets_priority_check", oneOf(t.priority, RST_TICKET_PRIORITIES)),
    check("rst_kitchen_tickets_refire_check", sql`(${t.kind} = 'refire') = (${t.refireId} is not null and ${t.refireReason} is not null)`),
    check("rst_kitchen_tickets_refire_reason_check", oneOf(t.refireReason, RST_REFIRE_REASONS)),
    check("rst_kitchen_tickets_status_check", oneOf(t.status, RST_TICKET_STATUSES)),
    check("rst_kitchen_tickets_source_check", sql`${t.draftId} is not null or ${t.saleId} is not null`),
    check("rst_kitchen_tickets_number_check", sql`${t.number} >= 1`),
  ],
);

/** What a ticket asks for, as sent: the name, how many, the options and the note; each item marked ready on its own. */
export const rstKitchenTicketItems = table(
  "rst_kitchen_ticket_items",
  {
    _id: idPk(),
    ticketId: idRef()
      .notNull()
      .references(() => rstKitchenTickets._id, { name: "rst_kitchen_ticket_items_ticket_id_fkey" }),
    position: integer().notNull(),
    draftLineId: idRef().references((): AnyPgColumn => saleDraftLines._id, { name: "rst_kitchen_ticket_items_draft_line_id_fkey" }),
    saleLineId: idRef(),
    name: text().notNull(),
    qty: qty().notNull(),
    /** The options' names as sent ("Hot", "No onion"). */
    modifiers: jsonb().$type<string[]>().notNull().default([]),
    note: varchar({ length: 1000 }),
    status: text().$type<RstTicketItemStatus>().notNull().default("new"),
    /** The item it is (none on a void ticket's lines), so the board can mark it sold out. */
    productId: idRef(),
    variantId: idRef(),
    /** The product's allergens and dietary flags when it was sent, as the kitchen reads them. */
    allergens: text().array().notNull().default([]),
    dietary: text().array().notNull().default([]),
    /** The product's prep instructions when the item was sent (a later menu edit changes no ticket). */
    prepInstructions: varchar({ length: 200 }),
    /** The seat the tab's line is for, as sent; none: shared, or a counter sale's. */
    seat: smallint(),
    /** The course the tab's line is in, as sent (1 is the first); none: no course. */
    course: smallint(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("rst_kitchen_ticket_items_ticket_idx").on(t.ticketId, t.position),
    index("rst_kitchen_ticket_items_draft_line_idx").on(t.draftLineId).where(sql`${t.draftLineId} is not null`),
    check("rst_kitchen_ticket_items_seat_check", sql`${t.seat} is null or ${t.seat} between 1 and 500`),
    check("rst_kitchen_ticket_items_course_check", sql`${t.course} is null or ${t.course} between 1 and 10`),
    check("rst_kitchen_ticket_items_status_check", oneOf(t.status, RST_TICKET_ITEM_STATUSES)),
    check("rst_kitchen_ticket_items_qty_check", sql`${t.qty} > 0`),
  ],
);

/**
 * What a sale took of a kitchen ticket's item, by quantity: a tab's line split
 * across tabs and billed apart is several sales of one item ("4 burgers" paid
 * 2, 1 and 1). One row per item and sale line, written by the restaurant's
 * sale hook in the sale's transaction; append-only (a return does not remove
 * it).
 */
export const rstKitchenItemSales = table(
  "rst_kitchen_item_sales",
  {
    _id: idPk(),
    ticketItemId: idRef()
      .notNull()
      .references(() => rstKitchenTicketItems._id, { name: "rst_kitchen_item_sales_ticket_item_id_fkey" }),
    saleId: idRef()
      .notNull()
      .references((): AnyPgColumn => sales._id, { name: "rst_kitchen_item_sales_sale_id_fkey" }),
    saleLineId: idRef()
      .notNull()
      .references((): AnyPgColumn => saleLines._id, { name: "rst_kitchen_item_sales_sale_line_id_fkey" }),
    qty: qty().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rst_kitchen_item_sales_item_line_key").on(t.ticketItemId, t.saleLineId),
    index("rst_kitchen_item_sales_sale_idx").on(t.saleId),
    // The key's check when a sale line goes, and a line's kitchen items from the sale's side.
    index("rst_kitchen_item_sales_sale_line_idx").on(t.saleLineId),
    check("rst_kitchen_item_sales_qty_check", sql`${t.qty} > 0`),
  ],
);

// ---------------------------------------------------------------------------
// Retried tab writes and "Sold out" (Posmic W7, D-411).

/** The tab writes a till may retry, each kept once under its key (a payment replays by its sale's key). */
export const RST_TAB_REQUEST_KINDS = ["open", "update", "lines", "change_line", "void", "send", "transfer", "merge", "split", "seats"] as const;
export type RstTabRequestKind = (typeof RST_TAB_REQUEST_KINDS)[number];

/**
 * A tab write's request key and its first answer: the same key again answers
 * that answer with 200 and does nothing twice, so a send retried after a lost
 * answer prints no ticket again. Written in the write's own transaction;
 * never updated.
 */
export const rstTabRequests = table(
  "rst_tab_requests",
  {
    clientRequestId: varchar({ length: 64 }).primaryKey(),
    kind: text().$type<RstTabRequestKind>().notNull(),
    draftId: idRef()
      .notNull()
      .references(() => rstTabs.draftId, { name: "rst_tab_requests_draft_id_fkey" }),
    registerId: idRef().references((): AnyPgColumn => registers._id, { name: "rst_tab_requests_register_id_fkey" }),
    /** The HTTP status first answered (the replay answers 200 whatever it was). */
    status: integer().notNull(),
    /** The first answer's body, as the route sent it. */
    response: jsonb().$type<Record<string, unknown>>().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("rst_tab_requests_draft_idx").on(t.draftId),
    index("rst_tab_requests_created_at_idx").on(t.createdAt),
    check("rst_tab_requests_kind_check", oneOf(t.kind, RST_TAB_REQUEST_KINDS)),
  ],
);

/**
 * An item sold out at a branch, a temporary availability override until the
 * end of the service day it was marked in (`until`, the branch's time zone)
 * or until a person clears it. Stock is never touched. Closed, never deleted:
 * `cleared_at` with `cleared_by` when a person cleared it, or `cleared_at =
 * until` with no `cleared_by` when its day ended. One open row per item at a
 * branch.
 */
export const rstSoldOut = table(
  "rst_sold_out",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_sold_out_location_id_fkey" }),
    productId: idRef()
      .notNull()
      .references((): AnyPgColumn => products._id, { name: "rst_sold_out_product_id_fkey" }),
    /** One variant; null: the whole product. */
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "rst_sold_out_variant_id_fkey" }),
    /** The product's (and variant's) name when it was marked. */
    name: text().notNull(),
    until: at().notNull(),
    /** The kitchen ticket it was marked from. */
    ticketId: idRef().references(() => rstKitchenTickets._id, { name: "rst_sold_out_ticket_id_fkey" }),
    markedBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_sold_out_marked_by_fkey" }),
    markedAt: at().notNull().defaultNow(),
    clearedBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_sold_out_cleared_by_fkey" }),
    clearedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_sold_out_open_key").on(t.locationId, t.productId, sql`coalesce(${t.variantId}, '')`).where(sql`${t.clearedAt} is null`),
    index("rst_sold_out_location_until_idx").on(t.locationId, t.until).where(sql`${t.clearedAt} is null`),
    index("rst_sold_out_updated_at_idx").on(t.updatedAt, t._id),
    check("rst_sold_out_until_check", sql`${t.until} > ${t.markedAt}`),
  ],
);

// ---------------------------------------------------------------------------
// Ordering at a table by its QR code, and the guests' calls (Posmic CG-34, D-468).

/**
 * A guest's QR order: waiting for a person to confirm it (or the restaurant's
 * straight-to-the-kitchen setting), confirmed (its lines joined the table's
 * tab and went to the kitchen), or rejected with the reason the guest reads.
 */
export const RST_QR_ORDER_STATUSES = ["waiting", "confirmed", "rejected"] as const;
export type RstQrOrderStatus = (typeof RST_QR_ORDER_STATUSES)[number];

/** What a guest asks for from the table: a waiter, or the bill; `paid` is the bell an online payment rings (not in v1.1). */
export const RST_TABLE_CALL_KINDS = ["waiter", "bill", "paid"] as const;
export type RstTableCallKind = (typeof RST_TABLE_CALL_KINDS)[number];

/** A guest's call: open (the table's bell rings on the floor) until a person acknowledges it. */
export const RST_TABLE_CALL_STATUSES = ["open", "acknowledged"] as const;
export type RstTableCallStatus = (typeof RST_TABLE_CALL_STATUSES)[number];

/**
 * An order a guest sent from the table's QR menu: the table and its branch,
 * the guest's request key (the same order sent again answers this one;
 * another order under the key is refused by its digest), what the guest was
 * shown (the currency and the lines' total at the menu's prices), and how it
 * was decided. Confirmed: the tab its lines joined and the send that took
 * them to the kitchen; rejected: the reason the guest reads. Never deleted.
 */
export const rstQrOrders = table(
  "rst_qr_orders",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_qr_orders_location_id_fkey" }),
    tableId: idRef()
      .notNull()
      .references(() => rstTables._id, { name: "rst_qr_orders_table_id_fkey" }),
    status: text().$type<RstQrOrderStatus>().notNull().default("waiting"),
    clientRequestId: varchar({ length: 64 }).notNull(),
    /** sha256 of the order as asked (its lines in one order): the same key with another order is refused. No credential. */
    payloadDigest: varchar({ length: 64 }).notNull(),
    currency: varchar({ length: 3 }).notNull(),
    estimatedTotal: money().notNull(),
    placedAt: at().notNull().defaultNow(),
    decidedAt: at(),
    /** The person who confirmed or rejected it; none when it went to the kitchen by itself. */
    decidedBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_qr_orders_decided_by_fkey" }),
    decidedByKind: text().$type<ActorKind>(),
    rejectReason: varchar({ length: 300 }),
    tabId: idRef().references((): AnyPgColumn => saleDrafts._id, { name: "rst_qr_orders_tab_id_fkey" }),
    sendId: idRef().references(() => rstTabSends._id, { name: "rst_qr_orders_send_id_fkey" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_qr_orders_request_key").on(t.tableId, t.clientRequestId),
    // The floor's waiting orders at a branch, oldest first; a table's own for its cap and the guest's reads.
    index("rst_qr_orders_location_status_idx").on(t.locationId, t.status, t.placedAt),
    index("rst_qr_orders_table_status_idx").on(t.tableId, t.status, t.placedAt),
    check("rst_qr_orders_status_check", oneOf(t.status, RST_QR_ORDER_STATUSES)),
    check("rst_qr_orders_decided_check", sql`(${t.status} = 'waiting') = (${t.decidedAt} is null)`),
    check("rst_qr_orders_rejected_check", sql`(${t.status} = 'rejected') = (${t.rejectReason} is not null)`),
    check("rst_qr_orders_confirmed_check", sql`${t.status} <> 'confirmed' or ${t.tabId} is not null`),
    check("rst_qr_orders_decided_by_kind_check", oneOf(t.decidedByKind, ACTOR_KINDS)),
    check("rst_qr_orders_total_check", sql`${t.estimatedTotal} >= 0`),
  ],
);

/**
 * A QR order's line as the guest asked for it and the menu priced it: the
 * item, how many (whole), a unit's price with its options' changes, the
 * options as priced, the guest's note; once confirmed, the tab's line it
 * became.
 */
export const rstQrOrderLines = table(
  "rst_qr_order_lines",
  {
    _id: idPk(),
    orderId: idRef()
      .notNull()
      .references(() => rstQrOrders._id, { name: "rst_qr_order_lines_order_id_fkey" }),
    position: integer().notNull(),
    productId: idRef()
      .notNull()
      .references((): AnyPgColumn => products._id, { name: "rst_qr_order_lines_product_id_fkey" }),
    variantId: idRef().references((): AnyPgColumn => productVariants._id, { name: "rst_qr_order_lines_variant_id_fkey" }),
    name: varchar({ length: 500 }).notNull(),
    variantLabel: varchar({ length: 500 }),
    qty: qty().notNull(),
    unitPrice: money().notNull(),
    modifiers: jsonb().$type<SaleLineModifierJson[]>().notNull().default([]),
    note: varchar({ length: 200 }),
    draftLineId: idRef().references((): AnyPgColumn => saleDraftLines._id, { name: "rst_qr_order_lines_draft_line_id_fkey" }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rst_qr_order_lines_position_key").on(t.orderId, t.position),
    check("rst_qr_order_lines_qty_check", sql`${t.qty} > 0 and ${t.qty} = trunc(${t.qty}) and ${t.qty} <= 99`),
    check("rst_qr_order_lines_price_check", sql`${t.unitPrice} >= 0`),
  ],
);

/**
 * A guest's call from the table's QR menu: a waiter, or the bill. One open
 * call of a kind per table (a second press while it is open is the same
 * call); the table's bell rings on the floor until a person acknowledges it.
 * Never deleted.
 */
export const rstTableCalls = table(
  "rst_table_calls",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_table_calls_location_id_fkey" }),
    tableId: idRef()
      .notNull()
      .references(() => rstTables._id, { name: "rst_table_calls_table_id_fkey" }),
    kind: text().$type<RstTableCallKind>().notNull(),
    status: text().$type<RstTableCallStatus>().notNull().default("open"),
    raisedAt: at().notNull().defaultNow(),
    acknowledgedAt: at(),
    acknowledgedBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_table_calls_acknowledged_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_table_calls_open_key").on(t.tableId, t.kind).where(sql`${t.status} = 'open'`),
    index("rst_table_calls_location_status_idx").on(t.locationId, t.status, t.raisedAt),
    check("rst_table_calls_kind_check", oneOf(t.kind, RST_TABLE_CALL_KINDS)),
    check("rst_table_calls_status_check", oneOf(t.status, RST_TABLE_CALL_STATUSES)),
    check("rst_table_calls_acknowledged_check", sql`(${t.status} = 'acknowledged') = (${t.acknowledgedAt} is not null)`),
  ],
);

// ---------------------------------------------------------------------------
// Live updates (this app's own, PLAN.md D6).

/**
 * A branch's restaurant change counter: lib/restaurant/notify.ts adds 1 in
 * the transaction of every change a screen shows (a tab, a table, a ticket, a
 * call), and the tables view and the kitchen display poll
 * `GET /api/restaurant/changes?since=` and reload when it moved. The row is
 * made on the branch's first change; it goes with its branch.
 */
export const rstChangeCounters = table(
  "rst_change_counters",
  {
    locationId: idRef()
      .primaryKey()
      .references((): AnyPgColumn => locations._id, { name: "rst_change_counters_location_id_fkey", onDelete: "cascade" }),
    seq: bigint({ mode: "number" }).notNull().default(0),
    updatedAt: at().notNull().defaultNow(),
  },
  (t) => [check("rst_change_counters_seq_check", sql`${t.seq} >= 0`)],
);

// ---------------------------------------------------------------------------
// Kitchen screens (Posmic RST13, RG-11, D-371; this app's own table, W3-T2).

/**
 * A kitchen display paired to one branch: it works that branch's kitchen
 * tickets with no one signed in (lib/restaurant/kitchen-screens.ts). Posmic
 * keeps these as platform devices of kind `kds`; this app has no devices table,
 * so a screen is a row here, paired the way a kiosk is (a short-lived,
 * single-use code becomes a long-lived device token; only their SHA-256 is
 * kept). A screen is revoked, never deleted.
 */
export const rstKitchenScreens = table(
  "rst_kitchen_screens",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_kitchen_screens_location_id_fkey" }),
    name: varchar({ length: 60 }).notNull(),
    /** SHA-256 of the long-lived device token; an unpaired screen has none. */
    tokenHash: varchar({ length: 64 }),
    /** SHA-256 of the short-lived, single-use pairing code. */
    pairingCodeHash: varchar({ length: 64 }),
    pairingExpiresAt: at(),
    pairedAt: at(),
    lastSeenAt: at(),
    revokedAt: at(),
    createdBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_kitchen_screens_created_by_fkey" }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_kitchen_screens_token_hash_key").on(t.tokenHash).where(sql`${t.tokenHash} is not null`),
    index("rst_kitchen_screens_pairing_code_hash_idx").on(t.pairingCodeHash).where(sql`${t.pairingCodeHash} is not null`),
    index("rst_kitchen_screens_location_idx").on(t.locationId, t.name),
    check("rst_kitchen_screens_paired_check", sql`(${t.tokenHash} is null) or (${t.pairedAt} is not null)`),
  ],
);

// --- rst-t3 ---

/**
 * RST15 (D-351): a tab's tip, beside its sale (Posmic keeps it on `sales.tip`/`tip_staff_id`; Posify keeps sales as
 * they are). Paid on top of the bill by `method`; owed to `staff_id` (the tab's waiter, else the cashier) until a
 * tip payout pays it. A cash tip goes into the drawer as a cash-in (`register_session_id`). Never deleted; a voided
 * sale voids its tip.
 */
export const rstTips = table(
  "rst_tips",
  {
    _id: idPk(),
    saleId: idRef()
      .notNull()
      .references((): AnyPgColumn => sales._id, { name: "rst_tips_sale_id_fkey" }),
    draftId: idRef(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_tips_location_id_fkey" }),
    staffId: idRef()
      .notNull()
      .references((): AnyPgColumn => users.id, { name: "rst_tips_staff_id_fkey" }),
    amount: money().notNull(),
    /** The tender the tip came in with (`cash`, `card`, `bkash` …). */
    method: varchar({ length: 40 }).notNull(),
    registerSessionId: idRef().references((): AnyPgColumn => registerSessions._id, { name: "rst_tips_register_session_id_fkey" }),
    voidedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_tips_sale_key").on(t.saleId),
    index("rst_tips_staff_idx").on(t.staffId, t.createdAt),
    index("rst_tips_location_idx").on(t.locationId, t.createdAt),
    check("rst_tips_amount_check", sql`${t.amount} > 0`),
  ],
);

export const RST_TIP_PAYOUT_STATUSES = ["paid", "void"] as const;
export type RstTipPayoutStatus = (typeof RST_TIP_PAYOUT_STATUSES)[number];

/**
 * RST15 (D-351): a tip payout: an amount handed to a staff member at a branch, out of a drawer's open session when
 * one is named (a cash-out there, so the closing's expected cash is less), posted Dr Tips payable / Cr cash. Voided,
 * never deleted.
 */
export const rstTipPayouts = table(
  "rst_tip_payouts",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_tip_payouts_location_id_fkey" }),
    staffId: idRef()
      .notNull()
      .references((): AnyPgColumn => users.id, { name: "rst_tip_payouts_staff_id_fkey" }),
    amount: money().notNull(),
    registerSessionId: idRef().references((): AnyPgColumn => registerSessions._id, { name: "rst_tip_payouts_register_session_id_fkey" }),
    note: varchar({ length: 300 }),
    status: text().$type<RstTipPayoutStatus>().notNull().default("paid"),
    paidBy: idRef()
      .notNull()
      .references((): AnyPgColumn => users.id, { name: "rst_tip_payouts_paid_by_fkey" }),
    paidAt: at().notNull(),
    clientRequestId: varchar({ length: 64 }).notNull(),
    voidedBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_tip_payouts_voided_by_fkey" }),
    voidedAt: at(),
    voidReason: varchar({ length: 300 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("rst_tip_payouts_client_request_id_key").on(t.clientRequestId),
    index("rst_tip_payouts_staff_paid_at_idx").on(t.staffId, t.paidAt),
    index("rst_tip_payouts_location_paid_at_idx").on(t.locationId, t.paidAt),
    check("rst_tip_payouts_status_check", sql`${t.status} in ('paid', 'void')`),
    check("rst_tip_payouts_amount_check", sql`${t.amount} > 0`),
  ],
);

export const RST_TAB_PART_STATUSES = ["paid", "void"] as const;
export type RstTabPartStatus = (typeof RST_TAB_PART_STATUSES)[number];

/** A tender of a part as the tab's sale will take it: the amount it pays of the part (cash given over it was change). */
export interface RstTabPartTenderJson {
  method: string;
  amount: number;
  reference?: string | null;
}

/**
 * CG-47 (D-500): a part of an open tab's bill paid by amount ("500 now", one of N equal parts, a seat's bill), each
 * with its own tenders and request key, at the register that owns the tab. Nothing is sold while parts are paid: the
 * part that brings the parts to the bill makes the tab's one sale with every live part's tenders (each part then names
 * the sale). A part is voided (money given back) only while the tab is open. Never deleted.
 */
export const rstTabParts = table(
  "rst_tab_parts",
  {
    _id: idPk(),
    draftId: idRef()
      .notNull()
      .references((): AnyPgColumn => saleDrafts._id, { name: "rst_tab_parts_draft_id_fkey" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_tab_parts_location_id_fkey" }),
    number: smallint().notNull(),
    amount: money().notNull(),
    tip: money().notNull().default(0),
    billTotal: money().notNull(),
    /** The seat this part paid for (a seat's bill); null: an amount. */
    seat: smallint(),
    tenders: jsonb().$type<RstTabPartTenderJson[]>().notNull(),
    registerId: idRef()
      .notNull()
      .references((): AnyPgColumn => registers._id, { name: "rst_tab_parts_register_id_fkey" }),
    registerSessionId: idRef().references((): AnyPgColumn => registerSessions._id, { name: "rst_tab_parts_register_session_id_fkey" }),
    requestKey: varchar({ length: 64 }).notNull(),
    status: text().$type<RstTabPartStatus>().notNull().default("paid"),
    takenBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_tab_parts_taken_by_fkey", onDelete: "set null" }),
    takenAt: at().notNull(),
    voidedBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_tab_parts_voided_by_fkey", onDelete: "set null" }),
    voidedAt: at(),
    voidReason: varchar({ length: 500 }),
    saleId: idRef().references((): AnyPgColumn => sales._id, { name: "rst_tab_parts_sale_id_fkey" }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("rst_tab_parts_request_key").on(t.draftId, t.requestKey),
    uniqueIndex("rst_tab_parts_number_key").on(t.draftId, t.number),
    index("rst_tab_parts_sale_idx").on(t.saleId).where(sql`${t.saleId} is not null`),
    check("rst_tab_parts_number_check", sql`${t.number} between 1 and 500`),
    check("rst_tab_parts_amounts_check", sql`${t.amount} > 0 and ${t.tip} >= 0 and ${t.billTotal} >= 0`),
    check("rst_tab_parts_status_check", sql`${t.status} in ('paid', 'void')`),
  ],
);

// --- rst-t4 ---
// Posmic CG-35 (D-469): delivery orders and pickups taken ahead. Branch channels (fees, lead time) are not ported: the
// lead time is lib/restaurant/delivery-values.ts's fallback, the fee the tab's own `delivery_fee`.

/** An order fulfilled off the floor: delivered to the customer, or collected by them (a pickup taken ahead). */
export const RST_DELIVERY_KINDS = ["delivery", "pickup"] as const;
export type RstDeliveryKind = (typeof RST_DELIVERY_KINDS)[number];

/** Where such an order stands; `delivered` is a pickup collected. */
export const RST_DELIVERY_STATUSES = ["received", "preparing", "ready", "out_for_delivery", "delivered", "failed", "cancelled"] as const;
export type RstDeliveryStatus = (typeof RST_DELIVERY_STATUSES)[number];

/**
 * A delivery order, or a pickup taken ahead, beside its tab (the same id: the tab is the order header; its kind
 * `delivery` or `pickup`). Who it is for and where (as taken), as soon as possible or for a time (`scheduled_for`; it
 * goes to the kitchen at `fire_at`, once: `fired_at`), its status with the time of each step, the rider, and how it was
 * paid: the tab's sale (`sale_id`, paid at the till before, or at a drawer when the rider hands in what they collected on
 * delivery: `collected_*`, `handed_in_*`, once). Closed (delivered, failed, cancelled), never deleted.
 */
export const rstDeliveries = table(
  "rst_deliveries",
  {
    draftId: idRef()
      .primaryKey()
      .references((): AnyPgColumn => saleDrafts._id, { name: "rst_deliveries_draft_id_fkey" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_deliveries_location_id_fkey" }),
    kind: text().$type<RstDeliveryKind>().notNull(),
    status: text().$type<RstDeliveryStatus>().notNull().default("received"),
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "rst_deliveries_customer_id_fkey" }),
    name: varchar({ length: 80 }).notNull(),
    phone: varchar({ length: 30 }),
    address: varchar({ length: 500 }),
    landmark: varchar({ length: 200 }),
    note: varchar({ length: 500 }),
    /** When the customer wants it; null: as soon as possible. */
    scheduledFor: at(),
    /** When it goes to the kitchen: the time less the lead time. */
    fireAt: at(),
    firedAt: at(),
    riderId: idRef().references((): AnyPgColumn => users.id, { name: "rst_deliveries_rider_id_fkey" }),
    assignedAt: at(),
    readyAt: at(),
    outAt: at(),
    deliveredAt: at(),
    failedAt: at(),
    failReason: varchar({ length: 300 }),
    cancelledAt: at(),
    cancelReason: varchar({ length: 300 }),
    /** The tab's sale, once paid (at the till, or at the hand-in). */
    saleId: idRef().references((): AnyPgColumn => sales._id, { name: "rst_deliveries_sale_id_fkey" }),
    /** Cash on delivery: what the rider collected and how (a tender kind). */
    collectedMethod: text(),
    collectedAmount: money(),
    handedInAt: at(),
    handedInBy: idRef().references((): AnyPgColumn => users.id, { name: "rst_deliveries_handed_in_by_fkey" }),
    handedInRegisterId: idRef().references((): AnyPgColumn => registers._id, { name: "rst_deliveries_handed_in_register_id_fkey" }),
    /** Moves on every change, so two people moving one order never overwrite each other. */
    version: integer().notNull().default(1),
    createdBy: idRef(),
    createdByKind: text().$type<ActorKind>(),
    ...timestamps(),
  },
  (t) => [
    index("rst_deliveries_location_status_idx").on(t.locationId, t.status, t.createdAt),
    index("rst_deliveries_rider_idx").on(t.riderId, t.status).where(sql`${t.riderId} is not null`),
    index("rst_deliveries_fire_idx").on(t.fireAt).where(sql`${t.fireAt} is not null and ${t.firedAt} is null`),
    index("rst_deliveries_customer_idx").on(t.customerId, t.createdAt).where(sql`${t.customerId} is not null`),
    uniqueIndex("rst_deliveries_sale_key").on(t.saleId).where(sql`${t.saleId} is not null`),
    check("rst_deliveries_kind_check", sql`${t.kind} in ('delivery', 'pickup')`),
    check("rst_deliveries_status_check", sql`${t.status} in ('received', 'preparing', 'ready', 'out_for_delivery', 'delivered', 'failed', 'cancelled')`),
    check("rst_deliveries_address_check", sql`${t.kind} <> 'delivery' or ${t.address} is not null`),
    check("rst_deliveries_pickup_check", sql`${t.kind} = 'delivery' or (${t.status} not in ('out_for_delivery', 'failed') and ${t.riderId} is null)`),
    check("rst_deliveries_out_check", sql`${t.status} not in ('out_for_delivery', 'failed') or ${t.riderId} is not null`),
    check("rst_deliveries_failed_check", sql`${t.status} <> 'failed' or ${t.failReason} is not null`),
    check("rst_deliveries_cancelled_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check("rst_deliveries_schedule_check", sql`(${t.scheduledFor} is null) = (${t.fireAt} is null)`),
    check("rst_deliveries_collected_check", sql`(${t.collectedMethod} is null) = (${t.collectedAmount} is null) and (${t.collectedAmount} is null or ${t.collectedAmount} >= 0)`),
    check("rst_deliveries_handed_in_check", sql`${t.handedInAt} is null or (${t.saleId} is not null and ${t.collectedMethod} is not null)`),
    check("rst_deliveries_version_check", sql`${t.version} >= 1`),
    check("rst_deliveries_created_by_kind_check", sql`${t.createdByKind} is null or ${t.createdByKind} in (${sql.raw(ACTOR_KINDS.map((kind) => `'${kind}'`).join(", "))})`),
  ],
);

// --- rst-t5 ---
// RST16 (D-372): table bookings, and CG-16 (D-463): the waitlist. Never "reservations": sales/reservations.ts is the stock holds.

/** A booking's state: expected, at the table (its tab opened), called off, or the guests did not come. */
export const RST_BOOKING_STATUSES = ["booked", "seated", "cancelled", "no_show"] as const;
export type RstBookingStatus = (typeof RST_BOOKING_STATUSES)[number];

/** CG-18 (D-463): a booking's deposit: held as the customer's advance, applied to the bill, kept, owed back, paid back. */
export const RST_BOOKING_DEPOSIT_STATUSES = ["held", "applied", "kept", "owed", "refunded"] as const;
export type RstBookingDepositStatus = (typeof RST_BOOKING_DEPOSIT_STATUSES)[number];

/**
 * A table booked ahead: who (a name, a phone, a customer when known), how many, when and for how long, the table
 * (none yet is allowed), and once the guests arrive the tab it opened. Closed (cancelled, no-show), never deleted.
 */
export const rstBookings = table(
  "rst_bookings",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_bookings_location_id_fkey" }),
    tableId: idRef().references(() => rstTables._id, { name: "rst_bookings_table_id_fkey" }),
    name: varchar({ length: 80 }).notNull(),
    phone: varchar({ length: 30 }),
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "rst_bookings_customer_id_fkey" }),
    partySize: integer().notNull(),
    startsAt: at().notNull(),
    durationMinutes: integer().notNull().default(90),
    status: text().$type<RstBookingStatus>().notNull().default("booked"),
    note: varchar({ length: 1000 }),
    tabId: idRef().references((): AnyPgColumn => saleDrafts._id, { name: "rst_bookings_tab_id_fkey" }),
    createdBy: idRef(),
    createdByKind: text().$type<ActorKind>(),
    seatedAt: at(),
    cancelledAt: at(),
    noShowAt: at(),
    /** CG-18 (D-463): the deposit taken for the booking, a customer receipt left wholly as the customer's advance. */
    depositAmount: money(),
    depositReceiptId: idRef().references((): AnyPgColumn => customerReceipts._id, { name: "rst_bookings_deposit_receipt_id_fkey" }),
    depositStatus: text().$type<RstBookingDepositStatus>(),
    /** The tab's sale the deposit paid toward (applied). */
    depositSaleId: idRef().references((): AnyPgColumn => sales._id, { name: "rst_bookings_deposit_sale_id_fkey" }),
    /** When it was applied, kept, owed back or paid back. */
    depositSettledAt: at(),
    ...timestamps(),
  },
  (t) => [
    index("rst_bookings_location_starts_idx").on(t.locationId, t.startsAt),
    uniqueIndex("rst_bookings_deposit_receipt_key").on(t.depositReceiptId).where(sql`${t.depositReceiptId} is not null`),
    check("rst_bookings_deposit_status_check", oneOf(t.depositStatus, RST_BOOKING_DEPOSIT_STATUSES)),
    check(
      "rst_bookings_deposit_check",
      sql`(${t.depositStatus} is null) = (${t.depositReceiptId} is null) and (${t.depositStatus} is null) = (${t.depositAmount} is null) and (${t.depositAmount} is null or ${t.depositAmount} > 0)`,
    ),
    check("rst_bookings_deposit_sale_check", sql`${t.depositStatus} is distinct from 'applied' or ${t.depositSaleId} is not null`),
    // The overlap check's read: a table's live bookings by time.
    index("rst_bookings_table_starts_idx").on(t.tableId, t.startsAt).where(sql`${t.tableId} is not null and ${t.status} in ('booked', 'seated')`),
    // A tab is one booking's at most.
    uniqueIndex("rst_bookings_tab_key").on(t.tabId).where(sql`${t.tabId} is not null`),
    check("rst_bookings_status_check", oneOf(t.status, RST_BOOKING_STATUSES)),
    check("rst_bookings_party_size_check", sql`${t.partySize} between 1 and 500`),
    check("rst_bookings_duration_check", sql`${t.durationMinutes} between 15 and 720`),
    check("rst_bookings_seated_check", sql`${t.status} <> 'seated' or ${t.tabId} is not null`),
    check("rst_bookings_created_by_kind_check", oneOf(t.createdByKind, ACTOR_KINDS)),
  ],
);

/** A waiting party's state: still waiting, seated (its tab opened), gone without a table, or taken off the list. */
export const RST_WAITLIST_STATUSES = ["waiting", "seated", "left", "cancelled"] as const;
export type RstWaitlistStatus = (typeof RST_WAITLIST_STATUSES)[number];

/**
 * CG-16 (D-463): walk-in guests waiting for a table at a branch, in arrival order (`created_at`): who, how many, the wait
 * they were told, a note; seated once (its tab opened at a table, as a booking's seating), or closed as left or
 * cancelled. Closed, never deleted.
 */
export const rstWaitlist = table(
  "rst_waitlist",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "rst_waitlist_location_id_fkey" }),
    name: varchar({ length: 80 }).notNull(),
    phone: varchar({ length: 30 }),
    customerId: idRef().references((): AnyPgColumn => customers._id, { name: "rst_waitlist_customer_id_fkey" }),
    partySize: integer().notNull(),
    /** The wait the guests were told, in minutes; null: none said. */
    quotedMinutes: integer(),
    note: varchar({ length: 1000 }),
    status: text().$type<RstWaitlistStatus>().notNull().default("waiting"),
    /** Seated: the table and the tab it opened. */
    tableId: idRef().references(() => rstTables._id, { name: "rst_waitlist_table_id_fkey" }),
    tabId: idRef().references((): AnyPgColumn => saleDrafts._id, { name: "rst_waitlist_tab_id_fkey" }),
    createdBy: idRef(),
    createdByKind: text().$type<ActorKind>(),
    seatedAt: at(),
    leftAt: at(),
    cancelledAt: at(),
    ...timestamps(),
  },
  (t) => [
    // The panel's read: a branch's parties by state, in arrival order.
    index("rst_waitlist_location_status_idx").on(t.locationId, t.status, t.createdAt),
    uniqueIndex("rst_waitlist_tab_key").on(t.tabId).where(sql`${t.tabId} is not null`),
    check("rst_waitlist_status_check", oneOf(t.status, RST_WAITLIST_STATUSES)),
    check("rst_waitlist_party_size_check", sql`${t.partySize} between 1 and 500`),
    check("rst_waitlist_quoted_check", sql`${t.quotedMinutes} is null or ${t.quotedMinutes} between 0 and 600`),
    check("rst_waitlist_seated_check", sql`${t.status} <> 'seated' or ${t.tabId} is not null`),
    check("rst_waitlist_created_by_kind_check", oneOf(t.createdByKind, ACTOR_KINDS)),
  ],
);
// --- end rst-t5 ---
