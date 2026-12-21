import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, smallint, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, table, timestamps } from "../columns";
import { locations, products } from "./catalog";
import { employees } from "./hr";
import { users as staff } from "./identity";
import { customers } from "./parties";
import { VISIT_KINDS, type VisitKind } from "./clinic";
import { customerReceipts, sales } from "./sales";

/**
 * CG3 W3-T3 (G8.1 to G8.3, G8.5, G17.2; D-524): appointments, the server side (design/SV.md SV1 to SV13, flows F1 to F7).
 *
 * "Appointment" is the one noun; "booking" and "reservation" belong to the restaurant (`rst_bookings`, `stock_reservations`).
 *
 * - `service_settings`: the booking fields of a service product (SV1): length, buffers, how many at once, skills it needs,
 *   online, deposit. `service_level_prices`: its price and length by staff level (a level is an entry of the tenant's
 *   `appointments` settings section, `levels`; the id is kept here, a rename changes nothing).
 * - `staff_service_levels`: one row per bookable employee (SV3): level, bookable, bookable online. It is also the
 *   employee's guard row (`guard_version`): a booking write raises it first, as `rst_tables.booking_version` does, so two
 *   writes for one person at one time cannot both pass the overlap check (REPEATABLE READ, `restaurant/bookings.ts`).
 *   `staff_skills`: what an employee can do, as named skills or as services.
 * - `resources` (rooms, chairs, equipment; each with a capacity and its blocked times) and `service_resources` (what a
 *   service needs: one resource or one of a type, and how many). A resource is a guard row as well.
 * - `appointments` and `appointment_items`: one appointment per customer visit, one item per service in it (back to back,
 *   each with its person and resource). Items carry the busy window (the service and its buffers) that the overlap check
 *   and the slot engine read. Money stays in `total` and the deposit columns: the deposit is a payment request (a PayMate
 *   link) that, once paid, is a customer receipt left as the customer's advance (`restaurant/booking-deposits.ts`'s way).
 * - `appointment_recurrences`: a weekly, fortnightly or monthly series (at most 52); `appointment_waitlist`: who waits
 *   for a freed time; `appointment_change_requests`: a customer's ask for another time, answered by staff.
 *
 * Statuses are text with CHECK. An appointment is cancelled, never deleted.
 */

export const APPOINTMENT_STATUSES = ["requested", "confirmed", "checked_in", "in_progress", "completed", "no_show", "cancelled"] as const;
export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

/** The statuses that hold a person's and a resource's time. */
export const APPOINTMENT_HOLDING_STATUSES: readonly AppointmentStatus[] = ["requested", "confirmed", "checked_in", "in_progress"];

export const APPOINTMENT_SOURCES = ["staff", "booking_page", "portal"] as const;
export type AppointmentSource = (typeof APPOINTMENT_SOURCES)[number];

/** DEPOSIT_STATES (SV.md): due (link sent, not paid), paid (held as the customer's advance), kept (income), refunded. */
export const APPOINTMENT_DEPOSIT_STATUSES = ["due", "paid", "kept", "refunded"] as const;
export type AppointmentDepositStatus = (typeof APPOINTMENT_DEPOSIT_STATUSES)[number];

/** What the cancellation policy decided: free (in time) or late. */
export const APPOINTMENT_POLICY_OUTCOMES = ["free", "late", "no_show"] as const;
export type AppointmentPolicyOutcome = (typeof APPOINTMENT_POLICY_OUTCOMES)[number];

export const SERVICE_DEPOSIT_KINDS = ["none", "fixed", "percent"] as const;
export type ServiceDepositKind = (typeof SERVICE_DEPOSIT_KINDS)[number];

export const RECURRENCE_FREQUENCIES = ["weekly", "biweekly", "monthly"] as const;
export type RecurrenceFrequency = (typeof RECURRENCE_FREQUENCIES)[number];

export const WAITLIST_TIMES_OF_DAY = ["any", "morning", "afternoon", "evening"] as const;
export type WaitlistTimeOfDay = (typeof WAITLIST_TIMES_OF_DAY)[number];

export const WAITLIST_STATUSES = ["waiting", "offered", "booked", "expired"] as const;
export type WaitlistStatus = (typeof WAITLIST_STATUSES)[number];

export const CHANGE_REQUEST_STATUSES = ["open", "accepted", "declined", "expired"] as const;
export type ChangeRequestStatus = (typeof CHANGE_REQUEST_STATUSES)[number];

export const STAFF_SKILL_KINDS = ["skill", "service"] as const;
export type StaffSkillKind = (typeof STAFF_SKILL_KINDS)[number];

/** Most appointments one series makes (F6). */
export const MAX_SERIES_LENGTH = 52;

/** A blocked time of a resource (SV2 "Block time"); `repeat: "weekly"` blocks the same weekday and hours each week. */
export interface ResourceBlockJson {
  id: string;
  from: string;
  to: string;
  reason: string;
  repeat: "none" | "weekly";
}

/** What a series makes each time: the services in order, each with its person and resource (null: anyone, automatic). */
export interface RecurrenceTemplateItemJson {
  productId: string;
  employeeId: string | null;
  resourceId: string | null;
}

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const serviceSettings = table(
  "service_settings",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    isBookable: boolean().notNull().default(false),
    durationMinutes: integer().notNull().default(30),
    bufferBeforeMinutes: smallint().notNull().default(0),
    bufferAfterMinutes: smallint().notNull().default(0),
    /** Customers at once: more than 1 for a class or a group. */
    capacity: smallint().notNull().default(1),
    colour: varchar({ length: 16 }),
    /** Skill names (`staff_skills.skill`) a person needs to do it. */
    skillsNeeded: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    /** Prices and lengths differ by staff level (`service_level_prices`). */
    levelPricing: boolean().notNull().default(false),
    bookableOnline: boolean().notNull().default(false),
    depositKind: text().$type<ServiceDepositKind>().notNull().default("none"),
    /** `fixed`: an amount; `percent`: a percent of the price. */
    depositValue: money(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("service_settings_product_key").on(t.productId),
    check("service_settings_duration_check", sql`${t.durationMinutes} between 5 and 480`),
    check("service_settings_buffers_check", sql`${t.bufferBeforeMinutes} between 0 and 240 and ${t.bufferAfterMinutes} between 0 and 240`),
    check("service_settings_capacity_check", sql`${t.capacity} between 1 and 200`),
    check("service_settings_deposit_kind_check", oneOf(t.depositKind, SERVICE_DEPOSIT_KINDS)),
    check(
      "service_settings_deposit_value_check",
      sql`(${t.depositKind} = 'none' and ${t.depositValue} is null) or (${t.depositKind} = 'fixed' and ${t.depositValue} > 0) or (${t.depositKind} = 'percent' and ${t.depositValue} > 0 and ${t.depositValue} <= 100)`,
    ),
    foreignKey({ name: "service_settings_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const serviceLevelPrices = table(
  "service_level_prices",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    levelId: idRef().notNull(),
    price: money().notNull(),
    /** Null: the service's own length ("Same"). */
    durationMinutes: integer(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("service_level_prices_key").on(t.productId, t.levelId),
    check("service_level_prices_price_check", sql`${t.price} >= 0`),
    check("service_level_prices_duration_check", sql`${t.durationMinutes} is null or ${t.durationMinutes} between 5 and 480`),
    foreignKey({ name: "service_level_prices_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const staffServiceLevels = table(
  "staff_service_levels",
  {
    _id: idPk(),
    employeeId: idRef().notNull(),
    /** An entry of the `appointments` settings section's `levels`; null: no level. */
    levelId: idRef(),
    isBookable: boolean().notNull().default(false),
    bookableOnline: boolean().notNull().default(true),
    /** The employee's guard row: every booking write for them raises it first (see the file's header). */
    guardVersion: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("staff_service_levels_employee_key").on(t.employeeId),
    foreignKey({ name: "staff_service_levels_employee_id_fkey", columns: [t.employeeId], foreignColumns: [employees._id] }),
  ],
);

export const staffSkills = table(
  "staff_skills",
  {
    _id: idPk(),
    employeeId: idRef().notNull(),
    kind: text().$type<StaffSkillKind>().notNull(),
    /** `kind` skill: the skill's name. */
    skill: varchar({ length: 60 }),
    /** `kind` service: a service the person does. */
    productId: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("staff_skills_key").on(t.employeeId, t.kind, sql`coalesce(lower(${t.skill}), '')`, sql`coalesce(${t.productId}, '')`),
    index("staff_skills_product_idx").on(t.productId),
    check("staff_skills_kind_check", oneOf(t.kind, STAFF_SKILL_KINDS)),
    check("staff_skills_shape_check", sql`(${t.kind} = 'skill' and ${t.skill} is not null and ${t.productId} is null) or (${t.kind} = 'service' and ${t.productId} is not null and ${t.skill} is null)`),
    foreignKey({ name: "staff_skills_employee_id_fkey", columns: [t.employeeId], foreignColumns: [employees._id] }),
    foreignKey({ name: "staff_skills_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const resources = table(
  "resources",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    /** "Room", "Chair", "Equipment" or the shop's own type. */
    resourceType: varchar({ length: 40 }).notNull(),
    locationId: idRef().notNull(),
    /** How many appointments may use it at once. */
    capacity: smallint().notNull().default(1),
    colour: varchar({ length: 16 }),
    isBookable: boolean().notNull().default(true),
    blocks: jsonb().$type<ResourceBlockJson[]>().notNull().default(sql`'[]'::jsonb`),
    /** The resource's guard row (see the file's header). */
    guardVersion: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("resources_name_key").on(t.locationId, sql`lower(${t.name})`),
    index("resources_type_idx").on(t.locationId, t.resourceType),
    check("resources_name_check", sql`btrim(${t.name}) <> ''`),
    check("resources_capacity_check", sql`${t.capacity} between 1 and 200`),
    foreignKey({ name: "resources_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const serviceResources = table(
  "service_resources",
  {
    _id: idPk(),
    productId: idRef().notNull(),
    /** One named resource, or (null) any resource of `resource_type`. */
    resourceId: idRef(),
    resourceType: varchar({ length: 40 }),
    quantity: smallint().notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    index("service_resources_product_idx").on(t.productId),
    check("service_resources_target_check", sql`(${t.resourceId} is not null) <> (${t.resourceType} is not null)`),
    check("service_resources_quantity_check", sql`${t.quantity} between 1 and 20`),
    foreignKey({ name: "service_resources_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "service_resources_resource_id_fkey", columns: [t.resourceId], foreignColumns: [resources._id] }),
  ],
);

export const appointmentRecurrences = table(
  "appointment_recurrences",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    customerId: idRef().notNull(),
    frequency: text().$type<RecurrenceFrequency>().notNull(),
    /** Ends after this many appointments, or on a day; one of the two. */
    endsAfter: integer(),
    endsOn: date(),
    /** The first appointment's start. */
    anchorStartsAt: at().notNull(),
    items: jsonb().$type<RecurrenceTemplateItemJson[]>().notNull().default(sql`'[]'::jsonb`),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("appointment_recurrences_frequency_check", oneOf(t.frequency, RECURRENCE_FREQUENCIES)),
    check("appointment_recurrences_end_check", sql`(${t.endsAfter} is not null) <> (${t.endsOn} is not null)`),
    check("appointment_recurrences_count_check", sql`${t.endsAfter} is null or ${t.endsAfter} between 2 and ${sql.raw(String(MAX_SERIES_LENGTH))}`),
    foreignKey({ name: "appointment_recurrences_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "appointment_recurrences_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "appointment_recurrences_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

export const appointments = table(
  "appointments",
  {
    _id: idPk(),
    /** "A-1042". */
    number: varchar({ length: 20 }).notNull(),
    locationId: idRef().notNull(),
    customerId: idRef().notNull(),
    status: text().$type<AppointmentStatus>().notNull().default("confirmed"),
    source: text().$type<AppointmentSource>().notNull().default("staff"),
    startsAt: at().notNull(),
    endsAt: at().notNull(),
    total: money().notNull().default(0),
    /** The customer's note, and the staff's own. */
    note: varchar({ length: 1000 }),
    staffNote: varchar({ length: 1000 }),
    recurrenceId: idRef(),
    /** 1-based place in the series. */
    recurrenceIndex: integer(),
    // The deposit (F2, F4): a payment request (the pay link), and once paid the receipt that holds it as the customer's advance.
    depositStatus: text().$type<AppointmentDepositStatus>(),
    depositAmount: money(),
    depositRequestId: idRef(),
    depositReceiptId: idRef(),
    depositSettledAt: at(),
    /** Until when an unpaid online deposit holds the time (15 minutes, SV11). */
    holdExpiresAt: at(),
    // Life.
    confirmedAt: at(),
    checkedInAt: at(),
    startedAt: at(),
    completedAt: at(),
    noShowAt: at(),
    cancelledAt: at(),
    cancelledBy: varchar({ length: 24 }),
    cancelledByCustomer: boolean().notNull().default(false),
    cancelReason: varchar({ length: 200 }),
    /** What the policy decided at the cancellation or no-show; the fee asked and what was kept of it. */
    policyOutcome: text().$type<AppointmentPolicyOutcome>(),
    feeAmount: money(),
    feeKept: money(),
    /**
     * P3B (D-670): the credit sale that put what the fee asked beyond the deposit kept on the customer's account (one custom
     * line, appointments/appointment-fees.ts); null while nothing is owed beyond the deposit, or until the charge is made.
     */
    feeSaleId: idRef(),
    /** The sale this appointment became (F7), and the draft when completed without a till. */
    saleId: idRef(),
    // Messages (F1): sent once each; the sweep sends the reminders that are due.
    confirmationSentAt: at(),
    reminder24SentAt: at(),
    reminder2SentAt: at(),
    /** The creating call's idempotency key: the same key answers the same appointment. */
    requestKey: varchar({ length: 64 }),
    /** The customer's manage link (SV11): a random capability token (144 bits), kept so reminders can carry the same link. */
    publicToken: varchar({ length: 40 }),
    createdBy: idRef(),
    version: integer().notNull().default(1),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("appointments_number_key").on(t.number),
    uniqueIndex("appointments_request_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    uniqueIndex("appointments_public_token_key").on(t.publicToken).where(sql`${t.publicToken} is not null`),
    uniqueIndex("appointments_deposit_request_key").on(t.depositRequestId).where(sql`${t.depositRequestId} is not null`),
    uniqueIndex("appointments_sale_key").on(t.saleId).where(sql`${t.saleId} is not null`),
    uniqueIndex("appointments_fee_sale_key").on(t.feeSaleId).where(sql`${t.feeSaleId} is not null`),
    index("appointments_location_starts_idx").on(t.locationId, t.startsAt),
    index("appointments_customer_idx").on(t.customerId, t.startsAt),
    index("appointments_status_starts_idx").on(t.status, t.startsAt),
    index("appointments_series_idx").on(t.recurrenceId, t.recurrenceIndex).where(sql`${t.recurrenceId} is not null`),
    check("appointments_status_check", oneOf(t.status, APPOINTMENT_STATUSES)),
    check("appointments_source_check", oneOf(t.source, APPOINTMENT_SOURCES)),
    check("appointments_times_check", sql`${t.endsAt} > ${t.startsAt}`),
    check("appointments_total_check", sql`${t.total} >= 0`),
    check("appointments_deposit_status_check", sql`${t.depositStatus} is null or ${t.depositStatus} in ('due', 'paid', 'kept', 'refunded')`),
    check("appointments_deposit_amount_check", sql`(${t.depositStatus} is null) = (${t.depositAmount} is null) and (${t.depositAmount} is null or ${t.depositAmount} > 0)`),
    check("appointments_policy_outcome_check", sql`${t.policyOutcome} is null or ${t.policyOutcome} in ('free', 'late', 'no_show')`),
    check("appointments_cancelled_check", sql`${t.status} <> 'cancelled' or ${t.cancelledAt} is not null`),
    check("appointments_version_check", sql`${t.version} > 0`),
    foreignKey({ name: "appointments_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "appointments_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "appointments_recurrence_id_fkey", columns: [t.recurrenceId], foreignColumns: [appointmentRecurrences._id] }),
    foreignKey({ name: "appointments_deposit_receipt_id_fkey", columns: [t.depositReceiptId], foreignColumns: [customerReceipts._id] }),
    foreignKey({ name: "appointments_sale_id_fkey", columns: [t.saleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "appointments_fee_sale_id_fkey", columns: [t.feeSaleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "appointments_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
  ],
);

export const appointmentItems = table(
  "appointment_items",
  {
    _id: idPk(),
    appointmentId: idRef().notNull(),
    position: integer().notNull().default(0),
    productId: idRef().notNull(),
    /** The service's name when booked (a rename never changes what was agreed). */
    name: varchar({ length: 200 }).notNull(),
    employeeId: idRef(),
    resourceId: idRef(),
    levelId: idRef(),
    startsAt: at().notNull(),
    endsAt: at().notNull(),
    /** The busy window: the service and its buffers; the overlap check reads these two. */
    busyFrom: at().notNull(),
    busyUntil: at().notNull(),
    price: money().notNull(),
    /** How many customers at once the service takes (copied; 1 for most). */
    capacity: smallint().notNull().default(1),
    /** A package or membership use that pays this line (W3-T6 sets it; SV28). */
    holdingId: idRef(),
    /**
     * BT T2 Clinic (D-755): a doctor's consultation priced by the clinic's rule (clinic/consultation-fee.ts): a new visit,
     * a follow-up or a report-only visit, and the earlier full-fee visit a follow-up or report counts from. Null for
     * any other line.
     */
    visitKind: text().$type<VisitKind>(),
    followUpOf: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("appointment_items_appointment_idx").on(t.appointmentId, t.position),
    index("appointment_items_employee_idx").on(t.employeeId, t.busyFrom).where(sql`${t.employeeId} is not null`),
    index("appointment_items_resource_idx").on(t.resourceId, t.busyFrom).where(sql`${t.resourceId} is not null`),
    index("appointment_items_product_idx").on(t.productId, t.startsAt),
    index("appointment_items_follow_up_of_idx").on(t.followUpOf).where(sql`${t.followUpOf} is not null`),
    check("appointment_items_times_check", sql`${t.endsAt} > ${t.startsAt} and ${t.busyFrom} <= ${t.startsAt} and ${t.busyUntil} >= ${t.endsAt}`),
    check("appointment_items_price_check", sql`${t.price} >= 0`),
    check("appointment_items_visit_kind_check", sql`${t.visitKind} is null or ${t.visitKind} in (${sql.raw(VISIT_KINDS.map((kind) => `'${kind}'`).join(", "))})`),
    check("appointment_items_follow_up_check", sql`${t.followUpOf} is null or ${t.visitKind} in ('follow_up', 'report')`),
    foreignKey({ name: "appointment_items_appointment_id_fkey", columns: [t.appointmentId], foreignColumns: [appointments._id] }),
    foreignKey({ name: "appointment_items_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "appointment_items_employee_id_fkey", columns: [t.employeeId], foreignColumns: [employees._id] }),
    foreignKey({ name: "appointment_items_resource_id_fkey", columns: [t.resourceId], foreignColumns: [resources._id] }),
    foreignKey({ name: "appointment_items_follow_up_of_fkey", columns: [t.followUpOf], foreignColumns: [appointments._id] }),
  ],
);

export const appointmentWaitlist = table(
  "appointment_waitlist",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    customerId: idRef().notNull(),
    productId: idRef().notNull(),
    /** Null: anyone. */
    employeeId: idRef(),
    /** Weekdays wanted (0 = Sunday); empty: any day. */
    weekdays: jsonb().$type<number[]>().notNull().default(sql`'[]'::jsonb`),
    fromDay: date(),
    toDay: date(),
    timeOfDay: text().$type<WaitlistTimeOfDay>().notNull().default("any"),
    note: varchar({ length: 500 }),
    status: text().$type<WaitlistStatus>().notNull().default("waiting"),
    // The offer (F5): the time held for this customer, until when, and the link they answer by.
    offeredStartsAt: at(),
    offeredEmployeeId: idRef(),
    offeredUntil: at(),
    offerToken: varchar({ length: 40 }),
    appointmentId: idRef(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("appointment_waitlist_open_idx").on(t.locationId, t.productId, t.status),
    uniqueIndex("appointment_waitlist_offer_token_key").on(t.offerToken).where(sql`${t.offerToken} is not null`),
    check("appointment_waitlist_status_check", oneOf(t.status, WAITLIST_STATUSES)),
    check("appointment_waitlist_time_check", oneOf(t.timeOfDay, WAITLIST_TIMES_OF_DAY)),
    check("appointment_waitlist_days_check", sql`${t.fromDay} is null or ${t.toDay} is null or ${t.toDay} >= ${t.fromDay}`),
    check("appointment_waitlist_offer_check", sql`${t.status} <> 'offered' or (${t.offeredStartsAt} is not null and ${t.offeredUntil} is not null)`),
    foreignKey({ name: "appointment_waitlist_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "appointment_waitlist_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "appointment_waitlist_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
    foreignKey({ name: "appointment_waitlist_employee_id_fkey", columns: [t.employeeId], foreignColumns: [employees._id] }),
    foreignKey({ name: "appointment_waitlist_appointment_id_fkey", columns: [t.appointmentId], foreignColumns: [appointments._id] }),
  ],
);

export const appointmentChangeRequests = table(
  "appointment_change_requests",
  {
    _id: idPk(),
    appointmentId: idRef().notNull(),
    requestedStartsAt: at().notNull(),
    requestedEmployeeId: idRef(),
    note: varchar({ length: 500 }),
    status: text().$type<ChangeRequestStatus>().notNull().default("open"),
    expiresAt: at().notNull(),
    decidedAt: at(),
    decidedBy: idRef(),
    /** The message sent with a refusal. */
    declineMessage: varchar({ length: 500 }),
    ...timestamps(),
  },
  (t) => [
    index("appointment_change_requests_open_idx").on(t.status, t.expiresAt),
    uniqueIndex("appointment_change_requests_one_open_key").on(t.appointmentId).where(sql`${t.status} = 'open'`),
    check("appointment_change_requests_status_check", oneOf(t.status, CHANGE_REQUEST_STATUSES)),
    foreignKey({ name: "appointment_change_requests_appointment_id_fkey", columns: [t.appointmentId], foreignColumns: [appointments._id] }),
    foreignKey({ name: "appointment_change_requests_employee_id_fkey", columns: [t.requestedEmployeeId], foreignColumns: [employees._id] }),
    foreignKey({ name: "appointment_change_requests_decided_by_fkey", columns: [t.decidedBy], foreignColumns: [staff.id] }),
  ],
);

export type ServiceSettingsRow = typeof serviceSettings.$inferSelect;
export type ServiceLevelPriceRow = typeof serviceLevelPrices.$inferSelect;
export type StaffServiceLevelRow = typeof staffServiceLevels.$inferSelect;
export type StaffSkillRow = typeof staffSkills.$inferSelect;
export type ResourceRow = typeof resources.$inferSelect;
export type ServiceResourceRow = typeof serviceResources.$inferSelect;
export type AppointmentRecurrenceRow = typeof appointmentRecurrences.$inferSelect;
export type AppointmentRow = typeof appointments.$inferSelect;
export type AppointmentItemRow = typeof appointmentItems.$inferSelect;
export type AppointmentWaitlistRow = typeof appointmentWaitlist.$inferSelect;
export type AppointmentChangeRequestRow = typeof appointmentChangeRequests.$inferSelect;
