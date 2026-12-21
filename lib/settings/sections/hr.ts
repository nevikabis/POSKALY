import { EMPLOYMENT_TYPES, PAY_FREQUENCIES, WEEK_DAYS, type EmploymentType, type PayFrequency, type WeekDay } from "@/lib/hr/hr-values";
import { isRecord } from "@/lib/utils";
import { addProblem, has, readBoolean, readInteger, requireBoolean, requireInteger, type SectionProblems } from "./shared";

/**
 * Settings → HR (docs/HRM_PLAN.md §4.15): the switch for the whole feature
 * and every rule HR runs by. Its cards are built by the tabs named beside
 * each group below; every field and default is here from the start, so no
 * tab needs another's file.
 *
 * `featureEnabled` (D1, P37) is off for a new business and for one upgrading.
 * Off, HR is hidden everywhere and its routes answer 409 `HR_OFF`; the data
 * stays, and switching it on brings everything back. Two things run whatever
 * the switch says: a new login still gets its HR file, and the commission
 * history (P28 a).
 *
 * A rule left off is `null` (overtime after X hours, the labour-law limits,
 * erasing private data): "off" is not a number a business could mean.
 *
 * Client-safe: the settings page, the API and the services read the same
 * shape, and every reader falls back to the default on a bad value.
 */

/** Rounding of clock times when hours are counted (P13): none, or to the nearest 5, 10 or 15 minutes. */
export const HR_ROUNDING_MINUTES = [0, 5, 10, 15] as const;
export type HrRoundingMinutes = (typeof HR_ROUNDING_MINUTES)[number];

/** A leave year (P20): the calendar's, starting in a chosen month, or each person's from their joining day. */
export const HR_LEAVE_YEARS = ["calendar", "hire_date"] as const;
export type HrLeaveYear = (typeof HR_LEAVE_YEARS)[number];

/** What a month's pay is divided by when someone is paid for part of it (P23). */
export const HR_PRORATE_BY = ["calendar_days", "working_days"] as const;
export type HrProrateBy = (typeof HR_PRORATE_BY)[number];

export const HR_BOUNDS = {
  weeklyHours: { min: 1, max: 100, default: 40 },
  missingClockOutHours: { min: 4, max: 48, default: 14 },
  graceMinutes: { min: 0, max: 60, default: 5 },
  paidBreakMinutes: { min: 0, max: 240, default: 0 },
  autoBreakAfterHours: { min: 1, max: 24, default: 6 },
  autoBreakMinutes: { min: 1, max: 240, default: 30 },
  leaveYearStartMonth: { min: 1, max: 12, default: 1 },
  monthlyPeriodStartDay: { min: 1, max: 28, default: 1 },
  overtimeDailyAfterHours: { min: 1, max: 24 },
  overtimeWeeklyAfterHours: { min: 1, max: 168 },
  overtimeMultiplier: { min: 1, max: 5, default: 1.5 },
  holidayMultiplier: { min: 1, max: 5, default: 2 },
  documentExpiryNoticeDays: { min: 1, max: 365, default: 30 },
  checklistItems: 30,
  checklistLabel: 200,
  maxDailyHours: { min: 1, max: 24 },
  maxWeeklyHours: { min: 1, max: 168 },
  minRestHours: { min: 1, max: 24 },
  breakRequiredAfterHours: { min: 1, max: 24 },
  minimumHourlyWage: { min: 0, max: 1_000_000_000 },
  minorMaxDailyHours: { min: 1, max: 24 },
  eraseAfterYears: { min: 1, max: 50 },
  // HRM2 (docs/HRM2_PLAN.md §4.2).
  latesPerDeduction: { min: 1, max: 31, default: 3 },
  lateDeductDays: { min: 0.5, max: 31, default: 1 },
  lateFixedAmount: { min: 0, max: 1_000_000_000 },
  lateFreeLates: { min: 0, max: 31, default: 0 },
  lateMaxDaysPerPeriod: { min: 0.5, max: 31 },
  lateTierMinutes: { min: 0, max: 1440 },
  lateTiers: 10,
  approvalOwnerAbove: { min: 0, max: 1_000_000_000_000 },
  approvalOverDays: { min: 0.5, max: 365, default: 3 },
  approvalRemindAfterDays: { min: 1, max: 30, default: 2 },
  approvalEscalateAfterDays: { min: 1, max: 60, default: 4 },
  taxRoundTo: { min: 0, max: 1000, default: 1 },
  pfPercent: { min: 0, max: 100 },
  pfAfterMonths: { min: 1, max: 120, default: 6 },
  pfVestingYears: { min: 0, max: 50 },
  vestingSteps: 10,
  gratuityPerYear: { min: 0.1, max: 12, default: 1 },
  gratuityMinYears: { min: 0, max: 50, default: 5 },
  probationMonths: { min: 1, max: 24, default: 6 },
  probationNoticeDays: { min: 1, max: 90, default: 15 },
  appraisalBands: 10,
  appraisalBandPercent: { min: 0, max: 100 },
  trainingExpiryNoticeDays: { min: 1, max: 365, default: 30 },
  recruitmentStages: 12,
  recruitmentStageLabel: 60,
  recruitmentEraseAfterMonths: { min: 1, max: 120 },
  staffingPerPersonHour: { min: 0.01, max: 1_000_000_000 },
  staffingMinimumPeople: { min: 0, max: 100, default: 1 },
  staffingWeeks: { min: 1, max: 26, default: 6 },
  claimMaxPerClaim: { min: 1, max: 1_000_000_000 },
  idList: 100,
} as const;

// ── HRM2 feature blocks (docs/HRM2_PLAN.md §4.2) ─────────────────────────────
// Each starts `enabled: false` (E6); off, a shop sees today's posify.

/** How lateness turns into a deduction (§4.4). */
export const HR_LATE_MODES = ["days", "minutes", "fixed", "tiers"] as const;
export type HrLateMode = (typeof HR_LATE_MODES)[number];
/** When leave takes a second approval step (§4.3). */
export const HR_LEAVE_SECOND_STEPS = ["always", "over_days", "types", "never"] as const;
export type HrLeaveSecondStep = (typeof HR_LEAVE_SECOND_STEPS)[number];
export const HR_PF_BASES = ["basic", "gross"] as const;
export type HrPfBase = (typeof HR_PF_BASES)[number];
export const HR_PF_ELIGIBILITY = ["from_hire", "after_confirmation", "after_months"] as const;
export type HrPfEligibility = (typeof HR_PF_ELIGIBILITY)[number];
/** Q19: a separate trust holds the fund, or the business keeps the money itself. */
export const HR_PF_HELD_BY = ["fund", "business"] as const;
export type HrPfHeldBy = (typeof HR_PF_HELD_BY)[number];
export const HR_GRATUITY_UNITS = ["months", "days"] as const;
export type HrGratuityUnit = (typeof HR_GRATUITY_UNITS)[number];
export const HR_GRATUITY_PARTIAL_YEAR = ["prorate", "round_half", "ignore"] as const;
export type HrGratuityPartialYear = (typeof HR_GRATUITY_PARTIAL_YEAR)[number];
export const HR_OPEN_SHIFT_ASSIGN = ["manager", "first"] as const;
export type HrOpenShiftAssign = (typeof HR_OPEN_SHIFT_ASSIGN)[number];
export const HR_CLAIM_PAY_VIA = ["pay_run", "direct", "either"] as const;
export type HrClaimPayVia = (typeof HR_CLAIM_PAY_VIA)[number];
/** The six pipeline stages a business starts with (Q23); the screens word these keys, a stage typed by the owner shows as typed. */
export const DEFAULT_RECRUITMENT_STAGES = ["applied", "screening", "interview", "offer", "hired", "rejected"] as const;

/** One tier of the late rule: a day late by `fromMinutes` up to `toMinutes` (none: no end) costs `days`. */
export interface HrLateTier {
  fromMinutes: number;
  toMinutes: number | null;
  days: number;
}

export interface HrLateRule {
  enabled: boolean;
  mode: HrLateMode;
  latesPerDeduction: number;
  deductDays: number;
  /** Money per late day (`fixed`); null until set. */
  fixedAmount: number | null;
  tiers: HrLateTier[];
  freeLates: number;
  /** The most days taken off in a period; null is no cap. */
  maxDaysPerPeriod: number | null;
  includeEarly: boolean;
  /** Off: the draft warns and offers the line (Q12), as for absences. */
  autoApply: boolean;
  exemptDepartmentIds: string[];
  exemptEmploymentTypes: EmploymentType[];
}

export interface HrApprovalSettings {
  payRun: {
    enabled: boolean;
    /** Q8: whoever made a run may not approve it. */
    separateApprover: boolean;
    separatePayer: boolean;
    /** Q10: a run whose net is above this needs the Owner or an Administrator; null is no limit. */
    ownerAbove: number | null;
    /** Q11: whoever makes or approves a run may not change their own line. */
    noOwnLine: boolean;
  };
  leave: { enabled: boolean; managerStep: boolean; secondStep: HrLeaveSecondStep; overDays: number; typeIds: string[] };
  payChange: { enabled: boolean };
  claim: { enabled: boolean; secondStepAbove: number | null };
  remindAfterDays: number;
  escalateAfterDays: number;
}

/** One vesting step: after `years` of service, `percent` of the business's share is theirs. */
export interface HrVestingStep {
  years: number;
  percent: number;
}

/** One appraisal band: a final score of at least `min` suggests a raise of `percent`. */
export interface HrAppraisalBand {
  min: number;
  percent: number;
}

/** The HRM2 blocks of Settings → HR, each with its own switch. */
export interface HrFeatureSettings {
  lateRule: HrLateRule;
  approvals: HrApprovalSettings;
  bonus: { enabled: boolean };
  variablePay: { enabled: boolean };
  tax: { enabled: boolean; roundTo: number; showOnPayslip: boolean };
  pf: {
    enabled: boolean;
    employeePercent: number | null;
    employerPercent: number | null;
    base: HrPfBase;
    eligible: HrPfEligibility;
    afterMonths: number;
    heldBy: HrPfHeldBy;
    vesting: HrVestingStep[];
  };
  gratuity: {
    enabled: boolean;
    unit: HrGratuityUnit;
    perYear: number;
    minYears: number;
    partialYear: HrGratuityPartialYear;
    provision: boolean;
  };
  probation: { enabled: boolean; defaultMonths: number; noticeDays: number; leaveDuring: boolean; bonusDuring: boolean };
  payChanges: { enabled: boolean };
  letters: { enabled: boolean };
  appraisal: { enabled: boolean; bands: HrAppraisalBand[] };
  training: { enabled: boolean; expiryNoticeDays: number };
  recruitment: { enabled: boolean; stages: string[]; eraseAfterMonths: number | null };
  openShifts: { enabled: boolean; assign: HrOpenShiftAssign };
  availability: { enabled: boolean; needsApproval: boolean };
  staffing: {
    enabled: boolean;
    salesPerPersonHour: number | null;
    billsPerPersonHour: number | null;
    minimumPeople: number;
    weeks: number;
  };
  claims: { enabled: boolean; maxPerClaim: number | null; payVia: HrClaimPayVia };
}

export const DEFAULT_HR_FEATURE_SETTINGS: HrFeatureSettings = {
  lateRule: {
    enabled: false,
    mode: "days",
    latesPerDeduction: HR_BOUNDS.latesPerDeduction.default,
    deductDays: HR_BOUNDS.lateDeductDays.default,
    fixedAmount: null,
    tiers: [],
    freeLates: HR_BOUNDS.lateFreeLates.default,
    maxDaysPerPeriod: null,
    includeEarly: false,
    autoApply: false,
    exemptDepartmentIds: [],
    exemptEmploymentTypes: [],
  },
  approvals: {
    payRun: { enabled: false, separateApprover: true, separatePayer: false, ownerAbove: null, noOwnLine: true },
    leave: { enabled: false, managerStep: true, secondStep: "always", overDays: HR_BOUNDS.approvalOverDays.default, typeIds: [] },
    payChange: { enabled: false },
    claim: { enabled: false, secondStepAbove: null },
    remindAfterDays: HR_BOUNDS.approvalRemindAfterDays.default,
    escalateAfterDays: HR_BOUNDS.approvalEscalateAfterDays.default,
  },
  bonus: { enabled: false },
  variablePay: { enabled: false },
  tax: { enabled: false, roundTo: HR_BOUNDS.taxRoundTo.default, showOnPayslip: true },
  pf: {
    enabled: false,
    employeePercent: null,
    employerPercent: null,
    base: "basic",
    eligible: "from_hire",
    afterMonths: HR_BOUNDS.pfAfterMonths.default,
    heldBy: "fund",
    vesting: [],
  },
  gratuity: {
    enabled: false,
    unit: "months",
    perYear: HR_BOUNDS.gratuityPerYear.default,
    minYears: HR_BOUNDS.gratuityMinYears.default,
    partialYear: "prorate",
    provision: false,
  },
  probation: {
    enabled: false,
    defaultMonths: HR_BOUNDS.probationMonths.default,
    noticeDays: HR_BOUNDS.probationNoticeDays.default,
    leaveDuring: true,
    bonusDuring: false,
  },
  payChanges: { enabled: false },
  letters: { enabled: false },
  appraisal: { enabled: false, bands: [] },
  training: { enabled: false, expiryNoticeDays: HR_BOUNDS.trainingExpiryNoticeDays.default },
  recruitment: { enabled: false, stages: [...DEFAULT_RECRUITMENT_STAGES], eraseAfterMonths: null },
  openShifts: { enabled: false, assign: "manager" },
  availability: { enabled: false, needsApproval: false },
  staffing: {
    enabled: false,
    salesPerPersonHour: null,
    billsPerPersonHour: null,
    minimumPeople: HR_BOUNDS.staffingMinimumPeople.default,
    weeks: HR_BOUNDS.staffingWeeks.default,
  },
  claims: { enabled: false, maxPerClaim: null, payVia: "pay_run" },
};

/** Overtime (P15): off until one of the two thresholds is set. */
export interface HrOvertimeSettings {
  /** Hours a day after which work is overtime; null is off. */
  dailyAfterHours: number | null;
  /** Hours a week after which work is overtime; null is off. Daily overtime is not counted twice. */
  weeklyAfterHours: number | null;
  multiplier: number;
  /** Work on a holiday. */
  holidayMultiplier: number;
}

/** The labour-law reminders (P35): warnings only, never a refusal; each null is off. */
export interface HrLabourRules {
  maxDailyHours: number | null;
  maxWeeklyHours: number | null;
  /** Hours between the end of one shift and the start of the next. */
  minRestHours: number | null;
  /** A break is due after this many hours of work. */
  breakRequiredAfterHours: number | null;
  /** In the business's currency. */
  minimumHourlyWage: number | null;
  /** The most hours a day for someone under 18 (from their date of birth). */
  minorMaxDailyHours: number | null;
}

export interface HrSettings extends HrFeatureSettings {
  // General (W0)
  featureEnabled: boolean;
  /** 0 = Sunday … 6 = Saturday (P18). */
  weekStartsOn: WeekDay;
  /** The usual working days, each employee's default (P18). */
  workDays: WeekDay[];
  /** A full-time week; × 52 ÷ 12 is a month's standard hours (P23). */
  weeklyHours: number;
  // Time & attendance (W1-B)
  /** Clock in at any branch, not only one's own (P10). */
  clockAnyBranch: boolean;
  /** An entry open this long turns "clock out missing" (P12). */
  missingClockOutHours: number;
  graceMinutes: number;
  roundingMinutes: HrRoundingMinutes;
  /** Breaks up to this long are paid (P13). */
  paidBreakMinutes: number;
  /** Take a break off a shift that had none (P13). */
  autoBreak: { enabled: boolean; afterHours: number; minutes: number };
  // Leave (W1-C)
  leaveYear: HrLeaveYear;
  /** The month a calendar leave year starts in, 1–12. */
  leaveYearStartMonth: number;
  // Pay (W1-D)
  defaultPayFrequency: PayFrequency;
  /** The day of the month a monthly period starts on, 1–28 (P24). */
  monthlyPeriodStartDay: number;
  /** A day ("YYYY-MM-DD") weekly and fortnightly periods count from; null until set. */
  weeklyPeriodStart: string | null;
  prorateBy: HrProrateBy;
  /** Take unexplained absences off pay at once; off, the draft offers it (P26). */
  deductAbsence: boolean;
  overtime: HrOvertimeSettings;
  /** The expense account pay is booked to; null is the "Salaries & wages" category. */
  salaryExpenseAccountId: string | null;
  /** Email each payslip once a pay run is approved (P29). */
  payslipEmail: boolean;
  /** Show the business's own contributions on the payslip. */
  payslipShowEmployer: boolean;
  // Notices (W2-C)
  /** Tell an employee without a login of their roster by text, or by email (P31). */
  rosterSms: boolean;
  rosterEmail: boolean;
  /** Days before a document expires that it is announced (P7). */
  documentExpiryNoticeDays: number;
  // Checklists (W3-A)
  onboardingChecklist: string[];
  offboardingChecklist: string[];
  // Rules (W3-B)
  labourRules: HrLabourRules;
  // Privacy (W3-B)
  /** Erase private data this many years after employment ends (P34); null is never. */
  eraseAfterYears: number | null;
}

export const DEFAULT_HR_SETTINGS: HrSettings = {
  featureEnabled: false,
  weekStartsOn: 1,
  workDays: [1, 2, 3, 4, 5],
  weeklyHours: HR_BOUNDS.weeklyHours.default,
  clockAnyBranch: false,
  missingClockOutHours: HR_BOUNDS.missingClockOutHours.default,
  graceMinutes: HR_BOUNDS.graceMinutes.default,
  roundingMinutes: 0,
  paidBreakMinutes: HR_BOUNDS.paidBreakMinutes.default,
  autoBreak: { enabled: false, afterHours: HR_BOUNDS.autoBreakAfterHours.default, minutes: HR_BOUNDS.autoBreakMinutes.default },
  leaveYear: "calendar",
  leaveYearStartMonth: HR_BOUNDS.leaveYearStartMonth.default,
  defaultPayFrequency: "monthly",
  monthlyPeriodStartDay: HR_BOUNDS.monthlyPeriodStartDay.default,
  weeklyPeriodStart: null,
  prorateBy: "calendar_days",
  deductAbsence: false,
  overtime: {
    dailyAfterHours: null,
    weeklyAfterHours: null,
    multiplier: HR_BOUNDS.overtimeMultiplier.default,
    holidayMultiplier: HR_BOUNDS.holidayMultiplier.default,
  },
  salaryExpenseAccountId: null,
  payslipEmail: false,
  payslipShowEmployer: false,
  rosterSms: false,
  rosterEmail: false,
  documentExpiryNoticeDays: HR_BOUNDS.documentExpiryNoticeDays.default,
  onboardingChecklist: [],
  offboardingChecklist: [],
  labourRules: {
    maxDailyHours: null,
    maxWeeklyHours: null,
    minRestHours: null,
    breakRequiredAfterHours: null,
    minimumHourlyWage: null,
    minorMaxDailyHours: null,
  },
  eraseAfterYears: null,
  ...DEFAULT_HR_FEATURE_SETTINGS,
};

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const ID_PATTERN = /^[0-9a-f]{24}$/i;

function isWeekDay(value: unknown): value is WeekDay {
  return typeof value === "number" && (WEEK_DAYS as readonly number[]).includes(value);
}

function isOneOf<T extends string | number>(values: readonly T[], value: unknown): value is T {
  return (values as readonly unknown[]).includes(value);
}

/** A number inside the bounds, or null for "off"; anything else reads as `fallback`. */
function readOptionalNumber(value: unknown, bounds: { min: number; max: number }, fallback: number | null): number | null {
  if (value === null) return null;
  return typeof value === "number" && Number.isFinite(value) && value >= bounds.min && value <= bounds.max ? value : fallback;
}

function readNumber(value: unknown, bounds: { min: number; max: number; default: number }): number {
  return typeof value === "number" && Number.isFinite(value) && value >= bounds.min && value <= bounds.max ? value : bounds.default;
}

function readWorkDays(value: unknown): WeekDay[] {
  if (!Array.isArray(value)) return [...DEFAULT_HR_SETTINGS.workDays];
  const days = [...new Set(value.filter(isWeekDay))].sort((a, b) => a - b);
  return days.length > 0 ? days : [...DEFAULT_HR_SETTINGS.workDays];
}

function readChecklist(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === "string")
    .map((item) => item.trim().slice(0, HR_BOUNDS.checklistLabel))
    .filter(Boolean)
    .slice(0, HR_BOUNDS.checklistItems);
}

const blockOf = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const isPlainNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

function readChoice<T extends string>(values: readonly T[], value: unknown, fallback: T): T {
  return isOneOf(values, value) ? value : fallback;
}

function readIdList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is string => typeof item === "string" && ID_PATTERN.test(item)))].slice(0, HR_BOUNDS.idList);
}

function readEmploymentTypes(value: unknown): EmploymentType[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter((item): item is EmploymentType => isOneOf(EMPLOYMENT_TYPES, item)))];
}

function readLateTiers(value: unknown): HrLateTier[] {
  if (!Array.isArray(value)) return [];
  const bounds = HR_BOUNDS.lateTierMinutes;
  const inMinutes = (minutes: unknown): minutes is number => isPlainNumber(minutes) && minutes >= bounds.min && minutes <= bounds.max;
  return value
    .filter(isRecord)
    .filter((tier) => inMinutes(tier.fromMinutes) && (tier.toMinutes === null || inMinutes(tier.toMinutes)) && isPlainNumber(tier.days) && tier.days >= 0 && tier.days <= 31)
    .map((tier) => ({ fromMinutes: tier.fromMinutes as number, toMinutes: (tier.toMinutes as number | null) ?? null, days: tier.days as number }))
    .slice(0, HR_BOUNDS.lateTiers);
}

function readVesting(value: unknown): HrVestingStep[] {
  if (!Array.isArray(value)) return [];
  const years = HR_BOUNDS.pfVestingYears;
  return value
    .filter(isRecord)
    .filter((step) => isPlainNumber(step.years) && step.years >= years.min && step.years <= years.max && isPlainNumber(step.percent) && step.percent >= 0 && step.percent <= 100)
    .map((step) => ({ years: step.years as number, percent: step.percent as number }))
    .sort((a, b) => a.years - b.years)
    .slice(0, HR_BOUNDS.vestingSteps);
}

function readBands(value: unknown): HrAppraisalBand[] {
  if (!Array.isArray(value)) return [];
  const percent = HR_BOUNDS.appraisalBandPercent;
  return value
    .filter(isRecord)
    .filter((band) => isPlainNumber(band.min) && band.min >= 0 && band.min <= 100 && isPlainNumber(band.percent) && band.percent >= percent.min && band.percent <= percent.max)
    .map((band) => ({ min: band.min as number, percent: band.percent as number }))
    .sort((a, b) => a.min - b.min)
    .slice(0, HR_BOUNDS.appraisalBands);
}

function readStages(value: unknown): string[] {
  if (!Array.isArray(value)) return [...DEFAULT_RECRUITMENT_STAGES];
  const stages = [
    ...new Set(
      value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim().slice(0, HR_BOUNDS.recruitmentStageLabel))
        .filter(Boolean),
    ),
  ].slice(0, HR_BOUNDS.recruitmentStages);
  return stages.length > 0 ? stages : [...DEFAULT_RECRUITMENT_STAGES];
}

/** The HRM2 blocks of a stored HR section; each field falls back on its own to the default. */
function normalizeHrFeatureSettings(stored: Record<string, unknown>): HrFeatureSettings {
  const d = DEFAULT_HR_FEATURE_SETTINGS;
  const late = blockOf(stored.lateRule);
  const approvals = blockOf(stored.approvals);
  const payRun = blockOf(approvals.payRun);
  const leave = blockOf(approvals.leave);
  const tax = blockOf(stored.tax);
  const pf = blockOf(stored.pf);
  const gratuity = blockOf(stored.gratuity);
  const probation = blockOf(stored.probation);
  const recruitment = blockOf(stored.recruitment);
  const staffing = blockOf(stored.staffing);
  const claims = blockOf(stored.claims);
  const claim = blockOf(approvals.claim);
  const enabled = (block: unknown) => readBoolean(blockOf(block).enabled, false);
  return {
    lateRule: {
      enabled: readBoolean(late.enabled, false),
      mode: readChoice(HR_LATE_MODES, late.mode, d.lateRule.mode),
      latesPerDeduction: readInteger(late.latesPerDeduction, HR_BOUNDS.latesPerDeduction),
      deductDays: readNumber(late.deductDays, HR_BOUNDS.lateDeductDays),
      fixedAmount: readOptionalNumber(late.fixedAmount, HR_BOUNDS.lateFixedAmount, null),
      tiers: readLateTiers(late.tiers),
      freeLates: readInteger(late.freeLates, HR_BOUNDS.lateFreeLates),
      maxDaysPerPeriod: readOptionalNumber(late.maxDaysPerPeriod, HR_BOUNDS.lateMaxDaysPerPeriod, null),
      includeEarly: readBoolean(late.includeEarly, d.lateRule.includeEarly),
      autoApply: readBoolean(late.autoApply, d.lateRule.autoApply),
      exemptDepartmentIds: readIdList(late.exemptDepartmentIds),
      exemptEmploymentTypes: readEmploymentTypes(late.exemptEmploymentTypes),
    },
    approvals: {
      payRun: {
        enabled: readBoolean(payRun.enabled, false),
        separateApprover: readBoolean(payRun.separateApprover, d.approvals.payRun.separateApprover),
        separatePayer: readBoolean(payRun.separatePayer, d.approvals.payRun.separatePayer),
        ownerAbove: readOptionalNumber(payRun.ownerAbove, HR_BOUNDS.approvalOwnerAbove, null),
        noOwnLine: readBoolean(payRun.noOwnLine, d.approvals.payRun.noOwnLine),
      },
      leave: {
        enabled: readBoolean(leave.enabled, false),
        managerStep: readBoolean(leave.managerStep, d.approvals.leave.managerStep),
        secondStep: readChoice(HR_LEAVE_SECOND_STEPS, leave.secondStep, d.approvals.leave.secondStep),
        overDays: readNumber(leave.overDays, HR_BOUNDS.approvalOverDays),
        typeIds: readIdList(leave.typeIds),
      },
      payChange: { enabled: enabled(approvals.payChange) },
      claim: { enabled: readBoolean(claim.enabled, false), secondStepAbove: readOptionalNumber(claim.secondStepAbove, HR_BOUNDS.approvalOwnerAbove, null) },
      remindAfterDays: readInteger(approvals.remindAfterDays, HR_BOUNDS.approvalRemindAfterDays),
      escalateAfterDays: readInteger(approvals.escalateAfterDays, HR_BOUNDS.approvalEscalateAfterDays),
    },
    bonus: { enabled: enabled(stored.bonus) },
    variablePay: { enabled: enabled(stored.variablePay) },
    tax: {
      enabled: readBoolean(tax.enabled, false),
      roundTo: readNumber(tax.roundTo, HR_BOUNDS.taxRoundTo),
      showOnPayslip: readBoolean(tax.showOnPayslip, d.tax.showOnPayslip),
    },
    pf: {
      enabled: readBoolean(pf.enabled, false),
      employeePercent: readOptionalNumber(pf.employeePercent, HR_BOUNDS.pfPercent, null),
      employerPercent: readOptionalNumber(pf.employerPercent, HR_BOUNDS.pfPercent, null),
      base: readChoice(HR_PF_BASES, pf.base, d.pf.base),
      eligible: readChoice(HR_PF_ELIGIBILITY, pf.eligible, d.pf.eligible),
      afterMonths: readInteger(pf.afterMonths, HR_BOUNDS.pfAfterMonths),
      heldBy: readChoice(HR_PF_HELD_BY, pf.heldBy, d.pf.heldBy),
      vesting: readVesting(pf.vesting),
    },
    gratuity: {
      enabled: readBoolean(gratuity.enabled, false),
      unit: readChoice(HR_GRATUITY_UNITS, gratuity.unit, d.gratuity.unit),
      perYear: readNumber(gratuity.perYear, HR_BOUNDS.gratuityPerYear),
      minYears: readNumber(gratuity.minYears, HR_BOUNDS.gratuityMinYears),
      partialYear: readChoice(HR_GRATUITY_PARTIAL_YEAR, gratuity.partialYear, d.gratuity.partialYear),
      provision: readBoolean(gratuity.provision, d.gratuity.provision),
    },
    probation: {
      enabled: readBoolean(probation.enabled, false),
      defaultMonths: readInteger(probation.defaultMonths, HR_BOUNDS.probationMonths),
      noticeDays: readInteger(probation.noticeDays, HR_BOUNDS.probationNoticeDays),
      leaveDuring: readBoolean(probation.leaveDuring, d.probation.leaveDuring),
      bonusDuring: readBoolean(probation.bonusDuring, d.probation.bonusDuring),
    },
    payChanges: { enabled: enabled(stored.payChanges) },
    letters: { enabled: enabled(stored.letters) },
    appraisal: { enabled: enabled(stored.appraisal), bands: readBands(blockOf(stored.appraisal).bands) },
    training: {
      enabled: enabled(stored.training),
      expiryNoticeDays: readInteger(blockOf(stored.training).expiryNoticeDays, HR_BOUNDS.trainingExpiryNoticeDays),
    },
    recruitment: {
      enabled: readBoolean(recruitment.enabled, false),
      stages: readStages(recruitment.stages),
      eraseAfterMonths: readOptionalNumber(recruitment.eraseAfterMonths, HR_BOUNDS.recruitmentEraseAfterMonths, null),
    },
    openShifts: { enabled: enabled(stored.openShifts), assign: readChoice(HR_OPEN_SHIFT_ASSIGN, blockOf(stored.openShifts).assign, d.openShifts.assign) },
    availability: { enabled: enabled(stored.availability), needsApproval: readBoolean(blockOf(stored.availability).needsApproval, d.availability.needsApproval) },
    staffing: {
      enabled: readBoolean(staffing.enabled, false),
      salesPerPersonHour: readOptionalNumber(staffing.salesPerPersonHour, HR_BOUNDS.staffingPerPersonHour, null),
      billsPerPersonHour: readOptionalNumber(staffing.billsPerPersonHour, HR_BOUNDS.staffingPerPersonHour, null),
      minimumPeople: readInteger(staffing.minimumPeople, HR_BOUNDS.staffingMinimumPeople),
      weeks: readInteger(staffing.weeks, HR_BOUNDS.staffingWeeks),
    },
    claims: {
      enabled: readBoolean(claims.enabled, false),
      maxPerClaim: readOptionalNumber(claims.maxPerClaim, HR_BOUNDS.claimMaxPerClaim, null),
      payVia: readChoice(HR_CLAIM_PAY_VIA, claims.payVia, d.claims.payVia),
    },
  };
}

export function normalizeHrSettings(raw: unknown): HrSettings {
  const stored = isRecord(raw) ? raw : {};
  const d = DEFAULT_HR_SETTINGS;
  const autoBreak = isRecord(stored.autoBreak) ? stored.autoBreak : {};
  const overtime = isRecord(stored.overtime) ? stored.overtime : {};
  const rules = isRecord(stored.labourRules) ? stored.labourRules : {};
  return {
    featureEnabled: readBoolean(stored.featureEnabled, d.featureEnabled),
    weekStartsOn: isWeekDay(stored.weekStartsOn) ? stored.weekStartsOn : d.weekStartsOn,
    workDays: readWorkDays(stored.workDays),
    weeklyHours: readNumber(stored.weeklyHours, HR_BOUNDS.weeklyHours),
    clockAnyBranch: readBoolean(stored.clockAnyBranch, d.clockAnyBranch),
    missingClockOutHours: readInteger(stored.missingClockOutHours, HR_BOUNDS.missingClockOutHours),
    graceMinutes: readInteger(stored.graceMinutes, HR_BOUNDS.graceMinutes),
    roundingMinutes: isOneOf(HR_ROUNDING_MINUTES, stored.roundingMinutes) ? stored.roundingMinutes : d.roundingMinutes,
    paidBreakMinutes: readInteger(stored.paidBreakMinutes, HR_BOUNDS.paidBreakMinutes),
    autoBreak: {
      enabled: readBoolean(autoBreak.enabled, d.autoBreak.enabled),
      afterHours: readNumber(autoBreak.afterHours, HR_BOUNDS.autoBreakAfterHours),
      minutes: readInteger(autoBreak.minutes, HR_BOUNDS.autoBreakMinutes),
    },
    leaveYear: isOneOf(HR_LEAVE_YEARS, stored.leaveYear) ? stored.leaveYear : d.leaveYear,
    leaveYearStartMonth: readInteger(stored.leaveYearStartMonth, HR_BOUNDS.leaveYearStartMonth),
    defaultPayFrequency: isOneOf(PAY_FREQUENCIES, stored.defaultPayFrequency) ? stored.defaultPayFrequency : d.defaultPayFrequency,
    monthlyPeriodStartDay: readInteger(stored.monthlyPeriodStartDay, HR_BOUNDS.monthlyPeriodStartDay),
    weeklyPeriodStart: typeof stored.weeklyPeriodStart === "string" && DAY_PATTERN.test(stored.weeklyPeriodStart) ? stored.weeklyPeriodStart : null,
    prorateBy: isOneOf(HR_PRORATE_BY, stored.prorateBy) ? stored.prorateBy : d.prorateBy,
    deductAbsence: readBoolean(stored.deductAbsence, d.deductAbsence),
    overtime: {
      dailyAfterHours: readOptionalNumber(overtime.dailyAfterHours, HR_BOUNDS.overtimeDailyAfterHours, null),
      weeklyAfterHours: readOptionalNumber(overtime.weeklyAfterHours, HR_BOUNDS.overtimeWeeklyAfterHours, null),
      multiplier: readNumber(overtime.multiplier, HR_BOUNDS.overtimeMultiplier),
      holidayMultiplier: readNumber(overtime.holidayMultiplier, HR_BOUNDS.holidayMultiplier),
    },
    salaryExpenseAccountId:
      typeof stored.salaryExpenseAccountId === "string" && ID_PATTERN.test(stored.salaryExpenseAccountId) ? stored.salaryExpenseAccountId : null,
    payslipEmail: readBoolean(stored.payslipEmail, d.payslipEmail),
    payslipShowEmployer: readBoolean(stored.payslipShowEmployer, d.payslipShowEmployer),
    rosterSms: readBoolean(stored.rosterSms, d.rosterSms),
    rosterEmail: readBoolean(stored.rosterEmail, d.rosterEmail),
    documentExpiryNoticeDays: readInteger(stored.documentExpiryNoticeDays, HR_BOUNDS.documentExpiryNoticeDays),
    onboardingChecklist: readChecklist(stored.onboardingChecklist),
    offboardingChecklist: readChecklist(stored.offboardingChecklist),
    labourRules: {
      maxDailyHours: readOptionalNumber(rules.maxDailyHours, HR_BOUNDS.maxDailyHours, null),
      maxWeeklyHours: readOptionalNumber(rules.maxWeeklyHours, HR_BOUNDS.maxWeeklyHours, null),
      minRestHours: readOptionalNumber(rules.minRestHours, HR_BOUNDS.minRestHours, null),
      breakRequiredAfterHours: readOptionalNumber(rules.breakRequiredAfterHours, HR_BOUNDS.breakRequiredAfterHours, null),
      minimumHourlyWage: readOptionalNumber(rules.minimumHourlyWage, HR_BOUNDS.minimumHourlyWage, null),
      minorMaxDailyHours: readOptionalNumber(rules.minorMaxDailyHours, HR_BOUNDS.minorMaxDailyHours, null),
    },
    eraseAfterYears:
      stored.eraseAfterYears === null ? null : readOptionalNumber(stored.eraseAfterYears, HR_BOUNDS.eraseAfterYears, null),
    ...normalizeHrFeatureSettings(stored),
  };
}

/** Whether HR is switched on (Settings → HR → General). */
export function hrSwitchedOn(hr: unknown): boolean {
  return normalizeHrSettings(hr).featureEnabled;
}

// ── Validation ───────────────────────────────────────────────────────────────

function requireNumber(
  data: Record<string, unknown>,
  key: string,
  bounds: { min: number; max: number },
  problems: SectionProblems,
  field: string,
  options: { nullable?: boolean } = {},
): void {
  if (!has(data, key)) return;
  const value = data[key];
  if (value === null && options.nullable) return;
  if (typeof value !== "number" || !Number.isFinite(value) || value < bounds.min || value > bounds.max) {
    addProblem(problems, field, `${key} must be a number between ${bounds.min} and ${bounds.max}${options.nullable ? ", or empty for off" : ""}`);
  }
}

function requireChoice(data: Record<string, unknown>, key: string, values: readonly (string | number)[], problems: SectionProblems): void {
  if (has(data, key) && !values.includes(data[key] as string | number)) addProblem(problems, `hr.${key}`, `Unknown ${key}`);
}

function checklistProblems(data: Record<string, unknown>, key: string, problems: SectionProblems): void {
  if (!has(data, key)) return;
  const value = data[key];
  if (!Array.isArray(value) || value.some((item) => typeof item !== "string")) {
    addProblem(problems, `hr.${key}`, "Expected a list of steps");
    return;
  }
  if (value.length > HR_BOUNDS.checklistItems) addProblem(problems, `hr.${key}`, `A checklist holds at most ${HR_BOUNDS.checklistItems} steps`);
  if (value.some((item: string) => item.trim().length > HR_BOUNDS.checklistLabel)) {
    addProblem(problems, `hr.${key}`, `A step is at most ${HR_BOUNDS.checklistLabel} characters`);
  }
}

/** A nested block of a save: its fields checked by `check`, or a problem when it is not an object. */
function blockProblems(
  data: Record<string, unknown>,
  key: string,
  path: string,
  problems: SectionProblems,
  check: (block: Record<string, unknown>, at: string) => void,
): void {
  if (!has(data, key)) return;
  const block = data[key];
  if (!isRecord(block)) addProblem(problems, `${path}.${key}`, `Expected ${key} as an object`);
  else check(block, `${path}.${key}`);
}

function booleansProblems(block: Record<string, unknown>, at: string, keys: readonly string[], problems: SectionProblems): void {
  for (const key of keys) requireBoolean(block, key, problems, `${at}.${key}`);
}

function choiceProblems(block: Record<string, unknown>, at: string, key: string, values: readonly string[], problems: SectionProblems): void {
  if (has(block, key) && !values.includes(block[key] as string)) addProblem(problems, `${at}.${key}`, `Unknown ${key}`);
}

function listProblems(
  block: Record<string, unknown>,
  at: string,
  key: string,
  problems: SectionProblems,
  item: (value: unknown) => boolean,
  max: number,
): void {
  if (!has(block, key)) return;
  const value = block[key];
  if (!Array.isArray(value) || !value.every(item)) addProblem(problems, `${at}.${key}`, `Expected a list for ${key}`);
  else if (value.length > max) addProblem(problems, `${at}.${key}`, `${key} holds at most ${max} entries`);
}

const isId = (value: unknown) => typeof value === "string" && ID_PATTERN.test(value);
const inRange = (value: unknown, min: number, max: number) => isPlainNumber(value) && value >= min && value <= max;

/** Validates the HRM2 blocks of a Settings → HR save (docs/HRM2_PLAN.md §4.2). */
function featureProblems(data: Record<string, unknown>, problems: SectionProblems): void {
  const B = HR_BOUNDS;
  blockProblems(data, "lateRule", "hr", problems, (late, at) => {
    booleansProblems(late, at, ["enabled", "includeEarly", "autoApply"], problems);
    choiceProblems(late, at, "mode", HR_LATE_MODES, problems);
    requireInteger(late, "latesPerDeduction", B.latesPerDeduction, problems, `${at}.latesPerDeduction`);
    requireNumber(late, "deductDays", B.lateDeductDays, problems, `${at}.deductDays`);
    requireNumber(late, "fixedAmount", B.lateFixedAmount, problems, `${at}.fixedAmount`, { nullable: true });
    requireInteger(late, "freeLates", B.lateFreeLates, problems, `${at}.freeLates`);
    requireNumber(late, "maxDaysPerPeriod", B.lateMaxDaysPerPeriod, problems, `${at}.maxDaysPerPeriod`, { nullable: true });
    listProblems(
      late,
      at,
      "tiers",
      problems,
      (tier) =>
        isRecord(tier) &&
        inRange(tier.fromMinutes, B.lateTierMinutes.min, B.lateTierMinutes.max) &&
        (tier.toMinutes === null || inRange(tier.toMinutes, B.lateTierMinutes.min, B.lateTierMinutes.max)) &&
        inRange(tier.days, 0, 31),
      B.lateTiers,
    );
    listProblems(late, at, "exemptDepartmentIds", problems, isId, B.idList);
    listProblems(late, at, "exemptEmploymentTypes", problems, (value) => isOneOf(EMPLOYMENT_TYPES, value), EMPLOYMENT_TYPES.length);
  });
  blockProblems(data, "approvals", "hr", problems, (approvals, at) => {
    blockProblems(approvals, "payRun", at, problems, (payRun, path) => {
      booleansProblems(payRun, path, ["enabled", "separateApprover", "separatePayer", "noOwnLine"], problems);
      requireNumber(payRun, "ownerAbove", B.approvalOwnerAbove, problems, `${path}.ownerAbove`, { nullable: true });
    });
    blockProblems(approvals, "leave", at, problems, (leave, path) => {
      booleansProblems(leave, path, ["enabled", "managerStep"], problems);
      choiceProblems(leave, path, "secondStep", HR_LEAVE_SECOND_STEPS, problems);
      requireNumber(leave, "overDays", B.approvalOverDays, problems, `${path}.overDays`);
      listProblems(leave, path, "typeIds", problems, isId, B.idList);
    });
    blockProblems(approvals, "payChange", at, problems, (payChange, path) => booleansProblems(payChange, path, ["enabled"], problems));
    blockProblems(approvals, "claim", at, problems, (claim, path) => {
      booleansProblems(claim, path, ["enabled"], problems);
      requireNumber(claim, "secondStepAbove", B.approvalOwnerAbove, problems, `${path}.secondStepAbove`, { nullable: true });
    });
    requireInteger(approvals, "remindAfterDays", B.approvalRemindAfterDays, problems, `${at}.remindAfterDays`);
    requireInteger(approvals, "escalateAfterDays", B.approvalEscalateAfterDays, problems, `${at}.escalateAfterDays`);
  });
  for (const key of ["bonus", "variablePay", "payChanges", "letters"] as const) {
    blockProblems(data, key, "hr", problems, (block, at) => booleansProblems(block, at, ["enabled"], problems));
  }
  blockProblems(data, "tax", "hr", problems, (tax, at) => {
    booleansProblems(tax, at, ["enabled", "showOnPayslip"], problems);
    requireNumber(tax, "roundTo", B.taxRoundTo, problems, `${at}.roundTo`);
  });
  blockProblems(data, "pf", "hr", problems, (pf, at) => {
    booleansProblems(pf, at, ["enabled"], problems);
    requireNumber(pf, "employeePercent", B.pfPercent, problems, `${at}.employeePercent`, { nullable: true });
    requireNumber(pf, "employerPercent", B.pfPercent, problems, `${at}.employerPercent`, { nullable: true });
    choiceProblems(pf, at, "base", HR_PF_BASES, problems);
    choiceProblems(pf, at, "eligible", HR_PF_ELIGIBILITY, problems);
    requireInteger(pf, "afterMonths", B.pfAfterMonths, problems, `${at}.afterMonths`);
    choiceProblems(pf, at, "heldBy", HR_PF_HELD_BY, problems);
    listProblems(
      pf,
      at,
      "vesting",
      problems,
      (step) => isRecord(step) && inRange(step.years, B.pfVestingYears.min, B.pfVestingYears.max) && inRange(step.percent, 0, 100),
      B.vestingSteps,
    );
  });
  blockProblems(data, "gratuity", "hr", problems, (gratuity, at) => {
    booleansProblems(gratuity, at, ["enabled", "provision"], problems);
    choiceProblems(gratuity, at, "unit", HR_GRATUITY_UNITS, problems);
    requireNumber(gratuity, "perYear", B.gratuityPerYear, problems, `${at}.perYear`);
    requireNumber(gratuity, "minYears", B.gratuityMinYears, problems, `${at}.minYears`);
    choiceProblems(gratuity, at, "partialYear", HR_GRATUITY_PARTIAL_YEAR, problems);
  });
  blockProblems(data, "probation", "hr", problems, (probation, at) => {
    booleansProblems(probation, at, ["enabled", "leaveDuring", "bonusDuring"], problems);
    requireInteger(probation, "defaultMonths", B.probationMonths, problems, `${at}.defaultMonths`);
    requireInteger(probation, "noticeDays", B.probationNoticeDays, problems, `${at}.noticeDays`);
  });
  blockProblems(data, "appraisal", "hr", problems, (appraisal, at) => {
    booleansProblems(appraisal, at, ["enabled"], problems);
    listProblems(
      appraisal,
      at,
      "bands",
      problems,
      (band) => isRecord(band) && inRange(band.min, 0, 100) && inRange(band.percent, B.appraisalBandPercent.min, B.appraisalBandPercent.max),
      B.appraisalBands,
    );
  });
  blockProblems(data, "training", "hr", problems, (training, at) => {
    booleansProblems(training, at, ["enabled"], problems);
    requireInteger(training, "expiryNoticeDays", B.trainingExpiryNoticeDays, problems, `${at}.expiryNoticeDays`);
  });
  blockProblems(data, "recruitment", "hr", problems, (recruitment, at) => {
    booleansProblems(recruitment, at, ["enabled"], problems);
    listProblems(
      recruitment,
      at,
      "stages",
      problems,
      (stage) => typeof stage === "string" && stage.trim().length > 0 && stage.trim().length <= B.recruitmentStageLabel,
      B.recruitmentStages,
    );
    if (Array.isArray(recruitment.stages) && recruitment.stages.length === 0) addProblem(problems, `${at}.stages`, "Keep at least one stage");
    requireNumber(recruitment, "eraseAfterMonths", B.recruitmentEraseAfterMonths, problems, `${at}.eraseAfterMonths`, { nullable: true });
  });
  blockProblems(data, "openShifts", "hr", problems, (openShifts, at) => {
    booleansProblems(openShifts, at, ["enabled"], problems);
    choiceProblems(openShifts, at, "assign", HR_OPEN_SHIFT_ASSIGN, problems);
  });
  blockProblems(data, "availability", "hr", problems, (availability, at) => booleansProblems(availability, at, ["enabled", "needsApproval"], problems));
  blockProblems(data, "staffing", "hr", problems, (staffing, at) => {
    booleansProblems(staffing, at, ["enabled"], problems);
    requireNumber(staffing, "salesPerPersonHour", B.staffingPerPersonHour, problems, `${at}.salesPerPersonHour`, { nullable: true });
    requireNumber(staffing, "billsPerPersonHour", B.staffingPerPersonHour, problems, `${at}.billsPerPersonHour`, { nullable: true });
    requireInteger(staffing, "minimumPeople", B.staffingMinimumPeople, problems, `${at}.minimumPeople`);
    requireInteger(staffing, "weeks", B.staffingWeeks, problems, `${at}.weeks`);
  });
  blockProblems(data, "claims", "hr", problems, (claims, at) => {
    booleansProblems(claims, at, ["enabled"], problems);
    requireNumber(claims, "maxPerClaim", B.claimMaxPerClaim, problems, `${at}.maxPerClaim`, { nullable: true });
    choiceProblems(claims, at, "payVia", HR_CLAIM_PAY_VIA, problems);
  });
}

/** Validates a Settings → HR save in place. */
export function hrProblems(data: Record<string, unknown>): SectionProblems {
  const problems: SectionProblems = {};
  for (const key of [
    "featureEnabled",
    "clockAnyBranch",
    "deductAbsence",
    "payslipEmail",
    "payslipShowEmployer",
    "rosterSms",
    "rosterEmail",
  ] as const) {
    requireBoolean(data, key, problems, `hr.${key}`);
  }
  requireChoice(data, "weekStartsOn", WEEK_DAYS, problems);
  if (has(data, "workDays")) {
    const days = data.workDays;
    if (!Array.isArray(days) || days.length === 0 || !days.every(isWeekDay)) {
      addProblem(problems, "hr.workDays", "Choose at least one working day");
    }
  }
  requireNumber(data, "weeklyHours", HR_BOUNDS.weeklyHours, problems, "hr.weeklyHours");
  requireInteger(data, "missingClockOutHours", HR_BOUNDS.missingClockOutHours, problems, "hr.missingClockOutHours");
  requireInteger(data, "graceMinutes", HR_BOUNDS.graceMinutes, problems, "hr.graceMinutes");
  requireChoice(data, "roundingMinutes", HR_ROUNDING_MINUTES, problems);
  requireInteger(data, "paidBreakMinutes", HR_BOUNDS.paidBreakMinutes, problems, "hr.paidBreakMinutes");
  if (has(data, "autoBreak")) {
    const autoBreak = data.autoBreak;
    if (!isRecord(autoBreak)) addProblem(problems, "hr.autoBreak", "Expected the break as an object");
    else {
      requireBoolean(autoBreak, "enabled", problems, "hr.autoBreak.enabled");
      requireNumber(autoBreak, "afterHours", HR_BOUNDS.autoBreakAfterHours, problems, "hr.autoBreak.afterHours");
      requireInteger(autoBreak, "minutes", HR_BOUNDS.autoBreakMinutes, problems, "hr.autoBreak.minutes");
    }
  }
  requireChoice(data, "leaveYear", HR_LEAVE_YEARS, problems);
  requireInteger(data, "leaveYearStartMonth", HR_BOUNDS.leaveYearStartMonth, problems, "hr.leaveYearStartMonth");
  requireChoice(data, "defaultPayFrequency", PAY_FREQUENCIES, problems);
  requireInteger(data, "monthlyPeriodStartDay", HR_BOUNDS.monthlyPeriodStartDay, problems, "hr.monthlyPeriodStartDay");
  if (has(data, "weeklyPeriodStart") && data.weeklyPeriodStart !== null && !(typeof data.weeklyPeriodStart === "string" && DAY_PATTERN.test(data.weeklyPeriodStart))) {
    addProblem(problems, "hr.weeklyPeriodStart", "Enter a day as YYYY-MM-DD");
  }
  requireChoice(data, "prorateBy", HR_PRORATE_BY, problems);
  if (has(data, "overtime")) {
    const overtime = data.overtime;
    if (!isRecord(overtime)) addProblem(problems, "hr.overtime", "Expected overtime as an object");
    else {
      requireNumber(overtime, "dailyAfterHours", HR_BOUNDS.overtimeDailyAfterHours, problems, "hr.overtime.dailyAfterHours", { nullable: true });
      requireNumber(overtime, "weeklyAfterHours", HR_BOUNDS.overtimeWeeklyAfterHours, problems, "hr.overtime.weeklyAfterHours", { nullable: true });
      requireNumber(overtime, "multiplier", HR_BOUNDS.overtimeMultiplier, problems, "hr.overtime.multiplier");
      requireNumber(overtime, "holidayMultiplier", HR_BOUNDS.holidayMultiplier, problems, "hr.overtime.holidayMultiplier");
    }
  }
  if (has(data, "salaryExpenseAccountId") && data.salaryExpenseAccountId !== null && !(typeof data.salaryExpenseAccountId === "string" && ID_PATTERN.test(data.salaryExpenseAccountId))) {
    addProblem(problems, "hr.salaryExpenseAccountId", "Unknown account");
  }
  requireInteger(data, "documentExpiryNoticeDays", HR_BOUNDS.documentExpiryNoticeDays, problems, "hr.documentExpiryNoticeDays");
  checklistProblems(data, "onboardingChecklist", problems);
  checklistProblems(data, "offboardingChecklist", problems);
  if (has(data, "labourRules")) {
    const rules = data.labourRules;
    if (!isRecord(rules)) addProblem(problems, "hr.labourRules", "Expected the rules as an object");
    else {
      for (const key of ["maxDailyHours", "maxWeeklyHours", "minRestHours", "breakRequiredAfterHours", "minimumHourlyWage", "minorMaxDailyHours"] as const) {
        requireNumber(rules, key, HR_BOUNDS[key], problems, `hr.labourRules.${key}`, { nullable: true });
      }
    }
  }
  requireNumber(data, "eraseAfterYears", HR_BOUNDS.eraseAfterYears, problems, "hr.eraseAfterYears", { nullable: true });
  featureProblems(data, problems);
  return problems;
}
