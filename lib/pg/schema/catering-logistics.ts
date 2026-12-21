import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, qty, timestamps , table } from "../columns";
import { ctrEventSessions, ctrEvents } from "./catering";
import { locations, products, productVariants } from "./catalog";
import { hrShifts } from "./hr";
import { users as staff } from "./identity";

/**
 * BT Catering lane C4 (D-808; docs/business-types/19-catering.md §২ rows 12–14, §৪, §৯): the logistics of an event's
 * sessions. C1's `ctr_events` and `ctr_event_sessions` hold the event and its sessions (with the session's vehicle, driver
 * and departure); these tables hold what goes out with a session and who works it.
 *
 * - `ctr_equipment_allocations`: a stock product (a pot, a chafing dish, plates, tables) a session takes from a branch: how
 *   many, when it goes out and when it is due back. It moves no stock: the things are the shop's and come back. What can be
 *   allocated is the branch's on hand less every other active allocation of the product whose window overlaps (minus what
 *   that allocation already brought back or wrote off); more is refused unless the person holds `catering.logistics` and
 *   gives an override reason (kept here). `active` while things are out, `closed` once every unit is accounted for,
 *   `released` when the session was cancelled or moved before anything came back (releaseSessionLogistics).
 * - `ctr_equipment_returns`: what came back, a few times over: returned, damaged and lost. Damaged and lost leave stock as
 *   applied stock adjustments (reasons `damaged`, `lost`; their ids kept); when the customer was at fault the return carries a
 *   charge for the final bill (equipmentChargesForEvent). Append-only.
 * - `ctr_session_staff`: who works a session: a roster shift of HR (when the HRM module is on) or a name and a head count,
 *   their role, hours and cost. `released` when the session was cancelled or moved.
 *
 * C1's tables are joined by raw SQL in core (no Drizzle import across lanes). Catering merge (D-808): the foreign keys to
 * `ctr_events` and `ctr_event_sessions` are declared here, so drizzle-kit writes them in the one catering migration.
 */

export const CATERING_ALLOCATION_STATUSES = ["active", "closed", "released"] as const;
export type CateringAllocationStatus = (typeof CATERING_ALLOCATION_STATUSES)[number];
export const CATERING_STAFF_ROLES = ["supervisor", "cook", "helper", "waiter", "driver", "cleaner", "other"] as const;
export type CateringStaffRole = (typeof CATERING_STAFF_ROLES)[number];
export const CATERING_STAFF_STATUSES = ["active", "released"] as const;
export type CateringStaffStatus = (typeof CATERING_STAFF_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const cateringEquipmentAllocations = table(
  "ctr_equipment_allocations",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    sessionId: idRef().notNull(),
    /** The branch whose stock the things come from. */
    locationId: idRef().notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    qty: qty().notNull(),
    /** When it leaves the shop. */
    outAt: at().notNull(),
    /** When it is due back. */
    dueBackAt: at().notNull(),
    status: text().$type<CateringAllocationStatus>().notNull().default("active"),
    /** Set when more than was available was allocated (catering.logistics). */
    overrideReason: varchar({ length: 300 }),
    note: varchar({ length: 500 }),
    /** A retry of the same request answers the same allocation. */
    requestKey: varchar({ length: 80 }),
    createdBy: idRef(),
    closedAt: at(),
    releasedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_equipment_allocations_status_check", oneOf(t.status, CATERING_ALLOCATION_STATUSES)),
    check("ctr_equipment_allocations_qty_check", sql`${t.qty} > 0`),
    check("ctr_equipment_allocations_window_check", sql`${t.dueBackAt} > ${t.outAt}`),
    uniqueIndex("ctr_equipment_allocations_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("ctr_equipment_allocations_product_idx").on(t.productId, t.locationId, t.outAt).where(sql`${t.status} = 'active'`),
    index("ctr_equipment_allocations_session_idx").on(t.sessionId),
    index("ctr_equipment_allocations_event_idx").on(t.eventId),
    foreignKey({ name: "ctr_equipment_allocations_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "ctr_equipment_allocations_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "ctr_equipment_allocations_variant_id_fkey", columns: [t.variantId], foreignColumns: [productVariants._id] }),
    foreignKey({ name: "ctr_equipment_allocations_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
    foreignKey({ name: "ctr_equipment_allocations_session_id_fkey", columns: [t.sessionId], foreignColumns: [ctrEventSessions._id] }),
  ],
);

export const cateringEquipmentReturns = table(
  "ctr_equipment_returns",
  {
    _id: idPk(),
    allocationId: idRef().notNull(),
    /** The allocation's, kept so the event's charges and reports read one table. */
    eventId: idRef().notNull(),
    sessionId: idRef().notNull(),
    returnedQty: qty().notNull().default(0),
    damagedQty: qty().notNull().default(0),
    lostQty: qty().notNull().default(0),
    /** The customer broke or lost it: `charge` goes on the final bill. */
    customerAtFault: boolean().notNull().default(false),
    charge: money().notNull().default(0),
    /** The applied stock adjustments that took the damaged and the lost units out of stock. */
    damagedAdjustmentId: idRef(),
    lostAdjustmentId: idRef(),
    /** The stock's cost of the damaged and lost units, as the adjustments took them (the event's equipment loss). */
    lossCost: money().notNull().default(0),
    note: varchar({ length: 500 }),
    requestKey: varchar({ length: 80 }),
    returnedAt: at().notNull().defaultNow(),
    recordedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_equipment_returns_qty_check", sql`${t.returnedQty} >= 0 and ${t.damagedQty} >= 0 and ${t.lostQty} >= 0 and ${t.returnedQty} + ${t.damagedQty} + ${t.lostQty} > 0`),
    check("ctr_equipment_returns_charge_check", sql`${t.charge} >= 0 and (${t.customerAtFault} or ${t.charge} = 0)`),
    check("ctr_equipment_returns_loss_cost_check", sql`${t.lossCost} >= 0`),
    uniqueIndex("ctr_equipment_returns_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("ctr_equipment_returns_allocation_idx").on(t.allocationId),
    index("ctr_equipment_returns_event_idx").on(t.eventId),
    foreignKey({ name: "ctr_equipment_returns_allocation_id_fkey", columns: [t.allocationId], foreignColumns: [cateringEquipmentAllocations._id] }),
    foreignKey({ name: "ctr_equipment_returns_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
    foreignKey({ name: "ctr_equipment_returns_session_id_fkey", columns: [t.sessionId], foreignColumns: [ctrEventSessions._id] }),
  ],
);

export const cateringSessionStaff = table(
  "ctr_session_staff",
  {
    _id: idPk(),
    eventId: idRef().notNull(),
    sessionId: idRef().notNull(),
    /** HR's roster shift (HRM on): the employee and the hours come from it. */
    shiftId: idRef(),
    employeeId: idRef(),
    /** A member of staff with a login, when the person is one. */
    staffId: idRef(),
    /** The person's name, or what the row stands for ("Waiters"). */
    name: varchar({ length: 160 }).notNull(),
    role: text().$type<CateringStaffRole>().notNull().default("waiter"),
    /** How many people the row stands for (HRM off: names and counts). */
    headcount: smallint().notNull().default(1),
    hours: qty(),
    /** The labour cost of the row (all its people). */
    cost: money().notNull().default(0),
    status: text().$type<CateringStaffStatus>().notNull().default("active"),
    note: varchar({ length: 500 }),
    createdBy: idRef(),
    releasedAt: at(),
    ...timestamps(),
  },
  (t) => [
    check("ctr_session_staff_role_check", oneOf(t.role, CATERING_STAFF_ROLES)),
    check("ctr_session_staff_status_check", oneOf(t.status, CATERING_STAFF_STATUSES)),
    check("ctr_session_staff_name_check", sql`btrim(${t.name}) <> ''`),
    check("ctr_session_staff_headcount_check", sql`${t.headcount} between 1 and 1000`),
    check("ctr_session_staff_hours_check", sql`${t.hours} is null or ${t.hours} >= 0`),
    check("ctr_session_staff_cost_check", sql`${t.cost} >= 0`),
    uniqueIndex("ctr_session_staff_shift_key").on(t.sessionId, t.shiftId).where(sql`${t.shiftId} is not null and ${t.status} = 'active'`),
    index("ctr_session_staff_session_idx").on(t.sessionId),
    index("ctr_session_staff_event_idx").on(t.eventId),
    foreignKey({ name: "ctr_session_staff_shift_id_fkey", columns: [t.shiftId], foreignColumns: [hrShifts._id] }),
    foreignKey({ name: "ctr_session_staff_staff_id_fkey", columns: [t.staffId], foreignColumns: [staff.id] }),
    foreignKey({ name: "ctr_session_staff_event_id_fkey", columns: [t.eventId], foreignColumns: [ctrEvents._id] }),
    foreignKey({ name: "ctr_session_staff_session_id_fkey", columns: [t.sessionId], foreignColumns: [ctrEventSessions._id] }),
  ],
);
