import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
  varchar,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { POSTED_STATUSES, type PostedStatus } from "../../accounting/money-methods";
import {
  ADVANCE_RECOVERY_MODES,
  ADVANCE_RECOVERY_SOURCES,
  ADVANCE_STATUSES,
  CHECKLIST_LISTS,
  COMMISSION_APPLIES_TO,
  COMMISSION_PERIODS,
  COMMISSION_RULE_KINDS,
  COMMISSION_SCOPES,
  EMPLOYEE_DOCUMENT_KINDS,
  EMPLOYEE_NOTE_KINDS,
  EMPLOYEE_STATUSES,
  EMPLOYMENT_TYPES,
  HR_COLOURS,
  LEAVE_ACCRUALS,
  LEAVE_LEDGER_KINDS,
  LEAVE_REQUEST_STATUSES,
  ONE_OFF_ITEM_STATUSES,
  PAY_FREQUENCIES,
  PAY_ITEM_CALCS,
  PAY_ITEM_SECTIONS,
  PAY_RUN_ITEM_KINDS,
  PAY_RUN_ITEM_SOURCES,
  PAY_RUN_LINE_STATUSES,
  PAY_RUN_KINDS,
  PAY_RUN_STATUSES,
  PAY_TYPES,
  PROBATION_STATUSES,
  ONE_OFF_ITEM_KINDS,
  APPROVAL_RULES,
  APPROVAL_STATUSES,
  APPROVAL_SUBJECT_KINDS,
  APPRAISAL_CYCLE_STATUSES,
  APPRAISAL_STATUSES,
  ATTENDANCE_WAIVER_KINDS,
  AVAILABILITY_KINDS,
  AVAILABILITY_STATUSES,
  BONUS_BASES,
  CANDIDATE_EVENT_KINDS,
  EXPENSE_CLAIM_PAY_VIA,
  EXPENSE_CLAIM_STATUSES,
  GRATUITY_LEDGER_KINDS,
  JOB_OPENING_STATUSES,
  LETTER_KINDS,
  OPEN_SHIFT_CLAIM_STATUSES,
  OPEN_SHIFT_STATUSES,
  PAY_CHANGE_BASES,
  PAY_CHANGE_STATUSES,
  PF_LEDGER_KINDS,
  TAX_DECLARATION_KINDS,
  TAX_YEAR_STATUSES,
  VARIABLE_PAY_BASES,
  VARIABLE_PAY_ENTRY_SOURCES,
  VARIABLE_PAY_ENTRY_STATUSES,
  type ApprovalRule,
  type ApprovalStatus,
  type ApprovalSubjectKind,
  type AppraisalCriterion,
  type AppraisalCycleStatus,
  type AppraisalScores,
  type AppraisalStatus,
  type AttendanceWaiverKind,
  type AvailabilityKind,
  type AvailabilityStatus,
  type BonusBasis,
  type CandidateEventKind,
  type ExpenseClaimPayVia,
  type ExpenseClaimStatus,
  type GratuityLedgerKind,
  type HrAppliesTo,
  type HrPrivateFile,
  type JobOpeningStatus,
  type LetterKind,
  type OneOffItemKind,
  type OpenShiftClaimStatus,
  type OpenShiftStatus,
  type PayChangeBasis,
  type PayChangeStatus,
  type PayRunKind,
  type PfLedgerKind,
  type ProbationStatus,
  type TaxDeclarationKind,
  type TaxYearRules,
  type TaxYearStatus,
  type VariablePayBasis,
  type VariablePayEntrySource,
  type VariablePayEntryStatus,
  SHIFT_STATUSES,
  SHIFT_SWAP_KINDS,
  SHIFT_SWAP_STATUSES,
  TIME_ENTRY_SOURCES,
  TIME_ENTRY_STATUSES,
  type AdvanceRecoveryMode,
  type AdvanceRecoverySource,
  type AdvanceStatus,
  type ChecklistList,
  type CommissionAppliesTo,
  type CommissionPeriod,
  type CommissionRuleKind,
  type CommissionScope,
  type EmployeeDocumentKind,
  type EmployeeNoteKind,
  type EmployeeStatus,
  type EmploymentType,
  type HrColour,
  type LeaveAccrual,
  type LeaveLedgerKind,
  type LeaveRequestDocument,
  type LeaveRequestStatus,
  type OneOffItemStatus,
  type PayFrequency,
  type PayItemCalc,
  type PayItemSection,
  type PayRunItemKind,
  type PayRunItemSource,
  type PayRunLineBank,
  type PayRunLineStatus,
  type PayRunStatus,
  type PayRunWarning,
  type PayTemplateItem,
  type PayType,
  type ShiftStatus,
  type ShiftSwapKind,
  type ShiftSwapStatus,
  type TimeEntrySource,
  type TimeEntryStatus,
} from "../../hr/hr-values";
import { at, cost, idPk, idRef, money, rate, table, timestamps } from "../columns";
import { expenses, ledgerAccounts } from "./accounting";
import { locations, registers } from "./catalog";
import { roles, users } from "./identity";

/**
 * The HR domain (docs/HRM_PLAN.md §4.1): employees and their files, the
 * roster, the time clock, leave and holidays, pay, commission, pay runs and
 * advances. Every table was made by the one `hrm` migration (§6.1); later
 * tabs fill them, none adds a table.
 *
 * An employee (`employees`) is not a login (D4): `user_id` links the two when
 * there is one, and a login removed leaves its HR file (SET NULL). Every other
 * HR table names the employee, not the user, so removing a login is never
 * blocked by the HR records of their work (lib/access/staff-records.ts
 * `OWN_ACCOUNT_TABLES` leaves out `employees`, `staff_commission_rates` and
 * `commission_rules`).
 *
 * "Who did it" is two columns, `<x>_by_user_id` and `<x>_by_name`, as in
 * ./accounting.ts. Where a row is that person's work (a shift published, a
 * leave decided, a pay run approved) the id is a foreign key to `users`, so
 * the rows count as their records and their login is suspended rather than
 * removed, as today. Where it is a signature on something else's record (a
 * note's author, who set a commission rate, who wrote a commission rule) it
 * is a plain id with no key: the name stays readable and removing that login
 * never touches the row, as with `users.sign_in_extension_granted_by_id`.
 *
 * Money is `money()`, a percent `rate()`, an instant `at()`, a business day a
 * `date` (read back as "YYYY-MM-DD"), leave days `numeric(6,2)` in half-day
 * steps. A `request_key` is `varchar(200)` with a partial unique index, as on
 * every other document that takes a retried request.
 *
 * Foreign keys are NO ACTION unless a comment says otherwise, so a branch, a
 * till or an account an HR row names cannot be deleted
 * (lib/locations/references.ts counts them by these keys).
 */

/** `column IN ('a', 'b')` for a CHECK constraint, from one of the value lists. */
function oneOf(column: AnyPgColumn, values: readonly string[]): SQL {
  return sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;
}

/** Leave days: half-day steps, as large as a few years. */
function leaveDays() {
  return numeric({ precision: 6, scale: 2, mode: "number" });
}

// ---------------------------------------------------------------------------
// The employee file (W1-A)

/** A department (P6): a short list, kept by hand. Names are unique ignoring case. */
export const hrDepartments = table(
  "hr_departments",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("hr_departments_name_key").on(sql`lower(${t.name})`)],
);

/**
 * One person who works for the business (D4, §4.2), with or without a login.
 * Every login has exactly one (`ensureEmployeeForUser`, lib/hr/employee-core.ts).
 * Name, phone and job title are kept here and on the login alike, written by
 * one path (`writePersonFields`, W1-A).
 *
 * Three tiers of data (P4): the work columns are `hr.view`'s; date of birth,
 * address and national id `hr.view_private`'s; bank and tax id
 * `hr.view_pay`'s. `employeeView` (W1-A) strips what a viewer may not see.
 *
 * The PIN columns are for an employee without a login only (P9): one with a
 * login clocks in with their register PIN (`users.pos_pin_*`).
 */
export const employees = table(
  "employees",
  {
    _id: idPk(),
    /** EMP-000001 (Settings → Numbering, P3); changeable, never shared. */
    code: varchar({ length: 40 }).notNull(),
    /** The login, when there is one; removing the login keeps this file. */
    userId: idRef().references((): AnyPgColumn => users.id, { name: "employees_user_id_fkey", onDelete: "set null" }),
    name: text().notNull(),
    legalGivenName: text(),
    legalFamilyName: text(),
    phone: text(),
    /** Only for an employee without a login; a login's email is on the login. */
    email: text(),
    jobTitle: text(),
    departmentId: idRef().references(() => hrDepartments._id, { name: "employees_department_id_fkey", onDelete: "set null" }),
    /** Who they report to (P6); never themselves, never round in a circle (checked by the service). */
    managerId: idRef().references((): AnyPgColumn => employees._id, { name: "employees_manager_id_fkey", onDelete: "set null" }),
    homeLocationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "employees_home_location_id_fkey" }),
    employmentType: text().$type<EmploymentType>().notNull().default("full_time"),
    status: text().$type<EmployeeStatus>().notNull().default("active"),
    hireDate: date().notNull(),
    endDate: date(),
    endReason: varchar({ length: 200 }),
    endNote: varchar({ length: 1000 }),
    payFrequency: text().$type<PayFrequency>().notNull().default("monthly"),
    /** The days they usually work, 0 = Sunday (P18); the default is Settings → HR's. */
    workDays: smallint().array().notNull().default([1, 2, 3, 4, 5]),
    /** Whether overtime is paid to them once Settings → HR switches it on (P15). */
    overtimeEligible: boolean().notNull().default(true),
    // The clock PIN of an employee without a login: scrypt hash and salt, as
    // users.pos_pin_*. All three of hash, salt and setAt or none of them.
    pinHash: text(),
    pinSalt: text(),
    pinSetAt: at(),
    pinFailedAttempts: integer().notNull().default(0),
    pinLockedUntil: at(),
    // Work data (hr.view).
    emergencyName: text(),
    emergencyPhone: text(),
    emergencyRelation: text(),
    // Private data (hr.view_private).
    dateOfBirth: date(),
    address: text(),
    nationalId: text(),
    // Pay data (hr.view_pay).
    bankAccountName: text(),
    bankName: text(),
    bankAccountNumber: text(),
    bankRouting: text(),
    taxId: text(),
    /** When the private and pay data were erased (P34); the name, number and history stay. */
    erasedAt: at(),
    // HRM2: probation (docs/HRM2_PLAN.md §4.10) and provident fund membership (§4.8).
    probationEndsOn: date(),
    probationStatus: text().$type<ProbationStatus>().notNull().default("none"),
    confirmedOn: date(),
    pfMemberFrom: date(),
    version: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("employees_code_key").on(t.code),
    uniqueIndex("employees_user_id_key").on(t.userId),
    index("employees_status_name_idx").on(t.status, t.name),
    index("employees_home_location_id_idx").on(t.homeLocationId),
    index("employees_department_id_idx").on(t.departmentId),
    index("employees_manager_id_idx").on(t.managerId),
    check("employees_employment_type_check", oneOf(t.employmentType, EMPLOYMENT_TYPES)),
    check("employees_status_check", oneOf(t.status, EMPLOYEE_STATUSES)),
    check("employees_pay_frequency_check", oneOf(t.payFrequency, PAY_FREQUENCIES)),
    check("employees_work_days_check", sql`${t.workDays} <@ array[0, 1, 2, 3, 4, 5, 6]::smallint[]`),
    check("employees_end_date_check", sql`${t.endDate} is null or ${t.endDate} >= ${t.hireDate}`),
    check("employees_ended_check", sql`${t.status} <> 'ended' or ${t.endDate} is not null`),
    check("employees_manager_check", sql`${t.managerId} is null or ${t.managerId} <> ${t._id}`),
    check(
      "employees_pin_check",
      sql`(${t.pinHash} is null) = (${t.pinSalt} is null) and (${t.pinHash} is null) = (${t.pinSetAt} is null)`,
    ),
    check("employees_pin_failed_attempts_check", sql`${t.pinFailedAttempts} >= 0`),
    check("employees_probation_status_check", oneOf(t.probationStatus, PROBATION_STATUSES)),
    // The notices job's "probation ends soon".
    index("employees_probation_ends_on_idx").on(t.probationEndsOn).where(sql`${t.probationStatus} in ('on_probation', 'extended')`),
  ],
);

/** The branches someone works at besides their home branch (P6). `position` keeps the saved order. */
export const employeeLocations = table(
  "employee_locations",
  {
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_locations_employee_id_fkey", onDelete: "cascade" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "employee_locations_location_id_fkey" }),
    position: integer().notNull(),
  },
  (t) => [primaryKey({ columns: [t.employeeId, t.locationId] }), index("employee_locations_location_id_idx").on(t.locationId)],
);

/**
 * A note on an HR file (P8): added, never edited or deleted (the erasure of
 * P34 aside). The Team page's Notes card reads and writes these too; the old
 * `users.note_entries` were copied here by the hrm_backfill migration.
 * `by_user_id` is a signature, not a key (see the file comment).
 */
export const employeeNotes = table(
  "employee_notes",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_notes_employee_id_fkey" }),
    kind: text().$type<EmployeeNoteKind>().notNull().default("note"),
    /** A review's score, 1–5. */
    rating: smallint(),
    body: varchar({ length: 2000 }).notNull(),
    byUserId: idRef(),
    byName: text().notNull(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("employee_notes_employee_id_created_at_idx").on(t.employeeId, t.createdAt.desc().nullsFirst(), t._id.desc().nullsFirst()),
    check("employee_notes_kind_check", oneOf(t.kind, EMPLOYEE_NOTE_KINDS)),
    check("employee_notes_rating_check", sql`${t.rating} is null or (${t.kind} = 'review' and ${t.rating} between 1 and 5)`),
  ],
);

/**
 * A document on an HR file (P7), in private storage under
 * `private/employee-documents/`, never the media library. A delete keeps the
 * row (`deleted_at`) for the activity log's sake and removes the file.
 */
export const employeeDocuments = table(
  "employee_documents",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_documents_employee_id_fkey" }),
    kind: text().$type<EmployeeDocumentKind>().notNull(),
    title: varchar({ length: 120 }).notNull(),
    fileKey: text().notNull(),
    fileName: varchar({ length: 255 }).notNull(),
    contentType: varchar({ length: 100 }).notNull(),
    size: integer().notNull(),
    expiresOn: date(),
    /** The expiry date the warning went out for (P7), so a new date warns again. */
    expiryWarnedFor: date(),
    uploadedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_documents_uploaded_by_user_id_fkey" }),
    uploadedByName: text(),
    createdAt: at().notNull().defaultNow(),
    deletedAt: at(),
  },
  (t) => [
    uniqueIndex("employee_documents_file_key_key").on(t.fileKey),
    index("employee_documents_employee_id_created_at_idx").on(t.employeeId, t.createdAt.desc().nullsFirst()),
    index("employee_documents_expires_on_idx").on(t.expiresOn).where(sql`${t.expiresOn} is not null and ${t.deletedAt} is null`),
    check("employee_documents_kind_check", oneOf(t.kind, EMPLOYEE_DOCUMENT_KINDS)),
    check("employee_documents_size_check", sql`${t.size} > 0`),
  ],
);

/** One step of someone's joining or leaving checklist (P33), copied from Settings → HR's list. */
export const employeeChecklistItems = table(
  "employee_checklist_items",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_checklist_items_employee_id_fkey", onDelete: "cascade" }),
    list: text().$type<ChecklistList>().notNull(),
    label: varchar({ length: 200 }).notNull(),
    position: integer().notNull().default(0),
    doneAt: at(),
    doneByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_checklist_items_done_by_user_id_fkey" }),
    doneByName: text(),
  },
  (t) => [
    index("employee_checklist_items_employee_id_list_idx").on(t.employeeId, t.list, t.position),
    check("employee_checklist_items_list_check", oneOf(t.list, CHECKLIST_LISTS)),
  ],
);

// ---------------------------------------------------------------------------
// The roster (W1-F, W3-A)

/** A shift template (P17): "Morning 08–16". Minutes of the day; an end at or before the start runs past midnight. */
export const hrShiftTemplates = table(
  "hr_shift_templates",
  {
    _id: idPk(),
    name: varchar({ length: 60 }).notNull(),
    startMinute: smallint().notNull(),
    endMinute: smallint().notNull(),
    breakMinutes: smallint().notNull().default(0),
    colour: text().$type<HrColour>().notNull().default("blue"),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check("hr_shift_templates_start_minute_check", sql`${t.startMinute} between 0 and 1439`),
    check("hr_shift_templates_end_minute_check", sql`${t.endMinute} between 0 and 1439`),
    check("hr_shift_templates_break_minutes_check", sql`${t.breakMinutes} between 0 and 720`),
    check("hr_shift_templates_colour_check", oneOf(t.colour, HR_COLOURS)),
  ],
);

/**
 * One shift of one employee at one branch (P17). `day` is the day it starts
 * on, on the branch's clock; the times are instants, so a night shift and a
 * daylight-saving change need nothing special.
 */
export const hrShifts = table(
  "hr_shifts",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "hr_shifts_location_id_fkey" }),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_shifts_employee_id_fkey" }),
    day: date().notNull(),
    startsAt: at().notNull(),
    endsAt: at().notNull(),
    breakMinutes: smallint().notNull().default(0),
    /** When the break starts (null: unplaced, it blocks no booking); inside the shift. */
    breakStartsAt: at(),
    templateId: idRef().references(() => hrShiftTemplates._id, { name: "hr_shifts_template_id_fkey", onDelete: "set null" }),
    label: varchar({ length: 60 }),
    note: varchar({ length: 500 }),
    status: text().$type<ShiftStatus>().notNull().default("draft"),
    publishedAt: at(),
    publishedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_shifts_published_by_user_id_fkey" }),
    publishedByName: text(),
    /** When the employee was last told of it (published, changed, cancelled). */
    notifiedAt: at(),
    version: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index("hr_shifts_location_id_day_idx").on(t.locationId, t.day),
    index("hr_shifts_employee_id_day_idx").on(t.employeeId, t.day),
    check("hr_shifts_status_check", oneOf(t.status, SHIFT_STATUSES)),
    check("hr_shifts_times_check", sql`${t.endsAt} > ${t.startsAt}`),
    check("hr_shifts_break_minutes_check", sql`${t.breakMinutes} between 0 and 720`),
    check("hr_shifts_break_starts_at_check", sql`${t.breakStartsAt} is null or (${t.breakStartsAt} >= ${t.startsAt} and ${t.breakStartsAt} < ${t.endsAt})`),
  ],
);

/** A shift handed to a colleague or traded for one of theirs (P19): the colleague accepts, a manager approves. */
export const hrShiftSwaps = table(
  "hr_shift_swaps",
  {
    _id: idPk(),
    shiftId: idRef()
      .notNull()
      .references(() => hrShifts._id, { name: "hr_shift_swaps_shift_id_fkey" }),
    fromEmployeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_shift_swaps_from_employee_id_fkey" }),
    toEmployeeId: idRef().references(() => employees._id, { name: "hr_shift_swaps_to_employee_id_fkey" }),
    kind: text().$type<ShiftSwapKind>().notNull(),
    /** A swap: the colleague's shift taken in exchange. */
    toShiftId: idRef().references(() => hrShifts._id, { name: "hr_shift_swaps_to_shift_id_fkey" }),
    status: text().$type<ShiftSwapStatus>().notNull().default("pending"),
    note: varchar({ length: 500 }),
    decidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_shift_swaps_decided_by_user_id_fkey" }),
    decidedByName: text(),
    decidedAt: at(),
    ...timestamps(),
  },
  (t) => [
    index("hr_shift_swaps_shift_id_idx").on(t.shiftId),
    index("hr_shift_swaps_status_created_at_idx").on(t.status, t.createdAt.desc().nullsFirst()),
    check("hr_shift_swaps_kind_check", oneOf(t.kind, SHIFT_SWAP_KINDS)),
    check("hr_shift_swaps_status_check", oneOf(t.status, SHIFT_SWAP_STATUSES)),
    check("hr_shift_swaps_to_shift_check", sql`(${t.kind} = 'swap') = (${t.toShiftId} is not null)`),
  ],
);

// ---------------------------------------------------------------------------
// The time clock (W1-B) and timesheets (W2-A)

/**
 * One stretch of work, clock in to clock out (§4.3). Written only by
 * `recordClockEvent` and the timesheet service (rule 5). One open entry per
 * employee (partial unique index). `day` is the day it started on, on the
 * branch's clock. An entry nobody clocked out of turns `missing_out` and
 * counts no hours until a manager fixes it (P12); `pay_run_id` locks it once a
 * pay run that paid it is approved (P16).
 */
export const hrTimeEntries = table(
  "hr_time_entries",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_time_entries_employee_id_fkey" }),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "hr_time_entries_location_id_fkey" }),
    registerId: idRef().references((): AnyPgColumn => registers._id, { name: "hr_time_entries_register_id_fkey" }),
    day: date().notNull(),
    clockInAt: at().notNull(),
    clockOutAt: at(),
    status: text().$type<TimeEntryStatus>().notNull().default("open"),
    inSource: text().$type<TimeEntrySource>().notNull().default("till"),
    outSource: text().$type<TimeEntrySource>(),
    /** Taken offline without a PIN (P11): not paid until the employee or a manager confirms it. */
    unconfirmed: boolean().notNull().default(false),
    confirmedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_time_entries_confirmed_by_user_id_fkey" }),
    confirmedByName: text(),
    confirmedAt: at(),
    /** The published shift it matched (§4.3 step 6). */
    shiftId: idRef().references(() => hrShifts._id, { name: "hr_time_entries_shift_id_fkey", onDelete: "set null" }),
    /** Who was signed in at the till (or the manager who typed it). */
    inByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_time_entries_in_by_user_id_fkey" }),
    inByName: text(),
    outByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_time_entries_out_by_user_id_fkey" }),
    outByName: text(),
    /** Changed by hand after it was recorded (P16). */
    edited: boolean().notNull().default(false),
    note: varchar({ length: 500 }),
    approvedAt: at(),
    approvedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_time_entries_approved_by_user_id_fkey" }),
    approvedByName: text(),
    payRunId: idRef().references((): AnyPgColumn => payRuns._id, { name: "hr_time_entries_pay_run_id_fkey" }),
    missingNotifiedAt: at(),
    inRequestKey: varchar({ length: 200 }),
    outRequestKey: varchar({ length: 200 }),
    version: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("hr_time_entries_open_key").on(t.employeeId).where(sql`${t.status} = 'open'`),
    uniqueIndex("hr_time_entries_in_request_key_key").on(t.inRequestKey).where(sql`${t.inRequestKey} is not null`),
    uniqueIndex("hr_time_entries_out_request_key_key").on(t.outRequestKey).where(sql`${t.outRequestKey} is not null`),
    index("hr_time_entries_employee_id_day_idx").on(t.employeeId, t.day),
    index("hr_time_entries_location_id_day_idx").on(t.locationId, t.day),
    index("hr_time_entries_pay_run_id_idx").on(t.payRunId).where(sql`${t.payRunId} is not null`),
    // The hourly job's open entries, and the offline entries still to confirm.
    index("hr_time_entries_open_clock_in_at_idx").on(t.clockInAt).where(sql`${t.status} = 'open'`),
    index("hr_time_entries_unconfirmed_idx").on(t.locationId).where(sql`${t.unconfirmed}`),
    check("hr_time_entries_status_check", oneOf(t.status, TIME_ENTRY_STATUSES)),
    check("hr_time_entries_in_source_check", oneOf(t.inSource, TIME_ENTRY_SOURCES)),
    check("hr_time_entries_out_source_check", oneOf(t.outSource, TIME_ENTRY_SOURCES)),
    check("hr_time_entries_clock_out_check", sql`${t.clockOutAt} is null or ${t.clockOutAt} >= ${t.clockInAt}`),
    check("hr_time_entries_closed_check", sql`(${t.status} = 'closed') = (${t.clockOutAt} is not null)`),
    check("hr_time_entries_out_check", sql`(${t.clockOutAt} is null) = (${t.outSource} is null)`),
  ],
);

/** A break within a time entry (P13). */
export const hrTimeBreaks = table(
  "hr_time_breaks",
  {
    _id: idPk(),
    timeEntryId: idRef()
      .notNull()
      .references(() => hrTimeEntries._id, { name: "hr_time_breaks_time_entry_id_fkey", onDelete: "cascade" }),
    startsAt: at().notNull(),
    endsAt: at(),
    source: text().$type<TimeEntrySource>().notNull().default("till"),
    startRequestKey: varchar({ length: 200 }),
    endRequestKey: varchar({ length: 200 }),
  },
  (t) => [
    index("hr_time_breaks_time_entry_id_idx").on(t.timeEntryId, t.startsAt),
    uniqueIndex("hr_time_breaks_start_request_key_key").on(t.startRequestKey).where(sql`${t.startRequestKey} is not null`),
    uniqueIndex("hr_time_breaks_end_request_key_key").on(t.endRequestKey).where(sql`${t.endRequestKey} is not null`),
    check("hr_time_breaks_source_check", oneOf(t.source, TIME_ENTRY_SOURCES)),
    check("hr_time_breaks_ends_at_check", sql`${t.endsAt} is null or ${t.endsAt} >= ${t.startsAt}`),
  ],
);

// ---------------------------------------------------------------------------
// Leave and holidays (W1-C)

/** A kind of leave (P20): how many days a year, how they come, what carries over. */
export const hrLeaveTypes = table(
  "hr_leave_types",
  {
    _id: idPk(),
    name: varchar({ length: 60 }).notNull(),
    paid: boolean().notNull().default(true),
    yearlyDays: leaveDays().notNull().default(0),
    accrual: text().$type<LeaveAccrual>().notNull().default("upfront"),
    /** The most days taken into the next leave year; null carries every day over. */
    carryOverMaxDays: leaveDays(),
    allowNegative: boolean().notNull().default(false),
    /** A request longer than this many days asks for a document; null never does. */
    documentAfterDays: smallint(),
    colour: text().$type<HrColour>().notNull().default("green"),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check("hr_leave_types_accrual_check", oneOf(t.accrual, LEAVE_ACCRUALS)),
    check("hr_leave_types_colour_check", oneOf(t.colour, HR_COLOURS)),
    check("hr_leave_types_yearly_days_check", sql`${t.yearlyDays} >= 0`),
    check("hr_leave_types_carry_over_check", sql`${t.carryOverMaxDays} is null or ${t.carryOverMaxDays} >= 0`),
    check("hr_leave_types_document_after_days_check", sql`${t.documentAfterDays} is null or ${t.documentAfterDays} >= 0`),
  ],
);

/** A request for leave (P21). `days` counts working days only, holidays left out. */
export const hrLeaveRequests = table(
  "hr_leave_requests",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_leave_requests_employee_id_fkey" }),
    leaveTypeId: idRef()
      .notNull()
      .references(() => hrLeaveTypes._id, { name: "hr_leave_requests_leave_type_id_fkey" }),
    fromDay: date().notNull(),
    toDay: date().notNull(),
    /** The first day is taken from midday. */
    startsHalf: boolean().notNull().default(false),
    /** The last day is taken until midday. */
    endsHalf: boolean().notNull().default(false),
    days: leaveDays().notNull(),
    reason: varchar({ length: 500 }),
    status: text().$type<LeaveRequestStatus>().notNull().default("pending"),
    document: jsonb().$type<LeaveRequestDocument>(),
    requestedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_leave_requests_requested_by_user_id_fkey" }),
    requestedByName: text(),
    decidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_leave_requests_decided_by_user_id_fkey" }),
    decidedByName: text(),
    decidedAt: at(),
    decisionNote: varchar({ length: 500 }),
    /** HRM2 approvals (§4.3): the step it waits at and how many it has; null while approvals are off. */
    approvalStep: smallint(),
    approvalSteps: smallint(),
    version: integer().notNull().default(0),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    index("hr_leave_requests_employee_id_from_day_idx").on(t.employeeId, t.fromDay),
    index("hr_leave_requests_status_from_day_idx").on(t.status, t.fromDay),
    uniqueIndex("hr_leave_requests_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("hr_leave_requests_status_check", oneOf(t.status, LEAVE_REQUEST_STATUSES)),
    check("hr_leave_requests_days_check", sql`${t.toDay} >= ${t.fromDay} and ${t.days} >= 0`),
  ],
);

/**
 * The leave ledger (P20): a balance is the sum of its lines, written only by
 * `postLeaveEntry` (rule 5). `entry_key` keeps a line from being written twice
 * (`grant:<employee>:<type>:<year>`, `taken:<request>`, `cancel:<request>`).
 */
export const hrLeaveLedger = table(
  "hr_leave_ledger",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_leave_ledger_employee_id_fkey" }),
    leaveTypeId: idRef()
      .notNull()
      .references(() => hrLeaveTypes._id, { name: "hr_leave_ledger_leave_type_id_fkey" }),
    /** The first day of the leave year the line belongs to. */
    leaveYear: date().notNull(),
    /** Plus or minus, in half days. */
    days: leaveDays().notNull(),
    kind: text().$type<LeaveLedgerKind>().notNull(),
    requestId: idRef().references(() => hrLeaveRequests._id, { name: "hr_leave_ledger_request_id_fkey" }),
    /** Leave paid out (`encash`): the payslip line that paid it. */
    payRunItemId: idRef().references((): AnyPgColumn => payRunItems._id, { name: "hr_leave_ledger_pay_run_item_id_fkey" }),
    note: varchar({ length: 500 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_leave_ledger_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
    entryKey: varchar({ length: 200 }).notNull(),
  },
  (t) => [
    uniqueIndex("hr_leave_ledger_entry_key_key").on(t.entryKey),
    index("hr_leave_ledger_employee_type_year_idx").on(t.employeeId, t.leaveTypeId, t.leaveYear),
    index("hr_leave_ledger_request_id_idx").on(t.requestId).where(sql`${t.requestId} is not null`),
    check("hr_leave_ledger_kind_check", oneOf(t.kind, LEAVE_LEDGER_KINDS)),
    check("hr_leave_ledger_half_days_check", sql`mod(${t.days} * 2, 1) = 0`),
  ],
);

/** A holiday (P22): for every branch (no branch) or one; at most one a day per branch. */
export const hrHolidays = table(
  "hr_holidays",
  {
    _id: idPk(),
    day: date().notNull(),
    name: varchar({ length: 80 }).notNull(),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "hr_holidays_location_id_fkey" }),
    paid: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [uniqueIndex("hr_holidays_day_location_key").on(t.day, sql`coalesce(${t.locationId}, '')`)],
);

// ---------------------------------------------------------------------------
// Pay structure (W1-D) and commission (W1-E)

/** A pay grade (P23): fills an employee's rate and lines; changing it later changes nobody's pay. */
export const payTemplates = table(
  "pay_templates",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    payType: text().$type<PayType>().notNull(),
    amount: money().notNull(),
    items: jsonb().$type<PayTemplateItem[]>().notNull().default([]),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check("pay_templates_pay_type_check", oneOf(t.payType, PAY_TYPES)),
    check("pay_templates_amount_check", sql`${t.amount} >= 0`),
  ],
);

/**
 * Someone's pay rate from a day on (P23). Never deleted: a new rate from a
 * later day replaces it, so an old pay run worked out again gives the same
 * pay. Without a rate nobody is in a pay run (§4.2).
 */
export const employeePayRates = table(
  "employee_pay_rates",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_pay_rates_employee_id_fkey" }),
    effectiveFrom: date().notNull(),
    payType: text().$type<PayType>().notNull(),
    amount: money().notNull(),
    /** One hour of overtime, multiplier included (P15); null works it out from the rate. */
    overtimeHourlyRate: money(),
    note: varchar({ length: 500 }),
    setByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_pay_rates_set_by_user_id_fkey" }),
    setByName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("employee_pay_rates_employee_id_effective_from_key").on(t.employeeId, t.effectiveFrom),
    check("employee_pay_rates_pay_type_check", oneOf(t.payType, PAY_TYPES)),
    check("employee_pay_rates_amount_check", sql`${t.amount} >= 0`),
    check("employee_pay_rates_overtime_check", sql`${t.overtimeHourlyRate} is null or ${t.overtimeHourlyRate} >= 0`),
  ],
);

/**
 * A recurring pay line (P23): an allowance, a deduction or the business's own
 * contribution, a fixed amount or a percent, between two days. `account_id`
 * is an earning's or a contribution's expense account, or a deduction's
 * liability; none is Settings → HR's or `payroll_liabilities`.
 */
export const employeePayItems = table(
  "employee_pay_items",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_pay_items_employee_id_fkey" }),
    section: text().$type<PayItemSection>().notNull(),
    name: varchar({ length: 80 }).notNull(),
    calc: text().$type<PayItemCalc>().notNull(),
    /** An amount (`fixed`) or a percent. */
    value: money().notNull(),
    prorate: boolean().notNull(),
    accountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "employee_pay_items_account_id_fkey" }),
    effectiveFrom: date().notNull(),
    effectiveTo: date(),
    position: integer().notNull().default(0),
    /** HRM2 Q18: counted as taxable income, and as part of the provident fund's base. */
    taxable: boolean().notNull().default(true),
    pfBase: boolean().notNull().default(false),
    ...timestamps(),
  },
  (t) => [
    index("employee_pay_items_employee_id_idx").on(t.employeeId, t.position),
    check("employee_pay_items_section_check", oneOf(t.section, PAY_ITEM_SECTIONS)),
    check("employee_pay_items_calc_check", oneOf(t.calc, PAY_ITEM_CALCS)),
    check("employee_pay_items_value_check", sql`${t.value} >= 0`),
    check("employee_pay_items_dates_check", sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`),
  ],
);

/** A one-off line for the next pay run: a bonus, a correction, leave paid out. */
export const employeeOneOffItems = table(
  "employee_one_off_items",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_one_off_items_employee_id_fkey" }),
    section: text().$type<PayItemSection>().notNull(),
    name: varchar({ length: 80 }).notNull(),
    /** A correction may be below zero. */
    amount: money().notNull(),
    accountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "employee_one_off_items_account_id_fkey" }),
    note: varchar({ length: 500 }),
    status: text().$type<OneOffItemStatus>().notNull().default("pending"),
    payRunItemId: idRef().references((): AnyPgColumn => payRunItems._id, { name: "employee_one_off_items_pay_run_item_id_fkey" }),
    /** HRM2: what made it (arrears, a claim paid back, a payout) and that record's id; `other` is typed by hand. */
    kind: text().$type<OneOffItemKind>().notNull().default("other"),
    sourceId: idRef(),
    /** HRM2 Q18: as on a recurring line. A claim paid back is never taxable. */
    taxable: boolean().notNull().default(true),
    pfBase: boolean().notNull().default(false),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_one_off_items_created_by_user_id_fkey" }),
    createdByName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("employee_one_off_items_employee_id_status_idx").on(t.employeeId, t.status),
    index("employee_one_off_items_kind_source_id_idx").on(t.kind, t.sourceId).where(sql`${t.sourceId} is not null`),
    check("employee_one_off_items_section_check", oneOf(t.section, PAY_ITEM_SECTIONS)),
    check("employee_one_off_items_status_check", oneOf(t.status, ONE_OFF_ITEM_STATUSES)),
    check("employee_one_off_items_kind_check", oneOf(t.kind, ONE_OFF_ITEM_KINDS)),
  ],
);

/**
 * A login's commission percent from a day on (P28 a): an old sale keeps the
 * rate of its own day. Works with HR switched off. `users.commission_rate`
 * still holds today's rate, written by the same path. A null rate is "none
 * from this day". `set_by_user_id` is a signature, not a key.
 */
export const staffCommissionRates = table(
  "staff_commission_rates",
  {
    userId: idRef()
      .notNull()
      .references((): AnyPgColumn => users.id, { name: "staff_commission_rates_user_id_fkey", onDelete: "cascade" }),
    effectiveFrom: date().notNull(),
    rate: rate(),
    setByUserId: idRef(),
    setByName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.effectiveFrom] }),
    check("staff_commission_rates_rate_check", sql`${t.rate} is null or ${t.rate} between 0 and 100`),
  ],
);

/**
 * A commission rule (P28 b): a percent on a category, a brand, a product or
 * everything, or a bonus for passing a target, for everyone, a role or one
 * login. The most specific match wins (product > brand > category > all, then
 * person > role > everyone). A rule for one login goes with that login
 * (CASCADE); `by_user_id` is a signature, not a key.
 */
export const commissionRules = table(
  "commission_rules",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    kind: text().$type<CommissionRuleKind>().notNull(),
    appliesTo: text().$type<CommissionAppliesTo>().notNull(),
    roleId: idRef().references((): AnyPgColumn => roles._id, { name: "commission_rules_role_id_fkey", onDelete: "cascade" }),
    userId: idRef().references((): AnyPgColumn => users.id, { name: "commission_rules_user_id_fkey", onDelete: "cascade" }),
    scope: text().$type<CommissionScope>().notNull().default("all"),
    /** The category, brand or product; none for `all`. */
    scopeId: idRef(),
    rate: rate(),
    period: text().$type<CommissionPeriod>(),
    /** Net sales to pass; null is the person's own monthly or weekly target. */
    threshold: money(),
    bonusAmount: money(),
    bonusRate: rate(),
    effectiveFrom: date().notNull(),
    effectiveTo: date(),
    isActive: boolean().notNull().default(true),
    byUserId: idRef(),
    byName: text(),
    ...timestamps(),
  },
  (t) => [
    index("commission_rules_active_idx").on(t.isActive, t.effectiveFrom),
    check("commission_rules_kind_check", oneOf(t.kind, COMMISSION_RULE_KINDS)),
    check("commission_rules_applies_to_check", oneOf(t.appliesTo, COMMISSION_APPLIES_TO)),
    check("commission_rules_scope_check", oneOf(t.scope, COMMISSION_SCOPES)),
    check("commission_rules_period_check", oneOf(t.period, COMMISSION_PERIODS)),
    check("commission_rules_role_check", sql`(${t.appliesTo} = 'role') = (${t.roleId} is not null)`),
    check("commission_rules_person_check", sql`(${t.appliesTo} = 'person') = (${t.userId} is not null)`),
    check("commission_rules_scope_id_check", sql`(${t.scope} = 'all') = (${t.scopeId} is null)`),
    check("commission_rules_rate_check", sql`${t.kind} <> 'rate' or ${t.rate} between 0 and 100`),
    check("commission_rules_bonus_check", sql`${t.kind} <> 'target_bonus' or ${t.period} is not null`),
    check("commission_rules_dates_check", sql`${t.effectiveTo} is null or ${t.effectiveTo} >= ${t.effectiveFrom}`),
  ],
);

// ---------------------------------------------------------------------------
// Pay runs (W2-B)

/**
 * A pay run (P24, P25): one frequency and one period, for every branch (no
 * branch) or one. Approved, it posts one journal per home branch (key
 * `pay_run:<id>:<location>`) and locks the time entries it paid.
 * `payment_seq` numbers its payments, as `loans.repayment_seq` does.
 */
export const payRuns = table(
  "pay_runs",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    frequency: text().$type<PayFrequency>().notNull(),
    periodStart: date().notNull(),
    periodEnd: date().notNull(),
    payDay: date().notNull(),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "pay_runs_location_id_fkey" }),
    status: text().$type<PayRunStatus>().notNull().default("draft"),
    gross: money().notNull().default(0),
    deductions: money().notNull().default(0),
    net: money().notNull().default(0),
    employerCost: money().notNull().default(0),
    paid: money().notNull().default(0),
    warnings: jsonb().$type<PayRunWarning[]>().notNull().default([]),
    paymentSeq: integer().notNull().default(0),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "pay_runs_created_by_user_id_fkey" }),
    createdByName: text(),
    approvedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "pay_runs_approved_by_user_id_fkey" }),
    approvedByName: text(),
    approvedAt: at(),
    voidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "pay_runs_voided_by_user_id_fkey" }),
    voidedByName: text(),
    voidedAt: at(),
    voidReason: varchar({ length: 500 }),
    /** HRM2: a monthly run or a festival bonus run (E2), its title, and the template a bonus came from. */
    kind: text().$type<PayRunKind>().notNull().default("regular"),
    title: varchar({ length: 120 }),
    bonusTemplateId: idRef().references((): AnyPgColumn => hrBonusTemplates._id, { name: "pay_runs_bonus_template_id_fkey", onDelete: "set null" }),
    /** HRM2 Q8: sent for review; Q9: approved by the one who made it, and why. */
    submittedAt: at(),
    submittedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "pay_runs_submitted_by_user_id_fkey" }),
    submittedByName: text(),
    selfApprovedReason: varchar({ length: 500 }),
    version: integer().notNull().default(0),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("pay_runs_number_key").on(t.number),
    index("pay_runs_period_idx").on(t.periodEnd.desc().nullsFirst(), t._id.desc().nullsFirst()),
    index("pay_runs_status_idx").on(t.status),
    uniqueIndex("pay_runs_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("pay_runs_frequency_check", oneOf(t.frequency, PAY_FREQUENCIES)),
    check("pay_runs_status_check", oneOf(t.status, PAY_RUN_STATUSES)),
    check("pay_runs_period_check", sql`${t.periodEnd} >= ${t.periodStart}`),
    check("pay_runs_paid_check", sql`${t.paid} >= 0`),
    check("pay_runs_payment_seq_check", sql`${t.paymentSeq} >= 0`),
    check("pay_runs_kind_check", oneOf(t.kind, PAY_RUN_KINDS)),
    index("pay_runs_kind_idx").on(t.kind),
  ],
);

/**
 * One person in a pay run, with what they were paid and the facts it was
 * worked from, kept as they were (name, code, job, department, bank at
 * approval). `period_key` is `<frequency>:<period_start>`: while a line is
 * `active` (its run not void) nobody is paid twice for one period (P24).
 */
export const payRunLines = table(
  "pay_run_lines",
  {
    _id: idPk(),
    payRunId: idRef()
      .notNull()
      .references(() => payRuns._id, { name: "pay_run_lines_pay_run_id_fkey", onDelete: "cascade" }),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "pay_run_lines_employee_id_fkey" }),
    position: integer().notNull().default(0),
    periodKey: text().notNull(),
    active: boolean().notNull().default(true),
    employeeName: text().notNull(),
    employeeCode: varchar({ length: 40 }).notNull(),
    jobTitle: text(),
    departmentName: text(),
    /** Their home branch: the journal this line posts in. */
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "pay_run_lines_location_id_fkey" }),
    payType: text().$type<PayType>().notNull(),
    baseAmount: money().notNull().default(0),
    daysInPeriod: leaveDays().notNull().default(0),
    daysPaid: leaveDays().notNull().default(0),
    workedMinutes: integer().notNull().default(0),
    overtimeMinutes: integer().notNull().default(0),
    holidayMinutes: integer().notNull().default(0),
    unpaidLeaveDays: leaveDays().notNull().default(0),
    absentDays: leaveDays().notNull().default(0),
    gross: money().notNull().default(0),
    deductions: money().notNull().default(0),
    net: money().notNull().default(0),
    employerCost: money().notNull().default(0),
    paid: money().notNull().default(0),
    status: text().$type<PayRunLineStatus>().notNull().default("unpaid"),
    bank: jsonb().$type<PayRunLineBank>(),
    warnings: jsonb().$type<PayRunWarning[]>().notNull().default([]),
    payslipSentAt: at(),
  },
  (t) => [
    index("pay_run_lines_pay_run_id_idx").on(t.payRunId, t.position),
    index("pay_run_lines_employee_id_idx").on(t.employeeId),
    uniqueIndex("pay_run_lines_employee_period_key").on(t.employeeId, t.periodKey).where(sql`${t.active}`),
    check("pay_run_lines_pay_type_check", oneOf(t.payType, PAY_TYPES)),
    check("pay_run_lines_status_check", oneOf(t.status, PAY_RUN_LINE_STATUSES)),
    check("pay_run_lines_paid_check", sql`${t.paid} >= 0`),
  ],
);

/** One line of a payslip (§4.7): earnings, deductions and the business's own contributions. */
export const payRunItems = table(
  "pay_run_items",
  {
    _id: idPk(),
    payRunLineId: idRef()
      .notNull()
      .references(() => payRunLines._id, { name: "pay_run_items_pay_run_line_id_fkey", onDelete: "cascade" }),
    section: text().$type<PayItemSection>().notNull(),
    kind: text().$type<PayRunItemKind>().notNull(),
    name: varchar({ length: 120 }).notNull(),
    /** Hours or days, when the line counts some. */
    quantity: numeric({ precision: 12, scale: 4, mode: "number" }),
    rate: cost(),
    amount: money().notNull(),
    accountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "pay_run_items_account_id_fkey" }),
    advanceId: idRef().references((): AnyPgColumn => employeeAdvances._id, { name: "pay_run_items_advance_id_fkey" }),
    oneOffId: idRef().references((): AnyPgColumn => employeeOneOffItems._id, { name: "pay_run_items_one_off_id_fkey" }),
    source: text().$type<PayRunItemSource>().notNull().default("auto"),
    position: integer().notNull().default(0),
  },
  (t) => [
    index("pay_run_items_pay_run_line_id_idx").on(t.payRunLineId, t.position),
    index("pay_run_items_advance_id_idx").on(t.advanceId).where(sql`${t.advanceId} is not null`),
    check("pay_run_items_section_check", oneOf(t.section, PAY_ITEM_SECTIONS)),
    check("pay_run_items_kind_check", oneOf(t.kind, PAY_RUN_ITEM_KINDS)),
    check("pay_run_items_source_check", oneOf(t.source, PAY_RUN_ITEM_SOURCES)),
  ],
);

/** A payment of one person's net pay (P25): party `employee`, journal key `pay_run_payment:<id>`. */
export const payRunPayments = table(
  "pay_run_payments",
  {
    _id: idPk(),
    payRunId: idRef()
      .notNull()
      .references(() => payRuns._id, { name: "pay_run_payments_pay_run_id_fkey" }),
    payRunLineId: idRef()
      .notNull()
      .references(() => payRunLines._id, { name: "pay_run_payments_pay_run_line_id_fkey" }),
    /** Taken from `pay_runs.payment_seq`, so it never repeats within the run. */
    seq: integer().notNull(),
    day: date().notNull(),
    amount: money().notNull(),
    accountId: idRef()
      .notNull()
      .references((): AnyPgColumn => ledgerAccounts._id, { name: "pay_run_payments_account_id_fkey" }),
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "pay_run_payments_account_location_id_fkey" }),
    reference: varchar({ length: 120 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "pay_run_payments_reversed_by_user_id_fkey" }),
    reversedByName: text(),
    reversalReason: varchar({ length: 500 }),
    requestKey: varchar({ length: 200 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "pay_run_payments_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("pay_run_payments_pay_run_id_seq_key").on(t.payRunId, t.seq),
    index("pay_run_payments_pay_run_line_id_idx").on(t.payRunLineId),
    uniqueIndex("pay_run_payments_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("pay_run_payments_seq_check", sql`${t.seq} >= 1`),
    check("pay_run_payments_amount_check", sql`${t.amount} > 0`),
    check("pay_run_payments_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

/**
 * Money paid out of the payroll deductions owed (a pension fund, the tax
 * authority), journal key `payroll_liability_payment:<id>`. `liability_account_id`
 * is the account it lowers; none is `payroll_liabilities`.
 */
export const payrollLiabilityPayments = table(
  "payroll_liability_payments",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    day: date().notNull(),
    amount: money().notNull(),
    accountId: idRef()
      .notNull()
      .references((): AnyPgColumn => ledgerAccounts._id, { name: "payroll_liability_payments_account_id_fkey" }),
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "payroll_liability_payments_account_location_id_fkey" }),
    liabilityAccountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "payroll_liability_payments_liability_account_id_fkey" }),
    reference: varchar({ length: 120 }),
    note: varchar({ length: 1000 }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "payroll_liability_payments_reversed_by_user_id_fkey" }),
    reversedByName: text(),
    reversalReason: varchar({ length: 500 }),
    requestKey: varchar({ length: 200 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "payroll_liability_payments_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("payroll_liability_payments_number_key").on(t.number),
    index("payroll_liability_payments_day_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    uniqueIndex("payroll_liability_payments_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("payroll_liability_payments_amount_check", sql`${t.amount} > 0`),
    check("payroll_liability_payments_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

// ---------------------------------------------------------------------------
// Advances (W1-D)

/**
 * Money given to an employee ahead of their pay (P27), as a loan is
 * (lib/accounting/owner-loans.ts): `recovered` and `written_off` move with
 * each recovery and its reversal, `repayment_seq` numbers the recoveries.
 */
export const employeeAdvances = table(
  "employee_advances",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_advances_employee_id_fkey" }),
    day: date().notNull(),
    amount: money().notNull(),
    /** Where the money came from: cash, bank or Cash in transit (a till's cash out). */
    paidAccountId: idRef()
      .notNull()
      .references((): AnyPgColumn => ledgerAccounts._id, { name: "employee_advances_paid_account_id_fkey" }),
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "employee_advances_account_location_id_fkey" }),
    recovery: text().$type<AdvanceRecoveryMode>().notNull(),
    perRunAmount: money(),
    recovered: money().notNull().default(0),
    writtenOff: money().notNull().default(0),
    repaymentSeq: integer().notNull().default(0),
    status: text().$type<AdvanceStatus>().notNull().default("open"),
    note: varchar({ length: 1000 }),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_advances_reversed_by_user_id_fkey" }),
    reversedByName: text(),
    reversalReason: varchar({ length: 500 }),
    requestKey: varchar({ length: 200 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_advances_by_user_id_fkey" }),
    byName: text(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("employee_advances_number_key").on(t.number),
    index("employee_advances_employee_id_status_idx").on(t.employeeId, t.status),
    index("employee_advances_day_idx").on(t.day.desc().nullsFirst(), t._id.desc().nullsFirst()),
    uniqueIndex("employee_advances_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("employee_advances_amount_check", sql`${t.amount} > 0`),
    check("employee_advances_recovery_check", oneOf(t.recovery, ADVANCE_RECOVERY_MODES)),
    check("employee_advances_per_run_check", sql`${t.recovery} <> 'per_run' or ${t.perRunAmount} > 0`),
    check("employee_advances_status_check", oneOf(t.status, ADVANCE_STATUSES)),
    check("employee_advances_recovered_check", sql`${t.recovered} >= 0 and ${t.writtenOff} >= 0 and ${t.recovered} + ${t.writtenOff} <= ${t.amount}`),
    check("employee_advances_repayment_seq_check", sql`${t.repaymentSeq} >= 0`),
  ],
);

/** One recovery of an advance: from a pay run, paid back in cash, or written off. `seq` is 1, 2, 3… within it. */
export const employeeAdvanceRecoveries = table(
  "employee_advance_recoveries",
  {
    _id: idPk(),
    advanceId: idRef()
      .notNull()
      .references(() => employeeAdvances._id, { name: "employee_advance_recoveries_advance_id_fkey", onDelete: "cascade" }),
    seq: integer().notNull(),
    source: text().$type<AdvanceRecoverySource>().notNull(),
    payRunItemId: idRef().references((): AnyPgColumn => payRunItems._id, { name: "employee_advance_recoveries_pay_run_item_id_fkey" }),
    amount: money().notNull(),
    day: date().notNull(),
    /** Paid back in cash: the money account it went into. */
    accountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "employee_advance_recoveries_account_id_fkey" }),
    accountLocationId: idRef().references((): AnyPgColumn => locations._id, { name: "employee_advance_recoveries_account_location_id_fkey" }),
    status: text().$type<PostedStatus>().notNull().default("posted"),
    reversedAt: at(),
    reversedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_advance_recoveries_reversed_by_user_id_fkey" }),
    reversedByName: text(),
    reversalReason: varchar({ length: 500 }),
    requestKey: varchar({ length: 200 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_advance_recoveries_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("employee_advance_recoveries_advance_id_seq_key").on(t.advanceId, t.seq),
    uniqueIndex("employee_advance_recoveries_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    check("employee_advance_recoveries_seq_check", sql`${t.seq} >= 1`),
    check("employee_advance_recoveries_amount_check", sql`${t.amount} > 0`),
    check("employee_advance_recoveries_source_check", oneOf(t.source, ADVANCE_RECOVERY_SOURCES)),
    check("employee_advance_recoveries_status_check", oneOf(t.status, POSTED_STATUSES)),
  ],
);

// ===========================================================================
// HRM2 (docs/HRM2_PLAN.md §4.1): every table below was made by the one `hrm2`
// migration (Q2); the Wave 1–3 tabs fill them, none adds a table. Each
// feature is off until Settings → HR switches it on (E6), and switching it off
// keeps its rows. The conventions of the file comment above hold here too.

// ---------------------------------------------------------------------------
// Approvals (W1-A, §4.3)

/**
 * One step of an approval (Q4): a leave request, a pay run, a pay change or an
 * expense claim, written only by lib/hr/approvals.ts. `subject_id` names the
 * subject's own table by `subject_kind`, so it carries no key. A step is
 * `waiting` until the ones before it are done, then `pending`. One live row a
 * step: a chain sent back and sent again cancels the old rows and makes new ones.
 */
export const hrApprovals = table(
  "hr_approvals",
  {
    _id: idPk(),
    subjectKind: text().$type<ApprovalSubjectKind>().notNull(),
    subjectId: idRef().notNull(),
    step: smallint().notNull(),
    rule: text().$type<ApprovalRule>().notNull(),
    /** The key that decides this step (`permission` rule). */
    permission: varchar({ length: 80 }),
    /** The manager of record who decides it (`manager_of_record` rule, Q5). */
    assigneeEmployeeId: idRef().references(() => employees._id, { name: "hr_approvals_assignee_employee_id_fkey" }),
    status: text().$type<ApprovalStatus>().notNull().default("waiting"),
    decidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_approvals_decided_by_user_id_fkey" }),
    decidedByName: text(),
    decidedAt: at(),
    note: varchar({ length: 500 }),
    /** Why a step was passed over (Q6): no manager, the manager asked for it, no login, employment ended. */
    skipReason: varchar({ length: 200 }),
    /** When the reminder is due (Q7), and when the step went to the next step's people. */
    remindAt: at(),
    escalatedAt: at(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("hr_approvals_subject_step_key").on(t.subjectKind, t.subjectId, t.step).where(sql`${t.status} <> 'cancelled'`),
    index("hr_approvals_subject_idx").on(t.subjectKind, t.subjectId),
    index("hr_approvals_pending_idx").on(t.remindAt).where(sql`${t.status} = 'pending'`),
    index("hr_approvals_assignee_employee_id_idx").on(t.assigneeEmployeeId).where(sql`${t.assigneeEmployeeId} is not null`),
    check("hr_approvals_subject_kind_check", oneOf(t.subjectKind, APPROVAL_SUBJECT_KINDS)),
    check("hr_approvals_rule_check", oneOf(t.rule, APPROVAL_RULES)),
    check("hr_approvals_status_check", oneOf(t.status, APPROVAL_STATUSES)),
    check("hr_approvals_step_check", sql`${t.step} >= 1`),
    check("hr_approvals_permission_check", sql`${t.rule} <> 'permission' or ${t.permission} is not null`),
  ],
);

// ---------------------------------------------------------------------------
// Late rule and variable pay (W1-B, §4.4, §4.6)

/**
 * A day forgiven (Q13): late, gone early or absent, with the reason. The time
 * entries never change (P12); a forgiven day is left out of the late and the
 * absence deductions, and the reports still show it, marked.
 */
export const hrAttendanceWaivers = table(
  "hr_attendance_waivers",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_attendance_waivers_employee_id_fkey" }),
    day: date().notNull(),
    kind: text().$type<AttendanceWaiverKind>().notNull(),
    reason: varchar({ length: 500 }).notNull(),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_attendance_waivers_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hr_attendance_waivers_employee_day_kind_key").on(t.employeeId, t.day, t.kind),
    check("hr_attendance_waivers_kind_check", oneOf(t.kind, ATTENDANCE_WAIVER_KINDS)),
  ],
);

/** A kind of variable pay (Q16): tiffin by the day present, a night shift allowance, a share of the service charge. */
export const hrVariablePayTypes = table(
  "hr_variable_pay_types",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    section: text().$type<PayItemSection>().notNull().default("earning"),
    basis: text().$type<VariablePayBasis>().notNull(),
    /** Money a day, a shift or an hour; a `manual` type may have none. */
    rate: money(),
    /** The shift label a `per_shift_label` type counts ("Night"). */
    shiftLabel: varchar({ length: 60 }),
    accountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "hr_variable_pay_types_account_id_fkey" }),
    taxable: boolean().notNull().default(true),
    pfBase: boolean().notNull().default(false),
    appliesTo: jsonb().$type<HrAppliesTo>().notNull().default({ everyone: true }),
    position: integer().notNull().default(0),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check("hr_variable_pay_types_section_check", sql`${t.section} in ('earning', 'deduction')`),
    check("hr_variable_pay_types_basis_check", oneOf(t.basis, VARIABLE_PAY_BASES)),
    check("hr_variable_pay_types_rate_check", sql`${t.rate} is null or ${t.rate} >= 0`),
    check("hr_variable_pay_types_shift_label_check", sql`${t.basis} <> 'per_shift_label' or ${t.shiftLabel} is not null`),
  ],
);

/**
 * A variable pay amount given by hand or by CSV, waiting for the next pay run
 * (`pending`), taken into one (`applied`, with the payslip line), or back to
 * pending when that run is voided, as a one-off line is.
 */
export const hrVariablePayEntries = table(
  "hr_variable_pay_entries",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_variable_pay_entries_employee_id_fkey" }),
    typeId: idRef()
      .notNull()
      .references(() => hrVariablePayTypes._id, { name: "hr_variable_pay_entries_type_id_fkey" }),
    day: date().notNull(),
    quantity: numeric({ precision: 12, scale: 4, mode: "number" }),
    amount: money().notNull(),
    note: varchar({ length: 500 }),
    status: text().$type<VariablePayEntryStatus>().notNull().default("pending"),
    payRunItemId: idRef().references((): AnyPgColumn => payRunItems._id, { name: "hr_variable_pay_entries_pay_run_item_id_fkey" }),
    source: text().$type<VariablePayEntrySource>().notNull().default("manual"),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_variable_pay_entries_created_by_user_id_fkey" }),
    createdByName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("hr_variable_pay_entries_employee_id_status_idx").on(t.employeeId, t.status, t.day),
    index("hr_variable_pay_entries_type_id_idx").on(t.typeId),
    check("hr_variable_pay_entries_status_check", oneOf(t.status, VARIABLE_PAY_ENTRY_STATUSES)),
    check("hr_variable_pay_entries_source_check", oneOf(t.source, VARIABLE_PAY_ENTRY_SOURCES)),
  ],
);

// ---------------------------------------------------------------------------
// Bonus (W1-C, §4.5)

/** A festival bonus as the owner words it (E1: none ships): how much, and who qualifies. */
export const hrBonusTemplates = table(
  "hr_bonus_templates",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    basis: text().$type<BonusBasis>().notNull(),
    /** A percent, or money for `fixed`. */
    value: money().notNull(),
    minServiceMonths: smallint().notNull().default(0),
    prorateByService: boolean().notNull().default(false),
    includeProbation: boolean().notNull().default(false),
    /** Empty: every employment type. */
    employmentTypes: text().array().$type<EmploymentType[]>().notNull().default([]),
    appliesTo: jsonb().$type<HrAppliesTo>().notNull().default({ everyone: true }),
    recoverAdvances: boolean().notNull().default(false),
    accountId: idRef().references((): AnyPgColumn => ledgerAccounts._id, { name: "hr_bonus_templates_account_id_fkey" }),
    taxable: boolean().notNull().default(true),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [
    check("hr_bonus_templates_basis_check", oneOf(t.basis, BONUS_BASES)),
    check("hr_bonus_templates_value_check", sql`${t.value} >= 0`),
    check("hr_bonus_templates_min_service_check", sql`${t.minServiceMonths} >= 0`),
    check(
      "hr_bonus_templates_employment_types_check",
      sql`${t.employmentTypes} <@ array[${sql.raw(EMPLOYMENT_TYPES.map((value) => `'${value}'`).join(", "))}]::text[]`,
    ),
  ],
);

// ---------------------------------------------------------------------------
// Income tax (W1-D, §4.7)

/** A tax year with the owner's slabs and rules (E1). One at a time is `active`; an import always arrives as `draft`. */
export const hrTaxYears = table(
  "hr_tax_years",
  {
    _id: idPk(),
    name: varchar({ length: 80 }).notNull(),
    fromDay: date().notNull(),
    toDay: date().notNull(),
    status: text().$type<TaxYearStatus>().notNull().default("draft"),
    rules: jsonb().$type<TaxYearRules>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("hr_tax_years_active_key").on(t.status).where(sql`${t.status} = 'active'`),
    check("hr_tax_years_status_check", oneOf(t.status, TAX_YEAR_STATUSES)),
    check("hr_tax_years_days_check", sql`${t.toDay} >= ${t.fromDay}`),
  ],
);

/** One slab of a tax year: income up to `up_to` (none on the last) taxed at `rate` percent. */
export const hrTaxSlabs = table(
  "hr_tax_slabs",
  {
    _id: idPk(),
    taxYearId: idRef()
      .notNull()
      .references(() => hrTaxYears._id, { name: "hr_tax_slabs_tax_year_id_fkey", onDelete: "cascade" }),
    position: smallint().notNull(),
    upTo: money(),
    rate: rate().notNull(),
  },
  (t) => [
    uniqueIndex("hr_tax_slabs_tax_year_id_position_key").on(t.taxYearId, t.position),
    check("hr_tax_slabs_rate_check", sql`${t.rate} between 0 and 100`),
    check("hr_tax_slabs_up_to_check", sql`${t.upTo} is null or ${t.upTo} > 0`),
  ],
);

/** What an employee declares for a tax year: an investment, other income, an exemption (pay data, `hr.view_pay`). */
export const employeeTaxDeclarations = table(
  "employee_tax_declarations",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_tax_declarations_employee_id_fkey" }),
    taxYearId: idRef()
      .notNull()
      .references(() => hrTaxYears._id, { name: "employee_tax_declarations_tax_year_id_fkey" }),
    kind: text().$type<TaxDeclarationKind>().notNull(),
    name: varchar({ length: 120 }).notNull(),
    amount: money().notNull(),
    documentId: idRef().references(() => employeeDocuments._id, { name: "employee_tax_declarations_document_id_fkey", onDelete: "set null" }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_tax_declarations_by_user_id_fkey" }),
    byName: text(),
    ...timestamps(),
  },
  (t) => [
    index("employee_tax_declarations_employee_year_idx").on(t.employeeId, t.taxYearId),
    check("employee_tax_declarations_kind_check", oneOf(t.kind, TAX_DECLARATION_KINDS)),
    check("employee_tax_declarations_amount_check", sql`${t.amount} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Provident fund and gratuity (W1-E, §4.8, §4.9)

/**
 * The provident fund ledger (Q19): a balance is the sum of its signed lines.
 * `entry_key` keeps a line from being written twice (`pf:<pay run item>`, and
 * its reversal on a void).
 */
export const employeePfLedger = table(
  "employee_pf_ledger",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_pf_ledger_employee_id_fkey" }),
    day: date().notNull(),
    kind: text().$type<PfLedgerKind>().notNull(),
    amount: money().notNull(),
    payRunItemId: idRef().references((): AnyPgColumn => payRunItems._id, { name: "employee_pf_ledger_pay_run_item_id_fkey" }),
    note: varchar({ length: 500 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_pf_ledger_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
    entryKey: varchar({ length: 200 }).notNull(),
  },
  (t) => [
    uniqueIndex("employee_pf_ledger_entry_key_key").on(t.entryKey),
    index("employee_pf_ledger_employee_id_day_idx").on(t.employeeId, t.day),
    check("employee_pf_ledger_kind_check", oneOf(t.kind, PF_LEDGER_KINDS)),
  ],
);

/** The gratuity ledger (Q20): monthly provisions (when switched on), the payout, reversals and an opening balance. */
export const employeeGratuityLedger = table(
  "employee_gratuity_ledger",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_gratuity_ledger_employee_id_fkey" }),
    day: date().notNull(),
    kind: text().$type<GratuityLedgerKind>().notNull(),
    amount: money().notNull(),
    payRunItemId: idRef().references((): AnyPgColumn => payRunItems._id, { name: "employee_gratuity_ledger_pay_run_item_id_fkey" }),
    note: varchar({ length: 500 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_gratuity_ledger_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
    entryKey: varchar({ length: 200 }).notNull(),
  },
  (t) => [
    uniqueIndex("employee_gratuity_ledger_entry_key_key").on(t.entryKey),
    index("employee_gratuity_ledger_employee_id_day_idx").on(t.employeeId, t.day),
    check("employee_gratuity_ledger_kind_check", oneOf(t.kind, GRATUITY_LEDGER_KINDS)),
  ],
);

// ---------------------------------------------------------------------------
// Pay changes (W2-A, §4.11)

/** Raises for many people at once: a percent or an amount from a day on. */
export const hrPayChangeBatches = table(
  "hr_pay_change_batches",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    effectiveFrom: date().notNull(),
    basis: text().$type<PayChangeBasis>().notNull(),
    value: money().notNull(),
    status: text().$type<PayChangeStatus>().notNull().default("draft"),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_pay_change_batches_created_by_user_id_fkey" }),
    createdByName: text(),
    ...timestamps(),
  },
  (t) => [
    check("hr_pay_change_batches_basis_check", oneOf(t.basis, PAY_CHANGE_BASES)),
    check("hr_pay_change_batches_status_check", oneOf(t.status, PAY_CHANGE_STATUSES)),
  ],
);

/**
 * One proposed change of someone's rate (Q21). Approved, lib/hr/pay-rates.ts
 * writes the new rate (`pay_rate_id`) and, when it reaches back into an
 * approved run, the arrears as a one-off line (`arrears_one_off_id`).
 */
export const hrPayChanges = table(
  "hr_pay_changes",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_pay_changes_employee_id_fkey" }),
    batchId: idRef().references(() => hrPayChangeBatches._id, { name: "hr_pay_changes_batch_id_fkey" }),
    fromAmount: money().notNull(),
    toAmount: money().notNull(),
    payType: text().$type<PayType>().notNull(),
    effectiveFrom: date().notNull(),
    reason: varchar({ length: 500 }),
    appraisalId: idRef().references((): AnyPgColumn => hrAppraisals._id, { name: "hr_pay_changes_appraisal_id_fkey", onDelete: "set null" }),
    status: text().$type<PayChangeStatus>().notNull().default("draft"),
    payRateId: idRef().references(() => employeePayRates._id, { name: "hr_pay_changes_pay_rate_id_fkey" }),
    arrearsOneOffId: idRef().references(() => employeeOneOffItems._id, { name: "hr_pay_changes_arrears_one_off_id_fkey" }),
    proposedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_pay_changes_proposed_by_user_id_fkey" }),
    proposedByName: text(),
    decidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_pay_changes_decided_by_user_id_fkey" }),
    decidedByName: text(),
    decidedAt: at(),
    version: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index("hr_pay_changes_employee_id_idx").on(t.employeeId, t.effectiveFrom),
    index("hr_pay_changes_batch_id_idx").on(t.batchId).where(sql`${t.batchId} is not null`),
    index("hr_pay_changes_status_idx").on(t.status),
    check("hr_pay_changes_pay_type_check", oneOf(t.payType, PAY_TYPES)),
    check("hr_pay_changes_status_check", oneOf(t.status, PAY_CHANGE_STATUSES)),
    check("hr_pay_changes_amounts_check", sql`${t.fromAmount} >= 0 and ${t.toAmount} >= 0`),
  ],
);

// ---------------------------------------------------------------------------
// Letters (W1-F, §4.12)

/** A letter's wording with `{{employee.name}}` blanks (Q22). Five inactive English samples ship. */
export const hrLetterTemplates = table(
  "hr_letter_templates",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    kind: text().$type<LetterKind>().notNull().default("other"),
    body: text().notNull(),
    /** It names pay (`{{pay.*}}`): issuing one needs `hr.view_pay`. */
    needsPay: boolean().notNull().default(false),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [check("hr_letter_templates_kind_check", oneOf(t.kind, LETTER_KINDS))],
);

/** A letter issued (LTR-), kept as it was worded, its PDF filed as an employee document. */
export const employeeLetters = table(
  "employee_letters",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_letters_employee_id_fkey" }),
    templateId: idRef().references(() => hrLetterTemplates._id, { name: "employee_letters_template_id_fkey", onDelete: "set null" }),
    title: varchar({ length: 200 }).notNull(),
    rendered: text().notNull(),
    documentId: idRef().references(() => employeeDocuments._id, { name: "employee_letters_document_id_fkey" }),
    issuedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_letters_issued_by_user_id_fkey" }),
    issuedByName: text(),
    requestKey: varchar({ length: 200 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("employee_letters_number_key").on(t.number),
    uniqueIndex("employee_letters_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("employee_letters_employee_id_created_at_idx").on(t.employeeId, t.createdAt.desc().nullsFirst()),
  ],
);

// ---------------------------------------------------------------------------
// Appraisals and training (W2-D, §4.13, §4.14)

/** An appraisal form: criteria with weights adding up to 100, scored 1 to `scale_max`. */
export const hrAppraisalForms = table(
  "hr_appraisal_forms",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    criteria: jsonb().$type<AppraisalCriterion[]>().notNull().default([]),
    scaleMax: smallint().notNull().default(5),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [check("hr_appraisal_forms_scale_max_check", sql`${t.scaleMax} between 2 and 10`)],
);

/** An appraisal round: who, which period, when it is due; opening it makes one appraisal each. */
export const hrAppraisalCycles = table(
  "hr_appraisal_cycles",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    formId: idRef()
      .notNull()
      .references(() => hrAppraisalForms._id, { name: "hr_appraisal_cycles_form_id_fkey" }),
    fromDay: date().notNull(),
    toDay: date().notNull(),
    dueDay: date(),
    selfReview: boolean().notNull().default(true),
    status: text().$type<AppraisalCycleStatus>().notNull().default("draft"),
    appliesTo: jsonb().$type<HrAppliesTo>().notNull().default({ everyone: true }),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_appraisal_cycles_created_by_user_id_fkey" }),
    createdByName: text(),
    ...timestamps(),
  },
  (t) => [
    check("hr_appraisal_cycles_status_check", oneOf(t.status, APPRAISAL_CYCLE_STATUSES)),
    check("hr_appraisal_cycles_days_check", sql`${t.toDay} >= ${t.fromDay}`),
  ],
);

/** One person's appraisal in a cycle. Scores and comments are private data (`hr.view_private`), never in the activity log. */
export const hrAppraisals = table(
  "hr_appraisals",
  {
    _id: idPk(),
    cycleId: idRef()
      .notNull()
      .references(() => hrAppraisalCycles._id, { name: "hr_appraisals_cycle_id_fkey" }),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_appraisals_employee_id_fkey" }),
    reviewerEmployeeId: idRef().references(() => employees._id, { name: "hr_appraisals_reviewer_employee_id_fkey", onDelete: "set null" }),
    selfScores: jsonb().$type<AppraisalScores>(),
    selfComment: text(),
    scores: jsonb().$type<AppraisalScores>(),
    comment: text(),
    finalScore: numeric({ precision: 6, scale: 2, mode: "number" }),
    status: text().$type<AppraisalStatus>().notNull().default("self"),
    acknowledgedAt: at(),
    suggestedPercent: rate(),
    version: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("hr_appraisals_cycle_id_employee_id_key").on(t.cycleId, t.employeeId),
    index("hr_appraisals_employee_id_idx").on(t.employeeId),
    index("hr_appraisals_reviewer_employee_id_idx").on(t.reviewerEmployeeId).where(sql`${t.reviewerEmployeeId} is not null`),
    check("hr_appraisals_status_check", oneOf(t.status, APPRAISAL_STATUSES)),
  ],
);

/** A training: how long it holds, and who must have it. */
export const hrTrainings = table(
  "hr_trainings",
  {
    _id: idPk(),
    name: varchar({ length: 120 }).notNull(),
    /** Months it holds; none never expires. */
    validMonths: smallint(),
    requiredFor: jsonb().$type<HrAppliesTo>().notNull().default({ everyone: false }),
    isActive: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [check("hr_trainings_valid_months_check", sql`${t.validMonths} is null or ${t.validMonths} > 0`)],
);

/** A training someone did, with its certificate (private storage, kind `training`). */
export const employeeTrainings = table(
  "employee_trainings",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_trainings_employee_id_fkey" }),
    trainingId: idRef()
      .notNull()
      .references(() => hrTrainings._id, { name: "employee_trainings_training_id_fkey" }),
    doneOn: date().notNull(),
    expiresOn: date(),
    documentId: idRef().references(() => employeeDocuments._id, { name: "employee_trainings_document_id_fkey", onDelete: "set null" }),
    note: varchar({ length: 500 }),
    /** The expiry date the warning went out for, so a new date warns again. */
    expiryWarnedFor: date(),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_trainings_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("employee_trainings_employee_id_idx").on(t.employeeId, t.trainingId),
    index("employee_trainings_expires_on_idx").on(t.expiresOn).where(sql`${t.expiresOn} is not null`),
    check("employee_trainings_expires_check", sql`${t.expiresOn} is null or ${t.expiresOn} >= ${t.doneOn}`),
  ],
);

// ---------------------------------------------------------------------------
// Recruitment (W2-E, §4.15): from inside only (E4), no public page.

/** A post to fill. */
export const hrJobOpenings = table(
  "hr_job_openings",
  {
    _id: idPk(),
    title: varchar({ length: 120 }).notNull(),
    locationId: idRef().references((): AnyPgColumn => locations._id, { name: "hr_job_openings_location_id_fkey" }),
    departmentId: idRef().references(() => hrDepartments._id, { name: "hr_job_openings_department_id_fkey", onDelete: "set null" }),
    headcount: smallint().notNull().default(1),
    employmentType: text().$type<EmploymentType>().notNull().default("full_time"),
    description: text(),
    status: text().$type<JobOpeningStatus>().notNull().default("open"),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_job_openings_created_by_user_id_fkey" }),
    createdByName: text(),
    ...timestamps(),
  },
  (t) => [
    index("hr_job_openings_status_idx").on(t.status),
    check("hr_job_openings_status_check", oneOf(t.status, JOB_OPENING_STATUSES)),
    check("hr_job_openings_employment_type_check", oneOf(t.employmentType, EMPLOYMENT_TYPES)),
    check("hr_job_openings_headcount_check", sql`${t.headcount} >= 1`),
  ],
);

/**
 * Someone applying, typed in by HR (E4). `stage` is one of Settings → HR's
 * pipeline stages; the CV is in private storage. Hired, `employee_id` names
 * their new HR file. Erased (`erased_at`), only the name stays.
 */
export const hrCandidates = table(
  "hr_candidates",
  {
    _id: idPk(),
    openingId: idRef().references(() => hrJobOpenings._id, { name: "hr_candidates_opening_id_fkey" }),
    name: text().notNull(),
    phone: text(),
    email: text(),
    source: varchar({ length: 80 }),
    stage: varchar({ length: 60 }).notNull(),
    rating: smallint(),
    cvDocument: jsonb().$type<HrPrivateFile>(),
    rejectedReason: varchar({ length: 500 }),
    employeeId: idRef().references(() => employees._id, { name: "hr_candidates_employee_id_fkey", onDelete: "set null" }),
    erasedAt: at(),
    version: integer().notNull().default(0),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_candidates_created_by_user_id_fkey" }),
    createdByName: text(),
    ...timestamps(),
  },
  (t) => [
    index("hr_candidates_opening_id_stage_idx").on(t.openingId, t.stage),
    index("hr_candidates_phone_idx").on(t.phone).where(sql`${t.phone} is not null`),
    index("hr_candidates_email_idx").on(sql`lower(${t.email})`).where(sql`${t.email} is not null`),
    check("hr_candidates_rating_check", sql`${t.rating} is null or ${t.rating} between 1 and 5`),
  ],
);

/** What happened to a candidate: a stage moved, a note, an interview with its scores. */
export const hrCandidateEvents = table(
  "hr_candidate_events",
  {
    _id: idPk(),
    candidateId: idRef()
      .notNull()
      .references(() => hrCandidates._id, { name: "hr_candidate_events_candidate_id_fkey", onDelete: "cascade" }),
    kind: text().$type<CandidateEventKind>().notNull(),
    fromStage: varchar({ length: 60 }),
    toStage: varchar({ length: 60 }),
    scores: jsonb().$type<AppraisalScores>(),
    note: varchar({ length: 2000 }),
    byUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_candidate_events_by_user_id_fkey" }),
    byName: text(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    index("hr_candidate_events_candidate_id_idx").on(t.candidateId, t.createdAt),
    check("hr_candidate_events_kind_check", oneOf(t.kind, CANDIDATE_EVENT_KINDS)),
  ],
);

// ---------------------------------------------------------------------------
// Open shifts and availability (W2-C, §4.16)

/**
 * A shift with nobody on it yet (Q24). Given to someone, the roster service
 * makes an ordinary published `hr_shifts` row, so `hr_shifts.employee_id`
 * stays required and every roster rule holds.
 */
export const hrOpenShifts = table(
  "hr_open_shifts",
  {
    _id: idPk(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "hr_open_shifts_location_id_fkey" }),
    day: date().notNull(),
    startsAt: at().notNull(),
    endsAt: at().notNull(),
    breakMinutes: smallint().notNull().default(0),
    templateId: idRef().references(() => hrShiftTemplates._id, { name: "hr_open_shifts_template_id_fkey", onDelete: "set null" }),
    label: varchar({ length: 60 }),
    note: varchar({ length: 500 }),
    needed: smallint().notNull().default(1),
    status: text().$type<OpenShiftStatus>().notNull().default("draft"),
    postedAt: at(),
    createdByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_open_shifts_created_by_user_id_fkey" }),
    createdByName: text(),
    version: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [
    index("hr_open_shifts_location_id_day_idx").on(t.locationId, t.day),
    check("hr_open_shifts_status_check", oneOf(t.status, OPEN_SHIFT_STATUSES)),
    check("hr_open_shifts_times_check", sql`${t.endsAt} > ${t.startsAt}`),
    check("hr_open_shifts_break_minutes_check", sql`${t.breakMinutes} between 0 and 720`),
    check("hr_open_shifts_needed_check", sql`${t.needed} >= 1`),
  ],
);

/** Someone asking for an open shift; assigned, `shift_id` is the published shift made for them. */
export const hrOpenShiftClaims = table(
  "hr_open_shift_claims",
  {
    _id: idPk(),
    openShiftId: idRef()
      .notNull()
      .references(() => hrOpenShifts._id, { name: "hr_open_shift_claims_open_shift_id_fkey", onDelete: "cascade" }),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_open_shift_claims_employee_id_fkey" }),
    status: text().$type<OpenShiftClaimStatus>().notNull().default("asked"),
    shiftId: idRef().references(() => hrShifts._id, { name: "hr_open_shift_claims_shift_id_fkey", onDelete: "set null" }),
    decidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_open_shift_claims_decided_by_user_id_fkey" }),
    decidedByName: text(),
    decidedAt: at(),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("hr_open_shift_claims_open_shift_id_employee_id_key").on(t.openShiftId, t.employeeId),
    index("hr_open_shift_claims_employee_id_idx").on(t.employeeId),
    check("hr_open_shift_claims_status_check", oneOf(t.status, OPEN_SHIFT_CLAIM_STATUSES)),
  ],
);

/**
 * When someone cannot work, or would rather: a weekday (0 = Sunday) or one
 * day; all day (no minutes) or between two minutes of the day, as a shift
 * template counts them; from a day and until a day. A warning on the roster,
 * never a refusal.
 */
export const employeeAvailability = table(
  "employee_availability",
  {
    _id: idPk(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "employee_availability_employee_id_fkey" }),
    weekday: smallint(),
    day: date(),
    fromMinute: smallint(),
    toMinute: smallint(),
    kind: text().$type<AvailabilityKind>().notNull().default("unavailable"),
    fromDay: date(),
    toDay: date(),
    status: text().$type<AvailabilityStatus>().notNull().default("approved"),
    note: varchar({ length: 500 }),
    decidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "employee_availability_decided_by_user_id_fkey" }),
    decidedByName: text(),
    decidedAt: at(),
    ...timestamps(),
  },
  (t) => [
    index("employee_availability_employee_id_idx").on(t.employeeId),
    check("employee_availability_kind_check", oneOf(t.kind, AVAILABILITY_KINDS)),
    check("employee_availability_status_check", oneOf(t.status, AVAILABILITY_STATUSES)),
    check("employee_availability_when_check", sql`(${t.weekday} is null) <> (${t.day} is null)`),
    check("employee_availability_weekday_check", sql`${t.weekday} is null or ${t.weekday} between 0 and 6`),
    check("employee_availability_minutes_check", sql`(${t.fromMinute} is null) = (${t.toMinute} is null)`),
    check(
      "employee_availability_minute_range_check",
      sql`${t.fromMinute} is null or (${t.fromMinute} between 0 and 1439 and ${t.toMinute} between 0 and 1439)`,
    ),
    check("employee_availability_days_check", sql`${t.fromDay} is null or ${t.toDay} is null or ${t.toDay} >= ${t.fromDay}`),
  ],
);

// ---------------------------------------------------------------------------
// Expense claims (W2-B, §4.18)

/**
 * An employee's expense to be paid back (CLM-), its receipt in private
 * storage (Q26). Paid back once only: through the next pay run as a
 * `reimbursement` one-off (`one_off_id`), or at once through the expense
 * service (`expense_id`).
 */
export const hrExpenseClaims = table(
  "hr_expense_claims",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    employeeId: idRef()
      .notNull()
      .references(() => employees._id, { name: "hr_expense_claims_employee_id_fkey" }),
    day: date().notNull(),
    locationId: idRef()
      .notNull()
      .references((): AnyPgColumn => locations._id, { name: "hr_expense_claims_location_id_fkey" }),
    /** The expense category it is booked to. */
    categoryAccountId: idRef()
      .notNull()
      .references((): AnyPgColumn => ledgerAccounts._id, { name: "hr_expense_claims_category_account_id_fkey" }),
    amount: money().notNull(),
    description: varchar({ length: 1000 }),
    receipt: jsonb().$type<HrPrivateFile>(),
    status: text().$type<ExpenseClaimStatus>().notNull().default("draft"),
    payVia: text().$type<ExpenseClaimPayVia>(),
    oneOffId: idRef().references(() => employeeOneOffItems._id, { name: "hr_expense_claims_one_off_id_fkey" }),
    expenseId: idRef().references((): AnyPgColumn => expenses._id, { name: "hr_expense_claims_expense_id_fkey" }),
    submittedAt: at(),
    submittedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_expense_claims_submitted_by_user_id_fkey" }),
    submittedByName: text(),
    decidedByUserId: idRef().references((): AnyPgColumn => users.id, { name: "hr_expense_claims_decided_by_user_id_fkey" }),
    decidedByName: text(),
    decidedAt: at(),
    version: integer().notNull().default(0),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("hr_expense_claims_number_key").on(t.number),
    uniqueIndex("hr_expense_claims_request_key_key").on(t.requestKey).where(sql`${t.requestKey} is not null`),
    index("hr_expense_claims_employee_id_day_idx").on(t.employeeId, t.day.desc().nullsFirst()),
    index("hr_expense_claims_status_idx").on(t.status),
    check("hr_expense_claims_status_check", oneOf(t.status, EXPENSE_CLAIM_STATUSES)),
    check("hr_expense_claims_pay_via_check", oneOf(t.payVia, EXPENSE_CLAIM_PAY_VIA)),
    check("hr_expense_claims_amount_check", sql`${t.amount} > 0`),
    check("hr_expense_claims_paid_once_check", sql`${t.oneOffId} is null or ${t.expenseId} is null`),
  ],
);
