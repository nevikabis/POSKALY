import "server-only";

import { and, asc, desc, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { defaultLocale, isValidLocale, type Locale } from "@/config/i18n.config";
import { AuthorizationError, ConflictError, NotFoundError, ServiceUnavailableError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { audit } from "@/lib/audit";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { actorValues } from "@/lib/accounting/books-db";
import { isDuplicateKey } from "@/lib/accounting/money-docs";
import { businessDay } from "@/lib/dates/business-time";
import { printHtmlToPdf, PdfUnavailableError } from "@/lib/exports/chrome-pdf";
import { formatDay, reportHtml } from "@/lib/exports/report-html";
import { safeFilename, type ExportRow, type ReportDocument } from "@/lib/exports/report-document";
import { hrFeatureOn } from "@/lib/hr/hr-features";
import type { PayFrequency, TaxDeclarationKind, TaxYearRules, TaxYearStatus } from "@/lib/hr/hr-values";
import { loadPayEmployee, type PayEmployee } from "@/lib/hr/pay-access";
import { declaredFor, taxableLookups, taxHistories, taxYearWithSlabs, type TaxRunEntry, type TaxYearRow } from "@/lib/hr/pay-steps/tax";
import {
  annualTax,
  cleanRules,
  NOTHING_DECLARED,
  parseTaxYearFile,
  regularPayFromRate,
  regularPeriodsLeft,
  roundTax,
  taxYearFile,
  taxYearProblems,
  type AnnualTax,
  type TaxDeclared,
  type TaxSlab,
  type TaxYearFile,
  type TaxYearShape,
} from "@/lib/hr/tax-rules";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { notificationTranslator, type NotificationTranslator } from "@/lib/notifications/notification-text";
import { getDb } from "@/lib/pg/client";
import { employeePayItems, employeePayRates, employees, employeeTaxDeclarations, hrTaxSlabs, hrTaxYears, payRunItems, payRunLines, payRuns } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";

/**
 * Income tax (docs/HRM2_PLAN.md §4.7, E1, Q17, Q18): the owner's tax years,
 * what employees declare, what was kept back, and the yearly certificate.
 * The tax of each pay run is the pay step's (lib/hr/pay-steps/tax.ts); the
 * rules are pure (lib/hr/tax-rules.ts).
 *
 * - **Tax years** hold slabs and rules; posify ships none (E1). A year is a
 *   draft until its owner makes it active; one at a time is active (the
 *   database says so too), a closed one changes no more. A draft nobody
 *   declared against may be removed.
 * - **Files:** a year exports to JSON (slabs and rules, nobody's data) and an
 *   imported file always arrives as a draft, to be read before it is used.
 * - **Declarations** (an investment, other income, an exemption) count in
 *   the year's tax from the next pay run worked out.
 * - **The certificate** lists, for one person and one year, each approved
 *   pay run's taxable pay and the tax it kept back, as a PDF.
 *
 * Who: `hr.view_pay` sees, `hr.manage_statutory` changes; someone bound to
 * some branches only their branches' people. The activity log names years and
 * declarations, never an amount (P34).
 */

const VIEW_PERMISSION = "hr.view_pay";
const MANAGE_PERMISSION = "hr.manage_statutory";
const POSTED = ["approved", "part_paid", "paid"] as const;


const canManage = (viewer: Pick<AccountingViewer, "permissions">) => hasPermission(viewer.permissions, MANAGE_PERMISSION);

function assertCanView(viewer: Pick<AccountingViewer, "permissions">): void {
  if (!hasPermission(viewer.permissions, VIEW_PERMISSION)) throw new AuthorizationError("You cannot see pay");
}

function assertCanManage(actor: Pick<AccountingViewer, "permissions">): void {
  if (!canManage(actor)) throw new AuthorizationError("You cannot change tax years or declarations");
}

const throwProblems = (problems: Record<string, string>) => {
  if (Object.keys(problems).length) throw new ValidationError(Object.fromEntries(Object.entries(problems).map(([field, message]) => [field, [message]])));
};

// ---------------------------------------------------------------------------
// Tax years

export interface TaxYearSummary {
  id: string;
  name: string;
  fromDay: string;
  toDay: string;
  status: TaxYearStatus;
}

export interface TaxYearView extends TaxYearSummary {
  slabs: TaxSlab[];
  rules: TaxYearRules;
  /** Declarations made against it: a year with any is closed rather than removed. */
  declarations: number;
  can: { edit: boolean; remove: boolean; activate: boolean; close: boolean };
}

export interface TaxYearList {
  items: TaxYearView[];
  currency: string;
  canManage: boolean;
}

export interface TaxYearInput {
  name: string;
  fromDay: string;
  toDay: string;
  slabs: readonly TaxSlab[];
  rules?: TaxYearRules | null;
}

const summaryOf = (row: Pick<typeof hrTaxYears.$inferSelect, "_id" | "name" | "fromDay" | "toDay" | "status">): TaxYearSummary => ({
  id: row._id,
  name: row.name,
  fromDay: row.fromDay,
  toDay: row.toDay,
  status: row.status,
});

async function yearViews(rows: Array<typeof hrTaxYears.$inferSelect>, viewer: Pick<AccountingViewer, "permissions">): Promise<TaxYearView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const [slabs, counts] = await Promise.all([
    getDb().select().from(hrTaxSlabs).where(inArray(hrTaxSlabs.taxYearId, ids)).orderBy(asc(hrTaxSlabs.position)),
    getDb()
      .select({ taxYearId: employeeTaxDeclarations.taxYearId, count: sql<number>`count(*)::int` })
      .from(employeeTaxDeclarations)
      .where(inArray(employeeTaxDeclarations.taxYearId, ids))
      .groupBy(employeeTaxDeclarations.taxYearId),
  ]);
  const manage = canManage(viewer);
  const active = rows.find((row) => row.status === "active");
  return rows.map((row) => {
    const declarations = counts.find((entry) => entry.taxYearId === row._id)?.count ?? 0;
    return {
      ...summaryOf(row),
      slabs: slabs.filter((slab) => slab.taxYearId === row._id).map((slab) => ({ upTo: slab.upTo ?? null, rate: slab.rate })),
      rules: row.rules ?? {},
      declarations,
      can: {
        edit: manage && row.status !== "closed",
        remove: manage && row.status === "draft" && declarations === 0,
        activate: manage && row.status !== "active" && !active,
        close: manage && row.status === "active",
      },
    };
  });
}

export async function listTaxYears(viewer: AccountingViewer): Promise<TaxYearList> {
  assertCanView(viewer);
  const { currency } = await accountingContext();
  const rows = await getDb().select().from(hrTaxYears).orderBy(desc(hrTaxYears.fromDay), desc(hrTaxYears._id));
  return { items: await yearViews(rows, viewer), currency, canManage: canManage(viewer) };
}

async function loadYear(id: string, executor: Tx | ReturnType<typeof getDb> = getDb()) {
  const [row] = isValidId(id) ? await executor.select().from(hrTaxYears).where(eq(hrTaxYears._id, id)).limit(1) : [];
  if (!row) throw new NotFoundError("Tax year");
  return row;
}

export async function getTaxYear(id: string, viewer: AccountingViewer): Promise<TaxYearView> {
  assertCanView(viewer);
  return (await yearViews([await loadYear(id)], viewer))[0]!;
}

/** The year as it will be stored: checked as a whole, money to the currency, empty rules dropped. */
function cleaned(input: TaxYearInput, currency: string): TaxYearShape {
  const year: TaxYearShape = {
    name: String(input.name ?? "").trim(),
    fromDay: input.fromDay,
    toDay: input.toDay,
    slabs: (input.slabs ?? []).map((slab) => ({ upTo: slab.upTo === null ? null : quantizeToCurrency(Number(slab.upTo), currency), rate: Math.round(Number(slab.rate) * 10_000) / 10_000 })),
    rules: cleanRules(input.rules),
  };
  if (year.rules.exemption?.cap) year.rules.exemption.cap = quantizeToCurrency(year.rules.exemption.cap, currency);
  if (year.rules.rebate?.capAmount) year.rules.rebate.capAmount = quantizeToCurrency(year.rules.rebate.capAmount, currency);
  if (year.rules.minimumTax) year.rules.minimumTax = quantizeToCurrency(year.rules.minimumTax, currency);
  throwProblems(taxYearProblems(year));
  return year;
}

async function writeSlabs(tx: Tx, taxYearId: string, slabs: readonly TaxSlab[]): Promise<void> {
  await tx.delete(hrTaxSlabs).where(eq(hrTaxSlabs.taxYearId, taxYearId));
  await tx.insert(hrTaxSlabs).values(slabs.map((slab, position) => ({ taxYearId, position, upTo: slab.upTo, rate: slab.rate })));
}

async function insertYear(year: TaxYearShape): Promise<string> {
  return withTransaction("hr.tax_year.create", async (tx) => {
    const [row] = await tx
      .insert(hrTaxYears)
      .values({ name: year.name, fromDay: year.fromDay, toDay: year.toDay, status: "draft", rules: year.rules })
      .returning({ _id: hrTaxYears._id });
    await writeSlabs(tx, row!._id, year.slabs);
    return row!._id;
  });
}

export async function createTaxYear(input: TaxYearInput, actor: AccountingActor): Promise<TaxYearView> {
  assertCanManage(actor);
  const { currency } = await accountingContext();
  const year = cleaned(input, currency);
  const id = await insertYear(year);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "taxYear",
    resourceId: id,
    resourceName: year.name,
    changes: { summary: `Tax year "${year.name}" made as a draft (${year.fromDay} to ${year.toDay}, ${year.slabs.length} ${year.slabs.length === 1 ? "slab" : "slabs"})` },
  });
  return getTaxYear(id, actor);
}

export async function updateTaxYear(id: string, input: Partial<TaxYearInput>, actor: AccountingActor): Promise<TaxYearView> {
  assertCanManage(actor);
  const before = await loadYear(id);
  if (before.status === "closed") throw new ConflictError("A closed tax year changes no more");
  const { currency } = await accountingContext();
  const current = await taxYearWithSlabs(getDb(), before._id);
  const year = cleaned(
    {
      name: input.name ?? before.name,
      fromDay: input.fromDay ?? before.fromDay,
      toDay: input.toDay ?? before.toDay,
      slabs: input.slabs ?? current?.slabs ?? [],
      rules: input.rules === undefined ? before.rules : input.rules,
    },
    currency,
  );
  await withTransaction("hr.tax_year.update", async (tx) => {
    const [row] = await tx
      .update(hrTaxYears)
      .set({ name: year.name, fromDay: year.fromDay, toDay: year.toDay, rules: year.rules, updatedAt: new Date() })
      .where(and(eq(hrTaxYears._id, before._id), ne(hrTaxYears.status, "closed")))
      .returning({ _id: hrTaxYears._id });
    if (!row) throw new ConflictError("This tax year was closed meanwhile");
    await writeSlabs(tx, before._id, year.slabs);
  });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "taxYear",
    resourceId: before._id,
    resourceName: year.name,
    changes: {
      summary: `Tax year "${year.name}" changed${before.status === "active" ? " while active: the next pay runs worked out use it" : ""}`,
      before: { name: before.name, from: before.fromDay, to: before.toDay, slabs: current?.slabs.length ?? 0 },
      after: { name: year.name, from: year.fromDay, to: year.toDay, slabs: year.slabs.length },
    },
  });
  return getTaxYear(before._id, actor);
}

export async function deleteTaxYear(id: string, actor: AccountingActor): Promise<void> {
  assertCanManage(actor);
  const before = await loadYear(id);
  if (before.status !== "draft") throw new ConflictError("Only a draft tax year can be removed: close this one instead");
  const [declared] = await getDb().select({ id: employeeTaxDeclarations._id }).from(employeeTaxDeclarations).where(eq(employeeTaxDeclarations.taxYearId, before._id)).limit(1);
  if (declared) throw new ConflictError("Employees declared against this tax year: it cannot be removed");
  await getDb()
    .delete(hrTaxYears)
    .where(and(eq(hrTaxYears._id, before._id), eq(hrTaxYears.status, "draft")));
  await audit(actor.audit, { action: "DELETE", resource: "taxYear", resourceId: before._id, resourceName: before.name, changes: { summary: `Tax year "${before.name}" removed` } });
}

/** Makes a year the active one (only while no other is), or closes the active one. */
export async function setTaxYearStatus(id: string, input: { status: "active" | "closed" }, actor: AccountingActor): Promise<TaxYearView> {
  assertCanManage(actor);
  const before = await loadYear(id);
  if (before.status === input.status) return getTaxYear(before._id, actor);
  if (input.status === "closed" && before.status !== "active") throw new ConflictError("Only the active tax year can be closed");
  if (input.status === "active") {
    const [other] = await getDb()
      .select({ name: hrTaxYears.name })
      .from(hrTaxYears)
      .where(and(eq(hrTaxYears.status, "active"), ne(hrTaxYears._id, before._id)))
      .limit(1);
    if (other) throw new ConflictError(`"${other.name}" is the active tax year: close it first`);
    const slabs = await getDb().select({ id: hrTaxSlabs._id }).from(hrTaxSlabs).where(eq(hrTaxSlabs.taxYearId, before._id)).limit(1);
    if (slabs.length === 0) throw new ValidationError({ slabs: ["Add the slabs first"] });
  }
  try {
    await getDb().update(hrTaxYears).set({ status: input.status, updatedAt: new Date() }).where(eq(hrTaxYears._id, before._id));
  } catch (error) {
    if (isDuplicateKey(error)) throw new ConflictError("Another tax year was made active meanwhile: close it first");
    throw error;
  }
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "taxYear",
    resourceId: before._id,
    resourceName: before.name,
    changes: {
      summary: input.status === "active" ? `Tax year "${before.name}" made active: pay runs keep income tax back by it` : `Tax year "${before.name}" closed`,
      before: { status: before.status },
      after: { status: input.status },
    },
  });
  return getTaxYear(before._id, actor);
}

/** A year as its file: slabs and rules, nobody's data. */
export async function exportTaxYear(id: string, viewer: AccountingViewer): Promise<{ filename: string; file: TaxYearFile }> {
  assertCanView(viewer);
  const year = await taxYearWithSlabs(getDb(), (await loadYear(id))._id);
  return { filename: `${safeFilename(`tax-year-${year!.name}`)}.json`, file: taxYearFile(year!) };
}

/** A year read from its file, always as a draft (E1): the owner reads it, then makes it active. */
export async function importTaxYear(file: unknown, actor: AccountingActor): Promise<TaxYearView> {
  assertCanManage(actor);
  const parsed = parseTaxYearFile(file);
  if ("problems" in parsed) throwProblems(parsed.problems);
  const { currency } = await accountingContext();
  const year = cleaned((parsed as { year: TaxYearShape }).year as TaxYearInput, currency);
  const id = await insertYear(year);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "taxYear",
    resourceId: id,
    resourceName: year.name,
    changes: { summary: `Tax year "${year.name}" imported from a file, as a draft (${year.fromDay} to ${year.toDay})` },
    metadata: { kind: "import" },
  });
  return getTaxYear(id, actor);
}

// ---------------------------------------------------------------------------
// One employee's tax: declarations, what was kept, the year's estimate

export interface TaxDeclarationView {
  id: string;
  kind: TaxDeclarationKind;
  name: string;
  amount: number;
  by: string | null;
  createdAt: string;
}

export interface EmployeeTaxView {
  employee: { id: string; name: string; code: string };
  currency: string;
  /** The years to choose from (a draft one to declare ahead). */
  years: TaxYearSummary[];
  year: TaxYearSummary | null;
  declarations: TaxDeclarationView[];
  declared: TaxDeclared;
  soFar: { taxable: number; withheld: number };
  runs: TaxRunEntry[];
  /** The active year only: the year's tax as it stands, and what is still to be kept back over the regular runs left. */
  estimate: { annual: AnnualTax; periodsLeft: number; toKeep: number } | null;
  can: { edit: boolean };
}

async function declarationRows(employeeId: string, taxYearId: string): Promise<TaxDeclarationView[]> {
  const rows = await getDb()
    .select()
    .from(employeeTaxDeclarations)
    .where(and(eq(employeeTaxDeclarations.employeeId, employeeId), eq(employeeTaxDeclarations.taxYearId, taxYearId)))
    .orderBy(asc(employeeTaxDeclarations.createdAt), asc(employeeTaxDeclarations._id));
  return rows.map((row) => ({ id: row._id, kind: row.kind, name: row.name, amount: row.amount, by: row.byName ?? null, createdAt: row.createdAt.toISOString() }));
}

/** The year a screen shows: the one asked for, else the active one, else the latest. */
async function chosenYear(yearId: string | undefined): Promise<{ years: TaxYearSummary[]; year: TaxYearRow | null }> {
  const rows = await getDb().select().from(hrTaxYears).orderBy(desc(hrTaxYears.fromDay), desc(hrTaxYears._id));
  const years = rows.map(summaryOf);
  const chosen = (yearId ? years.find((year) => year.id === yearId) : undefined) ?? years.find((year) => year.status === "active") ?? years[0];
  if (yearId && !years.some((year) => year.id === yearId)) throw new NotFoundError("Tax year");
  return { years, year: chosen ? await taxYearWithSlabs(getDb(), chosen.id) : null };
}

export async function employeeTax(employeeId: string, query: { yearId?: string }, viewer: AccountingViewer, now = new Date()): Promise<EmployeeTaxView> {
  assertCanView(viewer);
  const employee = await loadPayEmployee(employeeId, viewer.scope);
  const { currency, timezone } = await accountingContext();
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const { years, year } = await chosenYear(query.yearId);
  const base: EmployeeTaxView = {
    employee: { id: employee._id, name: employee.name, code: employee.code },
    currency,
    years,
    year: year ? summaryOf({ _id: year.id, name: year.name, fromDay: year.fromDay, toDay: year.toDay, status: year.status }) : null,
    declarations: [],
    declared: NOTHING_DECLARED,
    soFar: { taxable: 0, withheld: 0 },
    runs: [],
    estimate: null,
    can: { edit: canManage(viewer) && Boolean(year && year.status !== "closed") },
  };
  if (!year) return base;
  const db = getDb();
  const [declarations, declared, histories] = await Promise.all([
    declarationRows(employee._id, year.id),
    declaredFor(db, year.id, [employee._id]),
    taxHistories(db, { employeeIds: [employee._id], year, currency }),
  ]);
  const history = histories.get(employee._id)!;
  base.declarations = declarations;
  base.declared = declared.get(employee._id) ?? NOTHING_DECLARED;
  base.soFar = history.soFar;
  base.runs = history.runs;
  if (year.status === "active" && !(year.rules.exemptEmploymentTypes ?? []).includes((await employmentTypeOf(employee._id))!)) {
    const today = businessDay(now, timezone);
    const frequency = employee.payFrequency as PayFrequency;
    const left = regularPeriodsLeft(frequency, history.lastRegular?.period ?? null, year, employee.hireDate, hr);
    let regular = history.lastRegular?.regular ?? null;
    if (regular === null) {
      const [rates, items] = await Promise.all([
        db.select().from(employeePayRates).where(eq(employeePayRates.employeeId, employee._id)),
        db.select().from(employeePayItems).where(eq(employeePayItems.employeeId, employee._id)),
      ]);
      const day = today < year.fromDay ? year.fromDay : today > year.toDay ? year.toDay : today;
      regular = regularPayFromRate(rates, items, { day, frequency, workDaysPerWeek: employee.workDays.length, weeklyHours: hr.weeklyHours });
    }
    const annual = annualTax(history.soFar.taxable + regular * left, base.declared, year);
    base.estimate = { annual, periodsLeft: left, toKeep: roundTax(annual.tax - history.soFar.withheld, 0, currency) };
  }
  return base;
}

async function employmentTypeOf(employeeId: string) {
  const [row] = await getDb().select({ employmentType: employees.employmentType }).from(employees).where(eq(employees._id, employeeId)).limit(1);
  return row?.employmentType;
}

export interface TaxDeclarationInput {
  taxYearId: string;
  kind: TaxDeclarationKind;
  name: string;
  amount: number;
}

const KIND_WORDS: Record<TaxDeclarationKind, string> = { investment: "investment", other_income: "other income", exemption: "exemption" };

async function openYear(id: string) {
  const year = await loadYear(id);
  if (year.status === "closed") throw new ConflictError("This tax year is closed: its declarations change no more");
  return year;
}

export async function addTaxDeclaration(employeeId: string, input: TaxDeclarationInput, actor: AccountingActor): Promise<EmployeeTaxView> {
  assertCanManage(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  const year = await openYear(input.taxYearId);
  const { currency } = await accountingContext();
  const name = String(input.name ?? "").trim();
  if (!name) throw new ValidationError({ name: ["Say what it is"] });
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount >= 0)) throw new ValidationError({ amount: ["Enter the amount"] });
  const [row] = await getDb()
    .insert(employeeTaxDeclarations)
    .values({ employeeId: employee._id, taxYearId: year._id, kind: input.kind, name: name.slice(0, 120), amount, ...byColumns(actor) })
    .returning({ _id: employeeTaxDeclarations._id });
  await audit(actor.audit, {
    action: "CREATE",
    resource: "taxDeclaration",
    resourceId: row!._id,
    resourceName: employee.code,
    changes: { summary: `Tax declaration "${name}" (${KIND_WORDS[input.kind]}) added for ${employee.name} (${employee.code}), tax year "${year.name}"` },
  });
  return employeeTax(employee._id, { yearId: year._id }, actor);
}

function byColumns(actor: { userId: string; name: string }) {
  const { userId, name } = actorValues(actor);
  return { byUserId: userId, byName: name };
}

async function loadDeclaration(employee: PayEmployee, declarationId: string) {
  const [row] = isValidId(declarationId)
    ? await getDb()
        .select()
        .from(employeeTaxDeclarations)
        .where(and(eq(employeeTaxDeclarations._id, declarationId), eq(employeeTaxDeclarations.employeeId, employee._id)))
        .limit(1)
    : [];
  if (!row) throw new NotFoundError("Tax declaration");
  return row;
}

export async function updateTaxDeclaration(
  employeeId: string,
  declarationId: string,
  input: Partial<Omit<TaxDeclarationInput, "taxYearId">>,
  actor: AccountingActor,
): Promise<EmployeeTaxView> {
  assertCanManage(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  const before = await loadDeclaration(employee, declarationId);
  const year = await openYear(before.taxYearId);
  const { currency } = await accountingContext();
  const name = input.name === undefined ? before.name : String(input.name).trim();
  if (!name) throw new ValidationError({ name: ["Say what it is"] });
  const amount = input.amount === undefined ? before.amount : quantizeToCurrency(Number(input.amount), currency);
  if (!(amount >= 0)) throw new ValidationError({ amount: ["Enter the amount"] });
  const kind = input.kind ?? before.kind;
  await getDb()
    .update(employeeTaxDeclarations)
    .set({ name: name.slice(0, 120), amount, kind, ...byColumns(actor), updatedAt: new Date() })
    .where(eq(employeeTaxDeclarations._id, before._id));
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "taxDeclaration",
    resourceId: before._id,
    resourceName: employee.code,
    changes: {
      summary: `Tax declaration "${name}" of ${employee.name} (${employee.code}) changed, tax year "${year.name}"`,
      before: { name: before.name, kind: before.kind },
      after: { name, kind },
    },
  });
  return employeeTax(employee._id, { yearId: year._id }, actor);
}

export async function deleteTaxDeclaration(employeeId: string, declarationId: string, actor: AccountingActor): Promise<EmployeeTaxView> {
  assertCanManage(actor);
  const employee = await loadPayEmployee(employeeId, actor.scope);
  const before = await loadDeclaration(employee, declarationId);
  const year = await openYear(before.taxYearId);
  await getDb().delete(employeeTaxDeclarations).where(eq(employeeTaxDeclarations._id, before._id));
  await audit(actor.audit, {
    action: "DELETE",
    resource: "taxDeclaration",
    resourceId: before._id,
    resourceName: employee.code,
    changes: { summary: `Tax declaration "${before.name}" of ${employee.name} (${employee.code}) removed, tax year "${year.name}"` },
  });
  return employeeTax(employee._id, { yearId: year._id }, actor);
}

// ---------------------------------------------------------------------------
// What was kept back: by person and month (HR → Payroll → Tax), and on the payslip

export interface TaxWithheldRow {
  employeeId: string;
  name: string;
  code: string;
  /** By the month of each run's last day, "YYYY-MM". */
  byMonth: Record<string, number>;
  total: number;
}

export interface TaxWithheldReport {
  year: TaxYearSummary | null;
  years: TaxYearSummary[];
  months: string[];
  rows: TaxWithheldRow[];
  totals: { byMonth: Record<string, number>; total: number };
  currency: string;
}

/** The months of a year, "YYYY-MM", first to last. */
function monthsOf(from: string, to: string): string[] {
  const months: string[] = [];
  let month = from.slice(0, 7);
  while (month <= to.slice(0, 7) && months.length < 24) {
    months.push(month);
    const [y, m] = month.split("-").map(Number);
    month = m === 12 ? `${y! + 1}-01` : `${y}-${String(m! + 1).padStart(2, "0")}`;
  }
  return months;
}

/** The income tax the approved runs of a year kept back, by person and month; someone bound to some branches sees their branches' lines. */
export async function taxWithheld(query: { yearId?: string }, viewer: AccountingViewer): Promise<TaxWithheldReport> {
  assertCanView(viewer);
  const { currency } = await accountingContext();
  const { years, year } = await chosenYear(query.yearId);
  const empty: TaxWithheldReport = { year: null, years, months: [], rows: [], totals: { byMonth: {}, total: 0 }, currency };
  if (!year) return empty;
  const months = monthsOf(year.fromDay, year.toDay);
  const scopeIds = viewer.scope.locationIds?.filter(isValidId) ?? null;
  const rows = await getDb()
    .select({
      employeeId: payRunLines.employeeId,
      name: payRunLines.employeeName,
      code: payRunLines.employeeCode,
      month: sql<string>`to_char(${payRuns.periodEnd}, 'YYYY-MM')`,
      amount: sql<number>`sum(${payRunItems.amount})::float8`,
    })
    .from(payRunItems)
    .innerJoin(payRunLines, eq(payRunLines._id, payRunItems.payRunLineId))
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        eq(payRunItems.kind, "tax"),
        eq(payRunItems.section, "deduction"),
        eq(payRunLines.active, true),
        inArray(payRuns.status, [...POSTED]),
        gte(payRuns.periodEnd, year.fromDay),
        lte(payRuns.periodEnd, year.toDay),
        scopeIds === null ? undefined : scopeIds.length ? inArray(payRunLines.locationId, scopeIds) : sql`false`,
      ),
    )
    .groupBy(payRunLines.employeeId, payRunLines.employeeName, payRunLines.employeeCode, sql`to_char(${payRuns.periodEnd}, 'YYYY-MM')`);
  const q = (value: number) => quantizeToCurrency(value, currency);
  const people = new Map<string, TaxWithheldRow>();
  const totals = { byMonth: {} as Record<string, number>, total: 0 };
  for (const row of rows) {
    const person = people.get(row.employeeId) ?? { employeeId: row.employeeId, name: row.name, code: row.code, byMonth: {}, total: 0 };
    person.byMonth[row.month] = q((person.byMonth[row.month] ?? 0) + Number(row.amount));
    person.total = q(person.total + Number(row.amount));
    totals.byMonth[row.month] = q((totals.byMonth[row.month] ?? 0) + Number(row.amount));
    totals.total = q(totals.total + Number(row.amount));
    people.set(row.employeeId, person);
  }
  return {
    year: summaryOf({ _id: year.id, name: year.name, fromDay: year.fromDay, toDay: year.toDay, status: year.status }),
    years,
    months,
    rows: [...people.values()].sort((a, b) => a.name.localeCompare(b.name) || a.code.localeCompare(b.code)),
    totals,
    currency,
  };
}

/**
 * For the payslip (Settings → HR → Income tax, "show on the payslip"): the
 * tax year a run falls in (by its last day, a draft year never) and what each
 * person's approved runs of it kept back up to this run, this one included.
 */
export async function taxKeptThisYear(
  run: { periodEnd: string },
  employeeIds: readonly string[],
  settings: { hr?: unknown },
): Promise<Map<string, { yearName: string; withheld: number }>> {
  const out = new Map<string, { yearName: string; withheld: number }>();
  const hr = normalizeHrSettings(settings.hr);
  if (!hrFeatureOn(hr, "tax") || !hr.tax.showOnPayslip || employeeIds.length === 0) return out;
  const [year] = await getDb()
    .select()
    .from(hrTaxYears)
    .where(and(ne(hrTaxYears.status, "draft"), lte(hrTaxYears.fromDay, run.periodEnd), gte(hrTaxYears.toDay, run.periodEnd)))
    .orderBy(desc(hrTaxYears.fromDay))
    .limit(1);
  if (!year) return out;
  const { currency } = await accountingContext();
  const rows = await getDb()
    .select({ employeeId: payRunLines.employeeId, amount: sql<number>`sum(${payRunItems.amount})::float8` })
    .from(payRunItems)
    .innerJoin(payRunLines, eq(payRunLines._id, payRunItems.payRunLineId))
    .innerJoin(payRuns, eq(payRuns._id, payRunLines.payRunId))
    .where(
      and(
        inArray(payRunLines.employeeId, [...employeeIds]),
        eq(payRunItems.kind, "tax"),
        eq(payRunItems.section, "deduction"),
        eq(payRunLines.active, true),
        inArray(payRuns.status, [...POSTED]),
        gte(payRuns.periodEnd, year.fromDay),
        lte(payRuns.periodEnd, run.periodEnd),
      ),
    )
    .groupBy(payRunLines.employeeId);
  for (const id of employeeIds) {
    const found = rows.find((row) => row.employeeId === id);
    out.set(id, { yearName: year.name, withheld: quantizeToCurrency(Number(found?.amount ?? 0), currency) });
  }
  return out;
}

// ---------------------------------------------------------------------------
// The yearly tax certificate (§4.7)

export interface TaxCertificateFacts {
  business: string;
  currency: string;
  year: Pick<TaxYearSummary, "name" | "fromDay" | "toDay">;
  employee: { name: string; code: string; jobTitle: string | null; taxId: string | null };
  runs: ReadonlyArray<Pick<TaxRunEntry, "number" | "kind" | "periodStart" | "periodEnd" | "payDay" | "taxable" | "withheld">>;
  declared: TaxDeclared;
  /** "Made 2 Jul 2027 10:00", already worded. */
  generatedAt?: string | null;
}

/** One person's certificate for one year as a document, in the given words. Pure: the snapshot test reads it. */
export function taxCertificateDocument(facts: TaxCertificateFacts, t: NotificationTranslator): ReportDocument {
  const locale = t.locale;
  const q = (value: number) => quantizeToCurrency(value, facts.currency);
  const period = (from: string, to: string) => `${formatDay(from, locale)} – ${formatDay(to, locale)}`;
  const taxable = q(facts.runs.reduce((total, run) => total + run.taxable, 0));
  const withheld = q(facts.runs.reduce((total, run) => total + run.withheld, 0));
  const rows: ExportRow[] = [
    ...facts.runs.map((run) => ({
      cells: {
        run: run.kind === "bonus" ? `${run.number} · ${t("hr.tax.certificate.bonus", "Bonus")}` : run.number,
        period: period(run.periodStart, run.periodEnd),
        payDay: formatDay(run.payDay, locale),
        taxable: run.taxable,
        withheld: run.withheld,
      },
    })),
    { style: "total" as const, cells: { run: t("hr.tax.certificate.total", "Total"), period: null, payDay: null, taxable, withheld } },
  ];
  const sections: ReportDocument["sections"] = [
    {
      title: t("hr.tax.certificate.runs", "Pay and income tax kept back"),
      columns: [
        { key: "run", label: t("hr.tax.certificate.run", "Pay run") },
        { key: "period", label: t("hr.tax.certificate.period", "Period") },
        { key: "payDay", label: t("hr.tax.certificate.payDay", "Pay day") },
        { key: "taxable", label: t("hr.tax.certificate.taxable", "Taxable pay"), kind: "money" as const },
        { key: "withheld", label: t("hr.tax.certificate.withheld", "Income tax kept back"), kind: "money" as const },
      ],
      rows,
      note: facts.runs.length ? undefined : t("hr.tax.certificate.noRuns", "No approved pay run in this tax year."),
    },
  ];
  const declaredRows = (["investment", "other_income", "exemption"] as const)
    .filter((kind) => facts.declared[kind] > 0)
    .map((kind) => ({ cells: { label: t(`hr.tax.declarationKinds.${kind}`, KIND_WORDS[kind]), value: q(facts.declared[kind]) } }));
  if (declaredRows.length) {
    sections.push({
      title: t("hr.tax.certificate.declared", "Declared by the employee"),
      columns: [
        { key: "label", label: t("hr.tax.certificate.item", "Item") },
        { key: "value", label: t("hr.tax.certificate.amount", "Amount"), kind: "money" as const },
      ],
      rows: declaredRows,
    });
  }
  sections.push({
    title: t("hr.tax.certificate.statement", "Statement"),
    columns: [{ key: "text", label: "" }],
    rows: [
      {
        cells: {
          text: t("hr.tax.certificate.statementText", "{business} kept back {amount} of income tax from the pay of {name} in the tax year {year}.", {
            business: facts.business || "—",
            amount: new Intl.NumberFormat(`${locale}-u-nu-latn`, { style: "currency", currency: facts.currency }).format(withheld),
            name: facts.employee.name,
            year: facts.year.name,
          }),
        },
      },
      { cells: { text: t("hr.tax.certificate.signature", "Signed for the employer: ______________________") } },
    ],
  });
  return {
    title: t("hr.tax.certificate.title", "Tax deduction certificate"),
    business: facts.business,
    meta: [
      { label: t("hr.tax.certificate.employee", "Employee"), value: `${facts.employee.name} · ${facts.employee.code}` },
      ...(facts.employee.jobTitle ? [{ label: t("hr.tax.certificate.job", "Job"), value: facts.employee.jobTitle }] : []),
      ...(facts.employee.taxId ? [{ label: t("hr.tax.certificate.taxId", "Tax ID"), value: facts.employee.taxId }] : []),
      { label: t("hr.tax.certificate.year", "Tax year"), value: `${facts.year.name} (${period(facts.year.fromDay, facts.year.toDay)})` },
    ],
    currency: facts.currency,
    locale,
    direction: t.direction,
    sections,
    footer: facts.generatedAt ?? undefined,
    filename: safeFilename(`tax-certificate-${facts.year.name}-${facts.employee.code}`),
  };
}

function languageOf(settings: Pick<ISettingsData, "general">, asked?: string | null): Locale {
  if (asked && isValidLocale(asked)) return asked;
  const business = String(settings.general?.defaultLanguage ?? "");
  return isValidLocale(business) ? business : defaultLocale;
}

/** One person's certificate for a year (the active one, else the latest) as a PDF; 503 `PDF_UNAVAILABLE` without Chrome. */
export async function taxCertificatePdf(
  employeeId: string,
  query: { yearId?: string; locale?: string },
  viewer: AccountingActor,
  now = new Date(),
): Promise<{ filename: string; pdf: Buffer }> {
  assertCanView(viewer);
  const employee = await loadPayEmployee(employeeId, viewer.scope);
  const settings = await getSettingsLean();
  const { currency, timezone } = await accountingContext();
  const { year } = await chosenYear(query.yearId);
  if (!year) throw new NotFoundError("Tax year");
  if (year.status === "draft") throw new ConflictError("A draft tax year has no certificate: make it active first");
  const db = getDb();
  const [lookups, [person], declared] = await Promise.all([
    taxableLookups(db, [employee._id]),
    db.select({ jobTitle: employees.jobTitle, taxId: employees.taxId }).from(employees).where(eq(employees._id, employee._id)).limit(1),
    declaredFor(db, year.id, [employee._id]),
  ]);
  const history = (await taxHistories(db, { employeeIds: [employee._id], year, currency }, lookups)).get(employee._id)!;
  const locale = languageOf(settings, query.locale);
  const t = notificationTranslator(locale);
  let made: string;
  try {
    made = new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { dateStyle: "medium", timeStyle: "short", timeZone: timezone }).format(now);
  } catch {
    made = now.toISOString();
  }
  const doc = taxCertificateDocument(
    {
      business: settings.general?.storeName?.trim() || "",
      currency,
      year,
      employee: { name: employee.name, code: employee.code, jobTitle: person?.jobTitle ?? null, taxId: person?.taxId ?? null },
      runs: history.runs,
      declared: declared.get(employee._id) ?? NOTHING_DECLARED,
      generatedAt: t("hr.payslip.generated", "Made {at}", { at: made }),
    },
    t,
  );
  let pdf: Buffer;
  try {
    pdf = await printHtmlToPdf(reportHtml(doc), { direction: doc.direction, footerText: [doc.business, doc.title].filter(Boolean).join(" · ") });
  } catch (error) {
    if (error instanceof PdfUnavailableError) throw new ServiceUnavailableError(error.message, undefined, "PDF_UNAVAILABLE");
    throw error;
  }
  await audit(viewer.audit, {
    action: "EXPORT",
    resource: "taxYear",
    resourceId: year.id,
    resourceName: year.name,
    changes: { summary: `Printed the tax certificate of ${employee.name} (${employee.code}) for "${year.name}"` },
  });
  return { filename: `${doc.filename}.pdf`, pdf };
}

