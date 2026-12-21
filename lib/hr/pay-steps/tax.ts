import { and, asc, eq, gte, inArray, lte, ne } from "drizzle-orm";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import type { EmploymentType, PayRunKind, TaxYearRules } from "@/lib/hr/hr-values";
import {
  declaredTotals,
  NOTHING_DECLARED,
  periodsLeft,
  regularPayFromRate,
  regularPeriodsLeft,
  runTax,
  taxableIncomeOf,
  type TaxableLookups,
  type TaxDeclared,
  type TaxLineLike,
  type TaxPeriod,
  type TaxSlab,
} from "@/lib/hr/tax-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { Db } from "@/lib/pg/client";
import {
  employeeOneOffItems,
  employeePayItems,
  employeePayRates,
  employees,
  employeeTaxDeclarations,
  hrBonusTemplates,
  hrTaxSlabs,
  hrTaxYears,
  hrVariablePayTypes,
  payRunItems,
  payRunLines,
  payRuns,
} from "@/lib/pg/schema";
import { NO_PAY_STEP_LINES, nothingLoaded, type PayStepApply, type PayStepLoad, type PayStepResult } from "./types";

/**
 * Income tax (docs/HRM2_PLAN.md §4.7, E1, Q17, Q18): a pay step, filled by W1-D.
 * `calculatePay` runs it after the provident fund and gratuity, before advances.
 *
 * `load` reads, once per run, the active tax year (its slabs and rules), what
 * each person was paid and kept back in the year's approved runs, what they
 * declared, and what marks lines out of taxable income; `apply` works out the
 * run's tax by lib/hr/tax-rules.ts and adds one deduction "Income tax" (kind
 * `tax`), which the pay run's journal credits to `income_tax_payable`.
 *
 * Off (Settings → HR → Income tax) it reads nothing and adds nothing. With no
 * active year covering the run's last day, each person gets a warning and no
 * tax. Tax never takes net pay below 0: what it could not keep is a warning,
 * and the next run's share makes it up. See ./types.ts.
 */

/** The tax line's name; the screens and the payslip word it in the reader's language (`hr.tax.payslipLine`). */
export const TAX_LINE_NAME = "Income tax";

const POSTED = ["approved", "part_paid", "paid"] as const;

/** One person's share of what `load` reads. */
export type TaxStepData =
  | { kind: "no_year"; day: string }
  | { kind: "exempt" }
  | {
      kind: "tax";
      year: { slabs: TaxSlab[]; rules: TaxYearRules };
      roundTo: number;
      soFar: { taxable: number; withheld: number };
      declared: TaxDeclared;
      lookups: TaxableLookups;
      untaxedBonus: boolean;
      periodsLeft: number;
      regularPerPeriod: number;
    };

// ---------------------------------------------------------------------------
// Reading (shared with lib/hr/tax.ts: the employee's card, the report and the certificate)

export interface TaxYearRow {
  id: string;
  name: string;
  fromDay: string;
  toDay: string;
  status: "draft" | "active" | "closed";
  rules: TaxYearRules;
  slabs: TaxSlab[];
}

/** A tax year with its slabs in order; the active one when no id is given. */
export async function taxYearWithSlabs(db: Db, id?: string): Promise<TaxYearRow | null> {
  const [year] = await db
    .select()
    .from(hrTaxYears)
    .where(id ? eq(hrTaxYears._id, id) : eq(hrTaxYears.status, "active"))
    .limit(1);
  if (!year) return null;
  const slabs = await db.select().from(hrTaxSlabs).where(eq(hrTaxSlabs.taxYearId, year._id)).orderBy(asc(hrTaxSlabs.position));
  return {
    id: year._id,
    name: year.name,
    fromDay: year.fromDay,
    toDay: year.toDay,
    status: year.status,
    rules: year.rules ?? {},
    slabs: slabs.map((slab) => ({ upTo: slab.upTo ?? null, rate: slab.rate })),
  };
}

/** One approved run of the year, for one person, as the tax reads it. */
export interface TaxRunEntry {
  runId: string;
  number: string;
  kind: PayRunKind;
  periodStart: string;
  periodEnd: string;
  payDay: string;
  gross: number;
  taxable: number;
  regular: number;
  withheld: number;
}

export interface TaxHistory {
  runs: TaxRunEntry[];
  soFar: { taxable: number; withheld: number };
  /** The last regular run approved in the year: its period and its regular taxable pay. */
  lastRegular: { period: TaxPeriod; regular: number } | null;
}

/** What marks lines out of taxable income, for each person (§4.7 step 1, Q18). */
export async function taxableLookups(db: Db, employeeIds: readonly string[]): Promise<{ byPerson: Map<string, TaxableLookups>; untaxedBonusTemplates: Set<string> }> {
  const ids = [...employeeIds];
  const [lines, oneOffs, variableTypes, bonusTemplates] = await Promise.all([
    db
      .select({ employeeId: employeePayItems.employeeId, name: employeePayItems.name })
      .from(employeePayItems)
      .where(and(inArray(employeePayItems.employeeId, ids), eq(employeePayItems.section, "earning"), eq(employeePayItems.taxable, false))),
    db
      .select({ employeeId: employeeOneOffItems.employeeId, id: employeeOneOffItems._id })
      .from(employeeOneOffItems)
      .where(and(inArray(employeeOneOffItems.employeeId, ids), eq(employeeOneOffItems.taxable, false))),
    db.select({ name: hrVariablePayTypes.name }).from(hrVariablePayTypes).where(eq(hrVariablePayTypes.taxable, false)),
    db.select({ id: hrBonusTemplates._id }).from(hrBonusTemplates).where(eq(hrBonusTemplates.taxable, false)),
  ]);
  const variableNames = variableTypes.map((row) => row.name);
  const byPerson = new Map<string, TaxableLookups>(ids.map((id) => [id, { untaxedOneOffIds: [], untaxedLineNames: [], untaxedVariableNames: variableNames }]));
  for (const row of lines) (byPerson.get(row.employeeId)!.untaxedLineNames as string[]).push(row.name);
  for (const row of oneOffs) (byPerson.get(row.employeeId)!.untaxedOneOffIds as string[]).push(row.id);
  return { byPerson, untaxedBonusTemplates: new Set(bonusTemplates.map((row) => row.id)) };
}

/** Each person's approved runs of a tax year (by the run's last day), their taxable pay and the tax kept, oldest first. */
export async function taxHistories(
  db: Db,
  input: { employeeIds: readonly string[]; year: { fromDay: string; toDay: string }; excludeRunId?: string | null; currency: string },
  lookups?: Awaited<ReturnType<typeof taxableLookups>>,
): Promise<Map<string, TaxHistory>> {
  const histories = new Map<string, TaxHistory>(input.employeeIds.map((id) => [id, { runs: [], soFar: { taxable: 0, withheld: 0 }, lastRegular: null }]));
  if (input.employeeIds.length === 0) return histories;
  const marks = lookups ?? (await taxableLookups(db, input.employeeIds));
  const rows = await db
    .select({
      employeeId: payRunLines.employeeId,
      lineId: payRunLines._id,
      gross: payRunLines.gross,
      runId: payRuns._id,
      number: payRuns.number,
      runKind: payRuns.kind,
      bonusTemplateId: payRuns.bonusTemplateId,
      periodStart: payRuns.periodStart,
      periodEnd: payRuns.periodEnd,
      payDay: payRuns.payDay,
      section: payRunItems.section,
      kind: payRunItems.kind,
      name: payRunItems.name,
      amount: payRunItems.amount,
      oneOffId: payRunItems.oneOffId,
      source: payRunItems.source,
    })
    .from(payRunItems)
    .innerJoin(payRunLines, eq(payRunLines._id, payRunItems.payRunLineId))
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        inArray(payRunLines.employeeId, [...input.employeeIds]),
        eq(payRunLines.active, true),
        inArray(payRuns.status, [...POSTED]),
        gte(payRuns.periodEnd, input.year.fromDay),
        lte(payRuns.periodEnd, input.year.toDay),
        input.excludeRunId ? ne(payRuns._id, input.excludeRunId) : undefined,
      ),
    )
    .orderBy(asc(payRuns.periodEnd), asc(payRuns.payDay), asc(payRuns._id), asc(payRunItems.position));
  const q = (value: number) => quantizeToCurrency(value, input.currency);
  const byLine = new Map<string, { first: (typeof rows)[number]; items: TaxLineLike[] }>();
  for (const row of rows) {
    const entry = byLine.get(row.lineId) ?? { first: row, items: [] };
    entry.items.push({ section: row.section, kind: row.kind, name: row.name, amount: row.amount, oneOffId: row.oneOffId ?? null, source: row.source });
    byLine.set(row.lineId, entry);
  }
  for (const { first, items } of byLine.values()) {
    const history = histories.get(first.employeeId)!;
    const lookup = marks.byPerson.get(first.employeeId)!;
    const income = taxableIncomeOf(items, lookup, Boolean(first.bonusTemplateId && marks.untaxedBonusTemplates.has(first.bonusTemplateId)));
    const withheld = items.filter((item) => item.section === "deduction" && item.kind === "tax").reduce((total, item) => total + item.amount, 0);
    const entry: TaxRunEntry = {
      runId: first.runId,
      number: first.number,
      kind: first.runKind,
      periodStart: first.periodStart,
      periodEnd: first.periodEnd,
      payDay: first.payDay,
      gross: first.gross,
      taxable: q(income.total),
      regular: q(income.regular),
      withheld: q(withheld),
    };
    history.runs.push(entry);
    history.soFar.taxable = q(history.soFar.taxable + entry.taxable);
    history.soFar.withheld = q(history.soFar.withheld + entry.withheld);
    if (entry.kind === "regular" && (!history.lastRegular || entry.periodEnd >= history.lastRegular.period.to)) {
      history.lastRegular = { period: { from: entry.periodStart, to: entry.periodEnd }, regular: entry.regular };
    }
  }
  return histories;
}

/** What each person declared for a tax year, by kind. */
export async function declaredFor(db: Db, taxYearId: string, employeeIds: readonly string[]): Promise<Map<string, TaxDeclared>> {
  const rows = employeeIds.length
    ? await db
        .select({ employeeId: employeeTaxDeclarations.employeeId, kind: employeeTaxDeclarations.kind, amount: employeeTaxDeclarations.amount })
        .from(employeeTaxDeclarations)
        .where(and(eq(employeeTaxDeclarations.taxYearId, taxYearId), inArray(employeeTaxDeclarations.employeeId, [...employeeIds])))
    : [];
  const out = new Map<string, TaxDeclared>();
  for (const id of employeeIds) out.set(id, declaredTotals(rows.filter((row) => row.employeeId === id)));
  return out;
}

// ---------------------------------------------------------------------------
// The step

/** Reads, once per pay run, what the step needs for everyone on it. */
export const load: PayStepLoad<TaxStepData> = async (ctx) => {
  if (!hrFeatureOn(ctx.hr, "tax") || ctx.employeeIds.length === 0) return nothingLoaded<TaxStepData>();
  const { db } = ctx;
  const out = new Map<string, TaxStepData>();
  const day = ctx.run.period.to;
  const year = await taxYearWithSlabs(db);
  if (!year || day < year.fromDay || day > year.toDay) {
    for (const id of ctx.employeeIds) out.set(id, { kind: "no_year", day });
    return out;
  }
  const ids = [...ctx.employeeIds];
  const [people, lookups, declared, [thisRun]] = await Promise.all([
    db
      .select({ id: employees._id, employmentType: employees.employmentType, hireDate: employees.hireDate, payFrequency: employees.payFrequency, workDays: employees.workDays })
      .from(employees)
      .where(inArray(employees._id, ids)),
    taxableLookups(db, ids),
    declaredFor(db, year.id, ids),
    db.select({ bonusTemplateId: payRuns.bonusTemplateId }).from(payRuns).where(eq(payRuns._id, ctx.run.id)).limit(1),
  ]);
  const histories = await taxHistories(db, { employeeIds: ids, year, excludeRunId: ctx.run.id, currency: ctx.currency }, lookups);
  const bonus = ctx.run.kind === "bonus";
  const untaxedBonus = Boolean(thisRun?.bonusTemplateId && lookups.untaxedBonusTemplates.has(thisRun.bonusTemplateId));
  // A bonus run reads each person's regular pay: from their last regular run of the year, else from their rate.
  const needRates = bonus ? people.filter((person) => !histories.get(person.id)?.lastRegular).map((person) => person.id) : [];
  const [rates, items] = needRates.length
    ? await Promise.all([
        db.select().from(employeePayRates).where(inArray(employeePayRates.employeeId, needRates)),
        db.select().from(employeePayItems).where(inArray(employeePayItems.employeeId, needRates)),
      ])
    : [[], []];
  const exempt = new Set<EmploymentType>(year.rules.exemptEmploymentTypes ?? []);
  const regularLeft = periodsLeft(ctx.run.frequency, ctx.run.period, year.toDay);
  for (const person of people) {
    if (exempt.has(person.employmentType)) {
      out.set(person.id, { kind: "exempt" });
      continue;
    }
    const history = histories.get(person.id)!;
    let left = regularLeft;
    let regularPerPeriod = 0;
    if (bonus) {
      left = regularPeriodsLeft(person.payFrequency, history.lastRegular?.period ?? null, year, person.hireDate, ctx.hr);
      regularPerPeriod =
        history.lastRegular?.regular ??
        regularPayFromRate(
          rates.filter((rate) => rate.employeeId === person.id),
          items.filter((item) => item.employeeId === person.id),
          { day, frequency: person.payFrequency, workDaysPerWeek: person.workDays.length, weeklyHours: ctx.hr.weeklyHours },
        );
    }
    out.set(person.id, {
      kind: "tax",
      year: { slabs: year.slabs, rules: year.rules },
      roundTo: ctx.hr.tax.roundTo,
      soFar: history.soFar,
      declared: declared.get(person.id) ?? NOTHING_DECLARED,
      lookups: lookups.byPerson.get(person.id)!,
      untaxedBonus,
      periodsLeft: left,
      regularPerPeriod,
    });
  }
  return out;
};

/** The lines the step adds to one person's pay, from what is already on it. Pure. */
export const apply: PayStepApply<TaxStepData> = (ctx, items): PayStepResult => {
  const data = ctx.data;
  if (!data || data.kind === "exempt") return NO_PAY_STEP_LINES;
  if (data.kind === "no_year") return { items: [], warnings: [{ kind: "tax_no_year", employeeId: ctx.employee.id, params: { day: data.day } }] };
  const q = (value: number) => quantizeToCurrency(value, ctx.currency);
  const tax = runTax({
    runKind: ctx.runKind,
    currency: ctx.currency,
    roundTo: data.roundTo,
    year: data.year,
    declared: data.declared,
    thisRun: taxableIncomeOf(items, data.lookups, data.untaxedBonus),
    soFar: data.soFar,
    periodsLeft: data.periodsLeft,
    regularPerPeriod: data.regularPerPeriod,
  });
  if (tax.amount <= 0) return NO_PAY_STEP_LINES;
  // Never past net pay of 0: what is left over is kept by the next run (its share counts what was kept so far).
  const sum = (section: string) => items.filter((item) => item.section === section).reduce((total, item) => total + item.amount, 0);
  const available = Math.max(0, q(sum("earning") - sum("deduction")));
  const amount = q(Math.min(tax.amount, available));
  const warnings = amount < tax.amount ? [{ kind: "tax_short", employeeId: ctx.employee.id, params: { left: q(tax.amount - amount) } }] : [];
  if (amount <= 0) return { items: [], warnings };
  return { items: [{ section: "deduction", kind: "tax", name: TAX_LINE_NAME, amount }], warnings };
};
