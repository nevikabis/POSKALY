import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, smallint, text, time, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, timestamps , table } from "../columns";
import {
  CATERING_BILL_GUESTS,
  CATERING_CHANGE_KINDS,
  CATERING_EVENT_STATUSES,
  CATERING_EVENT_TYPES,
  CATERING_MENU_LINE_KINDS,
  CATERING_PACKAGE_STATUSES,
  CATERING_SESSION_STATUSES,
  type CateringBillGuests,
  type CateringChangeKind,
  type CateringEventStatus,
  type CateringEventType,
  type CateringMenuLineKind,
  type CateringPackageStatus,
  type CateringSessionStatus,
} from "../vocab/catering/catering-values";
import { locations, products } from "./catalog";
import { customers } from "./parties";

export * from "../vocab/catering/catering-values";

/**
 * BT C1 Catering (D-805; docs/business-types/19-catering.md §৪, §9.4). The `catering` module's own tables (`ctr_*`); the
 * money (C2, catering-money.ts), production (C3, catering-production.ts) and logistics (C4, catering-logistics.ts) lanes add
 * theirs beside these and read these columns as §9.4 fixes them.
 *
 * - `ctr_packages`: a menu package (Wedding standard): a price per guest, the fewest guests it is sold for, and its bill item
 *   (`product_id`, a non-stock service product with no recipe: what a quotation and the final bill sell it as, so a dish is
 *   never a sale line and no raw material leaves stock twice, §৫). Archived, never deleted.
 * - `ctr_package_sections`: its sections ("Curry: choose 2"), each with the fewest and most dishes chosen.
 * - `ctr_package_items`: the dishes a section offers (a product with its recipe, a variant optional), each with its portion
 *   per guest (in the product's unit) and its extra price over the package (0: in the price).
 * - `ctr_events`: a booking, numbered `EVT-…` inside its transaction: the customer and contact, the kind of event, the branch
 *   that serves it, its status, its quotation, the accepted terms it holds, its project (made on confirm), its final sale and
 *   the key of the close (C2), the contract total (the accepted terms' total), and a cancellation's time and reason.
 * - `ctr_event_sessions`: each part of the booking (holud, wedding, reception): the day, serving time and end, venue and
 *   address, guests expected, guaranteed and served, its own status, the vehicle, driver and departure (C4 fills them).
 * - `ctr_session_menu_lines`: a session's menu: a package (qty = guests, unit price = the package's per guest), a dish chosen
 *   for a section (in the package: unit price 0; an extra price per guest otherwise), or an extra dish sold apart.
 * - `ctr_event_terms`: the snapshot of an accepted quotation revision: its lines, terms and total, and each session's share
 *   (the cancellation of one session is priced by it). A new accept writes a new row; an earlier one stays.
 * - `ctr_event_changes`: what changed (guests, menu, dates, status), by whom and why. Append-only.
 * - `ctr_settings`: Settings → Catering, one row per shop (absent: core's defaults).
 */

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const ctrPackages = table(
  "ctr_packages",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    description: varchar({ length: 1000 }),
    /** The package's price for one guest, its sections' dishes included (a dish's extra price is on top). */
    pricePerGuest: money().notNull(),
    /** The fewest guests it is sold for; a session with fewer is billed for these. */
    minGuests: integer().notNull().default(1),
    /** The bill item: a service product with no stock and no recipe (made with the package when none is chosen). */
    productId: idRef().notNull(),
    sortOrder: smallint().notNull().default(0),
    status: text().$type<CateringPackageStatus>().notNull().default("active"),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_packages_name_check", sql`btrim(${t.name}) <> ''`),
    check("ctr_packages_status_check", oneOf(t.status, CATERING_PACKAGE_STATUSES)),
    check("ctr_packages_price_check", sql`${t.pricePerGuest} >= 0 and ${t.minGuests} between 1 and 100000`),
    uniqueIndex("ctr_packages_name_key").on(sql`lower(${t.name})`).where(sql`${t.status} = 'active'`),
    foreignKey({ name: "ctr_packages_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const ctrPackageSections = table(
  "ctr_package_sections",
  {
    _id: idPk(),
    packageId: idRef().notNull(),
    name: varchar({ length: 80 }).notNull(),
    /** The fewest dishes of the section a session must choose (0: optional). */
    minChoose: smallint().notNull().default(1),
    /** The most it may choose. */
    maxChoose: smallint().notNull().default(1),
    sortOrder: smallint().notNull().default(0),
    status: text().$type<CateringPackageStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("ctr_package_sections_name_check", sql`btrim(${t.name}) <> ''`),
    check("ctr_package_sections_status_check", oneOf(t.status, CATERING_PACKAGE_STATUSES)),
    check("ctr_package_sections_choose_check", sql`${t.minChoose} >= 0 and ${t.maxChoose} >= 1 and ${t.maxChoose} >= ${t.minChoose} and ${t.maxChoose} <= 50`),
    index("ctr_package_sections_package_idx").on(t.packageId, t.sortOrder),
    foreignKey({ name: "ctr_package_sections_package_id_fkey", columns: [t.packageId], foreignColumns: [ctrPackages._id] }),
  ],
);

export const ctrPackageItems = table(
  "ctr_package_items",
  {
    _id: idPk(),
    packageId: idRef().notNull(),
    sectionId: idRef().notNull(),
    /** The dish: a product, made from its recipe. */
    productId: idRef().notNull(),
    variantId: idRef(),
    /** How much of the dish one guest is served, in the product's unit (0.25 kg of biryani). */
    portionPerGuest: qty().notNull(),
    /** Per guest, over the package's price when this dish is chosen (0: included). */
    extraPrice: money().notNull().default(0),
    sortOrder: smallint().notNull().default(0),
    status: text().$type<CateringPackageStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("ctr_package_items_status_check", oneOf(t.status, CATERING_PACKAGE_STATUSES)),
    check("ctr_package_items_values_check", sql`${t.portionPerGuest} > 0 and ${t.extraPrice} >= 0`),
    uniqueIndex("ctr_package_items_dish_key").on(t.sectionId, t.productId, sql`coalesce(${t.variantId}, '')`).where(sql`${t.status} = 'active'`),
    index("ctr_package_items_package_idx").on(t.packageId),
    foreignKey({ name: "ctr_package_items_package_id_fkey", columns: [t.packageId], foreignColumns: [ctrPackages._id] }),
    foreignKey({ name: "ctr_package_items_section_id_fkey", columns: [t.sectionId], foreignColumns: [ctrPackageSections._id] }),
    foreignKey({ name: "ctr_package_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const ctrEvents = table(
  "ctr_events",
  {
    _id: idPk(),
    /** `EVT-000001`, taken inside the creating transaction. */
    number: varchar({ length: 30 }).notNull(),
    customerId: idRef().notNull(),
    /** The branch that cooks and serves it. */
    locationId: idRef().notNull(),
    contactName: varchar({ length: 160 }),
    contactPhone: varchar({ length: 40 }),
    eventType: text().$type<CateringEventType>().notNull().default("wedding"),
    /** A name for the calendar ("Rahman–Akter wedding"). */
    title: varchar({ length: 160 }),
    status: text().$type<CateringEventStatus>().notNull().default("inquiry"),
    /** The quotation built from the sessions (one per event; a revision keeps its id). */
    quotationId: idRef(),
    /** The accepted terms in force (`ctr_event_terms`). */
    termsId: idRef(),
    /** The customer project opened on confirm (its profit and loss). */
    projectId: idRef(),
    /** C2: the final bill. */
    saleId: idRef(),
    /** C2: the close's idempotency key: two closes at once make one sale. */
    closeKey: varchar({ length: 64 }),
    /** The accepted terms' total (0 until a quotation is accepted). */
    contractTotal: money().notNull().default(0),
    note: varchar({ length: 2000 }),
    /** The caller's key: the same create twice makes one event. */
    clientRequestId: varchar({ length: 64 }),
    /** Bumped by every change: a stale one is 409. */
    version: integer().notNull().default(1),
    confirmedAt: at(),
    confirmedBy: idRef(),
    /** Set when the event was confirmed without its first advance (catering.confirm_override). */
    confirmOverrideReason: varchar({ length: 300 }),
    cancelledAt: at(),
    cancelledBy: idRef(),
    cancelReason: varchar({ length: 300 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_events_status_check", oneOf(t.status, CATERING_EVENT_STATUSES)),
    check("ctr_events_type_check", oneOf(t.eventType, CATERING_EVENT_TYPES)),
    check("ctr_events_total_check", sql`${t.contractTotal} >= 0`),
    check("ctr_events_cancel_check", sql`(${t.status} = 'cancelled') = (${t.cancelledAt} is not null)`),
    uniqueIndex("ctr_events_number_key").on(t.number),
    uniqueIndex("ctr_events_request_key").on(t.clientRequestId).where(sql`${t.clientRequestId} is not null`),
    uniqueIndex("ctr_events_quotation_key").on(t.quotationId).where(sql`${t.quotationId} is not null`),
    uniqueIndex("ctr_events_close_key").on(t.closeKey).where(sql`${t.closeKey} is not null`),
    uniqueIndex("ctr_events_sale_key").on(t.saleId).where(sql`${t.saleId} is not null`),
    index("ctr_events_status_idx").on(t.locationId, t.status),
    index("ctr_events_customer_idx").on(t.customerId),
    foreignKey({ name: "ctr_events_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "ctr_events_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const ctrEventSessions = table(
  "ctr_event_sessions",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    /** "Holud", "Wedding", "Reception". */
    name: varchar({ length: 80 }).notNull(),
    serveDate: date({ mode: "string" }).notNull(),
    /** Serving starts (the shop's local time of `serve_date`). */
    serveAt: time().notNull(),
    endsAt: time(),
    venue: varchar({ length: 160 }),
    address: varchar({ length: 500 }),
    guestsExpected: integer().notNull().default(0),
    /** The count the customer guaranteed; fixed `guestLockDays` before the day (changing it later needs catering.manage and a reason). */
    guestsGuaranteed: integer(),
    /** Counted on the day. */
    guestsServed: integer(),
    status: text().$type<CateringSessionStatus>().notNull().default("planned"),
    /** C4: the vehicle, its driver and when they leave. */
    vehicleId: idRef(),
    driverStaffId: idRef(),
    departAt: at(),
    note: varchar({ length: 1000 }),
    sortOrder: smallint().notNull().default(0),
    servedAt: at(),
    cancelledAt: at(),
    cancelReason: varchar({ length: 300 }),
    ...timestamps(),
  },
  (t) => [
    check("ctr_event_sessions_name_check", sql`btrim(${t.name}) <> ''`),
    check("ctr_event_sessions_status_check", oneOf(t.status, CATERING_SESSION_STATUSES)),
    check(
      "ctr_event_sessions_guests_check",
      sql`${t.guestsExpected} between 0 and 100000 and (${t.guestsGuaranteed} is null or ${t.guestsGuaranteed} between 0 and 100000) and (${t.guestsServed} is null or ${t.guestsServed} between 0 and 100000)`,
    ),
    index("ctr_event_sessions_event_idx").on(t.eventId, t.sortOrder),
    index("ctr_event_sessions_day_idx").on(t.serveDate).where(sql`${t.status} <> 'cancelled'`),
    foreignKey({ name: "ctr_event_sessions_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
  ],
);

export const ctrSessionMenuLines = table(
  "ctr_session_menu_lines",
  {
    _id: idPk(),
    sessionId: idRef().notNull(),
    kind: text().$type<CateringMenuLineKind>().notNull(),
    /** The package (kind `package`) or the package a chosen dish belongs to (kind `dish`). */
    packageId: idRef(),
    /** The section a chosen dish fills (kind `dish`). */
    sectionId: idRef(),
    /** The package's bill item (kind `package`) or the dish (`dish`, `extra`). */
    productId: idRef().notNull(),
    variantId: idRef(),
    /** How much of the dish one guest is served (0 for a package line). */
    portionPerGuest: qty().notNull().default(0),
    /** Guests for a package or a chosen dish; pieces or portions for an extra. */
    qty: qty().notNull(),
    /** Per guest (package, dish with an extra price) or per piece (extra). */
    unitPrice: money().notNull().default(0),
    note: varchar({ length: 300 }),
    sortOrder: smallint().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    check("ctr_session_menu_lines_kind_check", oneOf(t.kind, CATERING_MENU_LINE_KINDS)),
    check("ctr_session_menu_lines_values_check", sql`${t.qty} >= 0 and ${t.unitPrice} >= 0 and ${t.portionPerGuest} >= 0`),
    check("ctr_session_menu_lines_package_check", sql`${t.kind} = 'extra' or ${t.packageId} is not null`),
    index("ctr_session_menu_lines_session_idx").on(t.sessionId, t.sortOrder),
    foreignKey({ name: "ctr_session_menu_lines_session_id_fkey", columns: [t.sessionId], foreignColumns: [ctrEventSessions._id] }),
    foreignKey({ name: "ctr_session_menu_lines_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

/** One line of an accepted quotation, as the terms keep it. */
export interface CateringTermsLine {
  productId: string;
  variantId: string | null;
  name: string;
  qty: number;
  unitPrice: number;
  amount: number;
  /** The session the line was built from (null: a line the quotation gained by hand). */
  sessionId: string | null;
}

export const ctrEventTerms = table(
  "ctr_event_terms",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    quotationId: idRef().notNull(),
    revision: integer().notNull(),
    acceptedAt: at().notNull(),
    acceptedBy: idRef(),
    lines: jsonb().$type<CateringTermsLine[]>().notNull(),
    terms: text(),
    total: money().notNull(),
    /** Each session's share of the total (a session's cancellation is priced by it). */
    sessionTotals: jsonb().$type<Array<{ sessionId: string; total: number }>>().notNull().default(sql`'[]'::jsonb`),
    /** The instalment split the terms promised, as percents of the total (C2 builds the schedule from it). */
    instalments: jsonb().$type<Array<{ label: string; percent: number; due: string | null }>>().notNull().default(sql`'[]'::jsonb`),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("ctr_event_terms_total_check", sql`${t.total} >= 0 and ${t.revision} >= 1`),
    uniqueIndex("ctr_event_terms_revision_key").on(t.eventId, t.quotationId, t.revision),
    index("ctr_event_terms_event_idx").on(t.eventId, t.acceptedAt),
    foreignKey({ name: "ctr_event_terms_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
  ],
);

export const ctrEventChanges = table(
  "ctr_event_changes",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    /** The session it concerns (null: the whole event). */
    sessionId: idRef(),
    kind: text().$type<CateringChangeKind>().notNull(),
    /** What it was and what it became (`{ before, after }`), as small as it can be said. */
    detail: jsonb().$type<Record<string, unknown>>().notNull().default(sql`'{}'::jsonb`),
    reason: varchar({ length: 300 }),
    actorId: idRef(),
    actorName: varchar({ length: 160 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("ctr_event_changes_kind_check", oneOf(t.kind, CATERING_CHANGE_KINDS)),
    index("ctr_event_changes_event_idx").on(t.eventId, t.createdAt),
    foreignKey({ name: "ctr_event_changes_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
  ],
);

/** One step of the cancellation rule: cancelled at least `daysBefore` days ahead, `keepPercent` of the contract is kept. */
export interface CateringCancelStep {
  daysBefore: number;
  keepPercent: number;
}

export const ctrSettings = table(
  "ctr_settings",
  {
    _id: idPk(),
    /** Catering port: one row (posmic kept one per tenant), as hotel_settings. */
    singleton: boolean().notNull().default(true),
    /** The share of the first instalment (percent of the contract) a confirm needs (catering.confirm_override goes without). */
    minAdvancePercent: smallint().notNull().default(30),
    cancelSteps: jsonb().$type<CateringCancelStep[]>().notNull(),
    billGuests: text().$type<CateringBillGuests>().notNull().default("max"),
    /** Guest counts are fixed this many days before a session. */
    guestLockDays: smallint().notNull().default(3),
    productionBufferPercent: smallint().notNull().default(5),
    /** The guests the kitchen serves in a day at most (null: no limit); more is a warning, never a refusal. */
    dailyGuestCapacity: integer(),
    reminderDaysBefore: smallint().notNull().default(2),
    ...timestamps(),
  },
  (t) => [
    check("ctr_settings_bill_guests_check", oneOf(t.billGuests, CATERING_BILL_GUESTS)),
    check(
      "ctr_settings_values_check",
      sql`${t.minAdvancePercent} between 0 and 100 and ${t.guestLockDays} between 0 and 60 and ${t.productionBufferPercent} between 0 and 100 and ${t.reminderDaysBefore} between 0 and 60 and (${t.dailyGuestCapacity} is null or ${t.dailyGuestCapacity} between 1 and 1000000)`,
    ),
    uniqueIndex("ctr_settings_singleton_key").on(t.singleton),
  ],
);

export type CateringPackageRow = typeof ctrPackages.$inferSelect;
export type CateringPackageSectionRow = typeof ctrPackageSections.$inferSelect;
export type CateringPackageItemRow = typeof ctrPackageItems.$inferSelect;
export type CateringEventRow = typeof ctrEvents.$inferSelect;
export type CateringSessionRow = typeof ctrEventSessions.$inferSelect;
export type CateringMenuLineRow = typeof ctrSessionMenuLines.$inferSelect;
export type CateringTermsRow = typeof ctrEventTerms.$inferSelect;
export type CateringChangeRow = typeof ctrEventChanges.$inferSelect;
export type CateringSettingsRow = typeof ctrSettings.$inferSelect;
