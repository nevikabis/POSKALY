/**
 * The value lists of the HR tables (docs/HRM_PLAN.md §4.1): each one is a
 * CHECK in lib/pg/schema/hr.ts and a type the services and screens share.
 *
 * Runtime-free, so a schema file, a page and a test can all import it.
 * Append-only: rows store these words, so one is never renamed; a value added
 * later reaches the database only through a new migration (§6.1).
 */

/** How someone is employed. */
export const EMPLOYMENT_TYPES = ["full_time", "part_time", "casual", "contract"] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

/** An HR file is active until the employment ends (P33); a suspended login is still employed. */
export const EMPLOYEE_STATUSES = ["active", "ended"] as const;
export type EmployeeStatus = (typeof EMPLOYEE_STATUSES)[number];

/** How often someone is paid (P24). */
export const PAY_FREQUENCIES = ["monthly", "biweekly", "weekly"] as const;
export type PayFrequency = (typeof PAY_FREQUENCIES)[number];

/** Days of the week as stored in `work_days`: 0 is Sunday, as `Date.getDay()`. */
export const WEEK_DAYS = [0, 1, 2, 3, 4, 5, 6] as const;
export type WeekDay = (typeof WEEK_DAYS)[number];

/** A note on an HR file (P8); warnings and reviews are private. */
export const EMPLOYEE_NOTE_KINDS = ["note", "warning", "praise", "review"] as const;
export type EmployeeNoteKind = (typeof EMPLOYEE_NOTE_KINDS)[number];

/** A document kept on an HR file (P7); HRM2 adds a letter issued, a training certificate and a claim's receipt. */
export const EMPLOYEE_DOCUMENT_KINDS = ["contract", "id", "certificate", "other", "letter", "training", "claim_receipt"] as const;
export type EmployeeDocumentKind = (typeof EMPLOYEE_DOCUMENT_KINDS)[number];
/** The kinds someone uploads by hand; a letter, a training certificate and a receipt are filed by their own services. */
export const UPLOADED_DOCUMENT_KINDS = ["contract", "id", "certificate", "other"] as const satisfies readonly EmployeeDocumentKind[];

/** The two checklists an HR file can carry (P33). */
export const CHECKLIST_LISTS = ["onboarding", "offboarding"] as const;
export type ChecklistList = (typeof CHECKLIST_LISTS)[number];

/** The eight colours a shift template or a leave type can take. */
export const HR_COLOURS = ["gray", "red", "orange", "yellow", "green", "teal", "blue", "purple"] as const;
export type HrColour = (typeof HR_COLOURS)[number];

/** A shift on the roster (P17): drafts are seen by the managers only. */
export const SHIFT_STATUSES = ["draft", "published", "cancelled"] as const;
export type ShiftStatus = (typeof SHIFT_STATUSES)[number];

/** A shift handed to a colleague, or traded for one of theirs (P19). */
export const SHIFT_SWAP_KINDS = ["swap", "give_away"] as const;
export type ShiftSwapKind = (typeof SHIFT_SWAP_KINDS)[number];
export const SHIFT_SWAP_STATUSES = ["pending", "accepted", "approved", "rejected", "cancelled"] as const;
export type ShiftSwapStatus = (typeof SHIFT_SWAP_STATUSES)[number];

/** A time entry: open while clocked in; `missing_out` when nobody clocked out (P12). */
export const TIME_ENTRY_STATUSES = ["open", "closed", "missing_out"] as const;
export type TimeEntryStatus = (typeof TIME_ENTRY_STATUSES)[number];

/** Where a clock event came from: the till, the till while offline (P11), or a manager by hand. */
export const TIME_ENTRY_SOURCES = ["till", "offline", "manual"] as const;
export type TimeEntrySource = (typeof TIME_ENTRY_SOURCES)[number];

/** A leave type's days: all at the start of the leave year, or a twelfth each month (P20). */
export const LEAVE_ACCRUALS = ["upfront", "monthly"] as const;
export type LeaveAccrual = (typeof LEAVE_ACCRUALS)[number];

export const LEAVE_REQUEST_STATUSES = ["pending", "approved", "rejected", "cancelled"] as const;
export type LeaveRequestStatus = (typeof LEAVE_REQUEST_STATUSES)[number];

/** One line of the leave ledger (P20); a balance is the sum of its lines. */
export const LEAVE_LEDGER_KINDS = ["grant", "accrual", "taken", "cancel", "adjust", "carry_over", "expire", "encash"] as const;
export type LeaveLedgerKind = (typeof LEAVE_LEDGER_KINDS)[number];

/** How a pay rate is stated (P23). */
export const PAY_TYPES = ["monthly", "hourly", "daily"] as const;
export type PayType = (typeof PAY_TYPES)[number];

/** Which part of a payslip a line belongs to: what is earned, kept back, or paid on top by the business. */
export const PAY_ITEM_SECTIONS = ["earning", "deduction", "employer"] as const;
export type PayItemSection = (typeof PAY_ITEM_SECTIONS)[number];

/** How a recurring pay line is worked out (P23). */
export const PAY_ITEM_CALCS = ["fixed", "percent_of_basic", "percent_of_gross"] as const;
export type PayItemCalc = (typeof PAY_ITEM_CALCS)[number];

/** A one-off line waiting for the next pay run, or taken into one. */
export const ONE_OFF_ITEM_STATUSES = ["pending", "applied", "cancelled"] as const;
export type OneOffItemStatus = (typeof ONE_OFF_ITEM_STATUSES)[number];

/** Commission rules (P28 b). */
// BT port wave 5: `service` pays the provider of a service sold through an appointment (lib/hr/commission-service-rule.ts).
export const COMMISSION_RULE_KINDS = ["rate", "target_bonus", "service"] as const;
export type CommissionRuleKind = (typeof COMMISSION_RULE_KINDS)[number];
export const COMMISSION_APPLIES_TO = ["everyone", "role", "person"] as const;
export type CommissionAppliesTo = (typeof COMMISSION_APPLIES_TO)[number];
export const COMMISSION_SCOPES = ["all", "category", "brand", "product"] as const;
export type CommissionScope = (typeof COMMISSION_SCOPES)[number];
export const COMMISSION_PERIODS = ["week", "month"] as const;
export type CommissionPeriod = (typeof COMMISSION_PERIODS)[number];

/** A pay run's life (P25); `in_review` waits for a second person's approval (HRM2 Q8). */
export const PAY_RUN_STATUSES = ["draft", "approved", "part_paid", "paid", "void", "in_review"] as const;
export type PayRunStatus = (typeof PAY_RUN_STATUSES)[number];

/** How much of one person's net pay has been paid. */
export const PAY_RUN_LINE_STATUSES = ["unpaid", "part_paid", "paid"] as const;
export type PayRunLineStatus = (typeof PAY_RUN_LINE_STATUSES)[number];

/** What a payslip line is (§4.7). */
export const PAY_RUN_ITEM_KINDS = [
  "basic",
  "unpaid_leave",
  "absence",
  "overtime",
  "holiday",
  "paid_leave",
  "commission",
  "bonus",
  "allowance",
  "leave_encash",
  "other",
  "advance_recovery",
  "contribution",
  // HRM2 (docs/HRM2_PLAN.md §4.1): late and early, variable pay, a festival bonus, income tax, the
  // provident fund, gratuity, arrears and expense claims paid back.
  "late",
  "early",
  "variable",
  "festival_bonus",
  "tax",
  "pf_employee",
  "pf_employer",
  "gratuity",
  "gratuity_provision",
  "pf_payout",
  "arrears",
  "reimbursement",
] as const;
export type PayRunItemKind = (typeof PAY_RUN_ITEM_KINDS)[number];

/** A payslip line the calculation wrote, or one a person added to the draft. */
export const PAY_RUN_ITEM_SOURCES = ["auto", "manual"] as const;
export type PayRunItemSource = (typeof PAY_RUN_ITEM_SOURCES)[number];

/** How an advance is taken back (P27). */
export const ADVANCE_RECOVERY_MODES = ["next_run", "per_run", "manual"] as const;
export type AdvanceRecoveryMode = (typeof ADVANCE_RECOVERY_MODES)[number];
export const ADVANCE_STATUSES = ["open", "recovered", "written_off", "reversed"] as const;
export type AdvanceStatus = (typeof ADVANCE_STATUSES)[number];
export const ADVANCE_RECOVERY_SOURCES = ["pay_run", "cash", "write_off"] as const;
export type AdvanceRecoverySource = (typeof ADVANCE_RECOVERY_SOURCES)[number];

// ---------------------------------------------------------------------------
// HRM2 (docs/HRM2_PLAN.md §4.1): every list below is a CHECK made by the one
// `hrm2` migration, as the lists above were by `hrm`.

/** Where someone stands in their probation (§4.10). */
export const PROBATION_STATUSES = ["none", "on_probation", "extended", "confirmed", "failed"] as const;
export type ProbationStatus = (typeof PROBATION_STATUSES)[number];

/** A monthly pay run, or a festival bonus paid on its own (E2). */
export const PAY_RUN_KINDS = ["regular", "bonus"] as const;
export type PayRunKind = (typeof PAY_RUN_KINDS)[number];

/** Where a one-off line came from, so the service that made it can find it again. */
export const ONE_OFF_ITEM_KINDS = ["other", "leave_encash", "arrears", "reimbursement", "pf_payout", "gratuity"] as const;
export type OneOffItemKind = (typeof ONE_OFF_ITEM_KINDS)[number];

/** Approvals (§4.3, Q4–Q11): what is approved, by which rule, and where one step stands. */
export const APPROVAL_SUBJECT_KINDS = ["leave", "pay_run", "pay_change", "expense_claim"] as const;
export type ApprovalSubjectKind = (typeof APPROVAL_SUBJECT_KINDS)[number];
export const APPROVAL_RULES = ["manager_of_record", "permission", "owner"] as const;
export type ApprovalRule = (typeof APPROVAL_RULES)[number];
export const APPROVAL_STATUSES = ["waiting", "pending", "approved", "rejected", "returned", "skipped", "cancelled"] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** A day forgiven on the timesheet (Q13): late, gone early, or absent. */
export const ATTENDANCE_WAIVER_KINDS = ["late", "early", "absent"] as const;
export type AttendanceWaiverKind = (typeof ATTENDANCE_WAIVER_KINDS)[number];

/** Variable pay (§4.6, Q16): how a type is worked out, and where an entry stands. */
export const VARIABLE_PAY_BASES = ["per_day_present", "per_shift_label", "per_hour", "manual"] as const;
export type VariablePayBasis = (typeof VARIABLE_PAY_BASES)[number];
export const VARIABLE_PAY_ENTRY_STATUSES = ["pending", "applied", "cancelled"] as const;
export type VariablePayEntryStatus = (typeof VARIABLE_PAY_ENTRY_STATUSES)[number];
export const VARIABLE_PAY_ENTRY_SOURCES = ["manual", "csv"] as const;
export type VariablePayEntrySource = (typeof VARIABLE_PAY_ENTRY_SOURCES)[number];

/** A bonus template's amount (§4.5): a percent of basic or gross pay, or a fixed sum. */
export const BONUS_BASES = ["percent_basic", "percent_gross", "fixed"] as const;
export type BonusBasis = (typeof BONUS_BASES)[number];

/** Income tax (§4.7): a tax year's life, and what an employee declares. */
export const TAX_YEAR_STATUSES = ["draft", "active", "closed"] as const;
export type TaxYearStatus = (typeof TAX_YEAR_STATUSES)[number];
export const TAX_DECLARATION_KINDS = ["investment", "other_income", "exemption"] as const;
export type TaxDeclarationKind = (typeof TAX_DECLARATION_KINDS)[number];

/** The provident fund and gratuity ledgers (§4.8, §4.9): a balance is the sum of its lines. */
export const PF_LEDGER_KINDS = ["employee", "employer", "interest", "payout", "forfeit", "opening", "adjust"] as const;
export type PfLedgerKind = (typeof PF_LEDGER_KINDS)[number];
export const GRATUITY_LEDGER_KINDS = ["provision", "payout", "reverse", "opening"] as const;
export type GratuityLedgerKind = (typeof GRATUITY_LEDGER_KINDS)[number];

/** Pay changes (§4.11): a batch's amount, and where a change stands. */
export const PAY_CHANGE_BASES = ["percent", "fixed"] as const;
export type PayChangeBasis = (typeof PAY_CHANGE_BASES)[number];
export const PAY_CHANGE_STATUSES = ["draft", "pending", "approved", "rejected", "applied", "cancelled"] as const;
export type PayChangeStatus = (typeof PAY_CHANGE_STATUSES)[number];

/** A letter template's kind (§4.12). */
export const LETTER_KINDS = ["offer", "appointment", "confirmation", "increment", "experience", "salary", "warning", "relieving", "other"] as const;
export type LetterKind = (typeof LETTER_KINDS)[number];

/** Appraisals (§4.13): a cycle's life, and the step one appraisal is at. */
export const APPRAISAL_CYCLE_STATUSES = ["draft", "open", "closed"] as const;
export type AppraisalCycleStatus = (typeof APPRAISAL_CYCLE_STATUSES)[number];
export const APPRAISAL_STATUSES = ["self", "manager", "hr", "shared", "acknowledged"] as const;
export type AppraisalStatus = (typeof APPRAISAL_STATUSES)[number];

/** Recruitment (§4.15, E4): an opening's life, and what happened to a candidate. */
export const JOB_OPENING_STATUSES = ["open", "on_hold", "closed"] as const;
export type JobOpeningStatus = (typeof JOB_OPENING_STATUSES)[number];
export const CANDIDATE_EVENT_KINDS = ["stage", "note", "interview"] as const;
export type CandidateEventKind = (typeof CANDIDATE_EVENT_KINDS)[number];

/** Open shifts and availability (§4.16, Q24). */
export const OPEN_SHIFT_STATUSES = ["draft", "posted", "filled", "cancelled"] as const;
export type OpenShiftStatus = (typeof OPEN_SHIFT_STATUSES)[number];
export const OPEN_SHIFT_CLAIM_STATUSES = ["asked", "assigned", "declined", "withdrawn"] as const;
export type OpenShiftClaimStatus = (typeof OPEN_SHIFT_CLAIM_STATUSES)[number];
export const AVAILABILITY_KINDS = ["unavailable", "prefer"] as const;
export type AvailabilityKind = (typeof AVAILABILITY_KINDS)[number];
export const AVAILABILITY_STATUSES = ["pending", "approved", "rejected"] as const;
export type AvailabilityStatus = (typeof AVAILABILITY_STATUSES)[number];

/** Expense claims (§4.18, Q26): where a claim stands, and how it is paid back. */
export const EXPENSE_CLAIM_STATUSES = ["draft", "pending", "approved", "rejected", "paid", "cancelled"] as const;
export type ExpenseClaimStatus = (typeof EXPENSE_CLAIM_STATUSES)[number];
export const EXPENSE_CLAIM_PAY_VIA = ["pay_run", "direct"] as const;
export type ExpenseClaimPayVia = (typeof EXPENSE_CLAIM_PAY_VIA)[number];

/**
 * Who a variable pay type, a bonus template, an appraisal cycle or a training
 * applies to: everyone, or some departments, job titles, roles or people.
 * Empty lists with `everyone: false` apply to nobody.
 */
export interface HrAppliesTo {
  everyone: boolean;
  departmentIds?: string[];
  jobTitles?: string[];
  roleIds?: string[];
  employeeIds?: string[];
}

/** A tax year's rules (§4.7), owned by the business, none shipped (E1). */
export interface TaxYearRules {
  exemption?: { percentOfIncome: number; cap: number | null } | null;
  rebate?: { percentOfInvestment: number; capPercentOfTaxable: number | null; capAmount: number | null } | null;
  minimumTax?: number | null;
  exemptEmploymentTypes?: EmploymentType[];
}

/** One criterion of an appraisal form (§4.13): weights add up to 100. */
export interface AppraisalCriterion {
  name: string;
  weight: number;
  description?: string;
}

/** Scores by criterion name, 1 to the form's `scale_max`. */
export type AppraisalScores = Record<string, number>;

/** A file kept in private storage (a CV, a receipt), as a leave request's document is. */
export type HrPrivateFile = LeaveRequestDocument;

/** A file attached to a leave request, kept in private storage (as an employee document is). */
export interface LeaveRequestDocument {
  key: string;
  name: string;
  contentType: string;
  size: number;
}

/** The bank details a pay run line keeps as they were at approval (P30). */
export interface PayRunLineBank {
  accountName?: string;
  bankName?: string;
  accountNumber?: string;
  routing?: string;
}

/** One warning on a pay run or a line (§4.7 step 11), as `{ kind, params }` for the screen to word. */
export interface PayRunWarning {
  kind: string;
  employeeId?: string;
  params?: Record<string, string | number>;
}

/** A line a pay template fills in (P23); the employee's own lines are copies. */
export interface PayTemplateItem {
  section: PayItemSection;
  name: string;
  calc: PayItemCalc;
  value: number;
  prorate: boolean;
  accountId?: string | null;
}
