import { and, asc, count, desc, eq, ilike, inArray, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  INSTALLMENT_DESCRIPTION_MAX,
  INSTALLMENT_MAX_DOCUMENT_SLOTS,
  INSTALLMENT_NAME_MAX,
  installmentContracts,
  installmentPlans,
  type InstallmentDocumentSlotJson,
  type InstallmentFeeKind,
  type InstallmentFeeWhen,
  type InstallmentFrequency,
  type InstallmentGuarantorRule,
  type InstallmentLastPayment,
  type InstallmentPlanRow,
  type InstallmentPlanStatus,
  type InstallmentProductScope,
  type InstallmentReleaseRule,
  type InstallmentRounding,
  type InstallmentTermsJson,
} from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { likeContains } from "@/lib/api/validate";
import { audit } from "@/lib/audit";
import { isDuplicateKeyError } from "@/lib/accounting/books-db";
import { newId } from "@/lib/ids";
import {
  INSTALLMENT_KEYS,
  assertInstallmentsLicensed,
  assertInstallmentsOnPlan,
  installmentLicenceState,
  requireId,
  requireInstallmentKey,
  type InstallmentActor,
} from "./installment-gate";
import { chargeRulesOf, defaultFirstDue, feeFor, isDay, money, planFit, planSchedule, ScheduleRuleError, type PlanFit, type SchedulePlan } from "./installment-rules";
import { installmentClock } from "./installment-support";

/**
 * CG3 W3-T1 (G7.1; IN12, IN13; Q2 = A): installment plans, the templates contracts are made from. Read with
 * `installments.view` (the till and the wizard list them with `installments.sell`); written with `installments.approve`
 * (IN-DG nearest rule). Creating or changing one is new business: refused without the licence (F8); archiving is not.
 *
 * A plan is archived, never deleted ("plans in use are archived"). A change applies to new contracts only: a contract keeps
 * the terms it was made with (`termsOf`). Every change names the `version` it read (409 when it moved). Q2 = A: there is no
 * interest field at all; a fee is fixed or a percent of the financed amount, and a country's cap is checked here.
 */

export interface PlanInput {
  name: string;
  description?: string | null;
  minTotal?: number | null;
  maxTotal?: number | null;
  productScope?: InstallmentProductScope;
  categoryIds?: string[];
  downPercent?: number;
  downMinimum?: number;
  paymentCount: number;
  frequency: InstallmentFrequency;
  graceDays?: number;
  lastPayment?: InstallmentLastPayment;
  balloonPercent?: number | null;
  rounding?: InstallmentRounding;
  feeKind?: InstallmentFeeKind;
  feeAmount?: number | null;
  feePercent?: number | null;
  feeWhen?: InstallmentFeeWhen;
  lateFeeAmount?: number;
  lateFeeCap?: number | null;
  refundUnearnedFee?: boolean;
  securityDeposit?: number;
  checkCreditLimit?: boolean;
  maxOpenContracts?: number | null;
  maxDaysLate?: number | null;
  documents?: InstallmentDocumentSlotJson[];
  guarantor?: InstallmentGuarantorRule;
  autoApprove?: boolean;
  autoApproveUnder?: number | null;
  release?: InstallmentReleaseRule;
  version?: number | null;
}

export interface PlanView {
  id: string;
  name: string;
  description: string | null;
  minTotal: number | null;
  maxTotal: number | null;
  productScope: InstallmentProductScope;
  categoryIds: string[];
  downPercent: number;
  downMinimum: number;
  paymentCount: number;
  frequency: InstallmentFrequency;
  graceDays: number;
  lastPayment: InstallmentLastPayment;
  balloonPercent: number | null;
  rounding: InstallmentRounding;
  feeKind: InstallmentFeeKind;
  feeAmount: number | null;
  feePercent: number | null;
  feeWhen: InstallmentFeeWhen;
  lateFeeAmount: number;
  lateFeeCap: number | null;
  refundUnearnedFee: boolean;
  securityDeposit: number;
  checkCreditLimit: boolean;
  maxOpenContracts: number | null;
  maxDaysLate: number | null;
  documents: InstallmentDocumentSlotJson[];
  guarantor: InstallmentGuarantorRule;
  autoApprove: boolean;
  autoApproveUnder: number | null;
  release: InstallmentReleaseRule;
  status: InstallmentPlanStatus;
  version: number;
  /** Contracts made from it, and those still open ("14 contracts keep the terms they signed"). */
  contracts: number;
  openContracts: number;
  createdAt: Date;
  updatedAt: Date;
}

export function planViewOf(row: InstallmentPlanRow, counts: { contracts: number; open: number } = { contracts: 0, open: 0 }): PlanView {
  return {
    id: row._id,
    name: row.name,
    description: row.description ?? null,
    minTotal: row.minTotal ?? null,
    maxTotal: row.maxTotal ?? null,
    productScope: row.productScope,
    categoryIds: [...(row.categoryIds ?? [])],
    downPercent: row.downPercent,
    downMinimum: row.downMinimum,
    paymentCount: row.paymentCount,
    frequency: row.frequency,
    graceDays: row.graceDays,
    lastPayment: row.lastPayment,
    balloonPercent: row.balloonPercent ?? null,
    rounding: row.rounding,
    feeKind: row.feeKind,
    feeAmount: row.feeAmount ?? null,
    feePercent: row.feePercent ?? null,
    feeWhen: row.feeWhen,
    lateFeeAmount: row.lateFeeAmount,
    lateFeeCap: row.lateFeeCap ?? null,
    refundUnearnedFee: row.refundUnearnedFee,
    securityDeposit: row.securityDeposit,
    checkCreditLimit: row.checkCreditLimit,
    maxOpenContracts: row.maxOpenContracts ?? null,
    maxDaysLate: row.maxDaysLate ?? null,
    documents: [...(row.documents ?? [])],
    guarantor: row.guarantor,
    autoApprove: row.autoApprove,
    autoApproveUnder: row.autoApproveUnder ?? null,
    release: row.release,
    status: row.status,
    version: row.version,
    contracts: counts.contracts,
    openContracts: counts.open,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** The terms a contract copies from its plan (a change to the plan never reaches it). */
export function termsOf(plan: Pick<InstallmentPlanRow, keyof Omit<InstallmentTermsJson, "planName">> & { name: string }): InstallmentTermsJson {
  return {
    planName: plan.name,
    paymentCount: plan.paymentCount,
    frequency: plan.frequency,
    graceDays: plan.graceDays,
    lastPayment: plan.lastPayment,
    balloonPercent: plan.balloonPercent ?? null,
    rounding: plan.rounding,
    feeKind: plan.feeKind,
    feeAmount: plan.feeAmount ?? null,
    feePercent: plan.feePercent ?? null,
    feeWhen: plan.feeWhen,
    lateFeeAmount: plan.lateFeeAmount,
    lateFeeCap: plan.lateFeeCap ?? null,
    refundUnearnedFee: plan.refundUnearnedFee,
    securityDeposit: plan.securityDeposit,
    release: plan.release,
  };
}

const TAG = /^[a-z][a-z0-9_]{0,39}$/;

/** The plan's columns from an input, checked (400 per field), with a country's fee cap (Q2 = A). */
function columnsOf(input: PlanInput, maxFeePercent: number | null): Omit<typeof installmentPlans.$inferInsert, "_id" | "createdBy" | "updatedBy" | "version" | "status"> {
  const errors: Record<string, string[]> = {};
  const name = String(input.name ?? "").trim();
  if (!name || name.length > INSTALLMENT_NAME_MAX) errors.name = [`A name of 1 to ${INSTALLMENT_NAME_MAX} characters`];
  const description = input.description?.trim() || null;
  if (description && description.length > INSTALLMENT_DESCRIPTION_MAX) errors.description = [`At most ${INSTALLMENT_DESCRIPTION_MAX} characters`];
  const count = Math.trunc(Number(input.paymentCount));
  if (!(count >= 1 && count <= 36)) errors.paymentCount = ["From 1 to 36 payments"];
  const lastPayment = input.lastPayment ?? "same";
  const balloonPercent = lastPayment === "balloon" ? (input.balloonPercent ?? null) : null;
  if (lastPayment === "balloon" && !(balloonPercent !== null && balloonPercent > 0 && balloonPercent < 100)) errors.balloonPercent = ["A share between 0 and 100 percent"];
  if (lastPayment === "balloon" && count < 2) errors.lastPayment = ["A larger last payment needs at least 2 payments"];
  const feeKind = input.feeKind ?? "none";
  const feeAmount = feeKind === "fixed" ? (input.feeAmount ?? null) : null;
  const feePercent = feeKind === "percent" ? (input.feePercent ?? null) : null;
  if (feeKind === "fixed" && !(feeAmount !== null && feeAmount > 0)) errors.feeAmount = ["A fee above 0"];
  if (feeKind === "percent" && !(feePercent !== null && feePercent > 0 && feePercent <= 100)) errors.feePercent = ["A percent above 0, at most 100"];
  if (feeKind === "percent" && maxFeePercent !== null && feePercent !== null && feePercent > maxFeePercent) errors.feePercent = [`At most ${maxFeePercent}% of the financed amount here`];
  const lateFeeAmount = input.lateFeeAmount ?? 0;
  const lateFeeCap = input.lateFeeCap ?? null;
  if (lateFeeAmount < 0) errors.lateFeeAmount = ["0 or more"];
  if (lateFeeCap !== null && lateFeeCap < lateFeeAmount) errors.lateFeeCap = ["At least one late fee"];
  const minTotal = input.minTotal ?? null;
  const maxTotal = input.maxTotal ?? null;
  if (minTotal !== null && maxTotal !== null && minTotal > maxTotal) errors.maxTotal = ["At least the lowest total"];
  const downPercent = input.downPercent ?? 0;
  if (!(downPercent >= 0 && downPercent < 100)) errors.downPercent = ["From 0 to under 100 percent"];
  const graceDays = Math.trunc(input.graceDays ?? 0);
  if (!(graceDays >= 0 && graceDays <= 30)) errors.graceDays = ["From 0 to 30 days"];
  const documents = (input.documents ?? []).map((slot) => ({ tag: String(slot.tag ?? "").trim().toLowerCase(), label: String(slot.label ?? "").trim().slice(0, 80), required: slot.required === true }));
  if (documents.length > INSTALLMENT_MAX_DOCUMENT_SLOTS) errors.documents = [`At most ${INSTALLMENT_MAX_DOCUMENT_SLOTS} documents`];
  if (documents.some((slot) => !TAG.test(slot.tag) || !slot.label)) errors.documents = ["Each document needs a short tag (letters, digits, _) and a label"];
  if (new Set(documents.map((slot) => slot.tag)).size !== documents.length) errors.documents = ["Each document's tag once"];
  const productScope = input.productScope ?? "all";
  const categoryIds = productScope === "categories" ? [...new Set((input.categoryIds ?? []).map((id) => requireId(id, "categoryIds")))] : [];
  if (productScope === "categories" && categoryIds.length === 0) errors.categoryIds = ["Choose at least one category"];
  if (Object.keys(errors).length) throw new ValidationError(errors);
  return {
    name,
    description,
    minTotal,
    maxTotal,
    productScope,
    categoryIds,
    downPercent,
    downMinimum: input.downMinimum ?? 0,
    paymentCount: count,
    frequency: input.frequency,
    graceDays,
    lastPayment,
    balloonPercent,
    rounding: input.rounding ?? "whole",
    feeKind,
    feeAmount,
    feePercent,
    feeWhen: input.feeWhen ?? "with_down",
    lateFeeAmount,
    lateFeeCap,
    refundUnearnedFee: input.refundUnearnedFee === true,
    securityDeposit: input.securityDeposit ?? 0,
    checkCreditLimit: input.checkCreditLimit !== false,
    maxOpenContracts: input.maxOpenContracts ?? null,
    maxDaysLate: input.maxDaysLate ?? null,
    documents,
    guarantor: input.guarantor ?? "not_asked",
    autoApprove: input.autoApprove === true,
    autoApproveUnder: input.autoApprove ? (input.autoApproveUnder ?? null) : null,
    release: input.release ?? "on_deposit",
  };
}

async function contractCounts(planIds: readonly string[]): Promise<Map<string, { contracts: number; open: number }>> {
  if (planIds.length === 0) return new Map();
  const rows = await getDb()
    .select({
      planId: installmentContracts.planId,
      contracts: count(),
      open: sql<number>`count(*) filter (where ${installmentContracts.status} in ('awaiting_deposit', 'current', 'late', 'defaulted'))`.mapWith(Number),
    })
    .from(installmentContracts)
    .where(inArray(installmentContracts.planId, [...planIds]))
    .groupBy(installmentContracts.planId);
  return new Map(rows.map((row) => [row.planId, { contracts: Number(row.contracts), open: row.open }]));
}

export async function listPlans(query: { status?: InstallmentPlanStatus | "all"; search?: string; page?: number; limit?: number } = {}): Promise<{ items: PlanView[]; total: number }> {
  await assertInstallmentsOnPlan();
  const where: SQL[] = [];
  const status = query.status ?? "active";
  if (status !== "all") where.push(eq(installmentPlans.status, status));
  if (query.search?.trim()) where.push(ilike(installmentPlans.name, likeContains(query.search.trim())));
  const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
  const page = Math.max(query.page ?? 1, 1);
  const condition = where.length ? and(...where) : undefined;
  const [rows, [total]] = await Promise.all([
    getDb()
      .select()
      .from(installmentPlans)
      .where(condition)
      .orderBy(asc(installmentPlans.status), asc(installmentPlans.paymentCount), asc(installmentPlans.name))
      .limit(limit)
      .offset((page - 1) * limit),
    getDb().select({ total: count() }).from(installmentPlans).where(condition),
  ]);
  const counts = await contractCounts(rows.map((row) => row._id));
  return { items: rows.map((row) => planViewOf(row, counts.get(row._id))), total: Number(total?.total ?? 0) };
}

export async function readPlanRow(id: string): Promise<InstallmentPlanRow> {
  const [row] = await getDb().select().from(installmentPlans).where(eq(installmentPlans._id, requireId(id, "id"))).limit(1);
  if (!row) throw new NotFoundError("Installment plan");
  return row;
}

export async function readPlan(id: string): Promise<PlanView> {
  await assertInstallmentsOnPlan();
  const row = await readPlanRow(id);
  return planViewOf(row, (await contractCounts([row._id])).get(row._id));
}

/** The country's charge rules for the editor's note (IN13 step 3). */
export async function planChargeRules(): Promise<{ country: string | null; prohibited: readonly string[]; maxFeePercent: number | null }> {
  return chargeRulesOf((await installmentLicenceState()).country);
}

function nameTaken(): ValidationError {
  return new ValidationError({ name: ["Another plan has this name"] });
}

export async function createPlan(input: PlanInput, actor: InstallmentActor): Promise<PlanView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot make installment plans");
  await assertInstallmentsLicensed();
  const rules = await planChargeRules();
  const columns = columnsOf(input, rules.maxFeePercent);
  const id = newId();
  try {
    const row = await withTransaction("installments.plan.create", async (tx) => {
      const [inserted] = await tx
        .insert(installmentPlans)
        .values({ _id: id, ...columns, status: "active", createdBy: actor.userId, updatedBy: actor.userId })
        .returning();
      await audit(actor.audit, { action: "CREATE", resource: "installmentPlan" as never, resourceId: id, resourceName: columns.name, changes: { summary: `Installment plan ${columns.name} made (${columns.paymentCount} × ${columns.frequency})` } }, { tx });
      return inserted!;
    });
    return planViewOf(row);
  } catch (error) {
    if (isDuplicateKeyError(error)) throw nameTaken();
    throw error;
  }
}

export async function updatePlan(id: string, input: PlanInput, actor: InstallmentActor): Promise<PlanView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot change installment plans");
  await assertInstallmentsLicensed();
  const rules = await planChargeRules();
  const columns = columnsOf(input, rules.maxFeePercent);
  const planId = requireId(id, "id");
  try {
    const row = await withTransaction("installments.plan.update", async (tx) => {
      const [current] = await tx.select().from(installmentPlans).where(eq(installmentPlans._id, planId)).limit(1).for("update");
      if (!current) throw new NotFoundError("Installment plan");
      if (input.version !== undefined && input.version !== null && input.version !== current.version) throw new ConflictError("This plan was changed since you opened it. Reload it to see the change.");
      const [updated] = await tx
        .update(installmentPlans)
        .set({ ...columns, version: current.version + 1, updatedBy: actor.userId })
        .where(eq(installmentPlans._id, planId))
        .returning();
      await audit(actor.audit, { action: "UPDATE", resource: "installmentPlan" as never, resourceId: planId, resourceName: columns.name, changes: { summary: `Installment plan ${columns.name} changed (new contracts only)` } }, { tx });
      return updated!;
    });
    return planViewOf(row, (await contractCounts([row._id])).get(row._id));
  } catch (error) {
    if (isDuplicateKeyError(error)) throw nameTaken();
    throw error;
  }
}

/** Archive or bring back (archived plans are offered to nobody; their contracts keep their terms). */
export async function setPlanStatus(id: string, status: InstallmentPlanStatus, actor: InstallmentActor): Promise<PlanView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot change installment plans");
  if (status === "active") await assertInstallmentsLicensed();
  const planId = requireId(id, "id");
  const row = await withTransaction("installments.plan.status", async (tx) => {
    const [updated] = await tx.update(installmentPlans).set({ status, version: sql`${installmentPlans.version} + 1`, updatedBy: actor.userId }).where(eq(installmentPlans._id, planId)).returning();
    if (!updated) throw new NotFoundError("Installment plan");
    await audit(actor.audit, { action: "UPDATE", resource: "installmentPlan" as never, resourceId: planId, resourceName: updated.name, changes: { summary: `Installment plan ${updated.name} ${status === "archived" ? "archived" : "brought back"}` } }, { tx });
    return updated;
  });
  return planViewOf(row, (await contractCounts([row._id])).get(row._id));
}

/** A copy named "<name> (copy)" (IN12 ⋯ Duplicate). */
export async function duplicatePlan(id: string, actor: InstallmentActor): Promise<PlanView> {
  const source = planViewOf(await readPlanRow(id));
  let name = `${source.name} (copy)`.slice(0, INSTALLMENT_NAME_MAX);
  for (let attempt = 2; attempt < 20; attempt += 1) {
    const [taken] = await getDb().select({ id: installmentPlans._id }).from(installmentPlans).where(sql`lower(${installmentPlans.name}) = lower(${name})`).limit(1);
    if (!taken) break;
    name = `${source.name} (copy ${attempt})`.slice(0, INSTALLMENT_NAME_MAX);
  }
  const { id: _id, contracts: _c, openContracts: _o, status: _s, version: _v, createdAt: _ca, updatedAt: _ua, ...rest } = source;
  return createPlan({ ...rest, name }, actor);
}

// ── Preview (`installments.plans.preview`; IN9 step 2, IN13's summary, IN16) ────────────────────────────────────────

export interface PlanPreviewInput {
  goodsTotal: number;
  downPayment?: number | null;
  firstDueOn?: string | null;
  /** The goods' categories (a plan for some categories only fits when every line is in them). */
  categoryIds?: Array<string | null>;
  channel?: "backoffice" | "till";
  /** Only these plans (an application's chosen one); none: every active plan. */
  planIds?: string[];
  /** IN13: a plan being edited, not saved yet. */
  draft?: PlanInput | null;
}

export interface PlanPreview {
  planId: string | null;
  name: string;
  fit: PlanFit;
  /** The down payment the schedule was worked with (the one given, else the plan's minimum). */
  downPayment: number;
  schedule: SchedulePlan | null;
}

export async function previewPlans(input: PlanPreviewInput): Promise<{ currency: string; previews: PlanPreview[] }> {
  await assertInstallmentsOnPlan();
  const clock = await installmentClock();
  const goodsTotal = money(input.goodsTotal, clock.currency);
  if (!(goodsTotal > 0)) throw new ValidationError({ goodsTotal: ["An amount above 0"] });
  if (input.firstDueOn && (!isDay(input.firstDueOn) || input.firstDueOn <= clock.today)) throw new ValidationError({ firstDueOn: ["A date after today"] });
  let plans: Array<{ id: string | null; view: Omit<PlanView, "id" | "contracts" | "openContracts" | "createdAt" | "updatedAt" | "version"> }>;
  if (input.draft) {
    const rules = await planChargeRules();
    plans = [{ id: null, view: { ...columnsOf(input.draft, rules.maxFeePercent), status: "active" } as never }];
  } else {
    const where: SQL[] = [eq(installmentPlans.status, "active")];
    if (input.planIds?.length) where.push(inArray(installmentPlans._id, input.planIds.map((id) => requireId(id, "planIds"))));
    const rows = await getDb().select().from(installmentPlans).where(and(...where)).orderBy(asc(installmentPlans.paymentCount), desc(installmentPlans.updatedAt));
    plans = rows.map((row) => ({ id: row._id, view: planViewOf(row) }));
  }
  const previews = plans.map(({ id, view }) => {
    const fit = planFit(view, { goodsTotal, downPayment: input.downPayment ?? null, categoryIds: input.categoryIds ?? [], channel: input.channel ?? "backoffice" }, clock.currency);
    const downPayment = money(input.downPayment ?? fit.minimumDown, clock.currency);
    let schedule: SchedulePlan | null = null;
    if (fit.fits || fit.reason === "down_short" || fit.reason === "needs_documents" || fit.reason === "needs_guarantor") {
      try {
        schedule = planSchedule({ goodsTotal, downPayment: Math.max(downPayment, fit.minimumDown), terms: view, firstDueOn: input.firstDueOn ?? defaultFirstDue(clock.today, view.frequency), currency: clock.currency, feeOnFirstLine: input.channel === "till" });
      } catch (error) {
        if (!(error instanceof ScheduleRuleError)) throw error;
      }
    }
    return { planId: id, name: view.name, fit, downPayment: Math.max(downPayment, fit.minimumDown), schedule };
  });
  return { currency: clock.currency, previews };
}

/** The fee of `financed` on a plan (the editor's summary reads `previewPlans`; this is for the services). */
export function planFee(plan: InstallmentPlanRow, financed: number, currency: string): number {
  return feeFor(plan, financed, currency);
}
