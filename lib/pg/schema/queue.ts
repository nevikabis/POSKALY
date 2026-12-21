import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, money, table, timestamps } from "../columns";
import { employees } from "./hr";
import { users as staff } from "./identity";

import { locations } from "./catalog";
import { customers } from "./parties";

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const QUEUE_SERVICE_STATUSES = ["active", "paused", "archived"] as const;
export type QueueServiceStatus = (typeof QUEUE_SERVICE_STATUSES)[number];
export const QUEUE_COUNTER_STATUSES = ["open", "closed", "archived"] as const;
export type QueueCounterStatus = (typeof QUEUE_COUNTER_STATUSES)[number];
export const QUEUE_TICKET_STATUSES = ["waiting", "called", "serving", "served", "no_show", "transferred", "left"] as const;
export type QueueTicketStatus = (typeof QUEUE_TICKET_STATUSES)[number];
export const QUEUE_TICKET_SOURCES = ["kiosk", "page", "counter"] as const;
export type QueueTicketSource = (typeof QUEUE_TICKET_SOURCES)[number];



// ── Queue ────────────────────────────────────────────────────────────────────

export const queueBranchSettings = table(
  "queue_branch_settings",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    /** Numbers start again each day at this local time, `HH:MM`. */
    resetAt: varchar({ length: 5 }).notNull().default("00:00"),
    askPhone: boolean().notNull().default(false),
    printTickets: boolean().notNull().default(false),
    printerId: idRef(),
    ticketHeader: varchar({ length: 200 }),
    ticketFooter: varchar({ length: 200 }),
    speakNumbers: boolean().notNull().default(true),
    voiceLanguage: varchar({ length: 16 }),
    noShowMinutes: integer().notNull().default(3),
    maxRecalls: integer().notNull().default(2),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("queue_branch_settings_location_key").on(t.locationId),
    check("queue_branch_settings_reset_check", sql`${t.resetAt} ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'`),
    check("queue_branch_settings_calling_check", sql`${t.noShowMinutes} between 1 and 120 and ${t.maxRecalls} between 0 and 10`),
    foreignKey({ name: "queue_branch_settings_location_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const queueServices = table(
  "queue_services",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    /** One capital letter, unique among the branch's live services. */
    letter: varchar({ length: 1 }).notNull(),
    name: varchar({ length: 80 }).notNull(),
    avgMinutes: integer().notNull().default(5),
    colour: varchar({ length: 16 }),
    note: varchar({ length: 160 }),
    status: text().$type<QueueServiceStatus>().notNull().default("active"),
    position: integer().notNull().default(0),
    /** BT T2 Clinic (D-755): a doctor's own serial at this branch (one live service each); null for any other service. */
    employeeId: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("queue_services_letter_key").on(t.locationId, t.letter).where(sql`${t.status} <> 'archived'`),
    uniqueIndex("queue_services_employee_key").on(t.locationId, t.employeeId).where(sql`${t.employeeId} is not null and ${t.status} <> 'archived'`),
    index("queue_services_employee_idx").on(t.employeeId).where(sql`${t.employeeId} is not null`),
    foreignKey({ name: "queue_services_employee_fkey", columns: [t.employeeId], foreignColumns: [employees._id] }),
    index("queue_services_location_idx").on(t.locationId, t.position),
    check("queue_services_status_check", oneOf(t.status, QUEUE_SERVICE_STATUSES)),
    check("queue_services_letter_check", sql`${t.letter} ~ '^[A-Z]$'`),
    check("queue_services_minutes_check", sql`${t.avgMinutes} between 1 and 240`),
    foreignKey({ name: "queue_services_location_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const queueCounters = table(
  "queue_counters",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    name: varchar({ length: 80 }).notNull(),
    /** What the board shows ("3"). */
    boardLabel: varchar({ length: 8 }).notNull(),
    serviceIds: text().array().notNull().default(sql`'{}'::text[]`),
    status: text().$type<QueueCounterStatus>().notNull().default("closed"),
    /** Who is at the counter now (null: nobody). */
    staffId: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("queue_counters_location_idx").on(t.locationId),
    check("queue_counters_status_check", oneOf(t.status, QUEUE_COUNTER_STATUSES)),
    foreignKey({ name: "queue_counters_location_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "queue_counters_staff_fkey", columns: [t.staffId], foreignColumns: [staff.id] }),
  ],
);

export const queueTickets = table(
  "queue_tickets",
  {
    _id: idPk(),
    locationId: idRef().notNull(),
    serviceId: idRef().notNull(),
    /** The queue's day (the branch's reset time applied), `YYYY-MM-DD`. */
    businessDate: varchar({ length: 10 }).notNull(),
    seq: integer().notNull(),
    /** What the customer holds: "A-042". */
    label: varchar({ length: 12 }).notNull(),
    status: text().$type<QueueTicketStatus>().notNull().default("waiting"),
    source: text().$type<QueueTicketSource>().notNull().default("kiosk"),
    /** E.164, when the customer asked for a text. */
    phone: varchar({ length: 32 }),
    /** What the customer's phone page reads the ticket with (24 characters, unguessable). */
    publicToken: varchar({ length: 32 }).notNull(),
    counterId: idRef(),
    calledBy: idRef(),
    issuedAt: at().notNull(),
    /** When it joined its current waiting list: what the call orders by (a transferred ticket takes the head). */
    queuedAt: at().notNull(),
    calledAt: at(),
    servedAt: at(),
    closedAt: at(),
    recalls: integer().notNull().default(0),
    /** Set when the ticket was moved to another service (it keeps its number and takes the head of that list). */
    transferredFromServiceId: idRef(),
    /** BT T2 Clinic (D-755): the appointment whose check-in issued it: one token per appointment. */
    appointmentId: idRef(),
    /** Clinic port B (posmic CLN-B, D-942): the patient the desk named (an appointment's customer, or one picked when giving a walk-in a number). */
    customerId: idRef(),
    /** Clinic port B: a name typed at the desk for someone who is not a customer yet (a customer's own name is read live). */
    holderName: varchar({ length: 120 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("queue_tickets_number_key").on(t.serviceId, t.businessDate, t.seq),
    uniqueIndex("queue_tickets_public_token_key").on(t.publicToken),
    uniqueIndex("queue_tickets_appointment_key").on(t.appointmentId).where(sql`${t.appointmentId} is not null`),
    // The call: the oldest waiting ticket of a service at a branch.
    index("queue_tickets_waiting_idx").on(t.locationId, t.serviceId, t.queuedAt).where(sql`${t.status} = 'waiting'`),
    index("queue_tickets_counter_idx").on(t.counterId, t.status),
    index("queue_tickets_location_day_idx").on(t.locationId, t.businessDate, t.issuedAt),
    check("queue_tickets_status_check", oneOf(t.status, QUEUE_TICKET_STATUSES)),
    check("queue_tickets_source_check", oneOf(t.source, QUEUE_TICKET_SOURCES)),
    check("queue_tickets_seq_check", sql`${t.seq} between 1 and 9999 and ${t.recalls} >= 0`),
    foreignKey({ name: "queue_tickets_location_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "queue_tickets_service_fkey", columns: [t.serviceId], foreignColumns: [queueServices._id] }),
    foreignKey({ name: "queue_tickets_counter_fkey", columns: [t.counterId], foreignColumns: [queueCounters._id] }),
    foreignKey({ name: "queue_tickets_called_by_fkey", columns: [t.calledBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "queue_tickets_customer_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
  ],
);

// ── Branch QR ────────────────────────────────────────────────────────────────

