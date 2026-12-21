import type { EmploymentType, HrColour, PayItemCalc, PayItemSection, PayType, WeekDay } from "@/lib/hr/hr-values";
import { DEMO_IDS, demoPhone, type DemoUser } from "@/lib/install/demo/demo-shop";

/**
 * The demo business's people as HR knows them (docs/HRM_PLAN.md P38), as
 * plain data: the seven logins' HR files and three people without a login
 * (a cleaner, a packer, a guard), three departments, two shifts, three leave
 * types, two holidays, and everyone's pay. lib/install/demo/demo-hr-history.ts
 * writes it through the HR services and adds the history: the roster, a month
 * of clock ins, leave, an advance, last month's pay run paid and this month's
 * in draft.
 *
 * Deterministic, like demo-shop.ts: no date is fixed here. A hire date is
 * days before the demo's first day, a holiday days after today, so the data
 * reads the same on whatever day the demo is seeded.
 *
 * Nothing here is a credential (the audit checks it): no PIN. The history
 * gives the people it clocks in a PIN only while it writes, then takes it
 * away again; a visitor who wants to try the till's clock sets one on the
 * person's HR file.
 *
 * The shop is in Bangladesh: the week starts on Saturday, a full week is six
 * days and 48 hours, and each person has their own day off.
 */

export type DemoDepartmentKey = "floor" | "stock" | "office";
export type DemoShiftKey = "morning" | "evening";

export interface DemoHrPerson {
  key: string;
  /** The login this HR file belongs to; none for someone without one. */
  userKey: DemoUser["key"] | null;
  /** For someone without a login (a login's name comes from Team). */
  name: string | null;
  jobTitle: string | null;
  phone: string | null;
  department: DemoDepartmentKey;
  homeLocationId: string;
  otherLocationIds: string[];
  employmentType: EmploymentType;
  /** Days before the demo's first day of trading they joined. */
  hiredDaysBefore: number;
  workDays: WeekDay[];
  /** The shift they work on each of their days; none for someone not on the roster (the owner). */
  shift: DemoShiftKey | null;
  overtimeEligible: boolean;
  pay: { payType: PayType; amount: number } | null;
  items: Array<{ section: PayItemSection; name: string; calc: PayItemCalc; value: number; prorate: boolean }>;
}

export interface DemoHr {
  departments: Array<{ key: DemoDepartmentKey; name: string }>;
  shifts: Array<{ key: DemoShiftKey; name: string; startMinute: number; endMinute: number; breakMinutes: number; colour: HrColour }>;
  leaveTypes: Array<{
    key: "annual" | "sick" | "unpaid";
    name: string;
    paid: boolean;
    yearlyDays: number;
    accrual: "upfront" | "monthly";
    carryOverMaxDays: number | null;
    documentAfterDays: number | null;
    colour: HrColour;
  }>;
  /** Days after today, so both are still ahead whenever the demo is seeded. */
  holidays: Array<{ inDays: number; name: string; locationId: string | null; paid: boolean }>;
  people: DemoHrPerson[];
}

const SAT = 6 as WeekDay;
/** Every day of the week but one's day off (0 = Sunday, as the settings keep them): the shop opens every day. */
const weekWithout = (dayOff: number): WeekDay[] => ([0, 1, 2, 3, 4, 5, 6] as WeekDay[]).filter((day) => day !== dayOff);

/** The settings the demo's HR section holds (Settings → HR), on top of the defaults. */
export const DEMO_HR_SETTINGS = {
  featureEnabled: true,
  weekStartsOn: SAT,
  workDays: weekWithout(5),
  weeklyHours: 48,
  graceMinutes: 5,
  // Overtime after eight hours a day, at time and a half (double on a holiday).
  overtime: { dailyAfterHours: 8, weeklyAfterHours: null, multiplier: 1.5, holidayMultiplier: 2 },
  payslipShowEmployer: true,
  // HRM2 (docs/HRM2_PLAN.md W3-B): the features a pay run reads are on from the start, so last
  // month's paid run already shows them. Late arrivals are only flagged, never deducted on their own.
  lateRule: { enabled: true, mode: "days", latesPerDeduction: 3, deductDays: 1, autoApply: false },
  bonus: { enabled: true },
  variablePay: { enabled: true },
  tax: { enabled: true },
  // The provident fund: 5% each from the second year of service (the manager and the accountant).
  pf: { enabled: true, employeePercent: 5, employerPercent: 5, base: "basic", eligible: "after_months", afterMonths: 24, heldBy: "fund" },
  gratuity: { enabled: true },
  letters: { enabled: true },
  appraisal: { enabled: true, bands: [{ min: 3, percent: 5 }, { min: 4, percent: 8 }] },
  training: { enabled: true },
  recruitment: { enabled: true },
  openShifts: { enabled: true, assign: "manager" },
  availability: { enabled: true },
  staffing: { enabled: true, salesPerPersonHour: 4_000, billsPerPersonHour: 12 },
  claims: { enabled: true, payVia: "either" },
} as const;

/**
 * Switched on once the history is written (demo-hr-history.ts): with them on
 * from the start, the past leave and pay runs would need approvals nobody gave,
 * and the files made by the seed would start a probation they finished long ago.
 */
export const DEMO_HR_LATER_SETTINGS = {
  approvals: {
    payRun: { enabled: true, separateApprover: true },
    leave: { enabled: true, managerStep: true, secondStep: "over_days", overDays: 3 },
    payChange: { enabled: true },
    claim: { enabled: true },
  },
  payChanges: { enabled: true },
  probation: { enabled: true },
} as const;

/**
 * Small examples of the HRM2 features (docs/HRM2_PLAN.md W3-B), written
 * through their services by demo-hr2-history.ts. The tax year is called
 * "Sample" and its slabs are round made-up numbers: posify ships no country's
 * tax (E1), and nobody should take these for a real table.
 */
export interface DemoHr2 {
  taxYear: { name: string; slabs: Array<{ upTo: number | null; rate: number }>; exemption: { percentOfIncome: number; cap: number } };
  tiffin: { name: string; rate: number; department: DemoDepartmentKey };
  bonus: { template: string; title: string; percentOfBasic: number; minServiceMonths: number };
  /** Two expense claims: one paid back at once, one waiting for approval. */
  claims: Array<{ key: "paid" | "waiting"; personKey: string; inDays: number; amount: number; description: string }>;
  openShift: { inDays: number; startMinute: number; endMinute: number; breakMinutes: number; label: string; note: string };
  opening: { title: string; locationId: string; department: DemoDepartmentKey };
  candidate: { name: string; phone: string; source: string; stageIndex: number; note: string };
  training: { name: string; validMonths: number; personKey: string; doneDaysBefore: number };
}

export function demoHr2(): DemoHr2 {
  return {
    taxYear: {
      name: "Sample",
      slabs: [
        { upTo: 300_000, rate: 0 },
        { upTo: 400_000, rate: 5 },
        { upTo: 700_000, rate: 10 },
        { upTo: null, rate: 15 },
      ],
      exemption: { percentOfIncome: 20, cap: 300_000 },
    },
    tiffin: { name: "Tiffin allowance", rate: 60, department: "floor" },
    bonus: { template: "Festival bonus", title: "Festival bonus (sample)", percentOfBasic: 50, minServiceMonths: 6 },
    claims: [
      { key: "paid", personKey: "guard", inDays: -6, amount: 450, description: "Rickshaw to the mall's night entrance during the strike" },
      { key: "waiting", personKey: "cashier", inDays: -2, amount: 320, description: "Printer paper bought at the corner shop" },
    ],
    openShift: { inDays: 4, startMinute: 13 * 60 + 30, endMinute: 21 * 60 + 30, breakMinutes: 30, label: "Evening", note: "Weekend rush cover" },
    opening: { title: "Cashier", locationId: MALL, department: "floor" },
    candidate: { name: "Rupa Akter", phone: demoPhone(301), source: "Walk-in", stageIndex: 2, note: "Five years at a supermarket till; can start next month." },
    training: { name: "Fire safety", validMonths: 12, personKey: "guard", doneDaysBefore: 345 },
  };
}

const MAIN = DEMO_IDS.main;
const MALL = DEMO_IDS.mall;

const TRANSPORT = { section: "earning" as const, name: "Transport allowance", calc: "fixed" as const, value: 1_500, prorate: true };

const PEOPLE: DemoHrPerson[] = [
  {
    key: "owner", userKey: "owner", name: null, jobTitle: null, phone: null, department: "office", homeLocationId: MAIN, otherLocationIds: [MALL],
    employmentType: "full_time", hiredDaysBefore: 1_460, workDays: [], shift: null, overtimeEligible: false, pay: null, items: [],
  },
  {
    key: "manager", userKey: "manager", name: null, jobTitle: null, phone: null, department: "office", homeLocationId: MAIN, otherLocationIds: [MALL],
    employmentType: "full_time", hiredDaysBefore: 900, workDays: weekWithout(5), shift: "morning", overtimeEligible: false,
    pay: { payType: "monthly", amount: 45_000 }, items: [],
  },
  {
    key: "cashier", userKey: "cashier", name: null, jobTitle: null, phone: null, department: "floor", homeLocationId: MAIN, otherLocationIds: [],
    employmentType: "full_time", hiredDaysBefore: 420, workDays: weekWithout(2), shift: "morning", overtimeEligible: true,
    pay: { payType: "monthly", amount: 18_000 }, items: [TRANSPORT],
  },
  {
    key: "mallCashier", userKey: "mallCashier", name: null, jobTitle: null, phone: null, department: "floor", homeLocationId: MALL, otherLocationIds: [],
    employmentType: "full_time", hiredDaysBefore: 300, workDays: weekWithout(3), shift: "evening", overtimeEligible: true,
    pay: { payType: "monthly", amount: 18_000 }, items: [TRANSPORT],
  },
  {
    key: "accountant", userKey: "accountant", name: null, jobTitle: null, phone: null, department: "office", homeLocationId: MAIN, otherLocationIds: [],
    employmentType: "full_time", hiredDaysBefore: 760, workDays: weekWithout(5), shift: "morning", overtimeEligible: false,
    pay: { payType: "monthly", amount: 35_000 }, items: [],
  },
  {
    key: "stockKeeper", userKey: "stockKeeper", name: null, jobTitle: null, phone: null, department: "stock", homeLocationId: MAIN, otherLocationIds: [MALL],
    employmentType: "full_time", hiredDaysBefore: 540, workDays: weekWithout(0), shift: "morning", overtimeEligible: true,
    pay: { payType: "monthly", amount: 20_000 }, items: [],
  },
  {
    key: "purchaser", userKey: "purchaser", name: null, jobTitle: null, phone: null, department: "stock", homeLocationId: MAIN, otherLocationIds: [],
    employmentType: "full_time", hiredDaysBefore: 360, workDays: weekWithout(5), shift: "morning", overtimeEligible: false,
    pay: { payType: "monthly", amount: 25_000 }, items: [],
  },
  {
    key: "cleaner", userKey: null, name: "Jamal Uddin", jobTitle: "Cleaner", phone: demoPhone(201), department: "floor", homeLocationId: MAIN, otherLocationIds: [],
    employmentType: "casual", hiredDaysBefore: 200, workDays: weekWithout(5), shift: "morning", overtimeEligible: false,
    pay: { payType: "daily", amount: 700 }, items: [],
  },
  {
    key: "packer", userKey: null, name: "Karim Mia", jobTitle: "Packer", phone: demoPhone(202), department: "stock", homeLocationId: MAIN, otherLocationIds: [],
    employmentType: "part_time", hiredDaysBefore: 120, workDays: weekWithout(4), shift: "evening", overtimeEligible: true,
    pay: { payType: "hourly", amount: 110 }, items: [],
  },
  {
    key: "guard", userKey: null, name: "Abdul Halim", jobTitle: "Security guard", phone: demoPhone(203), department: "floor", homeLocationId: MALL, otherLocationIds: [],
    employmentType: "full_time", hiredDaysBefore: 640, workDays: weekWithout(1), shift: "evening", overtimeEligible: false,
    pay: { payType: "monthly", amount: 14_000 }, items: [],
  },
];

export function demoHr(): DemoHr {
  return {
    departments: [
      { key: "floor", name: "Shop floor" },
      { key: "stock", name: "Stock and buying" },
      { key: "office", name: "Office" },
    ],
    shifts: [
      { key: "morning", name: "Morning", startMinute: 9 * 60 + 30, endMinute: 17 * 60 + 30, breakMinutes: 30, colour: "blue" },
      { key: "evening", name: "Evening", startMinute: 13 * 60 + 30, endMinute: 21 * 60 + 30, breakMinutes: 30, colour: "purple" },
    ],
    leaveTypes: [
      { key: "annual", name: "Annual leave", paid: true, yearlyDays: 14, accrual: "upfront", carryOverMaxDays: 5, documentAfterDays: null, colour: "green" },
      { key: "sick", name: "Sick leave", paid: true, yearlyDays: 10, accrual: "monthly", carryOverMaxDays: 0, documentAfterDays: 2, colour: "orange" },
      { key: "unpaid", name: "Unpaid leave", paid: false, yearlyDays: 0, accrual: "upfront", carryOverMaxDays: 0, documentAfterDays: null, colour: "gray" },
    ],
    holidays: [
      { inDays: 20, name: "Staff day out", locationId: null, paid: true },
      { inDays: 45, name: "Mall closed for maintenance", locationId: MALL, paid: true },
    ],
    people: PEOPLE.map((person) => ({
      ...person,
      otherLocationIds: [...person.otherLocationIds],
      workDays: [...person.workDays],
      pay: person.pay ? { ...person.pay } : null,
      items: person.items.map((item) => ({ ...item })),
    })),
  };
}
