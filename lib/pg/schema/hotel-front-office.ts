import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, timestamps , table } from "../columns";
import { locations } from "./catalog";
import { hotelReservations, hotelRooms, hotelRoomTypes } from "./hotel";
import { hotelFolioLines } from "./hotel-folio";
import { hotelHousekeepingTasks } from "./hotel-ops";

/**
 * BT Wave 3 Lane H6 (D-790; docs/business-types/12-hotel.md): a hotel's remaining front office, beside H1–H3's tables.
 *
 * - `hotel_night_audits`: each night audit run, the scheduled one (`hotel.night-audit`, once per night: a partial unique
 *   index on the night where `trigger = 'job'`) or one the desk ran: the night it closed, the stays and nights posted, the
 *   no-shows marked (their numbers), what failed. A run left `running` (a crash) is finished by the job's retry; posting is
 *   idempotent (a room night is posted once), so a second run posts nothing.
 * - `hotel_room_checklist_items`: what a room of a type is checked for when cleaned ("Towels ×4", "Minibar counted").
 * - `hotel_housekeeping_checks`: the checklist ticked when a task is finished, one row per item per round (a reopened task
 *   is checked again: `round` = its reopen count), append-only; an item not ticked is a missing item with its note.
 * - `hotel_day_use_slots`: a day-use stay's room for the day (one active per room and day: a partial unique index). A day-use
 *   stay holds no room night, so the night's own booking rules (`hotel_room_nights_room_night_key`) are not touched.
 */

export const HOTEL_NIGHT_AUDIT_TRIGGERS = ["job", "desk"] as const;
export type HotelNightAuditTrigger = (typeof HOTEL_NIGHT_AUDIT_TRIGGERS)[number];
/** HC lane D (D-813, HC-13): `done_with_failures` a run some stays or bookings failed in; only those are retried. */
export const HOTEL_NIGHT_AUDIT_STATUSES = ["running", "done", "done_with_failures"] as const;
export type HotelNightAuditStatus = (typeof HOTEL_NIGHT_AUDIT_STATUSES)[number];
export const HOTEL_CHECKLIST_STATUSES = ["active", "archived"] as const;
export type HotelChecklistStatus = (typeof HOTEL_CHECKLIST_STATUSES)[number];
export const HOTEL_DAY_USE_STATUSES = ["active", "released"] as const;
export type HotelDayUseStatus = (typeof HOTEL_DAY_USE_STATUSES)[number];

/** What a night audit run found: the no-shows it marked and the stays it could not post (with why). */
export interface HotelNightAuditDetail {
  noShows: string[];
  /**
   * HC lane D (D-813): what failed, with the booking's id and the step (`post` its nights, `no_show` its no-show), so a retry
   * takes up only those. Rows written before D-813 carry the number alone (a retry finds the booking by its number).
   */
  failures: Array<{ number: string; error: string; reservationId?: string; step?: "post" | "no_show" }>;
  /** HC lane D (D-813): the bookings the first catch-up sent to review instead of marking a no-show (their numbers). */
  reviews?: string[];
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const hotelNightAudits = table(
  "hotel_night_audits",
  {
    _id: idPk(),
    /** The night closed (its room nights posted). */
    auditNight: date({ mode: "string" }).notNull(),
    trigger: text().$type<HotelNightAuditTrigger>().notNull(),
    status: text().$type<HotelNightAuditStatus>().notNull().default("running"),
    stays: integer().notNull().default(0),
    nightsPosted: integer().notNull().default(0),
    noShows: integer().notNull().default(0),
    detail: jsonb().$type<HotelNightAuditDetail>().notNull().default(sql`'{"noShows":[],"failures":[]}'::jsonb`),
    startedAt: at().notNull().defaultNow(),
    finishedAt: at(),
    /** The member who ran it at the desk; null for the scheduled job. */
    runBy: idRef(),
    /** HC lane D (D-813): how many times its failures were tried again (the job stops at 3; the desk may always retry). */
    retries: smallint().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    check("hotel_night_audits_trigger_check", oneOf(t.trigger, HOTEL_NIGHT_AUDIT_TRIGGERS)),
    check("hotel_night_audits_status_check", oneOf(t.status, HOTEL_NIGHT_AUDIT_STATUSES)),
    check("hotel_night_audits_done_check", sql`(${t.status} in ('done', 'done_with_failures')) = (${t.finishedAt} is not null)`),
    check("hotel_night_audits_retries_check", sql`${t.retries} >= 0`),
    index("hotel_night_audits_status_idx").on(t.status).where(sql`${t.status} <> 'done'`),
    check("hotel_night_audits_counts_check", sql`${t.stays} >= 0 and ${t.nightsPosted} >= 0 and ${t.noShows} >= 0`),
    uniqueIndex("hotel_night_audits_job_key").on(t.auditNight).where(sql`${t.trigger} = 'job'`),
    index("hotel_night_audits_night_idx").on(t.auditNight),
  ],
);

export const hotelRoomChecklistItems = table(
  "hotel_room_checklist_items",
  {
    _id: idPk(),
    roomTypeId: idRef().notNull(),
    label: varchar({ length: 120 }).notNull(),
    sortOrder: smallint().notNull().default(0),
    status: text().$type<HotelChecklistStatus>().notNull().default("active"),
    ...timestamps(),
  },
  (t) => [
    check("hotel_room_checklist_items_label_check", sql`btrim(${t.label}) <> ''`),
    check("hotel_room_checklist_items_status_check", oneOf(t.status, HOTEL_CHECKLIST_STATUSES)),
    uniqueIndex("hotel_room_checklist_items_label_key").on(t.roomTypeId, sql`lower(${t.label})`).where(sql`${t.status} = 'active'`),
    foreignKey({ name: "hotel_room_checklist_items_room_type_id_fkey", columns: [t.roomTypeId], foreignColumns: [hotelRoomTypes._id] }),
  ],
);

export const hotelHousekeepingChecks = table(
  "hotel_housekeeping_checks",
  {
    _id: idPk(),
    taskId: idRef().notNull(),
    itemId: idRef().notNull(),
    /** The item's words when it was checked (an item renamed later keeps this). */
    label: varchar({ length: 120 }).notNull(),
    /** The task's reopen count when it was finished. */
    round: smallint().notNull().default(0),
    ticked: boolean().notNull(),
    /** What is missing or wrong (an item not ticked). */
    note: varchar({ length: 300 }),
    checkedBy: idRef(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("hotel_housekeeping_checks_round_check", sql`${t.round} >= 0`),
    uniqueIndex("hotel_housekeeping_checks_item_key").on(t.taskId, t.itemId, t.round),
    foreignKey({ name: "hotel_housekeeping_checks_task_id_fkey", columns: [t.taskId], foreignColumns: [hotelHousekeepingTasks._id] }),
    foreignKey({ name: "hotel_housekeeping_checks_item_id_fkey", columns: [t.itemId], foreignColumns: [hotelRoomChecklistItems._id] }),
  ],
);

export const hotelDayUseSlots = table(
  "hotel_day_use_slots",
  {
    _id: idPk(),
    reservationId: idRef().notNull(),
    roomId: idRef().notNull(),
    locationId: idRef().notNull(),
    day: date({ mode: "string" }).notNull(),
    status: text().$type<HotelDayUseStatus>().notNull().default("active"),
    releasedAt: at(),
    /** The day rate's line on the guest folio, posted once at check-in. */
    folioLineId: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("hotel_day_use_slots_status_check", oneOf(t.status, HOTEL_DAY_USE_STATUSES)),
    check("hotel_day_use_slots_released_check", sql`(${t.status} = 'released') = (${t.releasedAt} is not null)`),
    uniqueIndex("hotel_day_use_slots_room_day_key").on(t.roomId, t.day).where(sql`${t.status} = 'active'`),
    uniqueIndex("hotel_day_use_slots_reservation_key").on(t.reservationId),
    index("hotel_day_use_slots_location_day_idx").on(t.locationId, t.day),
    foreignKey({ name: "hotel_day_use_slots_reservation_id_fkey", columns: [t.reservationId], foreignColumns: [hotelReservations._id] }),
    foreignKey({ name: "hotel_day_use_slots_room_id_fkey", columns: [t.roomId], foreignColumns: [hotelRooms._id] }),
    foreignKey({ name: "hotel_day_use_slots_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "hotel_day_use_slots_folio_line_id_fkey", columns: [t.folioLineId], foreignColumns: [hotelFolioLines._id] }),
  ],
);
