import "server-only";

import { and, asc, count, desc, eq, gte, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import type { AuditContext } from "@/lib/audit";
import { audit } from "@/lib/audit";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { attendanceFor, attendancePeople } from "@/lib/hr/attendance";
import { employeeOfUser } from "@/lib/hr/employee-core";
import { visibleNoteKinds } from "@/lib/hr/employee-note-store";
import { loadVisibleEmployee } from "@/lib/hr/employees";
import {
  actionsFor,
  appraisalSight,
  bandPercent,
  criteriaProblem,
  cycleDatesProblem,
  firstStatus,
  scoresProblem,
  statusAfter,
  stepProblem,
  weightedScore,
  type AppraisalAction,
  type AppraisalRole,
  type FormProblem,
  type StepProblem,
} from "@/lib/hr/appraisal-rules";
import type {
  AppraisalCycleInput,
  AppraisalCycleUpdate,
  AppraisalFormInput,
  AppraisalFormUpdate,
  AppraisalStepInput,
  MyAppraisalStepInput,
} from "@/lib/hr/appraisal-schemas";
import { AppraisalCycleSchema, AppraisalFormSchema } from "@/lib/hr/appraisal-schemas";
import { groupOptions, groupPeople, inGroup, type GroupOptions } from "@/lib/hr/hr-groups";
import { hrCan, type HrActor } from "@/lib/hr/hr-actor";
import type { AppraisalCriterion, AppraisalCycleStatus, AppraisalScores, AppraisalStatus, EmployeeNoteKind, HrAppliesTo } from "@/lib/hr/hr-values";
import { employeeInScope } from "@/lib/hr/pay-access";
import { employeeTillRecord, type TillRecord } from "@/lib/hr/till-record";
import { isValidId } from "@/lib/ids";
import { dispatchNotification, type NotificationRecipient } from "@/lib/notifications/dispatch";
import { getDb } from "@/lib/pg/client";
import { employeeNotes, employees, hrAppraisalCycles, hrAppraisalForms, hrAppraisals, users } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { foldSaleFactsBy } from "@/lib/reports/sales/sale-facts";
import { normalizeHrSettings } from "@/lib/settings/sections/hr";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { ISettingsData } from "@/lib/settings/settings-types";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";
import { alias } from "drizzle-orm/pg-core";

/**
 * Appraisals (docs/HRM2_PLAN.md §4.13), while Settings → HR switches them on.
 *
 * - **Forms** (`hr_appraisal_forms`): criteria with weights adding up to
 *   100, scored from 1 to the form's scale. A form used by a round keeps its
 *   criteria; its name and switch may still change.
 * - **Rounds** (`hr_appraisal_cycles`): who, which period, the due day,
 *   whether people review themselves first. Changed while a draft; **Open**
 *   makes one appraisal per person in the group (the reviewer is the manager
 *   on their file, changeable), **Close** ends it.
 * - **The steps** (lib/hr/appraisal-rules.ts): their own review (My work) →
 *   the reviewer's scores → HR looks → shared with them → "I have read it".
 *   The final score is the weighted average out of 100, and Settings → HR's
 *   bands suggest a raise. Nobody takes the manager's or HR's step on their
 *   own appraisal.
 * - **Beside it**, from the round's period: their attendance, their sales
 *   (`sales.view`), their till record, the praise and warnings on their file.
 *
 * Privacy: scores and comments are the private tier. `hr.manage_appraisals`
 * (which needs `hr.view_private`) and the reviewer of an appraisal read
 * them; `hr.view_private` reads them; anyone else with `hr.view` sees only
 * where an appraisal stands. The person reads their own review, and the
 * result once shared. The activity log never carries a score or a comment.
 *
 * A closed round's suggested raises become a draft pay change batch
 * (appraisalRoundRaises, read by lib/hr/pay-changes.ts).
 */

const MANAGE = "hr.manage_appraisals";
const VIEW_PRIVATE = "hr.view_private";
/** The bell only: appraisals have no Settings → Notifications row. */
const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;
/** A round lists this many appraisals at most. */
const LIST_LIMIT = 2000;

function assertManage(actor: Pick<HrActor, "isOwner" | "permissions">): void {
  if (!hrCan(actor, MANAGE)) throw new AuthorizationError("Appraisal forms and rounds take the permission to manage appraisals");
}

const FORM_WORDS: Record<FormProblem, string> = {
  no_criteria: "Add a criterion",
  too_many: "Too many criteria",
  blank_name: "Name every criterion",
  duplicate_name: "Two criteria have the same name",
  bad_weight: "Give every criterion a weight above 0",
  weights_total: "The weights must add up to 100",
};

const STEP_WORDS: Record<StepProblem, { message: string; code: string; status: number }> = {
  cycle_not_open: { message: "This appraisal round is not open", code: "APPRAISAL_CYCLE_NOT_OPEN", status: 409 },
  wrong_step: { message: "This appraisal is at another step: reload it", code: "APPRAISAL_WRONG_STEP", status: 409 },
  own: { message: "You cannot take this step on your own appraisal", code: "APPRAISAL_OWN", status: 403 },
  not_allowed: { message: "You cannot take this step on this appraisal", code: "APPRAISAL_NOT_ALLOWED", status: 403 },
};

function refuseStep(problem: StepProblem): never {
  const words = STEP_WORDS[problem];
  throw new ApiError(words.message, words.status, words.code);
}

// ---------------------------------------------------------------------------
// Forms

export interface AppraisalFormView {
  id: string;
  name: string;
  criteria: AppraisalCriterion[];
  scaleMax: number;
  isActive: boolean;
  /** A round uses it: its criteria and scale stay as they are. */
  inUse: boolean;
  updatedAt: string;
}

type FormRow = typeof hrAppraisalForms.$inferSelect;

function formView(row: FormRow, inUse: boolean): AppraisalFormView {
  return { id: row._id, name: row.name, criteria: row.criteria, scaleMax: row.scaleMax, isActive: row.isActive, inUse, updatedAt: new Date(row.updatedAt).toISOString() };
}

async function formsInUse(ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await getDb()
    .selectDistinct({ formId: hrAppraisalCycles.formId })
    .from(hrAppraisalCycles)
    .where(and(inArray(hrAppraisalCycles.formId, [...ids]), ne(hrAppraisalCycles.status, "draft")));
  return new Set(rows.map((row) => row.formId));
}

function cleanCriteria(criteria: readonly AppraisalCriterion[]): AppraisalCriterion[] {
  return criteria.map((criterion) => ({
    name: criterion.name.trim(),
    weight: Math.round(criterion.weight * 100) / 100,
    ...(criterion.description?.trim() ? { description: criterion.description.trim() } : {}),
  }));
}

function assertCriteria(criteria: readonly AppraisalCriterion[]): void {
  const problem = criteriaProblem(criteria);
  if (problem) throw new ValidationError({ criteria: [FORM_WORDS[problem]] });
}

export async function listAppraisalForms(actor: HrActor): Promise<AppraisalFormView[]> {
  assertManage(actor);
  const rows = await getDb().select().from(hrAppraisalForms).orderBy(desc(hrAppraisalForms.isActive), asc(hrAppraisalForms.name));
  const used = await formsInUse(rows.map((row) => row._id));
  return rows.map((row) => formView(row, used.has(row._id)));
}

async function loadForm(id: string): Promise<FormRow> {
  if (!isValidId(id)) throw new NotFoundError("Appraisal form");
  const [row] = await getDb().select().from(hrAppraisalForms).where(eq(hrAppraisalForms._id, id)).limit(1);
  if (!row) throw new NotFoundError("Appraisal form");
  return row;
}

export async function createAppraisalForm(actor: HrActor, input: AppraisalFormInput): Promise<AppraisalFormView> {
  assertManage(actor);
  const data = AppraisalFormSchema.parse(input);
  const criteria = cleanCriteria(data.criteria);
  assertCriteria(criteria);
  const [row] = await getDb().insert(hrAppraisalForms).values({ name: data.name, criteria, scaleMax: data.scaleMax, isActive: data.isActive }).returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "appraisalForm",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { after: { name: row!.name, criteria: criteria.map((criterion) => `${criterion.name} (${criterion.weight})`), scaleMax: row!.scaleMax }, summary: `Added the appraisal form "${row!.name}"` },
  });
  return formView(row!, false);
}

export async function updateAppraisalForm(actor: HrActor, id: string, input: AppraisalFormUpdate): Promise<AppraisalFormView> {
  assertManage(actor);
  const before = await loadForm(id);
  const inUse = (await formsInUse([before._id])).has(before._id);
  const set: Partial<typeof hrAppraisalForms.$inferInsert> = {};
  if (input.name !== undefined && input.name !== before.name) set.name = input.name;
  if (input.isActive !== undefined && input.isActive !== before.isActive) set.isActive = input.isActive;
  const criteria = input.criteria ? cleanCriteria(input.criteria) : null;
  const criteriaChanged = criteria !== null && JSON.stringify(criteria) !== JSON.stringify(before.criteria);
  const scaleChanged = input.scaleMax !== undefined && input.scaleMax !== before.scaleMax;
  if ((criteriaChanged || scaleChanged) && inUse) throw new ApiError("A round uses this form: its criteria and scale stay as they are. Make a new form instead.", 409, "APPRAISAL_FORM_IN_USE");
  if (criteriaChanged) {
    assertCriteria(criteria!);
    set.criteria = criteria!;
  }
  if (scaleChanged) set.scaleMax = input.scaleMax!;
  if (Object.keys(set).length === 0) return formView(before, inUse);
  const [after] = await getDb().update(hrAppraisalForms).set({ ...set, updatedAt: new Date() }).where(eq(hrAppraisalForms._id, before._id)).returning();
  await audit(actor.audit, {
    action: Object.keys(set).length === 1 && set.isActive !== undefined ? "STATUS_CHANGE" : "UPDATE",
    resource: "appraisalForm",
    resourceId: after!._id,
    resourceName: after!.name,
    changes: { fields: Object.keys(set), summary: `Changed the appraisal form "${after!.name}"` },
  });
  return formView(after!, inUse);
}

// ---------------------------------------------------------------------------
// Rounds

export type AppraisalStatusCounts = Record<AppraisalStatus, number>;

export interface AppraisalCycleView {
  id: string;
  name: string;
  formId: string;
  formName: string;
  fromDay: string;
  toDay: string;
  dueDay: string | null;
  selfReview: boolean;
  status: AppraisalCycleStatus;
  appliesTo: HrAppliesTo;
  total: number;
  counts: AppraisalStatusCounts;
  createdBy: string | null;
  createdAt: string;
}

type CycleRow = typeof hrAppraisalCycles.$inferSelect;

const NO_COUNTS = (): AppraisalStatusCounts => ({ self: 0, manager: 0, hr: 0, shared: 0, acknowledged: 0 });

async function cycleViews(rows: readonly CycleRow[]): Promise<AppraisalCycleView[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row._id);
  const [forms, tallies] = await Promise.all([
    getDb()
      .select({ id: hrAppraisalForms._id, name: hrAppraisalForms.name })
      .from(hrAppraisalForms)
      .where(inArray(hrAppraisalForms._id, [...new Set(rows.map((row) => row.formId))])),
    getDb()
      .select({ cycleId: hrAppraisals.cycleId, status: hrAppraisals.status, total: count() })
      .from(hrAppraisals)
      .where(inArray(hrAppraisals.cycleId, ids))
      .groupBy(hrAppraisals.cycleId, hrAppraisals.status),
  ]);
  const formName = new Map(forms.map((form) => [form.id, form.name]));
  return rows.map((row) => {
    const counts = NO_COUNTS();
    for (const tally of tallies) if (tally.cycleId === row._id) counts[tally.status] = Number(tally.total);
    return {
      id: row._id,
      name: row.name,
      formId: row.formId,
      formName: formName.get(row.formId) ?? "",
      fromDay: row.fromDay,
      toDay: row.toDay,
      dueDay: row.dueDay,
      selfReview: row.selfReview,
      status: row.status,
      appliesTo: row.appliesTo,
      total: Object.values(counts).reduce((sum, value) => sum + value, 0),
      counts,
      createdBy: row.createdByName,
      createdAt: new Date(row.createdAt).toISOString(),
    };
  });
}

export async function listAppraisalCycles(actor: HrActor): Promise<AppraisalCycleView[]> {
  assertManage(actor);
  const rows = await getDb().select().from(hrAppraisalCycles).orderBy(desc(hrAppraisalCycles.fromDay), desc(hrAppraisalCycles.createdAt));
  return cycleViews(rows);
}

async function loadCycle(id: string): Promise<CycleRow> {
  if (!isValidId(id)) throw new NotFoundError("Appraisal round");
  const [row] = await getDb().select().from(hrAppraisalCycles).where(eq(hrAppraisalCycles._id, id)).limit(1);
  if (!row) throw new NotFoundError("Appraisal round");
  return row;
}

function cleanGroup(group: HrAppliesTo): HrAppliesTo {
  if (group.everyone) return { everyone: true };
  const unique = (values: readonly string[] | undefined) => [...new Set((values ?? []).map((value) => value.trim()).filter(Boolean))];
  return {
    everyone: false,
    departmentIds: unique(group.departmentIds).filter(isValidId),
    jobTitles: unique(group.jobTitles),
    roleIds: unique(group.roleIds).filter(isValidId),
    employeeIds: unique(group.employeeIds).filter(isValidId),
  };
}

function assertDates(input: { fromDay: string; toDay: string; dueDay?: string | null }): void {
  const problem = cycleDatesProblem(input);
  if (problem === "to_before_from") throw new ValidationError({ toDay: ["The end is before the start"] });
  if (problem === "due_before_from") throw new ValidationError({ dueDay: ["The due day is before the start"] });
}

export async function createAppraisalCycle(actor: HrActor, input: AppraisalCycleInput): Promise<AppraisalCycleView> {
  assertManage(actor);
  const data = AppraisalCycleSchema.parse(input);
  assertDates(data);
  const form = await loadForm(data.formId);
  if (!form.isActive) throw new ValidationError({ formId: ["This form is switched off"] });
  const [row] = await getDb()
    .insert(hrAppraisalCycles)
    .values({
      name: data.name,
      formId: form._id,
      fromDay: data.fromDay,
      toDay: data.toDay,
      dueDay: data.dueDay ?? null,
      selfReview: data.selfReview,
      appliesTo: cleanGroup(data.appliesTo),
      createdByUserId: actor.id,
      createdByName: actor.name,
    })
    .returning();
  await audit(actor.audit, {
    action: "CREATE",
    resource: "appraisalCycle",
    resourceId: row!._id,
    resourceName: row!.name,
    changes: { after: { name: row!.name, form: form.name, fromDay: row!.fromDay, toDay: row!.toDay, dueDay: row!.dueDay, selfReview: row!.selfReview }, summary: `Added the appraisal round "${row!.name}"` },
  });
  return (await cycleViews([row!]))[0]!;
}

export async function updateAppraisalCycle(actor: HrActor, id: string, input: AppraisalCycleUpdate): Promise<AppraisalCycleView> {
  assertManage(actor);
  const before = await loadCycle(id);
  if (before.status !== "draft") throw new ApiError("Only a draft round can be changed", 409, "APPRAISAL_CYCLE_NOT_DRAFT");
  const set: Partial<typeof hrAppraisalCycles.$inferInsert> = {};
  if (input.name !== undefined) set.name = input.name;
  if (input.formId !== undefined && input.formId !== before.formId) {
    const form = await loadForm(input.formId);
    if (!form.isActive) throw new ValidationError({ formId: ["This form is switched off"] });
    set.formId = form._id;
  }
  if (input.fromDay !== undefined) set.fromDay = input.fromDay;
  if (input.toDay !== undefined) set.toDay = input.toDay;
  if (input.dueDay !== undefined) set.dueDay = input.dueDay ?? null;
  if (input.selfReview !== undefined) set.selfReview = input.selfReview;
  if (input.appliesTo !== undefined) set.appliesTo = cleanGroup(input.appliesTo);
  assertDates({ fromDay: set.fromDay ?? before.fromDay, toDay: set.toDay ?? before.toDay, dueDay: set.dueDay !== undefined ? set.dueDay : before.dueDay });
  const [after] = await getDb().update(hrAppraisalCycles).set({ ...set, updatedAt: new Date() }).where(eq(hrAppraisalCycles._id, before._id)).returning();
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "appraisalCycle",
    resourceId: after!._id,
    resourceName: after!.name,
    changes: { fields: Object.keys(set), summary: `Changed the appraisal round "${after!.name}"` },
  });
  return (await cycleViews([after!]))[0]!;
}

/** A draft round made by mistake goes; an open or closed one stays, with its appraisals. */
export async function deleteAppraisalCycle(actor: HrActor, id: string): Promise<void> {
  assertManage(actor);
  const before = await loadCycle(id);
  if (before.status !== "draft") throw new ApiError("Only a draft round can be removed", 409, "APPRAISAL_CYCLE_NOT_DRAFT");
  await getDb().delete(hrAppraisalCycles).where(and(eq(hrAppraisalCycles._id, before._id), eq(hrAppraisalCycles.status, "draft")));
  await audit(actor.audit, {
    action: "DELETE",
    resource: "appraisalCycle",
    resourceId: before._id,
    resourceName: before.name,
    changes: { summary: `Removed the draft appraisal round "${before.name}"` },
  });
}

/**
 * Opens a round: one appraisal for each person still employed, in the
 * viewer's branches, who is in its group and joined by its end, the manager
 * on their file as the reviewer (when that manager is still employed and is
 * not themselves). Each hears that their own review, or their people's, is
 * due.
 */
export async function openAppraisalCycle(actor: HrActor, id: string, now = new Date()): Promise<AppraisalCycleView> {
  assertManage(actor);
  const cycle = await loadCycle(id);
  if (cycle.status !== "draft") throw new ApiError("This round is already open or closed", 409, "APPRAISAL_CYCLE_NOT_DRAFT");
  const form = await loadForm(cycle.formId);
  const formProblem = criteriaProblem(form.criteria);
  if (formProblem) throw new ValidationError({ formId: [FORM_WORDS[formProblem]] });
  const people = (await groupPeople(and(eq(employees.status, "active"), lte(employees.hireDate, cycle.toDay), employeeInScope(actor.scope)))).filter((person) =>
    inGroup(cycle.appliesTo, person),
  );
  if (people.length === 0) throw new ValidationError({ appliesTo: ["Nobody employed is in this round"] });
  const managerIds = [...new Set(people.map((person) => person.managerId).filter((managerId): managerId is string => Boolean(managerId)))];
  const activeManagers = new Set(
    managerIds.length
      ? (await getDb().select({ id: employees._id }).from(employees).where(and(inArray(employees._id, managerIds), eq(employees.status, "active")))).map((row) => row.id)
      : [],
  );
  const status = firstStatus(cycle.selfReview);
  const opened = await withTransaction("hr.appraisal-cycle.open", async (tx) => {
    const [claimed] = await tx
      .update(hrAppraisalCycles)
      .set({ status: "open", updatedAt: now })
      .where(and(eq(hrAppraisalCycles._id, cycle._id), eq(hrAppraisalCycles.status, "draft")))
      .returning({ _id: hrAppraisalCycles._id });
    if (!claimed) throw new ApiError("This round is already open or closed", 409, "APPRAISAL_CYCLE_NOT_DRAFT");
    return tx
      .insert(hrAppraisals)
      .values(
        people.map((person) => ({
          cycleId: cycle._id,
          employeeId: person._id,
          reviewerEmployeeId: person.managerId && person.managerId !== person._id && activeManagers.has(person.managerId) ? person.managerId : null,
          status,
        })),
      )
      .onConflictDoNothing()
      .returning({ _id: hrAppraisals._id, employeeId: hrAppraisals.employeeId, reviewerEmployeeId: hrAppraisals.reviewerEmployeeId });
  });
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "appraisalCycle",
    resourceId: cycle._id,
    resourceName: cycle.name,
    changes: { before: { status: "draft" }, after: { status: "open", people: opened.length }, summary: `Opened the appraisal round "${cycle.name}" for ${opened.length} people` },
  });
  const settings = await getSettingsLean();
  if (cycle.selfReview) {
    for (const row of opened) await notifyDue({ appraisalId: row._id, employeeId: row.employeeId, cycle, to: "self", settings });
  } else {
    for (const row of opened) if (row.reviewerEmployeeId) await notifyDue({ appraisalId: row._id, employeeId: row.reviewerEmployeeId, cycle, to: "reviewer", settings, subjectId: row.employeeId });
  }
  return (await cycleViews([(await loadCycle(cycle._id))]))[0]!;
}

export async function closeAppraisalCycle(actor: HrActor, id: string, now = new Date()): Promise<AppraisalCycleView> {
  assertManage(actor);
  const cycle = await loadCycle(id);
  if (cycle.status !== "open") throw new ApiError("Only an open round can be closed", 409, "APPRAISAL_CYCLE_NOT_OPEN");
  const [after] = await getDb()
    .update(hrAppraisalCycles)
    .set({ status: "closed", updatedAt: now })
    .where(and(eq(hrAppraisalCycles._id, cycle._id), eq(hrAppraisalCycles.status, "open")))
    .returning();
  if (!after) throw new ApiError("Only an open round can be closed", 409, "APPRAISAL_CYCLE_NOT_OPEN");
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "appraisalCycle",
    resourceId: cycle._id,
    resourceName: cycle.name,
    changes: { before: { status: "open" }, after: { status: "closed" }, summary: `Closed the appraisal round "${cycle.name}"` },
  });
  return (await cycleViews([after]))[0]!;
}

/**
 * The raises a closed round suggests (§4.11 "from an appraisal"): each
 * appraisal shared with its person whose band gives a raise, with that
 * percent. lib/hr/pay-changes.ts turns them into a batch; whoever calls this
 * has already been checked for the private tier.
 */
export async function appraisalRoundRaises(cycleId: string): Promise<Array<{ appraisalId: string; employeeId: string; percent: number }>> {
  const cycle = await loadCycle(cycleId);
  if (cycle.status !== "closed") throw new ApiError("Pay changes come from a round once it is closed", 409, "APPRAISAL_CYCLE_NOT_CLOSED");
  const rows = await getDb()
    .select({ appraisalId: hrAppraisals._id, employeeId: hrAppraisals.employeeId, percent: hrAppraisals.suggestedPercent })
    .from(hrAppraisals)
    .where(and(eq(hrAppraisals.cycleId, cycle._id), inArray(hrAppraisals.status, ["shared", "acknowledged"])));
  return rows.flatMap((row) => (row.percent !== null && Number(row.percent) > 0 ? [{ appraisalId: row.appraisalId, employeeId: row.employeeId, percent: Number(row.percent) }] : []));
}

/** What the round and form screens offer: the forms switched on, and who a round may be for. */
export interface AppraisalFormOptions extends GroupOptions {
  forms: Array<{ id: string; name: string }>;
  /** Settings → HR's bands, for the suggested raise. */
  bands: Array<{ min: number; percent: number }>;
  canManage: boolean;
}

export async function appraisalFormOptions(actor: HrActor): Promise<AppraisalFormOptions> {
  assertManage(actor);
  const [groups, forms, settings] = await Promise.all([
    groupOptions(),
    getDb().select({ id: hrAppraisalForms._id, name: hrAppraisalForms.name }).from(hrAppraisalForms).where(eq(hrAppraisalForms.isActive, true)).orderBy(asc(hrAppraisalForms.name)),
    getSettingsLean(),
  ]);
  return { ...groups, forms, bands: normalizeHrSettings(settings.hr).appraisal.bands, canManage: true };
}

// ---------------------------------------------------------------------------
// One appraisal

/** An appraisal as a viewer may read it: the scores and comments only when `appraisalSight` allows. */
export interface AppraisalView {
  id: string;
  cycle: { id: string; name: string; fromDay: string; toDay: string; dueDay: string | null; status: AppraisalCycleStatus; selfReview: boolean };
  form: { name: string; criteria: AppraisalCriterion[]; scaleMax: number };
  employee: { id: string; code: string; name: string; jobTitle: string | null };
  reviewer: { id: string; name: string } | null;
  status: AppraisalStatus;
  acknowledgedAt: string | null;
  version: number;
  updatedAt: string;
  /** The scores and comments are kept from this viewer. */
  hidden: boolean;
  selfScores?: AppraisalScores | null;
  selfComment?: string | null;
  scores?: AppraisalScores | null;
  comment?: string | null;
  finalScore?: number | null;
  suggestedPercent?: number | null;
  /** The steps this viewer may take now. */
  actions: AppraisalAction[];
}

const reviewerFile = alias(employees, "reviewer");

const APPRAISAL_COLUMNS = {
  row: hrAppraisals,
  cycleName: hrAppraisalCycles.name,
  cycleFrom: hrAppraisalCycles.fromDay,
  cycleTo: hrAppraisalCycles.toDay,
  cycleDue: hrAppraisalCycles.dueDay,
  cycleStatus: hrAppraisalCycles.status,
  cycleSelf: hrAppraisalCycles.selfReview,
  formName: hrAppraisalForms.name,
  criteria: hrAppraisalForms.criteria,
  scaleMax: hrAppraisalForms.scaleMax,
  employeeCode: employees.code,
  employeeName: employees.name,
  employeeJobTitle: employees.jobTitle,
  employeeUserId: employees.userId,
  homeLocationId: employees.homeLocationId,
  reviewerName: reviewerFile.name,
};

async function appraisalRows(where: SQL | undefined, limit = LIST_LIMIT) {
  return getDb()
    .select(APPRAISAL_COLUMNS)
    .from(hrAppraisals)
    .innerJoin(hrAppraisalCycles, eq(hrAppraisalCycles._id, hrAppraisals.cycleId))
    .innerJoin(hrAppraisalForms, eq(hrAppraisalForms._id, hrAppraisalCycles.formId))
    .innerJoin(employees, eq(employees._id, hrAppraisals.employeeId))
    .leftJoin(reviewerFile, eq(reviewerFile._id, hrAppraisals.reviewerEmployeeId))
    .where(where)
    .orderBy(desc(hrAppraisalCycles.fromDay), asc(employees.name), asc(hrAppraisals._id))
    .limit(limit);
}

type AppraisalRow = Awaited<ReturnType<typeof appraisalRows>>[number];

/** Who reads an appraisal: their keys and their own HR file. */
export interface AppraisalViewer {
  employeeId: string | null;
  manage: boolean;
  viewPrivate: boolean;
}

async function viewerOf(actor: Pick<HrActor, "id" | "isOwner" | "permissions">): Promise<AppraisalViewer> {
  return { employeeId: (await employeeOfUser(actor.id))?._id ?? null, manage: hrCan(actor, MANAGE), viewPrivate: hrCan(actor, VIEW_PRIVATE) };
}

function roleOf(row: AppraisalRow, viewer: AppraisalViewer): AppraisalRole & { viewPrivate: boolean } {
  const subject = viewer.employeeId !== null && viewer.employeeId === row.row.employeeId;
  return {
    subject,
    reviewer: !subject && viewer.employeeId !== null && viewer.employeeId === row.row.reviewerEmployeeId,
    manage: viewer.manage,
    viewPrivate: viewer.viewPrivate,
  };
}

function appraisalView(row: AppraisalRow, viewer: AppraisalViewer): AppraisalView {
  const role = roleOf(row, viewer);
  const sight = appraisalSight(role, row.row.status);
  const view: AppraisalView = {
    id: row.row._id,
    cycle: { id: row.row.cycleId, name: row.cycleName, fromDay: row.cycleFrom, toDay: row.cycleTo, dueDay: row.cycleDue, status: row.cycleStatus, selfReview: row.cycleSelf },
    form: { name: row.formName, criteria: row.criteria, scaleMax: row.scaleMax },
    employee: { id: row.row.employeeId, code: row.employeeCode, name: row.employeeName, jobTitle: row.employeeJobTitle },
    reviewer: row.row.reviewerEmployeeId && row.reviewerName ? { id: row.row.reviewerEmployeeId, name: row.reviewerName } : null,
    status: row.row.status,
    acknowledgedAt: row.row.acknowledgedAt ? row.row.acknowledgedAt.toISOString() : null,
    version: row.row.version,
    updatedAt: new Date(row.row.updatedAt).toISOString(),
    hidden: !sight.result,
    actions: actionsFor(row.row.status, role, row.cycleStatus),
  };
  // Keys a viewer may not read are left out, not sent as null (P4).
  if (sight.self) {
    view.selfScores = row.row.selfScores;
    view.selfComment = row.row.selfComment;
  }
  if (sight.result) {
    view.scores = row.row.scores;
    view.comment = row.row.comment;
    view.finalScore = row.row.finalScore;
    view.suggestedPercent = row.row.suggestedPercent;
  }
  return view;
}

/**
 * The appraisals in a list: HR's, in their branches; the reviewer's own
 * people's (`mine: "reviewer"`, whatever their branches). Nobody else lists
 * them here: an HR file lists its own (`employeeAppraisals`).
 */
export async function listAppraisals(actor: HrActor, query: { cycleId?: string; mine?: "reviewer" }): Promise<AppraisalView[]> {
  const viewer = await viewerOf(actor);
  const cycle = query.cycleId ? eq(hrAppraisals.cycleId, query.cycleId) : undefined;
  if (query.mine === "reviewer") {
    if (!viewer.employeeId) return [];
    return (await appraisalRows(and(cycle, eq(hrAppraisals.reviewerEmployeeId, viewer.employeeId), ne(hrAppraisals.employeeId, viewer.employeeId)))).map((row) =>
      appraisalView(row, viewer),
    );
  }
  assertManage(actor);
  return (await appraisalRows(and(cycle, employeeInScope(actor.scope)))).map((row) => appraisalView(row, viewer));
}

/** The appraisals on one HR file, as the viewer may read each. */
export async function employeeAppraisals(actor: HrActor, employeeId: string): Promise<AppraisalView[]> {
  const employee = await loadVisibleEmployee(actor, employeeId);
  const viewer = await viewerOf(actor);
  return (await appraisalRows(eq(hrAppraisals.employeeId, employee.id))).map((row) => appraisalView(row, viewer));
}

/**
 * One appraisal for HR's screens: HR and anyone who sees the file (in their
 * branches), and its reviewer wherever the person works.
 */
async function loadForViewer(actor: HrActor, id: string): Promise<{ row: AppraisalRow; viewer: AppraisalViewer }> {
  if (!isValidId(id)) throw new NotFoundError("Appraisal");
  const [row] = await appraisalRows(eq(hrAppraisals._id, id), 1);
  if (!row) throw new NotFoundError("Appraisal");
  const viewer = await viewerOf(actor);
  const reviewer = viewer.employeeId !== null && viewer.employeeId === row.row.reviewerEmployeeId;
  if (!reviewer) await loadVisibleEmployee(actor, row.row.employeeId);
  return { row, viewer };
}

export async function getAppraisal(actor: HrActor, id: string): Promise<AppraisalView> {
  const { row, viewer } = await loadForViewer(actor, id);
  return appraisalView(row, viewer);
}

// ---------------------------------------------------------------------------
// The facts beside it (§4.13)

export interface AppraisalFacts {
  from: string;
  to: string;
  attendance: { presentDays: number; absentDays: number; lateDays: number; lateMinutes: number; earlyDays: number; leaveDays: number } | null;
  /** Their sales as the salesperson named on them; null without `sales.view` or without a login. */
  sales: { count: number; net: number; returns: number; currency: string } | null;
  salesAllowed: boolean;
  hasLogin: boolean;
  till: Pick<TillRecord, "allowed" | "hasLogin" | "drawers" | "sales" | "refunds" | "currency"> | null;
  notes: { praise: number; warnings: number | null; recent: Array<{ kind: EmployeeNoteKind; body: string; at: string; by: string }> };
}

/** The facts of the round's period, for whoever may read the scores (HR, the reviewer, the private tier). */
export async function appraisalFacts(actor: HrActor, id: string): Promise<AppraisalFacts> {
  const { row, viewer } = await loadForViewer(actor, id);
  const role = roleOf(row, viewer);
  if (role.subject || !appraisalSight(role, row.row.status).result) throw new AuthorizationError("The facts beside an appraisal are for its reviewer and HR");
  const from = row.cycleFrom;
  const to = row.cycleTo;
  const employeeId = row.row.employeeId;
  const userId = row.employeeUserId;

  const attendance = await (async () => {
    const people = await attendancePeople(eq(employees._id, employeeId));
    const result = (await attendanceFor({ people, from, to })).get(employeeId);
    if (!result) return null;
    const totals = result.summary.totals;
    return { presentDays: totals.presentDays, absentDays: totals.absentDays, lateDays: totals.lateDays, lateMinutes: totals.lateMinutes, earlyDays: totals.earlyDays, leaveDays: totals.leaveDays };
  })();

  const salesAllowed = hrCan(actor, "sales.view");
  let sales: AppraisalFacts["sales"] = null;
  if (salesAllowed && userId) {
    const { currency, timezone } = await accountingContext();
    const folds = await foldSaleFactsBy({ period: { from, to }, timezone, locationId: null }, { scope: actor.scope }, ["salesperson"], currency);
    const mine = folds.salesperson.find((fact) => fact.key === userId);
    sales = { count: mine?.sales ?? 0, net: mine?.net ?? 0, returns: mine?.returns ?? 0, currency };
  }

  let till: AppraisalFacts["till"] = null;
  try {
    const record = await employeeTillRecord(actor, employeeId, { from, to });
    till = { allowed: record.allowed, hasLogin: record.hasLogin, drawers: record.drawers, sales: record.sales, refunds: record.refunds, currency: record.currency };
  } catch (error) {
    // A reviewer outside the person's branches has no till record of theirs to read; a long round neither.
    if (!(error instanceof ApiError)) throw error;
  }

  const { timezone } = await accountingContext();
  const start = sql`(${from}::date)::timestamp at time zone ${timezone}`;
  const end = sql`((${to}::date + 1)::timestamp at time zone ${timezone})`;
  const visible = visibleNoteKinds(actor);
  const inPeriod = and(eq(employeeNotes.employeeId, employeeId), gte(employeeNotes.createdAt, start), sql`${employeeNotes.createdAt} < ${end}`);
  const [tallies, recent] = await Promise.all([
    getDb().select({ kind: employeeNotes.kind, total: count() }).from(employeeNotes).where(inPeriod).groupBy(employeeNotes.kind),
    getDb()
      .select({ kind: employeeNotes.kind, body: employeeNotes.body, at: employeeNotes.createdAt, by: employeeNotes.byName })
      .from(employeeNotes)
      .where(and(inPeriod, inArray(employeeNotes.kind, ["praise", "warning"]), visible))
      .orderBy(desc(employeeNotes.createdAt))
      .limit(5),
  ]);
  const tally = (kind: EmployeeNoteKind) => Number(tallies.find((entry) => entry.kind === kind)?.total ?? 0);
  const seesWarnings = hrCan(actor, VIEW_PRIVATE);
  return {
    from,
    to,
    attendance,
    sales,
    salesAllowed,
    hasLogin: Boolean(userId),
    till,
    notes: { praise: tally("praise"), warnings: seesWarnings ? tally("warning") : null, recent: recent.map((note) => ({ kind: note.kind, body: note.body, at: note.at.toISOString(), by: note.by })) },
  };
}

// ---------------------------------------------------------------------------
// The steps

function assertScores(criteria: readonly AppraisalCriterion[], scores: AppraisalScores, scaleMax: number, complete: boolean): void {
  const problem = scoresProblem(criteria, scores, scaleMax, complete);
  if (problem === "missing") throw new ValidationError({ scores: ["Score every criterion"] });
  if (problem === "out_of_range") throw new ValidationError({ scores: [`Each score is a whole number from 1 to ${scaleMax}`] });
  if (problem === "unknown") throw new ValidationError({ scores: ["A score names a criterion the form does not have"] });
}

interface StepWho {
  id: string;
  name: string;
  audit: AuditContext;
}

/** One write of a step: on the version read, so two people deciding at once never both win. */
async function writeStep(row: AppraisalRow, version: number, set: Partial<typeof hrAppraisals.$inferInsert>, now: Date): Promise<void> {
  const [written] = await getDb()
    .update(hrAppraisals)
    .set({ ...set, version: sql`${hrAppraisals.version} + 1`, updatedAt: now })
    .where(and(eq(hrAppraisals._id, row.row._id), eq(hrAppraisals.version, version), eq(hrAppraisals.status, row.row.status)))
    .returning({ _id: hrAppraisals._id });
  if (!written) throw new ConflictError("This appraisal changed meanwhile: reload it and try again");
}

const ACTION_WORDS: Record<AppraisalAction, string> = {
  self: "Sent their own review",
  skipSelf: "Skipped the own review",
  save: "Saved the review",
  submit: "Sent the review to HR",
  share: "Shared the appraisal",
  return: "Sent the appraisal back to the reviewer",
  reviewer: "Changed the reviewer",
  acknowledge: "Read the appraisal",
};

async function auditStep(who: StepWho, row: AppraisalRow, action: AppraisalAction, after: AppraisalStatus, extra: Record<string, unknown> = {}): Promise<void> {
  await audit(who.audit, {
    action: action === "save" || action === "reviewer" ? "UPDATE" : "STATUS_CHANGE",
    resource: "appraisal",
    resourceId: row.row._id,
    resourceName: `${row.employeeCode} ${row.employeeName}: ${row.cycleName}`.slice(0, 200),
    // Where it stands and who moved it; never a score or a comment (§4.22).
    changes: { before: { status: row.row.status }, after: { status: after, ...extra }, summary: `${ACTION_WORDS[action]}: ${row.employeeCode} ${row.employeeName}, ${row.cycleName}` },
    metadata: { cycleId: row.row.cycleId, employeeId: row.row.employeeId, step: action },
  });
}

async function reloaded(id: string, viewer: AppraisalViewer): Promise<AppraisalView> {
  const [row] = await appraisalRows(eq(hrAppraisals._id, id), 1);
  return appraisalView(row!, viewer);
}

/** A step taken from HR → Performance or the HR file: the reviewer's or HR's. */
export async function decideAppraisal(actor: HrActor, id: string, input: AppraisalStepInput, now = new Date()): Promise<AppraisalView> {
  const { row, viewer } = await loadForViewer(actor, id);
  if (row.row.version !== input.version) throw new ConflictError("This appraisal changed meanwhile: reload it and try again");
  const role = roleOf(row, viewer);
  const problem = stepProblem(input.action, row.row.status, role, row.cycleStatus);
  if (problem) refuseStep(problem);
  const who: StepWho = { id: actor.id, name: actor.name, audit: actor.audit };
  const after = statusAfter(input.action, row.row.status);
  const settings = await getSettingsLean();
  const cycle = { _id: row.row.cycleId, name: row.cycleName, dueDay: row.cycleDue };

  switch (input.action) {
    case "skipSelf":
      await writeStep(row, input.version, { status: after }, now);
      if (row.row.reviewerEmployeeId) await notifyDue({ appraisalId: row.row._id, employeeId: row.row.reviewerEmployeeId, cycle, to: "reviewer", settings, subjectId: row.row.employeeId });
      break;
    case "save":
    case "submit": {
      const complete = input.action === "submit";
      assertScores(row.criteria, input.scores, row.scaleMax, complete);
      const finalScore = complete ? weightedScore(row.criteria, input.scores, row.scaleMax) : null;
      const bands = normalizeHrSettings(settings.hr).appraisal.bands;
      await writeStep(
        row,
        input.version,
        {
          status: after,
          scores: input.scores,
          comment: input.comment?.trim() || null,
          finalScore,
          suggestedPercent: complete ? bandPercent(bands, finalScore) : null,
        },
        now,
      );
      break;
    }
    case "share":
      await writeStep(row, input.version, { status: after }, now);
      await notifyShared({ appraisalId: row.row._id, employeeId: row.row.employeeId, cycleName: row.cycleName, settings });
      break;
    case "return":
      await writeStep(row, input.version, { status: after }, now);
      if (row.row.reviewerEmployeeId) await notifyDue({ appraisalId: row.row._id, employeeId: row.row.reviewerEmployeeId, cycle, to: "reviewer", settings, subjectId: row.row.employeeId, again: now });
      break;
    case "reviewer": {
      const next = input.reviewerEmployeeId;
      if (next === row.row.employeeId) throw new ValidationError({ reviewerEmployeeId: ["Someone cannot review themselves"] });
      if (next) {
        const [file] = await getDb().select({ status: employees.status }).from(employees).where(eq(employees._id, next)).limit(1);
        if (!file || file.status !== "active") throw new ValidationError({ reviewerEmployeeId: ["Pick someone still employed"] });
      }
      await writeStep(row, input.version, { reviewerEmployeeId: next }, now);
      if (next && row.row.status === "manager") await notifyDue({ appraisalId: row.row._id, employeeId: next, cycle, to: "reviewer", settings, subjectId: row.row.employeeId });
      await auditStep(who, row, input.action, after, { reviewerEmployeeId: next });
      return reloaded(row.row._id, viewer);
    }
  }
  await auditStep(who, row, input.action, after);
  return reloaded(row.row._id, viewer);
}

// ---------------------------------------------------------------------------
// My work (Q30): the signed-in person's own appraisals, found by their session

export interface MyAppraisalActor {
  userId: string;
  name: string;
  audit: AuditContext;
}

async function myViewer(userId: string): Promise<AppraisalViewer & { employeeId: string | null }> {
  // As the person appraised, whatever keys they hold: they read the result once it is shared.
  return { employeeId: (await employeeOfUser(userId))?._id ?? null, manage: false, viewPrivate: false };
}

export async function myAppraisals(userId: string): Promise<AppraisalView[]> {
  const viewer = await myViewer(userId);
  if (!viewer.employeeId) return [];
  return (await appraisalRows(eq(hrAppraisals.employeeId, viewer.employeeId))).map((row) => appraisalView(row, viewer));
}

/** Their own review, or "I have read it". */
export async function myAppraisalStep(who: MyAppraisalActor, id: string, input: MyAppraisalStepInput, now = new Date()): Promise<AppraisalView> {
  const viewer = await myViewer(who.userId);
  if (!viewer.employeeId || !isValidId(id)) throw new NotFoundError("Appraisal");
  const [row] = await appraisalRows(and(eq(hrAppraisals._id, id), eq(hrAppraisals.employeeId, viewer.employeeId)), 1);
  if (!row) throw new NotFoundError("Appraisal");
  if (row.row.version !== input.version) throw new ConflictError("This appraisal changed meanwhile: reload it and try again");
  const problem = stepProblem(input.action, row.row.status, roleOf(row, viewer), row.cycleStatus);
  if (problem) refuseStep(problem);
  const after = statusAfter(input.action, row.row.status);
  const step: StepWho = { id: who.userId, name: who.name, audit: who.audit };
  if (input.action === "self") {
    assertScores(row.criteria, input.scores, row.scaleMax, true);
    await writeStep(row, input.version, { status: after, selfScores: input.scores, selfComment: input.comment?.trim() || null }, now);
    if (row.row.reviewerEmployeeId) {
      const settings = await getSettingsLean();
      await notifyDue({ appraisalId: row.row._id, employeeId: row.row.reviewerEmployeeId, cycle: { _id: row.row.cycleId, name: row.cycleName, dueDay: row.cycleDue }, to: "reviewer", settings, subjectId: row.row.employeeId });
    }
  } else {
    await writeStep(row, input.version, { status: after, acknowledgedAt: now }, now);
  }
  await auditStep(step, row, input.action, after);
  return reloaded(row.row._id, viewer);
}

// ---------------------------------------------------------------------------
// The bell

async function loginOf(employeeId: string): Promise<NotificationRecipient | null> {
  const [login] = await getDb()
    .select({ userId: users.id, name: users.name, email: users.email, status: users.status, preferences: users.preferences })
    .from(employees)
    .innerJoin(users, eq(users.id, employees.userId))
    .where(eq(employees._id, employeeId))
    .limit(1);
  if (!login || login.status !== USER_ACCOUNT_STATUS.ACTIVE) return null;
  return { userId: login.userId, name: login.name, email: login.email ?? undefined, locale: login.preferences?.language || undefined };
}

/**
 * `hr_appraisal_due`: to the person when their own review is due, to the
 * reviewer when theirs is. Once per appraisal and step; `again` (a review
 * sent back) tells the reviewer once more.
 */
async function notifyDue(notice: {
  appraisalId: string;
  employeeId: string;
  cycle: { _id: string; name: string; dueDay: string | null };
  to: "self" | "reviewer";
  settings: ISettingsData;
  subjectId?: string;
  again?: Date;
}): Promise<void> {
  try {
    const recipient = await loginOf(notice.employeeId);
    if (!recipient) return;
    let subjectName = "";
    if (notice.to === "reviewer" && notice.subjectId) {
      const [subject] = await getDb().select({ name: employees.name }).from(employees).where(eq(employees._id, notice.subjectId)).limit(1);
      subjectName = subject?.name ?? "";
    }
    await dispatchNotification({
      type: "hr_appraisal_due",
      channels: IN_APP_ONLY,
      recipients: [recipient],
      settings: notice.settings,
      link: notice.to === "self" ? "/my-work?tab=appraisal" : "/hr/performance",
      data: { appraisalId: notice.appraisalId, cycleId: notice.cycle._id },
      dedupeKey: `hr_appraisal_due:${notice.appraisalId}:${notice.to}${notice.again ? `:${notice.again.getTime()}` : ""}`,
      render: (t) => {
        const values = { round: notice.cycle.name, name: subjectName, date: notice.cycle.dueDay ?? "" };
        return notice.to === "self"
          ? {
              title: t("hr.appraisals.notice.selfTitle", "Your own review is due: {round}", values),
              message: notice.cycle.dueDay
                ? t("hr.appraisals.notice.selfMessageDue", "Score yourself on My work by {date}.", values)
                : t("hr.appraisals.notice.selfMessage", "Score yourself on My work.", values),
              actionLabel: t("hr.appraisals.notice.selfAction", "Open my appraisal"),
            }
          : {
              title: t("hr.appraisals.notice.reviewTitle", "Review {name}: {round}", values),
              message: t("hr.appraisals.notice.reviewMessage", "Their appraisal is waiting for your scores in HR → Performance.", values),
              actionLabel: t("hr.appraisals.notice.reviewAction", "Open Performance"),
            };
      },
    });
  } catch (error) {
    // A notice never undoes the step (lib/hr/hr-notices.ts).
    console.error("hr notice appraisal due failed:", error);
  }
}

/** `hr_appraisal_shared`: the person, when their appraisal is shared with them. */
async function notifyShared(notice: { appraisalId: string; employeeId: string; cycleName: string; settings: ISettingsData }): Promise<void> {
  try {
    const recipient = await loginOf(notice.employeeId);
    if (!recipient) return;
    await dispatchNotification({
      type: "hr_appraisal_shared",
      channels: IN_APP_ONLY,
      recipients: [recipient],
      settings: notice.settings,
      link: "/my-work?tab=appraisal",
      data: { appraisalId: notice.appraisalId },
      dedupeKey: `hr_appraisal_shared:${notice.appraisalId}`,
      render: (t) => ({
        title: t("hr.appraisals.notice.sharedTitle", "Your appraisal is ready: {round}", { round: notice.cycleName }),
        message: t("hr.appraisals.notice.sharedMessage", "Read it on My work and say you have read it."),
        actionLabel: t("hr.appraisals.notice.selfAction", "Open my appraisal"),
      }),
    });
  } catch (error) {
    console.error("hr notice appraisal shared failed:", error);
  }
}
