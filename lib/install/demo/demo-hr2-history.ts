import "server-only";

import type { AccountingActor } from "@/lib/accounting/accounting-actor";
import { systemAccount } from "@/lib/accounting/accounts";
import { addDays } from "@/lib/dates/business-time";
import { expenseCategories } from "@/lib/expenses/expense-categories";
import { createBonusRun, saveBonusTemplate } from "@/lib/hr/bonus";
import { createClaimFor, createMyClaim, decideClaim, payBackClaim } from "@/lib/hr/expense-claims";
import type { HrActor } from "@/lib/hr/hr-actor";
import { createOpenShift } from "@/lib/hr/open-shifts";
import { approvePayRun } from "@/lib/hr/pay-runs";
import { addCandidateEvent, createCandidate, createOpening } from "@/lib/hr/recruitment";
import { createTaxYear, setTaxYearStatus } from "@/lib/hr/tax";
import { addTrainingRecord, createTraining } from "@/lib/hr/trainings";
import { createVariablePayType } from "@/lib/hr/variable-pay";
import { demoHr, demoHr2, DEMO_HR_LATER_SETTINGS } from "@/lib/install/demo/demo-hr";
import { DEMO_IDS, type DemoShop } from "@/lib/install/demo/demo-shop";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean, updateSettings } from "@/lib/settings/settings-store";

/**
 * The demo's HRM2 examples (docs/HRM2_PLAN.md W3-B), written through the
 * services by lib/install/demo/demo-hr-history.ts on the seed's clock:
 *
 * - before the pay runs: a tax year called "Sample" (made-up slabs, active)
 *   and a tiffin allowance for the shop floor, so last month's paid run and
 *   this month's draft already show income tax, the provident fund (on in
 *   Settings → HR, demo-hr.ts) and the allowance;
 * - after them: a festival bonus run approved and waiting to be paid (the
 *   packer left out, not six months in yet), two expense claims (one paid
 *   back from the bank, one waiting), an open evening shift posted, a cashier
 *   opening with a candidate at the interview stage, and a fire safety
 *   training about to expire;
 * - last: approvals, pay changes and probation switched on
 *   (DEMO_HR_LATER_SETTINGS), so the cashier's claim waits on HR → Approvals.
 */

export interface DemoHr2Context {
  shop: DemoShop;
  today: string;
  fileOf: ReadonlyMap<string, string>;
  departmentIds: ReadonlyMap<string, string>;
  hrActor: HrActor;
  books: AccountingActor;
  key: (...parts: Array<string | number>) => string;
}

export interface DemoHr2Summary {
  taxYears: number;
  bonusRuns: number;
  claims: number;
  openShifts: number;
  candidates: number;
}

/** The July-to-June year holding `today`, as Bangladesh counts its tax year. */
function sampleYearAround(today: string): { fromDay: string; toDay: string } {
  const year = Number(today.slice(0, 4));
  const from = Number(today.slice(5, 7)) >= 7 ? year : year - 1;
  return { fromDay: `${from}-07-01`, toDay: `${from + 1}-06-30` };
}

/** Before the pay runs: the "Sample" tax year (active) and the tiffin allowance. */
export async function writeDemoHr2Setup(context: DemoHr2Context): Promise<Pick<DemoHr2Summary, "taxYears">> {
  const data = demoHr2();
  const year = await createTaxYear(
    { name: data.taxYear.name, ...sampleYearAround(context.today), slabs: data.taxYear.slabs, rules: { exemption: data.taxYear.exemption } },
    context.books,
  );
  await setTaxYearStatus(year.id, { status: "active" }, context.books);
  await createVariablePayType(context.hrActor, {
    name: data.tiffin.name,
    section: "earning",
    basis: "per_day_present",
    rate: data.tiffin.rate,
    taxable: true,
    appliesTo: { everyone: false, departmentIds: [context.departmentIds.get(data.tiffin.department)!] },
  });
  return { taxYears: 1 };
}

/** After the pay runs: the bonus run, the claims, the open shift, the candidate, the training; then the later switches. */
export async function writeDemoHr2(context: DemoHr2Context): Promise<Omit<DemoHr2Summary, "taxYears">> {
  const data = demoHr2();
  const { books, hrActor, fileOf, today, key } = context;
  const people = new Map(demoHr().people.map((person) => [person.key, person]));

  // A festival bonus: half a month's basic for six months' service, approved, to be paid.
  const rules = {
    basis: "percent_basic" as const,
    value: data.bonus.percentOfBasic,
    minServiceMonths: data.bonus.minServiceMonths,
    prorateByService: false,
    includeProbation: false,
    employmentTypes: [],
    appliesTo: { everyone: true },
  };
  const template = await saveBonusTemplate(null, { name: data.bonus.template, ...rules, recoverAdvances: false, accountId: null, taxable: true }, books);
  const bonus = await createBonusRun({ templateId: template.id, title: data.bonus.title, rules, payDay: today, locationId: null, requestKey: key("bonus") }, books);
  await approvePayRun(bonus.id, { version: bonus.version }, books);

  // Two expense claims: the guard's (no login, made by HR) paid back from the bank; the cashier's sent later, below.
  const category = (await expenseCategories()).find((entry) => entry.name === "Travel & meals") ?? (await expenseCategories())[0]!;
  const bank = await systemAccount("bank");
  const claimOf = (which: "paid" | "waiting") => data.claims.find((claim) => claim.key === which)!;
  const paid = claimOf("paid");
  const made = await createClaimFor(books, {
    employeeId: fileOf.get(paid.personKey)!,
    day: addDays(today, paid.inDays),
    categoryAccountId: category.id,
    amount: paid.amount,
    description: paid.description,
    locationId: people.get(paid.personKey)!.homeLocationId,
    submit: true,
    requestKey: key("claim", paid.key),
  });
  const approved = await decideClaim(books, made.id, { decision: "approve", note: null, version: made.version });
  await payBackClaim(books, approved.id, { via: "direct", paidAccountId: bank.id, version: approved.version });

  // An evening shift at the main branch nobody has yet, posted for the team to ask for.
  await createOpenShift(
    { id: hrActor.id, name: hrActor.name, isOwner: true, permissions: hrActor.permissions, locationIds: [], registerIds: [], audit: hrActor.audit },
    {
      locationId: DEMO_IDS.main,
      day: addDays(today, data.openShift.inDays),
      startMinute: data.openShift.startMinute,
      endMinute: data.openShift.endMinute,
      breakMinutes: data.openShift.breakMinutes,
      label: data.openShift.label,
      note: data.openShift.note,
      needed: 1,
      post: true,
    },
  );

  // Recruitment: a cashier wanted at the mall, one candidate at the interview stage.
  const opening = await createOpening(hrActor, {
    title: data.opening.title,
    locationId: data.opening.locationId,
    departmentId: context.departmentIds.get(data.opening.department)!,
    headcount: 1,
    employmentType: "full_time",
  });
  const stages = normalizeHrSettings((await getSettingsLean()).hr).recruitment.stages;
  const candidate = await createCandidate(hrActor, {
    openingId: opening.id,
    name: data.candidate.name,
    phone: data.candidate.phone,
    email: null,
    source: data.candidate.source,
    stage: stages[Math.min(data.candidate.stageIndex, stages.length - 1)],
  });
  await addCandidateEvent(hrActor, candidate.id, { kind: "note", note: data.candidate.note });

  // A training the guard must hold, done eleven months ago: it expires within the month.
  const training = await createTraining(hrActor, {
    name: data.training.name,
    validMonths: data.training.validMonths,
    requiredFor: { everyone: false, jobTitles: [people.get(data.training.personKey)!.jobTitle!] },
  });
  await addTrainingRecord(hrActor, fileOf.get(data.training.personKey)!, { trainingId: training.id, doneOn: addDays(today, -data.training.doneDaysBefore) }, null);

  // Last, approvals on: the cashier's claim goes to HR → Approvals and waits there.
  await updateSettings(
    Object.fromEntries(Object.entries(DEMO_HR_LATER_SETTINGS).map(([name, value]) => [`hr.${name}`, value])),
    { validate: false },
  );
  const waiting = claimOf("waiting");
  const cashier = context.shop.users.find((user) => user.key === people.get(waiting.personKey)!.userKey)!;
  await createMyClaim(
    { ...books, userId: cashier._id, name: cashier.name, audit: { userId: cashier._id, userEmail: cashier.email, userRole: "cashier" } },
    {
      day: addDays(today, waiting.inDays),
      categoryAccountId: (await expenseCategories()).find((entry) => entry.name === "Other expenses")?.id ?? category.id,
      amount: waiting.amount,
      description: waiting.description,
      locationId: people.get(waiting.personKey)!.homeLocationId,
      submit: true,
      requestKey: key("claim", waiting.key),
    },
  );

  return { bonusRuns: 1, claims: data.claims.length, openShifts: 1, candidates: 1 };
}
