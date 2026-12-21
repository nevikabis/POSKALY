import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, timestamps , table } from "../columns";
import { fixedAssets } from "./accounting";
import { locations } from "./catalog";
import { gymDeposits, gymGuestPasses } from "./gym";
import { membershipPlans, memberships } from "./memberships";
import { customers } from "./parties";

/**
 * BT Wave 2 Lane G2 Gym & Club (D-782; docs/business-types/09-gym-club.md rows "Member attendance and gate", "Facility,
 * locker and reports", "Equipment and maintenance", "Gym-only permission and device setup"). One type-only feature
 * `gym.access` (F1, D-751, a gym's alone):
 *
 * - `gym_access_settings`: one row per business: refuse a member who owes (and how much may be owed), grace days after a
 *   membership ends, the repeat-scan window (a second scan within it is the same entry, never a second), when an offline
 *   event counts as late, after how many hours an open visit is closed by itself.
 * - `gym_plan_access`: what a membership plan lets its holder do at the gate: ISO weekdays, time windows (minutes of the
 *   business day), branches (empty: every branch), facilities (all, or a list), visits a day. A plan without a row: every
 *   day, all day, every branch, every facility.
 * - `gym_facilities`: pool, sauna, studio… at a branch, with its days, hours and capacity. `gym_facility_equipment` links a
 *   facility to accounting's fixed assets (one place per asset); their tickets and downtime are Lane S's.
 * - `gym_gate_devices` (a paired door reader) is left out of the BT port: Posify pairs no devices.
 * - `gym_credentials`: an RFID card's UID or a fingerprint reader's enrolled id as a member's credential (the member card and
 *   its QR are Lane S's tags; a member no. is the member record's).
 * - `gym_access_events`: the entry log, append-only: every decision at a gate, the desk or an override, with what was read,
 *   who it was, why, and (for an offline batch) the device's own event id, late and mismatch flags.
 * - `gym_visits`: a check-in and its check-out (the reports' visits and peak hours): one open visit per person per place.
 * - `gym_lockers` and `gym_locker_assignments`: lockers by branch, given to a member or a day user with a key or a code and
 *   a deposit (D-779's `gym_deposits`), released; one active assignment per locker.
 */

export const GYM_GATE_DIRECTIONS = ["in", "out", "both"] as const;
export type GymGateDirection = (typeof GYM_GATE_DIRECTIONS)[number];
export const GYM_ACCESS_DIRECTIONS = ["in", "out"] as const;
export type GymAccessDirection = (typeof GYM_ACCESS_DIRECTIONS)[number];
export const GYM_ACCESS_DECISIONS = ["allowed", "denied"] as const;
export type GymAccessDecision = (typeof GYM_ACCESS_DECISIONS)[number];
export const GYM_ACCESS_REASONS = [
  "ok",
  "override",
  "guest",
  "repeat",
  "exit",
  "unknown_credential",
  "card_inactive",
  "not_member",
  "suspended",
  "left",
  "no_membership",
  "expired",
  "paused",
  "not_started",
  "overdue",
  "wrong_day",
  "outside_hours",
  "wrong_branch",
  "facility_not_in_plan",
  "facility_closed",
  "facility_full",
  "daily_limit",
  "guest_unpaid",
  "guest_used",
  "guest_wrong_day",
  "guest_wrong_branch",
  "guest_cancelled",
] as const;
export type GymAccessReason = (typeof GYM_ACCESS_REASONS)[number];
export const GYM_CREDENTIAL_KINDS = ["card", "qr", "member_no", "rfid", "fingerprint", "guest_pass", "manual"] as const;
export type GymCredentialKind = (typeof GYM_CREDENTIAL_KINDS)[number];
export const GYM_STORED_CREDENTIAL_KINDS = ["rfid", "fingerprint"] as const;
export type GymStoredCredentialKind = (typeof GYM_STORED_CREDENTIAL_KINDS)[number];
export const GYM_ACCESS_SOURCES = ["gate", "desk", "override", "offline"] as const;
export type GymAccessSource = (typeof GYM_ACCESS_SOURCES)[number];
export const GYM_VISIT_STATUSES = ["open", "closed", "auto_closed"] as const;
export type GymVisitStatus = (typeof GYM_VISIT_STATUSES)[number];
export const GYM_FACILITY_KINDS = ["gym_floor", "pool", "sauna", "steam", "studio", "court", "spa", "locker_room", "other"] as const;
export type GymFacilityKind = (typeof GYM_FACILITY_KINDS)[number];
export const GYM_FACILITY_STATUSES = ["active", "closed", "removed"] as const;
export type GymFacilityStatus = (typeof GYM_FACILITY_STATUSES)[number];
export const GYM_LINK_STATUSES = ["active", "removed"] as const;
export type GymLinkStatus = (typeof GYM_LINK_STATUSES)[number];
export const GYM_LOCKER_STATUSES = ["available", "out_of_order", "removed"] as const;
export type GymLockerStatus = (typeof GYM_LOCKER_STATUSES)[number];
export const GYM_LOCKER_LOCKS = ["key", "code", "card"] as const;
export type GymLockerLock = (typeof GYM_LOCKER_LOCKS)[number];
export const GYM_LOCKER_HOLDERS = ["member", "day"] as const;
export type GymLockerHolder = (typeof GYM_LOCKER_HOLDERS)[number];
export const GYM_LOCKER_ASSIGNMENT_STATUSES = ["active", "released"] as const;
export type GymLockerAssignmentStatus = (typeof GYM_LOCKER_ASSIGNMENT_STATUSES)[number];

/** A time window of the business day, minutes from midnight (`to` after `from`; 1440 is midnight at the end). */
export interface GymTimeWindowJson {
  from: number;
  to: number;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value.replace(/'/g, "''")}'`).join(", "))})`;

export const gymAccessSettings = table(
  "gym_access_settings",
  {
    _id: idPk(),
    /** Refuse a member whose customer owes more than `dueAllowance` (the customer's `balance_due`). */
    denyOnDue: boolean().notNull().default(true),
    dueAllowance: money().notNull().default(0),
    /** Days after a membership's end it still opens the gate. */
    graceDays: smallint().notNull().default(0),
    /** A second scan of the same person at the same place within this many seconds is the same entry. */
    repeatScanSeconds: smallint().notNull().default(120),
    /** An offline event that reaches the server more than this many minutes after it happened is flagged late. */
    lateAfterMinutes: smallint().notNull().default(10),
    /** An open visit older than this many hours is closed by itself (no check-out at the gate). */
    autoCloseHours: smallint().notNull().default(12),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_access_settings_singleton_key").on(sql`(true)`),
    check(
      "gym_access_settings_numbers_check",
      sql`${t.dueAllowance} >= 0 and ${t.graceDays} between 0 and 60 and ${t.repeatScanSeconds} between 0 and 3600 and ${t.lateAfterMinutes} between 1 and 1440 and ${t.autoCloseHours} between 1 and 48`,
    ),
  ],
);

export const gymPlanAccess = table(
  "gym_plan_access",
  {
    _id: idPk(),
    planId: idRef().notNull(),
    /** ISO weekdays the plan opens the gate (1 Monday … 7 Sunday). */
    days: jsonb().$type<number[]>().notNull().default([1, 2, 3, 4, 5, 6, 7]),
    /** Time windows of the business day; empty: all day. */
    windows: jsonb().$type<GymTimeWindowJson[]>().notNull().default([]),
    /** Branches the plan opens; empty: every branch. */
    locationIds: jsonb().$type<string[]>().notNull().default([]),
    allFacilities: boolean().notNull().default(true),
    /** The facilities the plan opens when not all of them. */
    facilityIds: jsonb().$type<string[]>().notNull().default([]),
    /** Entries a day (main gate); null: no limit. */
    visitsPerDay: smallint(),
    updatedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_plan_access_plan_id_key").on(t.planId),
    check("gym_plan_access_visits_check", sql`${t.visitsPerDay} is null or ${t.visitsPerDay} between 1 and 20`),
    check("gym_plan_access_days_check", sql`jsonb_typeof(${t.days}) = 'array' and jsonb_array_length(${t.days}) between 1 and 7`),
    foreignKey({ name: "gym_plan_access_plan_id_fkey", columns: [t.planId], foreignColumns: [membershipPlans._id] }),
  ],
);

export const gymFacilities = table(
  "gym_facilities",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    kind: text().$type<GymFacilityKind>().notNull().default("other"),
    locationId: idRef().notNull(),
    /** People inside at once; null: no limit. */
    capacity: smallint(),
    /** ISO weekdays it is open. */
    days: jsonb().$type<number[]>().notNull().default([1, 2, 3, 4, 5, 6, 7]),
    /** Minutes of the business day it opens and closes (0 and 1440: all day). */
    opensAt: smallint().notNull().default(0),
    closesAt: smallint().notNull().default(1440),
    note: varchar({ length: 500 }),
    status: text().$type<GymFacilityStatus>().notNull().default("active"),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_facilities_name_key").on(t.locationId, sql`lower(${t.name})`).where(sql`${t.status} <> 'removed'`),
    index("gym_facilities_location_idx").on(t.locationId, t.status),
    check("gym_facilities_kind_check", oneOf(t.kind, GYM_FACILITY_KINDS)),
    check("gym_facilities_status_check", oneOf(t.status, GYM_FACILITY_STATUSES)),
    check("gym_facilities_hours_check", sql`${t.opensAt} between 0 and 1439 and ${t.closesAt} between 1 and 1440 and ${t.closesAt} > ${t.opensAt}`),
    check("gym_facilities_capacity_check", sql`${t.capacity} is null or ${t.capacity} between 1 and 10000`),
    check("gym_facilities_name_check", sql`btrim(${t.name}) <> ''`),
    foreignKey({ name: "gym_facilities_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const gymFacilityEquipment = table(
  "gym_facility_equipment",
  {
    _id: idPk(),
    facilityId: idRef().notNull(),
    /** Accounting's fixed asset (its tickets, plans and downtime are asset maintenance's, D-778). */
    assetId: idRef().notNull(),
    status: text().$type<GymLinkStatus>().notNull().default("active"),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_facility_equipment_asset_key").on(t.assetId).where(sql`${t.status} = 'active'`),
    index("gym_facility_equipment_facility_idx").on(t.facilityId, t.status),
    check("gym_facility_equipment_status_check", oneOf(t.status, GYM_LINK_STATUSES)),
    foreignKey({ name: "gym_facility_equipment_facility_id_fkey", columns: [t.facilityId], foreignColumns: [gymFacilities._id] }),
    foreignKey({ name: "gym_facility_equipment_asset_id_fkey", columns: [t.assetId], foreignColumns: [fixedAssets._id] }),
  ],
);

export const gymCredentials = table(
  "gym_credentials",
  {
    _id: idPk(),
    customerId: idRef().notNull(),
    kind: text().$type<GymStoredCredentialKind>().notNull(),
    /** The reader's string: an RFID card's UID, a fingerprint reader's enrolled id. Upper-cased, spaces and colons taken out. */
    value: varchar({ length: 128 }).notNull(),
    label: varchar({ length: 80 }),
    status: text().$type<GymLinkStatus>().notNull().default("active"),
    removedAt: at(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_credentials_value_key").on(t.kind, t.value).where(sql`${t.status} = 'active'`),
    index("gym_credentials_customer_idx").on(t.customerId, t.status),
    check("gym_credentials_kind_check", oneOf(t.kind, GYM_STORED_CREDENTIAL_KINDS)),
    check("gym_credentials_status_check", oneOf(t.status, GYM_LINK_STATUSES)),
    check("gym_credentials_value_check", sql`btrim(${t.value}) <> ''`),
    foreignKey({ name: "gym_credentials_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const gymAccessEvents = table(
  "gym_access_events",
  {
    _id: idPk(),
    /** When it happened (the device's clock for an offline event). */
    occurredAt: at().notNull(),
    /** When the server wrote it. */
    receivedAt: at().notNull().defaultNow(),
    locationId: idRef().notNull(),
    facilityId: idRef(),
    deviceId: idRef(),
    source: text().$type<GymAccessSource>().notNull(),
    direction: text().$type<GymAccessDirection>().notNull(),
    decision: text().$type<GymAccessDecision>().notNull(),
    reason: text().$type<GymAccessReason>().notNull(),
    credentialKind: text().$type<GymCredentialKind>().notNull(),
    /** What was read, cut to its last characters for an RFID or fingerprint id. */
    credentialText: varchar({ length: 80 }),
    customerId: idRef(),
    membershipId: idRef(),
    guestPassId: idRef(),
    visitId: idRef(),
    /** A manual override's reason (source `override`). */
    overrideReason: varchar({ length: 300 }),
    byUserId: idRef(),
    /** The device's own id of an event it sent later (one per device). */
    deviceEventId: varchar({ length: 80 }),
    /** A desk's retry answers the event already written. */
    requestKey: varchar({ length: 120 }),
    /** Reached the server later than the settings' late minutes. */
    late: boolean().notNull().default(false),
    /** The device decided otherwise than the server would have (an offline event). */
    mismatch: boolean().notNull().default(false),
    note: varchar({ length: 300 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gym_access_events_device_event_key").on(t.deviceId, t.deviceEventId).where(sql`${t.deviceEventId} is not null`),
    uniqueIndex("gym_access_events_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("gym_access_events_occurred_idx").on(t.occurredAt),
    index("gym_access_events_customer_idx").on(t.customerId, t.occurredAt),
    index("gym_access_events_location_idx").on(t.locationId, t.occurredAt),
    check("gym_access_events_source_check", oneOf(t.source, GYM_ACCESS_SOURCES)),
    check("gym_access_events_direction_check", oneOf(t.direction, GYM_ACCESS_DIRECTIONS)),
    check("gym_access_events_decision_check", oneOf(t.decision, GYM_ACCESS_DECISIONS)),
    check("gym_access_events_reason_check", oneOf(t.reason, GYM_ACCESS_REASONS)),
    check("gym_access_events_credential_kind_check", oneOf(t.credentialKind, GYM_CREDENTIAL_KINDS)),
    check("gym_access_events_override_check", sql`(${t.source} = 'override') = (${t.overrideReason} is not null)`),
    check("gym_access_events_device_event_check", sql`${t.deviceEventId} is null or ${t.deviceId} is not null`),
    foreignKey({ name: "gym_access_events_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "gym_access_events_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

export const gymVisits = table(
  "gym_visits",
  {
    _id: idPk(),
    customerId: idRef(),
    guestPassId: idRef(),
    /** A guest's or an overridden stranger's name. */
    visitorName: varchar({ length: 200 }),
    membershipId: idRef(),
    locationId: idRef().notNull(),
    facilityId: idRef(),
    checkedInAt: at().notNull(),
    checkedOutAt: at(),
    inEventId: idRef().notNull(),
    outEventId: idRef(),
    status: text().$type<GymVisitStatus>().notNull().default("open"),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_visits_open_key").on(t.customerId, t.locationId, sql`coalesce(${t.facilityId}, '')`).where(sql`${t.status} = 'open' and ${t.customerId} is not null`),
    uniqueIndex("gym_visits_guest_pass_key").on(t.guestPassId).where(sql`${t.guestPassId} is not null and ${t.facilityId} is null`),
    index("gym_visits_in_idx").on(t.locationId, t.checkedInAt),
    index("gym_visits_customer_idx").on(t.customerId, t.checkedInAt),
    index("gym_visits_open_idx").on(t.status, t.checkedInAt),
    check("gym_visits_status_check", oneOf(t.status, GYM_VISIT_STATUSES)),
    check("gym_visits_out_check", sql`(${t.status} = 'open') = (${t.checkedOutAt} is null) and (${t.checkedOutAt} is null or ${t.checkedOutAt} >= ${t.checkedInAt})`),
    check("gym_visits_who_check", sql`${t.customerId} is not null or ${t.guestPassId} is not null or ${t.visitorName} is not null`),
    foreignKey({ name: "gym_visits_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "gym_visits_guest_pass_id_fkey", columns: [t.guestPassId], foreignColumns: [gymGuestPasses._id] }),
    foreignKey({ name: "gym_visits_membership_id_fkey", columns: [t.membershipId], foreignColumns: [memberships._id] }),
    foreignKey({ name: "gym_visits_facility_id_fkey", columns: [t.facilityId], foreignColumns: [gymFacilities._id] }),
  ],
);

export const gymLockers = table(
  "gym_lockers",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    facilityId: idRef(),
    number: varchar({ length: 20 }).notNull(),
    lock: text().$type<GymLockerLock>().notNull().default("key"),
    status: text().$type<GymLockerStatus>().notNull().default("available"),
    note: varchar({ length: 300 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_lockers_number_key").on(t.locationId, sql`lower(${t.number})`).where(sql`${t.status} <> 'removed'`),
    index("gym_lockers_location_idx").on(t.locationId, t.status),
    check("gym_lockers_lock_check", oneOf(t.lock, GYM_LOCKER_LOCKS)),
    check("gym_lockers_status_check", oneOf(t.status, GYM_LOCKER_STATUSES)),
    check("gym_lockers_number_check", sql`btrim(${t.number}) <> ''`),
    foreignKey({ name: "gym_lockers_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "gym_lockers_facility_id_fkey", columns: [t.facilityId], foreignColumns: [gymFacilities._id] }),
  ],
);

export const gymLockerAssignments = table(
  "gym_locker_assignments",
  {
    _id: idPk(),
    lockerId: idRef().notNull(),
    holder: text().$type<GymLockerHolder>().notNull(),
    customerId: idRef(),
    /** A day user without a customer record. */
    dayName: varchar({ length: 200 }),
    startsAt: at().notNull(),
    /** A member's rental runs to this day; a day user's ends the same day. */
    untilOn: date({ mode: "string" }),
    keyNo: varchar({ length: 40 }),
    code: varchar({ length: 40 }),
    /** The security deposit taken for it (D-779's deposits). */
    depositId: idRef(),
    status: text().$type<GymLockerAssignmentStatus>().notNull().default("active"),
    releasedAt: at(),
    releasedBy: idRef(),
    releaseNote: varchar({ length: 300 }),
    requestKey: varchar({ length: 120 }),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("gym_locker_assignments_active_key").on(t.lockerId).where(sql`${t.status} = 'active'`),
    uniqueIndex("gym_locker_assignments_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("gym_locker_assignments_customer_idx").on(t.customerId, t.status),
    index("gym_locker_assignments_locker_idx").on(t.lockerId, t.startsAt),
    check("gym_locker_assignments_holder_check", oneOf(t.holder, GYM_LOCKER_HOLDERS)),
    check("gym_locker_assignments_status_check", oneOf(t.status, GYM_LOCKER_ASSIGNMENT_STATUSES)),
    check("gym_locker_assignments_who_check", sql`(${t.holder} = 'member' and ${t.customerId} is not null) or (${t.holder} = 'day' and (${t.customerId} is not null or ${t.dayName} is not null))`),
    check("gym_locker_assignments_released_check", sql`(${t.status} = 'released') = (${t.releasedAt} is not null)`),
    foreignKey({ name: "gym_locker_assignments_locker_id_fkey", columns: [t.lockerId], foreignColumns: [gymLockers._id] }),
    foreignKey({ name: "gym_locker_assignments_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "gym_locker_assignments_deposit_id_fkey", columns: [t.depositId], foreignColumns: [gymDeposits._id] }),
  ],
);
