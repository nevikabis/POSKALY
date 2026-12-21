import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import {
  INSTALLMENT_GUARANTOR_RELATIONS,
  INSTALLMENT_MAX_GOODS_LINES,
  customers,
  installmentApplications,
  installmentContracts,
  installmentDocuments,
  installmentEvents,
  installmentGuarantors,
  installmentPlans,
  locations,
  products,
  productVariants,
  users as staff,
  type InstallmentApplicationRow,
  type InstallmentApplicationStatus,
  type InstallmentGoodsLineJson,
  type InstallmentGuarantorRelation,
  type InstallmentPlanRow,
} from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { likeContains } from "@/lib/api/validate";
import { audit } from "@/lib/audit";
import { newId } from "@/lib/ids";
import { quoteSaleTotal } from "@/lib/sales/sale-quote";
import { findUploadedFile } from "@/lib/port-shims/uploads";
import {
  INSTALLMENT_KEYS,
  assertInstallmentBranch,
  assertInstallmentsLicensed,
  assertInstallmentsOnPlan,
  mayInstallment,
  requireId,
  requireInstallmentKey,
  type InstallmentActor,
} from "./installment-gate";
import { runChecksFor } from "./installment-checks";
import { defaultFirstDue, isDay, money, planFit, planSchedule, ScheduleRuleError, type SchedulePlan } from "./installment-rules";
import { createContractInTx, holdContractGoods } from "./contract-store";
import { notifyApprovers, sendDeclineMessage } from "./installment-messages";
import { planViewOf } from "./plan-store";
import { appendEvent, installmentClock, nextInstallmentNumber, readInstallmentSettings, type InstallmentClock } from "./installment-support";

/**
 * CG3 W3-T1 (G7.2; IN8–IN10; F1): installment applications. A draft is saved step by step (IN9's autosave); the server
 * prices the goods as the sale will (`quoteSaleTotal`, frozen on the application), runs the checks and stores them with
 * their result. Submitting needs every required document slot, the guarantor when the plan requires one and the
 * signature (or "Signed on paper"); approvers are told. Approving (`installments.approve`; a flagged check needs a reason)
 * makes the contract in the same transaction: `awaiting_deposit`, its schedule from the plan, the signature kept, the
 * documents and the guarantor moved onto it, the goods held. A plan may approve by itself when every check passed and the
 * total is under its limit. Declining keeps the reason (and may text the customer); a draft or a submitted application is
 * withdrawn, never deleted; an approver may send one back to draft with a note.
 *
 * New business (F8): making, changing, submitting and approving are refused without the licence; reading, declining and
 * withdrawing are not.
 */

export interface GoodsInput {
  productId: string;
  variantId?: string | null;
  qty: number;
  serial?: string | null;
}

export interface GuarantorInput {
  fullName: string;
  phone?: string | null;
  relation?: InstallmentGuarantorRelation;
  idNumber?: string | null;
  address?: string | null;
  idFileId?: string | null;
  signatureFileId?: string | null;
}

export interface ApplicationInput {
  customerId?: string | null;
  locationId?: string | null;
  planId?: string | null;
  lines?: GoodsInput[];
  downPayment?: number | null;
  firstDueOn?: string | null;
  idNumber?: string | null;
  address?: string | null;
  step?: number;
  signatureFileId?: string | null;
  signedOnPaper?: boolean;
  note?: string | null;
  guarantor?: GuarantorInput | null;
  version?: number | null;
}

// ── Views ───────────────────────────────────────────────────────────────────────────────────────────────────────────

async function applicationView(row: InstallmentApplicationRow, clock: InstallmentClock) {
  const db = getDb();
  const [customerRows, planRows, documents, guarantors, events, locationRows, people] = await Promise.all([
    row.customerId ? db.select({ id: customers._id, name: customers.name, phone: customers.phone, createdAt: customers.createdAt, creditLimit: customers.creditLimit, balanceDue: customers.balanceDue }).from(customers).where(eq(customers._id, row.customerId)).limit(1) : Promise.resolve([]),
    row.planId ? db.select().from(installmentPlans).where(eq(installmentPlans._id, row.planId)).limit(1) : Promise.resolve([] as InstallmentPlanRow[]),
    db.select().from(installmentDocuments).where(and(eq(installmentDocuments.applicationId, row._id), isNull(installmentDocuments.removedAt))).orderBy(asc(installmentDocuments.createdAt)),
    db.select().from(installmentGuarantors).where(eq(installmentGuarantors.applicationId, row._id)).limit(1),
    db.select().from(installmentEvents).where(eq(installmentEvents.applicationId, row._id)).orderBy(desc(installmentEvents.at)).limit(100),
    row.locationId ? db.select({ name: locations.name }).from(locations).where(eq(locations._id, row.locationId)).limit(1) : Promise.resolve([]),
    db.select({ id: staff.id, name: staff.name }).from(staff).where(inArray(staff.id, [row.createdBy, row.submittedBy, row.decidedBy].filter((id): id is string => Boolean(id)).concat(["000000000000000000000000"]))),
  ]);
  const plan = planRows[0] ?? null;
  const nameOf = (id: string | null | undefined) => (id ? (people.find((person) => person.id === id)?.name ?? null) : null);
  let schedule: SchedulePlan | null = null;
  if (plan && row.goodsTotal > 0) {
    try {
      schedule = planSchedule({ goodsTotal: row.goodsTotal, downPayment: row.downPayment, terms: plan, firstDueOn: row.firstDueOn ?? defaultFirstDue(clock.today, plan.frequency), currency: clock.currency });
    } catch (error) {
      if (!(error instanceof ScheduleRuleError)) throw error;
    }
  }
  const slots = plan?.documents ?? [];
  const guarantor = guarantors[0] ?? null;
  return {
    id: row._id,
    number: row.number,
    status: row.status,
    step: row.step,
    customer: customerRows[0] ? { id: customerRows[0].id, name: customerRows[0].name, phone: customerRows[0].phone ?? null, since: customerRows[0].createdAt, creditLimit: customerRows[0].creditLimit, owedOnAccount: customerRows[0].balanceDue } : null,
    locationId: row.locationId ?? null,
    locationName: locationRows[0]?.name ?? null,
    plan: plan ? planViewOf(plan) : null,
    goods: row.goods,
    goodsTotal: row.goodsTotal,
    downPayment: row.downPayment,
    financed: money(row.goodsTotal - row.downPayment, clock.currency),
    firstDueOn: row.firstDueOn ?? null,
    idNumber: row.idNumber ?? null,
    address: row.address ?? null,
    checks: row.checks,
    checksPassed: row.checksPassed,
    checkedAt: row.checkedAt ?? null,
    schedule,
    documents: documents.map((doc) => ({ id: doc._id, slot: doc.slot, label: doc.label, fileId: doc.fileId, addedAt: doc.createdAt })),
    documentSlots: slots.map((slot) => ({ ...slot, given: documents.some((doc) => doc.slot === slot.tag) })),
    guarantor: guarantor
      ? { fullName: guarantor.fullName, phone: guarantor.phone ?? null, relation: guarantor.relation, idNumber: guarantor.idNumber ?? null, address: guarantor.address ?? null, idFileId: guarantor.idFileId ?? null, signatureFileId: guarantor.signatureFileId ?? null }
      : null,
    signatureFileId: row.signatureFileId ?? null,
    signedOnPaper: row.signedOnPaper,
    signedAt: row.signedAt ?? null,
    submittedAt: row.submittedAt ?? null,
    submittedBy: nameOf(row.submittedBy),
    decidedAt: row.decidedAt ?? null,
    decidedBy: nameOf(row.decidedBy),
    decisionReason: row.decisionReason ?? null,
    declineReasons: row.declineReasons,
    autoApproved: row.autoApproved,
    contractId: row.contractId ?? null,
    note: row.note ?? null,
    createdBy: nameOf(row.createdBy),
    history: events.map((event) => ({ id: event._id, kind: event.kind, at: event.at, note: event.note ?? null, data: event.data, byName: event.byName ?? null })),
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    currency: clock.currency,
  };
}

export type ApplicationView = Awaited<ReturnType<typeof applicationView>>;

async function readRow(id: string, actor: InstallmentActor, tx?: Tx): Promise<InstallmentApplicationRow> {
  const query = (tx ?? getDb()).select().from(installmentApplications).where(eq(installmentApplications._id, requireId(id, "id"))).limit(1);
  const [row] = tx ? await query.for("update") : await query;
  if (!row) throw new NotFoundError("Application");
  if (row.locationId) assertInstallmentBranch(actor, row.locationId, "Application");
  return row;
}

export async function readApplication(id: string, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.view, "You cannot see installment applications");
  return applicationView(await readRow(id, actor), await installmentClock());
}

export type ApplicationTab = "waiting" | "drafts" | "approved" | "declined" | "all";

const TAB_STATUSES: Record<Exclude<ApplicationTab, "all">, InstallmentApplicationStatus[]> = {
  waiting: ["submitted"],
  drafts: ["draft"],
  approved: ["approved"],
  declined: ["declined", "withdrawn"],
};

export async function listApplications(query: { tab?: ApplicationTab; search?: string; locationId?: string; page?: number; limit?: number }, actor: InstallmentActor) {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.view, "You cannot see installment applications");
  const scope: SQL[] = [];
  if (actor.scope.locationIds !== null) scope.push(or(isNull(installmentApplications.locationId), inArray(installmentApplications.locationId, [...actor.scope.locationIds]))!);
  if (query.locationId) scope.push(eq(installmentApplications.locationId, requireId(query.locationId, "locationId")));
  if (query.search?.trim()) {
    const like = likeContains(query.search.trim());
    scope.push(or(ilike(installmentApplications.number, like), ilike(customers.name, like), ilike(customers.phone, like))!);
  }
  const tab = query.tab ?? (mayInstallment(actor, INSTALLMENT_KEYS.approve) ? "waiting" : "all");
  const where = [...scope, ...(tab === "all" ? [] : [inArray(installmentApplications.status, TAB_STATUSES[tab])])];
  const limit = Math.min(Math.max(query.limit ?? 20, 1), 200);
  const page = Math.max(query.page ?? 1, 1);
  const [rows, byStatus] = await Promise.all([
    getDb()
      .select({ application: installmentApplications, customerName: customers.name, customerPhone: customers.phone, planName: installmentPlans.name, planCount: installmentPlans.paymentCount, planFrequency: installmentPlans.frequency, madeBy: staff.name })
      .from(installmentApplications)
      .leftJoin(customers, eq(customers._id, installmentApplications.customerId))
      .leftJoin(installmentPlans, eq(installmentPlans._id, installmentApplications.planId))
      .leftJoin(staff, eq(staff.id, installmentApplications.createdBy))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(installmentApplications.updatedAt))
      .limit(limit)
      .offset((page - 1) * limit),
    getDb()
      .select({ status: installmentApplications.status, n: count() })
      .from(installmentApplications)
      .leftJoin(customers, eq(customers._id, installmentApplications.customerId))
      .where(scope.length ? and(...scope) : undefined)
      .groupBy(installmentApplications.status),
  ]);
  const counts: Record<ApplicationTab, number> = { waiting: 0, drafts: 0, approved: 0, declined: 0, all: 0 };
  for (const row of byStatus) {
    counts.all += Number(row.n);
    for (const [key, statuses] of Object.entries(TAB_STATUSES)) if (statuses.includes(row.status)) counts[key as ApplicationTab] += Number(row.n);
  }
  const contractIds = rows.map((row) => row.application.contractId).filter((id): id is string => Boolean(id));
  const numbers = contractIds.length ? await getDb().select({ id: installmentContracts._id, number: installmentContracts.number }).from(installmentContracts).where(inArray(installmentContracts._id, contractIds)) : [];
  return {
    items: rows.map(({ application, customerName, customerPhone, planName, planCount, planFrequency, madeBy }) => ({
      id: application._id,
      number: application.number,
      status: application.status,
      step: application.step,
      createdAt: application.createdAt,
      customerId: application.customerId ?? null,
      customerName: customerName ?? null,
      customerPhone: customerPhone ?? null,
      goodsLabel: application.goods[0]?.name ?? null,
      goodsCount: application.goods.reduce((sum, line) => sum + line.qty, 0),
      goodsTotal: application.goodsTotal,
      plan: planName ? { name: planName, count: planCount ?? 0, frequency: planFrequency ?? "monthly" } : null,
      checksPassed: application.checksPassed,
      flagged: application.checks.filter((check) => !check.passed).length,
      madeBy: madeBy ?? null,
      contractId: application.contractId ?? null,
      contractNumber: numbers.find((row) => row.id === application.contractId)?.number ?? null,
    })),
    total: tab === "all" ? counts.all : counts[tab],
    counts,
  };
}

// ── Drafts ──────────────────────────────────────────────────────────────────────────────────────────────────────────

/** The goods priced at the branch for the customer, as the contract's sale will charge them (frozen here). */
async function priceGoods(lines: GoodsInput[], locationId: string, customerId: string | null, actor: InstallmentActor): Promise<{ goods: InstallmentGoodsLineJson[]; total: number }> {
  if (lines.length === 0) return { goods: [], total: 0 };
  if (lines.length > INSTALLMENT_MAX_GOODS_LINES) throw new ValidationError({ lines: [`At most ${INSTALLMENT_MAX_GOODS_LINES} lines`] });
  const ids = [...new Set(lines.map((line) => requireId(line.productId, "lines.productId")))];
  const rows = await getDb().select({ id: products._id, name: products.name, eligible: products.installmentEligible, price: products.price }).from(products).where(inArray(products._id, ids));
  const variantIds = [...new Set(lines.map((line) => line.variantId?.toLowerCase()).filter((id): id is string => !!id))];
  const variantPrice = new Map(variantIds.length ? (await getDb().select({ id: productVariants._id, price: productVariants.price }).from(productVariants).where(inArray(productVariants._id, variantIds))).map((row) => [row.id, row.price]) : []);
  const byId = new Map(rows.map((row) => [row.id, row]));
  const errors: Record<string, string[]> = {};
  lines.forEach((line, index) => {
    const product = byId.get(line.productId.toLowerCase());
    if (!product) errors[`lines.${index}.productId`] = ["Not a product"];
    else if (!product.eligible) errors[`lines.${index}.productId`] = ["Not sold on installments"];
    if (!(Number(line.qty) > 0)) errors[`lines.${index}.qty`] = ["A quantity above 0"];
  });
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const quote = await quoteSaleTotal({
    locationId,
    customerId,
    lines: lines.map((line) => ({ productId: line.productId.toLowerCase(), variantId: line.variantId ?? null, qty: Number(line.qty) })),
    permissions: actor.permissions,
  });
  // BT port wave 4: Posify's quote has no line breakdown. Each line is at its shelf price (the variant's, else the product's),
  // as the contract's sale charges it, and the quote's total (tax and rounding included) is shared over the lines by value.
  const unitOf = (line: GoodsInput) => (line.variantId ? variantPrice.get(line.variantId.toLowerCase()) : undefined) ?? byId.get(line.productId.toLowerCase())?.price ?? 0;
  const gross = lines.reduce((sum, line) => sum + unitOf(line) * Number(line.qty), 0);
  let shared = 0;
  const goods = lines.map((line, index) => {
    const value = unitOf(line) * Number(line.qty);
    const lineTotal = index === lines.length - 1 ? money(quote.total - shared, quote.currency) : money(gross > 0 ? (quote.total * value) / gross : 0, quote.currency);
    shared = money(shared + lineTotal, quote.currency);
    return {
      productId: line.productId.toLowerCase(),
      variantId: line.variantId ? line.variantId.toLowerCase() : null,
      name: byId.get(line.productId.toLowerCase())?.name ?? "",
      qty: Number(line.qty),
      unitPrice: unitOf(line),
      lineDiscount: null,
      lineTotal,
      serial: line.serial?.trim() || null,
    };
  });
  return { goods, total: quote.total };
}

async function assertFile(id: string | null | undefined, field: string): Promise<string | null> {
  if (!id) return null;
  const fileId = requireId(id, field);
  if (!(await findUploadedFile(fileId))) throw new ValidationError({ [field]: ["Upload the file first"] });
  return fileId;
}

/** Saves what the step sent; re-prices the goods and runs the checks again when anything they read changed. */
async function writeDraft(row: InstallmentApplicationRow | null, input: ApplicationInput, actor: InstallmentActor, clock: InstallmentClock): Promise<string> {
  const customerId = input.customerId === undefined ? (row?.customerId ?? null) : input.customerId ? requireId(input.customerId, "customerId") : null;
  const locationId = input.locationId === undefined ? (row?.locationId ?? null) : input.locationId ? requireId(input.locationId, "locationId") : null;
  if (locationId) assertInstallmentBranch(actor, locationId, "Branch");
  const planId = input.planId === undefined ? (row?.planId ?? null) : input.planId ? requireId(input.planId, "planId") : null;
  const [plan] = planId ? await getDb().select().from(installmentPlans).where(eq(installmentPlans._id, planId)).limit(1) : [];
  if (planId && !plan) throw new ValidationError({ planId: ["Not a plan"] });
  if (plan && plan.status !== "active" && plan._id !== row?.planId) throw new ValidationError({ planId: ["This plan is archived"] });
  let goods = row?.goods ?? [];
  let goodsTotal = row?.goodsTotal ?? 0;
  const reprice = input.lines !== undefined || (locationId !== (row?.locationId ?? null) && goods.length > 0) || (customerId !== (row?.customerId ?? null) && goods.length > 0);
  if (reprice && locationId) {
    const priced = await priceGoods(input.lines ?? goods.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qty, serial: line.serial })), locationId, customerId, actor);
    goods = priced.goods;
    goodsTotal = priced.total;
  } else if (input.lines !== undefined && !locationId) {
    throw new ValidationError({ locationId: ["Choose the branch first"] });
  }
  let downPayment = input.downPayment === undefined ? (row?.downPayment ?? 0) : money(input.downPayment ?? 0, clock.currency);
  if (plan && goodsTotal > 0) {
    const fit = planFit(planViewOf(plan), { goodsTotal, downPayment: null, categoryIds: [], channel: "backoffice" }, clock.currency);
    if (input.downPayment === undefined || input.downPayment === null) downPayment = Math.max(downPayment, fit.minimumDown);
  }
  if (downPayment > goodsTotal) downPayment = goodsTotal;
  const firstDueOn = input.firstDueOn === undefined ? (row?.firstDueOn ?? null) : input.firstDueOn || null;
  if (firstDueOn && (!isDay(firstDueOn) || firstDueOn <= clock.today)) throw new ValidationError({ firstDueOn: ["A date after today"] });
  const idNumber = input.idNumber === undefined ? (row?.idNumber ?? null) : input.idNumber?.trim().slice(0, 60) || null;
  const address = input.address === undefined ? (row?.address ?? null) : input.address?.trim().slice(0, 300) || null;
  const signatureFileId = input.signatureFileId === undefined ? (row?.signatureFileId ?? null) : await assertFile(input.signatureFileId, "signatureFileId");
  let checks = row?.checks ?? [];
  let checksPassed = row?.checksPassed ?? false;
  let checkedAt = row?.checkedAt ?? null;
  if (plan && customerId && goodsTotal > 0) {
    const ran = await runChecksFor(plan, customerId, { financed: money(goodsTotal - downPayment, clock.currency), idNumber, address }, clock);
    checks = ran.checks;
    checksPassed = ran.passed;
    checkedAt = clock.now;
  }
  const guarantor = input.guarantor;
  if (guarantor) {
    if (!guarantor.fullName?.trim()) throw new ValidationError({ "guarantor.fullName": ["The guarantor's full name"] });
    if (guarantor.relation && !(INSTALLMENT_GUARANTOR_RELATIONS as readonly string[]).includes(guarantor.relation)) throw new ValidationError({ "guarantor.relation": ["Family, employer, friend or other"] });
  }
  const guarantorIdFile = guarantor ? await assertFile(guarantor.idFileId, "guarantor.idFileId") : null;
  const guarantorSignature = guarantor ? await assertFile(guarantor.signatureFileId, "guarantor.signatureFileId") : null;
  const settings = await readInstallmentSettings();
  const number = row?.number ?? (await nextInstallmentNumber("application", settings.applicationPrefix, { column: installmentApplications.number }));
  const id = row?._id ?? newId();
  const columns = {
    customerId,
    locationId,
    planId,
    goods,
    goodsTotal,
    downPayment,
    firstDueOn,
    idNumber,
    address,
    checks,
    checksPassed,
    checkedAt,
    signatureFileId,
    signedOnPaper: input.signedOnPaper === undefined ? (row?.signedOnPaper ?? false) : input.signedOnPaper === true,
    signedAt: signatureFileId && signatureFileId !== row?.signatureFileId ? clock.now : (row?.signedAt ?? null),
    step: Math.min(Math.max(Math.trunc(input.step ?? row?.step ?? 1), 1), 6),
    note: input.note === undefined ? (row?.note ?? null) : input.note?.trim().slice(0, 500) || null,
  };
  await withTransaction("installments.application.save", async (tx) => {
    if (row) {
      const [current] = await tx.select({ version: installmentApplications.version, status: installmentApplications.status }).from(installmentApplications).where(eq(installmentApplications._id, id)).limit(1).for("update");
      if (current?.status !== "draft") throw new ConflictError(`Application ${row.number} is ${current?.status}: only a draft is changed`);
      if (input.version !== undefined && input.version !== null && input.version !== current.version) throw new ConflictError("This application was changed since you opened it. Reload it to see the change.");
      await tx.update(installmentApplications).set({ ...columns, version: current.version + 1 }).where(eq(installmentApplications._id, id));
      await appendEvent(tx, { applicationId: id, kind: "saved", by: actor, at: clock.now, data: { step: columns.step } });
    } else {
      await tx.insert(installmentApplications).values({ _id: id, number, status: "draft", ...columns, createdBy: actor.userId });
      await appendEvent(tx, { applicationId: id, kind: "created", by: actor, at: clock.now });
      await audit(actor.audit, { action: "CREATE", resource: "installmentApplication" as never, resourceId: id, resourceName: number, changes: { summary: `Installment application ${number} started` } }, { tx });
    }
    if (guarantor !== undefined) {
      const [existing] = await tx.select({ id: installmentGuarantors._id }).from(installmentGuarantors).where(eq(installmentGuarantors.applicationId, id)).limit(1);
      // A guarantor once given stays on the draft (never deleted); "Not asked" plans skip the step.
      if (guarantor !== null) {
        const values = {
          fullName: guarantor.fullName.trim().slice(0, 120),
          phone: guarantor.phone?.trim().slice(0, 40) || null,
          relation: guarantor.relation ?? "other",
          idNumber: guarantor.idNumber?.trim().slice(0, 60) || null,
          address: guarantor.address?.trim().slice(0, 300) || null,
          idFileId: guarantorIdFile,
          signatureFileId: guarantorSignature,
        };
        if (existing) await tx.update(installmentGuarantors).set(values).where(eq(installmentGuarantors._id, existing.id));
        else await tx.insert(installmentGuarantors).values({ _id: newId(), applicationId: id, ...values });
      }
    }
  });
  return id;
}

export async function createApplication(input: ApplicationInput, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.sell, "You cannot make installment applications");
  await assertInstallmentsLicensed();
  const clock = await installmentClock();
  const id = await writeDraft(null, input, actor, clock);
  return readApplication(id, actor);
}

export async function updateApplication(id: string, input: ApplicationInput, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.sell, "You cannot change installment applications");
  await assertInstallmentsLicensed();
  const row = await readRow(id, actor);
  if (row.status !== "draft") throw new ConflictError(`Application ${row.number} is ${row.status}: only a draft is changed`);
  await writeDraft(row, input, actor, await installmentClock());
  return readApplication(row._id, actor);
}

/** IN9 step 3 "Check again". */
export async function recheckApplication(id: string, actor: InstallmentActor): Promise<ApplicationView> {
  return updateApplication(id, {}, actor);
}

export async function addApplicationDocument(id: string, input: { slot: string; label: string; fileId: string }, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.sell, "You cannot change installment applications");
  const row = await readRow(id, actor);
  if (row.status !== "draft" && row.status !== "submitted") throw new ConflictError(`Application ${row.number} is ${row.status}`);
  const fileId = (await assertFile(input.fileId, "fileId"))!;
  const slot = String(input.slot ?? "other").trim().toLowerCase().slice(0, 40) || "other";
  await withTransaction("installments.application.document", async (tx) => {
    // One live document per slot: a new one replaces the old (kept, taken off).
    if (slot !== "other") await tx.update(installmentDocuments).set({ removedAt: new Date() }).where(and(eq(installmentDocuments.applicationId, row._id), eq(installmentDocuments.slot, slot), isNull(installmentDocuments.removedAt)));
    await tx.insert(installmentDocuments).values({ _id: newId(), applicationId: row._id, slot, label: String(input.label ?? slot).trim().slice(0, 80) || slot, fileId, addedBy: actor.userId });
    await appendEvent(tx, { applicationId: row._id, kind: "document_added", by: actor, data: { slot } });
  });
  return readApplication(row._id, actor);
}

export async function removeApplicationDocument(id: string, documentId: string, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.sell, "You cannot change installment applications");
  const row = await readRow(id, actor);
  if (row.status !== "draft") throw new ConflictError(`Application ${row.number} is ${row.status}: only a draft is changed`);
  await getDb()
    .update(installmentDocuments)
    .set({ removedAt: new Date() })
    .where(and(eq(installmentDocuments._id, requireId(documentId, "documentId")), eq(installmentDocuments.applicationId, row._id)));
  return readApplication(row._id, actor);
}

// ── Submit, approve, decline (F1 steps 3–5) ─────────────────────────────────────────────────────────────────────────

function readyToSubmit(row: InstallmentApplicationRow, plan: InstallmentPlanRow, documents: ReadonlyArray<{ slot: string }>, hasGuarantor: boolean, currency: string): void {
  const errors: Record<string, string[]> = {};
  if (!row.customerId) errors.customerId = ["Choose the customer"];
  if (!row.locationId) errors.locationId = ["Choose the branch"];
  if (row.goods.length === 0 || !(row.goodsTotal > 0)) errors.lines = ["Add the goods"];
  const fit = planFit(planViewOf(plan), { goodsTotal: row.goodsTotal, downPayment: row.downPayment, categoryIds: [], channel: "backoffice" }, currency);
  if (!fit.fits) errors.planId = [fit.reason === "down_short" ? `The down payment is at least ${fit.minimumDown}` : "This plan does not fit these goods"];
  const missing = plan.documents.filter((slot) => slot.required && !documents.some((doc) => doc.slot === slot.tag));
  if (missing.length) errors.documents = [`Still needed: ${missing.map((slot) => slot.label).join(", ")}`];
  if (plan.guarantor === "required" && !hasGuarantor) errors.guarantor = ["This plan needs a guarantor"];
  if (!row.signatureFileId && !row.signedOnPaper) errors.signatureFileId = ["The customer signs, or tick \"Signed on paper\""];
  if (Object.keys(errors).length) throw new ValidationError(errors);
}

async function approveInTx(tx: Tx, row: InstallmentApplicationRow, plan: InstallmentPlanRow, actor: InstallmentActor, clock: InstallmentClock, extra: { reason: string | null; auto: boolean }): Promise<string> {
  const contract = await createContractInTx(
    tx,
    {
      plan,
      customerId: row.customerId!,
      locationId: row.locationId!,
      goods: row.goods,
      goodsTotal: row.goodsTotal,
      downPayment: row.downPayment,
      firstDueOn: row.firstDueOn ?? defaultFirstDue(clock.today, plan.frequency),
      channel: "backoffice",
      applicationId: row._id,
      signatureFileId: row.signatureFileId ?? null,
      signedOnPaper: row.signedOnPaper,
      approvedBy: actor.userId,
    },
    actor,
    clock,
  );
  await tx.update(installmentDocuments).set({ contractId: contract._id }).where(and(eq(installmentDocuments.applicationId, row._id), isNull(installmentDocuments.removedAt)));
  await tx.update(installmentGuarantors).set({ contractId: contract._id }).where(eq(installmentGuarantors.applicationId, row._id));
  await holdContractGoods(tx, contract);
  await tx
    .update(installmentApplications)
    .set({ status: "approved", decidedAt: clock.now, decidedBy: actor.userId, decisionReason: extra.reason, autoApproved: extra.auto, contractId: contract._id, version: sql`${installmentApplications.version} + 1` })
    .where(eq(installmentApplications._id, row._id));
  await appendEvent(tx, { applicationId: row._id, contractId: contract._id, kind: "approved", note: extra.reason, by: actor, at: clock.now, data: { contract: contract.number, auto: extra.auto } });
  await audit(actor.audit, { action: "UPDATE", resource: "installmentApplication" as never, resourceId: row._id, resourceName: row.number, changes: { summary: `Application ${row.number} approved${extra.auto ? " by itself" : ""}: contract ${contract.number}` } }, { tx });
  return contract._id;
}

/** IN9's last step: submitted (approvers told), or approved at once by the plan's auto-approval or an approver's own hand. */
export async function submitApplication(id: string, input: { approveNow?: boolean; version?: number | null }, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.sell, "You cannot submit installment applications");
  await assertInstallmentsLicensed();
  const clock = await installmentClock();
  // The checks again, on today's figures, before anything is decided.
  const fresh = await readRow(id, actor);
  if (fresh.status !== "draft") throw new ConflictError(`Application ${fresh.number} is ${fresh.status}: only a draft is submitted`);
  await writeDraft(fresh, { version: input.version ?? null }, actor, clock);
  let approved = false;
  let customerName = "";
  await withTransaction("installments.application.submit", async (tx) => {
    const row = await readRow(id, actor, tx);
    if (row.status !== "draft") throw new ConflictError(`Application ${row.number} is ${row.status}: only a draft is submitted`);
    const [plan] = await tx.select().from(installmentPlans).where(eq(installmentPlans._id, row.planId ?? "")).limit(1);
    if (!plan) throw new ValidationError({ planId: ["Choose a plan"] });
    const documents = await tx.select({ slot: installmentDocuments.slot }).from(installmentDocuments).where(and(eq(installmentDocuments.applicationId, row._id), isNull(installmentDocuments.removedAt)));
    const [guarantor] = await tx.select({ id: installmentGuarantors._id }).from(installmentGuarantors).where(eq(installmentGuarantors.applicationId, row._id)).limit(1);
    readyToSubmit(row, plan, documents, Boolean(guarantor), clock.currency);
    await tx.update(installmentApplications).set({ status: "submitted", submittedAt: clock.now, submittedBy: actor.userId, version: sql`${installmentApplications.version} + 1` }).where(eq(installmentApplications._id, row._id));
    await appendEvent(tx, { applicationId: row._id, kind: "submitted", by: actor, at: clock.now, data: { checksPassed: row.checksPassed } });
    const under = plan.autoApproveUnder === null || row.goodsTotal < plan.autoApproveUnder;
    const auto = plan.autoApprove && row.checksPassed && under;
    const byHand = input.approveNow === true && mayInstallment(actor, INSTALLMENT_KEYS.approve) && row.checksPassed;
    if (auto || byHand) {
      await approveInTx(tx, { ...row, status: "submitted" }, plan, actor, clock, { reason: null, auto: auto && !byHand });
      approved = true;
    }
    const [customer] = await tx.select({ name: customers.name }).from(customers).where(eq(customers._id, row.customerId!)).limit(1);
    customerName = customer?.name ?? "";
  });
  const view = await readApplication(id, actor);
  if (!approved) await notifyApprovers({ _id: view.id, number: view.number, locationId: view.locationId, goodsTotal: view.goodsTotal }, customerName);
  return view;
}

/** IN10 Approve: a flagged check needs the approver's reason; the contract is made in the same transaction. */
export async function approveApplication(id: string, input: { reason?: string | null; version?: number | null }, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot approve installment applications");
  await assertInstallmentsLicensed();
  const clock = await installmentClock();
  await withTransaction("installments.application.approve", async (tx) => {
    const row = await readRow(id, actor, tx);
    if (row.status !== "submitted") throw new ConflictError(`Application ${row.number} is ${row.status}: only one waiting for approval is approved`);
    if (input.version !== undefined && input.version !== null && input.version !== row.version) throw new ConflictError("This application was changed since you opened it. Reload it to see the change.");
    const reason = input.reason?.trim() || null;
    if (!row.checksPassed && !reason) throw new ValidationError({ reason: ["Say why you approve with a flagged check"] });
    const [plan] = await tx.select().from(installmentPlans).where(eq(installmentPlans._id, row.planId!)).limit(1);
    if (!plan) throw new ValidationError({ planId: ["The plan is gone"] });
    await approveInTx(tx, row, plan, actor, clock, { reason, auto: false });
  });
  return readApplication(id, actor);
}

export const DECLINE_REASONS = ["credit_limit", "missing_documents", "late_history", "other"] as const;

export async function declineApplication(id: string, input: { reasons: string[]; note?: string | null; sendSms?: boolean }, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot decline installment applications");
  const reasons = [...new Set(input.reasons ?? [])].filter((reason) => (DECLINE_REASONS as readonly string[]).includes(reason));
  if (reasons.length === 0) throw new ValidationError({ reasons: ["Choose a reason"] });
  const clock = await installmentClock();
  const row = await withTransaction("installments.application.decline", async (tx) => {
    const current = await readRow(id, actor, tx);
    if (current.status !== "submitted") throw new ConflictError(`Application ${current.number} is ${current.status}: only one waiting for approval is declined`);
    const note = input.note?.trim().slice(0, 500) || null;
    await tx.update(installmentApplications).set({ status: "declined", decidedAt: clock.now, decidedBy: actor.userId, decisionReason: note, declineReasons: reasons, version: sql`${installmentApplications.version} + 1` }).where(eq(installmentApplications._id, current._id));
    await appendEvent(tx, { applicationId: current._id, kind: "declined", note, by: actor, at: clock.now, data: { reasons, sms: input.sendSms === true } });
    await audit(actor.audit, { action: "UPDATE", resource: "installmentApplication" as never, resourceId: current._id, resourceName: current.number, changes: { summary: `Application ${current.number} declined (${reasons.join(", ")})` } }, { tx });
    return current;
  });
  if (input.sendSms) await sendDeclineMessage(row);
  return readApplication(id, actor);
}

/** IN10 ⋯ Withdraw: a draft or a waiting application closes (never deleted). */
export async function withdrawApplication(id: string, input: { reason?: string | null }, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.sell, "You cannot withdraw installment applications");
  const clock = await installmentClock();
  await withTransaction("installments.application.withdraw", async (tx) => {
    const row = await readRow(id, actor, tx);
    if (row.status !== "draft" && row.status !== "submitted") throw new ConflictError(`Application ${row.number} is ${row.status}`);
    const reason = input.reason?.trim().slice(0, 500) || null;
    await tx.update(installmentApplications).set({ status: "withdrawn", decidedAt: clock.now, decidedBy: actor.userId, decisionReason: reason, version: sql`${installmentApplications.version} + 1` }).where(eq(installmentApplications._id, row._id));
    await appendEvent(tx, { applicationId: row._id, kind: "withdrawn", note: reason, by: actor, at: clock.now });
  });
  return readApplication(id, actor);
}

/** IN10 ⋯ Send back: to draft, with a note for the seller. */
export async function sendBackApplication(id: string, input: { note: string }, actor: InstallmentActor): Promise<ApplicationView> {
  await assertInstallmentsOnPlan();
  requireInstallmentKey(actor, INSTALLMENT_KEYS.approve, "You cannot send installment applications back");
  const note = String(input.note ?? "").trim();
  if (!note) throw new ValidationError({ note: ["Say what to change"] });
  const clock = await installmentClock();
  await withTransaction("installments.application.send_back", async (tx) => {
    const row = await readRow(id, actor, tx);
    if (row.status !== "submitted") throw new ConflictError(`Application ${row.number} is ${row.status}: only one waiting for approval is sent back`);
    await tx.update(installmentApplications).set({ status: "draft", submittedAt: null, submittedBy: null, version: sql`${installmentApplications.version} + 1` }).where(eq(installmentApplications._id, row._id));
    await appendEvent(tx, { applicationId: row._id, kind: "sent_back", note: note.slice(0, 1000), by: actor, at: clock.now });
  });
  return readApplication(id, actor);
}
