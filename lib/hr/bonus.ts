import "server-only";

import { and, asc, eq, gte, inArray, or, sql } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { assertLocationAccess } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { accountLabels, labelOf, type AccountLabel } from "@/lib/accounting/money-docs";
import { businessDay, isDay } from "@/lib/dates/business-time";
import type { BonusSeedLine } from "@/lib/hr/bonus-draft";
import { assessBonus, type BonusExclusion, type BonusPayItem, type BonusRules } from "@/lib/hr/bonus-rules";
import { EMPLOYMENT_TYPES, type BonusBasis, type EmploymentType, type HrAppliesTo, type PayType } from "@/lib/hr/hr-values";
import { payAccountOptions, type PayAccountOption } from "@/lib/hr/pay-accounts";
import { employeeInScope } from "@/lib/hr/pay-access";
import { createPayRun, loadPayRun, recalculatePayRun, type PayRunView } from "@/lib/hr/pay-runs";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { employeePayItems, employeePayRates, employees, hrBonusTemplates, hrDepartments, locations, payRunItems, payRunLines, userExtraRoles, users } from "@/lib/pg/schema";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Festival bonuses (docs/HRM2_PLAN.md §4.5, E2, Q14, Q15): the templates an
 * owner words (none ships, E1), the preview of a bonus run (everyone, who is
 * left out and why, each amount), the bonus run made from it (a `kind =
 * bonus` pay run through lib/hr/pay-runs.ts, so approving, paying, voiding
 * and payslips are a pay run's), and one person's bonus changed or taken off
 * its draft. The rules are lib/hr/bonus-rules.ts; working a bonus draft out
 * is lib/hr/bonus-draft.ts.
 *
 * Who: `hr.view_pay` sees the templates; `hr.give_bonus` (with
 * `hr.run_payroll`) writes them and makes bonus runs. The routes refuse while
 * Settings → HR → Festival bonuses is off. The activity log never carries an
 * amount (§4.22).
 */

const VIEW_PERMISSION = "hr.view_pay";
const GIVE_PERMISSION = "hr.give_bonus";

const can = (viewer: Pick<AccountingViewer, "permissions">, key: string) => hasPermission(viewer.permissions, key);
export const canGiveBonus = (viewer: Pick<AccountingViewer, "permissions">) => can(viewer, GIVE_PERMISSION) && can(viewer, "hr.run_payroll");

function assertCanView(viewer: Pick<AccountingViewer, "permissions">): void {
  if (!can(viewer, VIEW_PERMISSION)) throw new AuthorizationError("You cannot see pay");
}

function assertCanGive(actor: Pick<AccountingViewer, "permissions">): void {
  if (!canGiveBonus(actor)) throw new AuthorizationError("You cannot give bonuses");
}

// ---------------------------------------------------------------------------
// Templates

export interface BonusTemplateView extends BonusRules {
  id: string;
  name: string;
  recoverAdvances: boolean;
  account: AccountLabel | null;
  taxable: boolean;
  isActive: boolean;
  updatedAt: string;
}

export interface BonusTemplateInput extends BonusRules {
  name: string;
  recoverAdvances: boolean;
  accountId?: string | null;
  taxable: boolean;
  isActive?: boolean;
}

type TemplateRow = typeof hrBonusTemplates.$inferSelect;

/**
 * `employment_types` is a plain `text[]`; the schema's `.array().$type<EmploymentType[]>()` types it one array too
 * deep, so it is read and written through these two.
 */
const employmentTypesOf = (row: Pick<TemplateRow, "employmentTypes">) => row.employmentTypes as unknown as EmploymentType[];
const employmentTypesColumn = (types: readonly EmploymentType[]) => [...types] as unknown as TemplateRow["employmentTypes"];

function templateView(row: TemplateRow, accounts: Awaited<ReturnType<typeof accountLabels>>): BonusTemplateView {
  return {
    id: row._id,
    name: row.name,
    basis: row.basis,
    value: row.value,
    minServiceMonths: row.minServiceMonths,
    prorateByService: row.prorateByService,
    includeProbation: row.includeProbation,
    employmentTypes: employmentTypesOf(row),
    appliesTo: row.appliesTo,
    recoverAdvances: row.recoverAdvances,
    account: row.accountId ? labelOf(accounts, row.accountId) : null,
    taxable: row.taxable,
    isActive: row.isActive,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listBonusTemplates(viewer: AccountingViewer): Promise<{ items: BonusTemplateView[]; canEdit: boolean }> {
  assertCanView(viewer);
  const rows = await getDb().select().from(hrBonusTemplates).orderBy(sql`${hrBonusTemplates.isActive} desc`, asc(hrBonusTemplates.name), asc(hrBonusTemplates._id));
  const accounts = await accountLabels(rows.map((row) => row.accountId));
  return { items: rows.map((row) => templateView(row, accounts)), canEdit: canGiveBonus(viewer) };
}

/** The rules as they may be kept: a percent within 1000, the lists without repeats, `everyone` with no lists. */
function cleanRules(input: BonusRules): BonusRules {
  const value = Number(input.value);
  if (!Number.isFinite(value) || value < 0) throw new ValidationError({ value: ["Enter the bonus"] });
  if (input.basis !== "fixed" && value > 1000) throw new ValidationError({ value: ["Enter a percent from 0 to 1000"] });
  if (value === 0) throw new ValidationError({ value: ["Enter the bonus"] });
  const months = Math.trunc(Number(input.minServiceMonths) || 0);
  if (months < 0 || months > 600) throw new ValidationError({ minServiceMonths: ["Enter 0 to 600 months"] });
  const unique = <T>(values: readonly T[] | undefined) => [...new Set(values ?? [])];
  const appliesTo: HrAppliesTo = input.appliesTo?.everyone
    ? { everyone: true }
    : {
        everyone: false,
        departmentIds: unique(input.appliesTo?.departmentIds).filter(isValidId),
        jobTitles: unique(input.appliesTo?.jobTitles?.map((title) => title.trim()).filter(Boolean)),
        roleIds: unique(input.appliesTo?.roleIds).filter(isValidId),
        employeeIds: unique(input.appliesTo?.employeeIds).filter(isValidId),
      };
  return {
    basis: input.basis,
    value,
    minServiceMonths: months,
    prorateByService: Boolean(input.prorateByService),
    includeProbation: Boolean(input.includeProbation),
    employmentTypes: unique(input.employmentTypes).filter((type): type is EmploymentType => (EMPLOYMENT_TYPES as readonly string[]).includes(type)),
    appliesTo,
  };
}

async function checkedExpenseAccount(accountId: string | null | undefined): Promise<string | null> {
  if (!accountId) return null;
  const { expense } = await payAccountOptions();
  if (!expense.some((option) => option.id === accountId)) throw new ValidationError({ accountId: ["Choose an expense account"] });
  return accountId;
}

const BASIS_WORDS: Record<BonusBasis, string> = { percent_basic: "a percent of basic pay", percent_gross: "a percent of gross pay", fixed: "a fixed amount" };

/** A new template (`id` null) or the whole of one again. */
export async function saveBonusTemplate(id: string | null, input: BonusTemplateInput, actor: AccountingActor): Promise<BonusTemplateView> {
  assertCanGive(actor);
  const name = String(input.name ?? "").trim().slice(0, 80);
  if (!name) throw new ValidationError({ name: ["Name the template"] });
  const rules = cleanRules(input);
  const values = {
    name,
    ...rules,
    employmentTypes: employmentTypesColumn(rules.employmentTypes),
    recoverAdvances: Boolean(input.recoverAdvances),
    accountId: await checkedExpenseAccount(input.accountId),
    taxable: input.taxable !== false,
    isActive: input.isActive !== false,
  };
  let row: TemplateRow | undefined;
  let before: TemplateRow | undefined;
  if (id) {
    if (!isValidId(id)) throw new NotFoundError("Bonus template");
    [before] = await getDb().select().from(hrBonusTemplates).where(eq(hrBonusTemplates._id, id)).limit(1);
    if (!before) throw new NotFoundError("Bonus template");
    [row] = await getDb().update(hrBonusTemplates).set(values).where(eq(hrBonusTemplates._id, id)).returning();
  } else {
    [row] = await getDb().insert(hrBonusTemplates).values(values).returning();
  }
  // P34: the rules by name, never the bonus's value.
  const facts = (entry: Pick<TemplateRow, "name" | "basis" | "minServiceMonths" | "prorateByService" | "includeProbation" | "recoverAdvances" | "taxable" | "isActive">) => ({
    name: entry.name,
    basis: entry.basis,
    minServiceMonths: entry.minServiceMonths,
    prorateByService: entry.prorateByService,
    includeProbation: entry.includeProbation,
    recoverAdvances: entry.recoverAdvances,
    taxable: entry.taxable,
    active: entry.isActive,
  });
  await audit(actor.audit, {
    action: id ? "UPDATE" : "CREATE",
    resource: "bonusTemplate",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: {
      summary: id ? `Changed the bonus template "${row!.name}"` : `Made the bonus template "${row!.name}", ${BASIS_WORDS[row!.basis]}`,
      ...(before ? { before: facts(before) } : {}),
      after: facts(row!),
    },
  });
  return templateView(row!, await accountLabels([row!.accountId]));
}

// ---------------------------------------------------------------------------
// The bonus run's form and preview

export interface BonusFormOptions {
  templates: BonusTemplateView[];
  branches: Array<{ id: string; name: string }>;
  wholeBusiness: boolean;
  departments: Array<{ id: string; name: string }>;
  /** Where a bonus may be booked, and where it goes when its template names none. */
  expenseAccounts: PayAccountOption[];
  defaultExpenseAccountId: string | null;
  /** Probation is switched on: only then does "include people on probation" mean anything. */
  probationOn: boolean;
  /** Settings → HR → Probation's "bonus during probation", a new template's starting value. */
  bonusDuringProbation: boolean;
  today: string;
  currency: string;
  canGive: boolean;
}

export async function bonusFormOptions(viewer: AccountingViewer, now = new Date()): Promise<BonusFormOptions> {
  assertCanView(viewer);
  const [settings, { currency, timezone }] = await Promise.all([getSettingsLean(), accountingContext()]);
  const hr = normalizeHrSettings(settings.hr);
  const [templates, branches, departments, accounts] = await Promise.all([
    listBonusTemplates(viewer),
    visibleBranches(viewer.scope),
    getDb().select({ id: hrDepartments._id, name: hrDepartments.name }).from(hrDepartments).orderBy(asc(hrDepartments.name)),
    payAccountOptions(),
  ]);
  return {
    templates: templates.items.filter((template) => template.isActive),
    branches: branches.map((branch) => ({ id: branch._id, name: branch.name })),
    wholeBusiness: viewer.scope.locationIds === null,
    departments,
    expenseAccounts: accounts.expense,
    defaultExpenseAccountId: accounts.defaultExpenseAccountId,
    probationOn: hr.probation.enabled,
    bonusDuringProbation: hr.probation.bonusDuring,
    today: businessDay(now, timezone),
    currency,
    canGive: canGiveBonus(viewer),
  };
}

export interface BonusPreviewInput {
  templateId?: string | null;
  title: string;
  rules: BonusRules;
  payDay: string;
  locationId?: string | null;
}

export interface BonusPreviewRow {
  employee: { id: string; code: string; name: string };
  jobTitle: string | null;
  departmentName: string | null;
  location: { id: string; name: string };
  serviceMonths: number;
  payType: PayType | null;
  basic: number;
  gross: number;
  /** The share of a full bonus their service earns. */
  factor: number;
  eligible: boolean;
  reason: BonusExclusion | null;
  /** What the rules give them; 0 when left out. */
  amount: number;
}

export interface BonusPreview {
  title: string;
  payDay: string;
  currency: string;
  rows: BonusPreviewRow[];
  /** Those who qualify, and what the rules give them all. */
  people: number;
  total: number;
}

interface CheckedPreview {
  title: string;
  templateId: string | null;
  accountId: string | null;
  rules: BonusRules;
  payDay: string;
  locationId: string | null;
}

async function checkedPreviewInput(input: BonusPreviewInput, actor: Pick<AccountingViewer, "scope">): Promise<CheckedPreview> {
  const title = String(input.title ?? "").trim().slice(0, 120);
  if (!title) throw new ValidationError({ title: ["Name the bonus"] });
  if (!isDay(input.payDay)) throw new ValidationError({ payDay: ["Choose the pay day"] });
  const locationId = input.locationId || null;
  if (locationId) {
    assertLocationAccess(actor.scope, locationId);
    const [branch] = await getDb().select({ _id: locations._id }).from(locations).where(eq(locations._id, locationId)).limit(1);
    if (!branch) throw new ValidationError({ locationId: ["Unknown branch"] });
  } else if (actor.scope.locationIds !== null) throw new ValidationError({ locationId: ["Choose one of your branches"] });
  let templateId: string | null = null;
  let accountId: string | null = null;
  if (input.templateId) {
    if (!isValidId(input.templateId)) throw new ValidationError({ templateId: ["Unknown template"] });
    const [template] = await getDb().select().from(hrBonusTemplates).where(eq(hrBonusTemplates._id, input.templateId)).limit(1);
    if (!template) throw new ValidationError({ templateId: ["Unknown template"] });
    templateId = template._id;
    accountId = template.accountId ?? null;
  }
  return { title, templateId, accountId, rules: cleanRules(input.rules), payDay: input.payDay, locationId };
}

/** Everyone the bonus could be for, each assessed: in the branch (their home one), still employed or left this year. */
async function assess(input: CheckedPreview, viewer: Pick<AccountingViewer, "scope">, currency: string): Promise<BonusPreviewRow[]> {
  const db = getDb();
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const people = await db
    .select({
      _id: employees._id,
      code: employees.code,
      name: employees.name,
      userId: employees.userId,
      status: employees.status,
      hireDate: employees.hireDate,
      endDate: employees.endDate,
      employmentType: employees.employmentType,
      departmentId: employees.departmentId,
      departmentName: hrDepartments.name,
      jobTitle: employees.jobTitle,
      probationStatus: employees.probationStatus,
      workDays: employees.workDays,
      homeLocationId: employees.homeLocationId,
      locationName: locations.name,
    })
    .from(employees)
    .leftJoin(hrDepartments, eq(hrDepartments._id, employees.departmentId))
    .innerJoin(locations, eq(locations._id, employees.homeLocationId))
    .where(
      and(
        employeeInScope(viewer.scope),
        input.locationId ? eq(employees.homeLocationId, input.locationId) : undefined,
        or(eq(employees.status, "active"), gte(employees.endDate, `${input.payDay.slice(0, 4)}-01-01`)),
      ),
    )
    .orderBy(asc(employees.name), asc(employees.code));
  const ids = people.map((person) => person._id);
  if (ids.length === 0) return [];
  const userIds = people.map((person) => person.userId).filter((id): id is string => Boolean(id));
  const [rates, items, mainRoles, extraRoles] = await Promise.all([
    db.select().from(employeePayRates).where(inArray(employeePayRates.employeeId, ids)),
    db.select().from(employeePayItems).where(inArray(employeePayItems.employeeId, ids)),
    userIds.length ? db.select({ userId: users.id, roleId: users.roleId }).from(users).where(inArray(users.id, userIds)) : Promise.resolve([]),
    userIds.length ? db.select({ userId: userExtraRoles.userId, roleId: userExtraRoles.roleId }).from(userExtraRoles).where(inArray(userExtraRoles.userId, userIds)) : Promise.resolve([]),
  ]);
  const rolesOf = new Map<string, string[]>();
  for (const row of [...mainRoles, ...extraRoles]) {
    if (row.roleId) rolesOf.set(row.userId, [...(rolesOf.get(row.userId) ?? []), row.roleId]);
  }
  const context = { payDay: input.payDay, currency, weeklyHours: hr.weeklyHours, probationOn: hr.probation.enabled };
  return people.map((person) => {
    const assessment = assessBonus(
      input.rules,
      {
        id: person._id,
        status: person.status,
        hireDate: person.hireDate,
        endDate: person.endDate,
        employmentType: person.employmentType,
        departmentId: person.departmentId,
        jobTitle: person.jobTitle,
        roleIds: person.userId ? (rolesOf.get(person.userId) ?? []) : [],
        probationStatus: person.probationStatus,
        workDays: person.workDays,
        rates: rates.filter((rate) => rate.employeeId === person._id),
        items: items.filter((item) => item.employeeId === person._id) satisfies BonusPayItem[],
      },
      context,
    );
    return {
      employee: { id: person._id, code: person.code, name: person.name },
      jobTitle: person.jobTitle ?? null,
      departmentName: person.departmentName ?? null,
      location: { id: person.homeLocationId, name: person.locationName },
      serviceMonths: assessment.serviceMonths,
      payType: assessment.payType,
      basic: assessment.basic,
      gross: assessment.gross,
      factor: assessment.factor,
      eligible: assessment.eligible,
      reason: assessment.reason,
      amount: assessment.amount,
    };
  });
}

/** Who a bonus would be for and how much, before anything is made (§4.5). */
export async function previewBonusRun(input: BonusPreviewInput, actor: AccountingViewer): Promise<BonusPreview> {
  assertCanGive(actor);
  const { currency } = await accountingContext();
  const checked = await checkedPreviewInput(input, actor);
  const rows = await assess(checked, actor, currency);
  const eligible = rows.filter((row) => row.eligible);
  return {
    title: checked.title,
    payDay: checked.payDay,
    currency,
    rows,
    people: eligible.length,
    total: quantizeToCurrency(
      eligible.reduce((total, row) => total + row.amount, 0),
      currency,
    ),
  };
}

// ---------------------------------------------------------------------------
// Making the bonus run

export interface BonusRunInput extends BonusPreviewInput {
  /** A person's amount typed in place of the rules', or someone left out. */
  overrides?: ReadonlyArray<{ employeeId: string; amount?: number | null; excluded?: boolean }>;
  requestKey?: string;
}

/** Left out for good: nobody gives a bonus to someone not yet hired or gone before the pay day. */
const NEVER: ReadonlySet<BonusExclusion> = new Set(["not_started", "ended"]);

/**
 * Makes a bonus run from its preview (§4.5): those who qualify at what the
 * rules give them, any amount typed in its place (which also brings in
 * someone the rules left out, except someone not yet hired or already gone),
 * less those left out by hand. A draft `kind = bonus` pay run; the same
 * request key makes it once.
 */
export async function createBonusRun(input: BonusRunInput, actor: AccountingActor): Promise<PayRunView> {
  assertCanGive(actor);
  const { currency } = await accountingContext();
  const checked = await checkedPreviewInput(input, actor);
  const rows = await assess(checked, actor, currency);
  const overrideOf = new Map((input.overrides ?? []).map((entry) => [entry.employeeId, entry]));
  const lines: BonusSeedLine[] = [];
  for (const row of rows) {
    const override = overrideOf.get(row.employee.id);
    if (override?.excluded) continue;
    const typed = override?.amount;
    const amount = typed !== null && typed !== undefined && Number.isFinite(Number(typed)) ? Number(typed) : row.eligible ? row.amount : 0;
    if (amount <= 0 || (row.reason !== null && NEVER.has(row.reason))) continue;
    lines.push({ employeeId: row.employee.id, name: checked.title, amount, accountId: checked.accountId });
  }
  if (lines.length === 0) throw new ValidationError({ overrides: ["Nobody is left to give the bonus to"] });
  return createPayRun(
    {
      frequency: "monthly",
      day: checked.payDay,
      payDay: checked.payDay,
      locationId: checked.locationId,
      requestKey: input.requestKey,
      kind: "bonus",
      bonus: { title: checked.title, templateId: checked.templateId, lines },
    },
    actor,
  );
}

// ---------------------------------------------------------------------------
// One person's bonus on a bonus draft

async function bonusDraftLine(runId: string, lineId: string, actor: AccountingActor, version?: number) {
  const { timezone } = await accountingContext();
  const run = await loadPayRun(runId, actor, timezone);
  if (run.kind !== "bonus") throw new ConflictError("This is not a bonus pay run");
  if (run.status !== "draft") throw new ConflictError("Only a draft pay run can be changed");
  if (version !== undefined && version !== run.version) throw new ConflictError("This pay run changed meanwhile: reload it and try again");
  const line = run.lines.find((entry) => entry._id === lineId);
  const item = line?.items.find((entry) => entry.kind === "festival_bonus" && entry.source === "auto");
  if (!line || !item) throw new NotFoundError("Pay run line");
  return { run, line, item };
}

/** Changes one person's bonus on a bonus draft; the draft is worked out again. */
export async function setBonusAmount(runId: string, lineId: string, input: { amount: number; version?: number }, actor: AccountingActor): Promise<PayRunView> {
  assertCanGive(actor);
  const { currency } = await accountingContext();
  const amount = Number(input.amount);
  if (!Number.isFinite(amount) || amount <= 0) throw new ValidationError({ amount: ["Enter the bonus"] });
  const { run, line, item } = await bonusDraftLine(runId, lineId, actor, input.version);
  await getDb().update(payRunItems).set({ amount: quantizeToCurrency(amount, currency) }).where(eq(payRunItems._id, item._id));
  const saved = await recalculatePayRun(run._id, { version: run.version }, actor);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payRun",
    resourceId: run._id,
    resourceName: run.number,
    changes: { summary: `Changed ${line.employeeName}'s bonus on ${run.number}`, after: { employee: line.employeeCode } },
  });
  return saved;
}

/** Takes one person off a bonus draft; the draft is worked out again. */
export async function removeBonusLine(runId: string, lineId: string, input: { version?: number }, actor: AccountingActor): Promise<PayRunView> {
  assertCanGive(actor);
  const { run, line } = await bonusDraftLine(runId, lineId, actor, input.version);
  await getDb().delete(payRunLines).where(and(eq(payRunLines._id, line._id), eq(payRunLines.payRunId, run._id)));
  const saved = await recalculatePayRun(run._id, { version: run.version }, actor);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "payRun",
    resourceId: run._id,
    resourceName: run.number,
    changes: { summary: `Took ${line.employeeName} off bonus pay run ${run.number}`, before: { employee: line.employeeCode } },
  });
  return saved;
}
