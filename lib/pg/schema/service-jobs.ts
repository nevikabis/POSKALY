import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, integer, jsonb, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { table, at, idPk, idRef, money, qty, timestamps } from "../columns";
import { locations, products } from "./catalog";
import { customers } from "./parties";
import { sales } from "./sales";
import { users as staff } from "./identity";

/**
 * Android v1 W13.T5 (needs-server jobs-module): service jobs, the work a shop takes in for a
 * customer (a repair, a wash, an alteration) and hands back at pickup. Not the pg-boss
 * `packages/jobs`: these are the business's own records.
 *
 * The till's way (Android v1): the deposit is a sale made first through POST /api/v1/pos/sales (`deposit`, part-paid, or paid in
 * full, or nothing paid yet) and the job only records its id (`deposit_sale_id`); a job taken in with no sale is paid at pickup
 * by an ordinary sale, recorded as `balance_sale_id`. A job holds one sale or the other, never both, and one sale belongs to one
 * job at most. Rows are never deleted.
 *
 * CG3 W3-T5 (G8.5 to G8.7, G2.8; SV14 to SV23): job cards and field service. The job grows item, fault and diagnosis fields, a
 * priority with a due time and an SLA breach flag, a technician, lines (parts and labour), timers, attachments, visits and
 * quotes by link. A deposit taken in the back office is a customer receipt left as the customer's advance (`deposit_receipt_id`,
 * as a restaurant booking's deposit is); hand over makes the one sale from the lines, applies that advance and moves the parts once
 * through the single stock writer (core `service-jobs/job-handover.ts`). `job_settings` holds the shop's defaults (SV22).
 */

/**
 * The stages grow from four to eight. A plain move goes forward in this order: received, diagnosing, awaiting_approval,
 * waiting_parts, in_progress, ready, collected. `cancelled` ends a job from any stage before collection. A revised quote may send
 * a job back from in_progress to awaiting_approval (job-quotes.ts): the one backward move; the till's PATCH stays forward only.
 */
export const SERVICE_JOB_STAGES = ["received", "diagnosing", "awaiting_approval", "waiting_parts", "in_progress", "ready", "collected", "cancelled"] as const;
export type ServiceJobStage = (typeof SERVICE_JOB_STAGES)[number];

export const JOB_PRIORITIES = ["normal", "high", "urgent"] as const;
export type JobPriority = (typeof JOB_PRIORITIES)[number];

export const JOB_OUTCOMES = ["repaired", "not_repaired"] as const;
export type JobOutcome = (typeof JOB_OUTCOMES)[number];

/** A drawn or typed signature as the kit's `SignatureValue` keeps it (png data URL, svg path, who and when). */
export interface JobSignatureJson {
  png: string;
  svgPath?: string;
  signerName?: string;
  signedAt: string;
  typed?: boolean;
}

const actorKind = () => text();
const list = (values: readonly string[]) => sql.raw(values.map((value) => `'${value}'`).join(", "));
const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${list(values)})`;

export const serviceJobs = table(
  "service_jobs",
  {
    _id: idPk(),
    /** J-000001: taken from the business's counter inside the job's transaction, unique per business. */
    number: varchar({ length: 40 }).notNull(),
    /** The branch that took the job in; its scope decides who sees it. */
    locationId: idRef().notNull(),
    /** Who to call when it is ready: a job always has one. */
    customerId: idRef().notNull(),
    /** The work, as the till shows it ("Screen repair × 1"); on a card the item and the complaint ("iPhone 13 · cracked screen"). */
    label: varchar({ length: 200 }).notNull(),
    stage: text().$type<ServiceJobStage>().notNull().default("received"),
    /** The work's price: the deposit sale's total when the job has one; else the lines' total (job-store.ts keeps it). */
    price: money().notNull(),
    /** The due time the customer was promised (the till's name for it). */
    pickupAt: at().notNull(),
    notes: text(),
    /** The sale made when the job was taken in (part-paid as a deposit, paid in full, or owing all). */
    depositSaleId: idRef(),
    /** A job taken in without a sale: the sale that paid for it at pickup; for a card job, the hand-over sale. */
    balanceSaleId: idRef(),
    /** Who took it in (the person at the till); the till shows them as the job's assignee. */
    createdBy: idRef().notNull(),
    actorKind: actorKind(),
    /** The creator's Idempotency-Key: the same key answers the same job. */
    requestKey: text(),
    stageChangedAt: at().notNull().defaultNow(),
    collectedAt: at(),

    // ── CG3 W3-T5 ──────────────────────────────────────────────────────────────
    /** Make and model ("iPhone 13"), when no sold item was named. */
    itemName: varchar({ length: 200 }),
    /** The product the customer bought here and brings back (a sold item), when found. */
    productId: idRef(),
    /** The sale that item was sold on (its warranty). */
    originSaleId: idRef(),
    serial: varchar({ length: 120 }),
    /** What was left with the job: ["Charger", "Case"]. */
    accessories: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    itemCondition: text(),
    complaint: text(),
    fault: text(),
    diagnosis: text(),
    priority: text().$type<JobPriority>().notNull().default("normal"),
    /** Intake plus the priority's service level (SV22), or typed. Null: no promise. */
    dueAt: at(),
    slaHours: integer(),
    /** Set once by the breach job (or the first read past due); the stage does not change (F8.8). */
    slaBreachedAt: at(),
    technicianId: idRef(),
    /** Work at the customer's place (visits). */
    isField: boolean().notNull().default(false),
    address: text(),
    /** The warranty claim the job answers (today's warranty claims). */
    warrantyClaimId: idRef(),
    /** The deposit taken in the back office: a posted customer receipt left as the customer's advance. */
    depositAmount: money().notNull().default(0),
    depositReceiptId: idRef(),
    /** Total of the quote the customer approved; a total above it needs a revised quote before hand over. */
    approvedTotal: money(),
    outcome: text().$type<JobOutcome>(),
    cancelReason: text(),
    cancelledAt: at(),
    cancelledBy: idRef(),
    /** The tracker's link: `/{handle}/job-quote/{token}` (SV21), also on the intake slip's QR. */
    trackToken: varchar({ length: 48 }),
    handedOverAt: at(),
    handoverWarrantyDays: integer(),
    handoverSignature: jsonb().$type<JobSignatureJson>(),
    handoverNote: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("service_jobs_number_key").on(t.number),
    // One job per sale, whichever way it pays for the job.
    uniqueIndex("service_jobs_deposit_sale_id_key").on(t.depositSaleId).where(sql`${t.depositSaleId} is not null`),
    uniqueIndex("service_jobs_balance_sale_id_key").on(t.balanceSaleId).where(sql`${t.balanceSaleId} is not null`),
    uniqueIndex("service_jobs_created_by_request_key_key").on(t.createdBy, t.requestKey).where(sql`${t.requestKey} is not null`),
    uniqueIndex("service_jobs_track_token_key").on(t.trackToken).where(sql`${t.trackToken} is not null`),
    index("service_jobs_location_stage_idx").on(t.locationId, t.stage, t._id),
    index("service_jobs_customer_idx").on(t.customerId),
    index("service_jobs_technician_idx").on(t.technicianId, t.stage),
    index("service_jobs_due_idx").on(t.dueAt).where(sql`${t.stage} not in ('collected', 'cancelled')`),
    check("service_jobs_stage_check", oneOf(t.stage, SERVICE_JOB_STAGES)),
    check("service_jobs_priority_check", oneOf(t.priority, JOB_PRIORITIES)),
    check("service_jobs_outcome_check", sql`${t.outcome} is null or ${t.outcome} in (${list(JOB_OUTCOMES)})`),
    check("service_jobs_price_check", sql`${t.price} >= 0 and ${t.depositAmount} >= 0`),
    check("service_jobs_one_sale_check", sql`${t.depositSaleId} is null or ${t.balanceSaleId} is null`),
    check("service_jobs_collected_check", sql`(${t.stage} = 'collected') = (${t.collectedAt} is not null)`),
    check("service_jobs_cancelled_check", sql`(${t.stage} = 'cancelled') = (${t.cancelledAt} is not null)`),
    check("service_jobs_actor_kind_check", sql`${t.actorKind} is null or ${t.actorKind} in ('member', 'operator', 'device', 'customer', 'api_key', 'webhook', 'system')`),
    foreignKey({ name: "service_jobs_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
    foreignKey({ name: "service_jobs_customer_id_fkey", columns: [t.customerId], foreignColumns: [customers._id] }),
    foreignKey({ name: "service_jobs_deposit_sale_id_fkey", columns: [t.depositSaleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "service_jobs_balance_sale_id_fkey", columns: [t.balanceSaleId], foreignColumns: [sales._id] }),
    foreignKey({ name: "service_jobs_created_by_fkey", columns: [t.createdBy], foreignColumns: [staff.id] }),
    foreignKey({ name: "service_jobs_technician_id_fkey", columns: [t.technicianId], foreignColumns: [staff.id] }),
    foreignKey({ name: "service_jobs_origin_sale_id_fkey", columns: [t.originSaleId], foreignColumns: [sales._id] }),
  ],
);

export const JOB_LINE_KINDS = ["part", "labour"] as const;
export type JobLineKind = (typeof JOB_LINE_KINDS)[number];

/** A line of a job: a part (leaves stock at hand over) or labour (hours or a service). */
export const jobLines = table(
  "job_lines",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    kind: text().$type<JobLineKind>().notNull(),
    /** A part's product, or the service product a labour line is sold as; null on free labour (a custom sale line). */
    productId: idRef(),
    variantId: idRef(),
    /** The part's name and SKU, or the labour text. */
    label: varchar({ length: 200 }).notNull(),
    /** Parts: units. Labour: hours (or 1 for a service). */
    qty: qty().notNull(),
    unitPrice: money().notNull(),
    position: integer().notNull().default(0),
    /** Added after the customer approved a quote: the job needs a revised quote when it raises the total. */
    afterApproval: boolean().notNull().default(false),
    addedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("job_lines_job_idx").on(t.jobId, t.position),
    check("job_lines_kind_check", oneOf(t.kind, JOB_LINE_KINDS)),
    check("job_lines_amounts_check", sql`${t.qty} > 0 and ${t.unitPrice} >= 0`),
    check("job_lines_part_product_check", sql`${t.kind} <> 'part' or ${t.productId} is not null`),
    foreignKey({ name: "job_lines_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
    foreignKey({ name: "job_lines_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

/** Time on a job: a running timer has no end. */
export const jobTimers = table(
  "job_timers",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    staffId: idRef().notNull(),
    startedAt: at().notNull(),
    endedAt: at(),
    note: text(),
    /** Set when "Add as labour" turned the time into a labour line. */
    billedLineId: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("job_timers_job_idx").on(t.jobId, t.startedAt),
    // One running timer per person.
    uniqueIndex("job_timers_running_key").on(t.staffId).where(sql`${t.endedAt} is null`),
    check("job_timers_order_check", sql`${t.endedAt} is null or ${t.endedAt} >= ${t.startedAt}`),
    foreignKey({ name: "job_timers_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
    foreignKey({ name: "job_timers_staff_id_fkey", columns: [t.staffId], foreignColumns: [staff.id] }),
  ],
);

export const JOB_ATTACHMENT_TAGS = ["before", "fault", "after", "proof"] as const;
export type JobAttachmentTag = (typeof JOB_ATTACHMENT_TAGS)[number];

/** A photo or file kept on a job (storage key; the page signs the link). */
export const jobAttachments = table(
  "job_attachments",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    visitId: idRef(),
    tag: text().$type<JobAttachmentTag>().notNull(),
    kind: text().$type<"image" | "file">().notNull().default("image"),
    storageKey: text().notNull(),
    name: varchar({ length: 200 }).notNull(),
    contentType: varchar({ length: 120 }),
    size: integer().notNull().default(0),
    addedBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("job_attachments_job_idx").on(t.jobId, t.tag),
    check("job_attachments_tag_check", oneOf(t.tag, JOB_ATTACHMENT_TAGS)),
    check("job_attachments_kind_check", sql`${t.kind} in ('image', 'file')`),
    foreignKey({ name: "job_attachments_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
  ],
);

export const JOB_VISIT_STATES = ["planned", "on_site", "done", "missed", "cancelled"] as const;
export type JobVisitState = (typeof JOB_VISIT_STATES)[number];

/** A field visit: a window, a technician, an address; checked in and out on the day (F9). */
export const jobVisits = table(
  "job_visits",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    startsAt: at().notNull(),
    endsAt: at().notNull(),
    technicianId: idRef(),
    address: text(),
    note: text(),
    status: text().$type<JobVisitState>().notNull().default("planned"),
    checkedInAt: at(),
    checkedOutAt: at(),
    /** Only when the shop allows it and the technician agreed. */
    checkInLat: text(),
    checkInLng: text(),
    signature: jsonb().$type<JobSignatureJson>(),
    /** The customer was told the window (SMS). */
    notifiedAt: at(),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    index("job_visits_job_idx").on(t.jobId, t.startsAt),
    index("job_visits_technician_idx").on(t.technicianId, t.startsAt),
    check("job_visits_status_check", oneOf(t.status, JOB_VISIT_STATES)),
    check("job_visits_window_check", sql`${t.endsAt} > ${t.startsAt}`),
    foreignKey({ name: "job_visits_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
    foreignKey({ name: "job_visits_technician_id_fkey", columns: [t.technicianId], foreignColumns: [staff.id] }),
  ],
);

export const JOB_QUOTE_STATES = ["draft", "sent", "viewed", "approved", "declined", "expired", "replaced"] as const;
export type JobQuoteState = (typeof JOB_QUOTE_STATES)[number];

/** One line of a quote as the customer saw it (a copy: later edits of the job's lines do not change a sent quote). */
export interface JobQuoteLineJson {
  kind: JobLineKind;
  label: string;
  qty: number;
  unitPrice: number;
  total: number;
}

/** A version of the quote: its lines and total, a token link, and the customer's answer with signature. */
export const jobQuotes = table(
  "job_quotes",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    version: integer().notNull(),
    status: text().$type<JobQuoteState>().notNull().default("draft"),
    /** The link `/{handle}/job-quote/{token}`; the same token follows the job after the answer (SV21 tracker). */
    token: varchar({ length: 48 }).notNull(),
    lines: jsonb().$type<JobQuoteLineJson[]>().notNull(),
    total: money().notNull(),
    validUntil: at(),
    /** "Pay Br 500.00 now to start"; 0: none. */
    depositRequired: money().notNull().default(0),
    note: text(),
    sentVia: jsonb().$type<string[]>().notNull().default(sql`'[]'::jsonb`),
    sentAt: at(),
    viewedAt: at(),
    answeredAt: at(),
    /** `link`, `in_person` or `phone`. */
    answeredVia: text(),
    signature: jsonb().$type<JobSignatureJson>(),
    signerName: varchar({ length: 160 }),
    /** By phone: who the staff spoke to and when. */
    answerNote: text(),
    declineReason: text(),
    createdBy: idRef(),
    answeredBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("job_quotes_version_key").on(t.jobId, t.version),
    uniqueIndex("job_quotes_token_key").on(t.token),
    // One live quote per job.
    uniqueIndex("job_quotes_live_key").on(t.jobId).where(sql`${t.status} in ('draft', 'sent', 'viewed')`),
    check("job_quotes_status_check", oneOf(t.status, JOB_QUOTE_STATES)),
    check("job_quotes_amounts_check", sql`${t.total} >= 0 and ${t.depositRequired} >= 0`),
    check("job_quotes_via_check", sql`${t.answeredVia} is null or ${t.answeredVia} in ('link', 'in_person', 'phone')`),
    foreignKey({ name: "job_quotes_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
  ],
);

/** The shop's job defaults (SV22): one row per business, made on first read. */
export const jobSettings = table(
  "job_settings",
  {
    _id: idPk(),
    normalHours: integer().notNull().default(48),
    highHours: integer().notNull().default(24),
    urgentHours: integer().notNull().default(8),
    quoteValidDays: integer().notNull().default(7),
    checkFee: money().notNull().default(0),
    onlineApproval: boolean().notNull().default(true),
    askSignature: boolean().notNull().default(false),
    /** 0: none. */
    defaultWarrantyDays: integer().notNull().default(0),
    terms: text(),
    printQr: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("job_settings_singleton_key").on(sql`(true)`),
    check("job_settings_hours_check", sql`${t.normalHours} between 1 and 2160 and ${t.highHours} between 1 and 2160 and ${t.urgentHours} between 1 and 2160`),
    check("job_settings_quote_check", sql`${t.quoteValidDays} between 1 and 365 and ${t.checkFee} >= 0 and ${t.defaultWarrantyDays} between 0 and 3650`),
  ],
);

export const JOB_EVENT_KINDS = ["intake", "stage", "assigned", "line", "quote_sent", "quote_answer", "payment", "message", "visit", "note", "handover", "cancelled", "edited"] as const;
export type JobEventKind = (typeof JOB_EVENT_KINDS)[number];

/** The job's history (SV16 History tab): append-only, one row per thing that happened. */
export const jobEvents = table(
  "job_events",
  {
    _id: idPk(),
    jobId: idRef().notNull(),
    kind: text().$type<JobEventKind>().notNull(),
    /** For `stage` events: the stage it became. */
    stage: text().$type<ServiceJobStage>(),
    text: text().notNull(),
    actorId: idRef(),
    actorName: varchar({ length: 160 }),
    /** `web`, `till`, `portal`, `system`. */
    channel: varchar({ length: 20 }),
    meta: jsonb().$type<Record<string, unknown>>(),
    at: at().notNull().defaultNow(),
  },
  (t) => [
    index("job_events_job_idx").on(t.jobId, t.at),
    check("job_events_kind_check", oneOf(t.kind, JOB_EVENT_KINDS)),
    foreignKey({ name: "job_events_job_id_fkey", columns: [t.jobId], foreignColumns: [serviceJobs._id] }),
  ],
);
