import "server-only";

import { and, desc, eq, inArray, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import * as z from "zod";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation } from "@/lib/access/scope";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { isDuplicateKey } from "@/lib/accounting/money-docs";
import { moneyAccountOptions, type MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { ApiError, AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit } from "@/lib/audit";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { expenseCategories, requireExpenseCategory, type ExpenseCategoryOption } from "@/lib/expenses/expense-categories";
import { storeExpenseReceipt } from "@/lib/expenses/expense-receipt-files";
import { isExpenseReceiptKey, isExpenseReceiptMimeType } from "@/lib/expenses/expense-receipts";
import { createExpense } from "@/lib/expenses/expenses";
import { approvalsOnFor, announceApprovalStarted, closeOpenApprovals, decideApproval, pendingStepOf, startApproval, type MarkSteps } from "@/lib/hr/approvals";
import { CLAIM_APPROVE_PERMISSION } from "@/lib/hr/approvals-rules";
import { employeeOfUser } from "@/lib/hr/employee-core";
import {
  awaitingPayBack,
  claimAmountProblem,
  claimDayProblem,
  claimEditable,
  CLAIM_CANCELLABLE,
  ownerActions,
  payBackWays,
  paysOnApproval,
} from "@/lib/hr/expense-claim-rules";
import { HrFeatureOffError } from "@/lib/hr/hr-switch";
import { EXPENSE_CLAIM_PAY_VIA, EXPENSE_CLAIM_STATUSES, type ExpenseClaimPayVia, type ExpenseClaimStatus, type HrPrivateFile } from "@/lib/hr/hr-values";
import { employeeInScope } from "@/lib/hr/pay-access";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { dispatchNotification, staffRecipients, type NotificationRecipient } from "@/lib/notifications/dispatch";
import { getDb, type Db } from "@/lib/pg/client";
import { employeeOneOffItems, employees, expenses, hrApprovals, hrExpenseClaims, ledgerAccounts, locations, users } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeHrSettings, type HrSettings } from "@/lib/settings/sections/hr";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { getStorageService, type PrivateDownload } from "@/lib/storage";
import { USER_ACCOUNT_STATUS } from "@/config/app.config";

/**
 * Expense claims (docs/HRM2_PLAN.md §4.18, Q26), while Settings → HR switches
 * them on: someone spent the business's money from their own pocket and asks
 * for it back, with the receipt.
 *
 * - **Made** on My work → Claims by the person themselves, or on HR → Claims
 *   for someone without a login by their manager on the file or a holder of
 *   `hr.approve_claims`. A draft until sent; sent, `pending`. Refused above
 *   Settings → HR's limit per claim.
 * - **Approved** through lib/hr/approvals.ts while claim approvals are on
 *   (their manager on the file, then `hr.approve_claims` above the limit
 *   there); otherwise in one step by `hr.approve_claims`. Nobody approves
 *   their own. Sent back, it is a draft again and starts from step 1.
 * - **Paid back once** (Q26): a `reimbursement` one-off, never taxable, never
 *   the PF base, booked to the claim's category, which the next regular pay
 *   run takes (the claim is paid when that run is approved, and approved
 *   again if the run is voided); or at once through the expense service,
 *   paid to the person from a cash or bank account with the receipt (approved
 *   again if that expense is voided). The database refuses both on one claim.
 *   With "next pay run" the only way, approving puts it on the next run.
 * - **Cancelled** any time before it is paid; a one-off no run took yet goes
 *   with it.
 *
 * Receipts are kept privately as an expense's are (private/expense-receipts/),
 * so paying back at once hands the expense the very same file. A receipt is
 * opened only through its claim. The activity log never carries an amount.
 */

type Actor = AccountingActor;
type Viewer = AccountingViewer;
type ClaimRow = typeof hrExpenseClaims.$inferSelect;

const APPROVE = CLAIM_APPROVE_PERMISSION;
/** A list shows this many claims at most, newest first. */
const LIST_LIMIT = 300;
const IN_APP_ONLY = { inApp: true, email: false, sms: false } as const;

// ---------------------------------------------------------------------------
// Input

const ReceiptSchema = z.object({
  key: z.string().min(1).max(512),
  name: z.string().min(1).max(200),
  contentType: z.string().min(1).max(100),
  size: z.number().int().min(1),
});

export const ClaimInputSchema = z.object({
  day: z.string().refine(isDay, "Choose a day"),
  categoryAccountId: z.string().min(1),
  amount: z.number().finite(),
  description: z.string().trim().min(1, "Say what it was for").max(1000),
  locationId: z.string().min(1).nullish(),
  receipt: ReceiptSchema.nullish(),
  /** Sent at once, rather than kept as a draft. */
  submit: z.boolean().optional(),
});
export type ClaimInput = z.infer<typeof ClaimInputSchema> & { requestKey?: string };

export const ClaimForSchema = ClaimInputSchema.extend({ employeeId: z.string().min(1) });

export const ClaimUpdateSchema = ClaimInputSchema.omit({ submit: true }).partial().extend({ version: z.number().int().min(0) });
export type ClaimUpdate = z.infer<typeof ClaimUpdateSchema>;

export const ClaimVersionSchema = z.object({ version: z.number().int().min(0) });

export const ClaimDecisionSchema = z.object({
  decision: z.enum(["approve", "reject", "return"]),
  note: z.string().trim().max(500).nullish(),
  version: z.number().int().min(0),
});
export type ClaimDecisionInput = z.infer<typeof ClaimDecisionSchema>;

export const ClaimPayBackSchema = z.object({
  via: z.enum(EXPENSE_CLAIM_PAY_VIA),
  /** Paying at once: the cash or bank account it leaves from. */
  paidAccountId: z.string().min(1).nullish(),
  version: z.number().int().min(0),
});
export type ClaimPayBackInput = z.infer<typeof ClaimPayBackSchema>;

export const CLAIM_LIST_FILTERS = ["open", "to_pay", "all"] as const;
export const ClaimListQuerySchema = z.object({
  filter: z.enum(CLAIM_LIST_FILTERS).optional(),
  status: z.enum(EXPENSE_CLAIM_STATUSES).optional(),
  employeeId: z.string().optional(),
});
export type ClaimListQuery = z.infer<typeof ClaimListQuerySchema>;

// ---------------------------------------------------------------------------
// Views

export interface ClaimView {
  id: string;
  number: string;
  employee: { id: string; name: string; code: string; hasLogin: boolean };
  day: string;
  location: { id: string; name: string };
  category: { id: string; code: string; name: string };
  amount: number;
  currency: string;
  description: string;
  receipt: { name: string; contentType: string; size: number } | null;
  status: ExpenseClaimStatus;
  payVia: ExpenseClaimPayVia | null;
  /** On its way through a pay run: the one-off is waiting for a run, or a run took it. */
  oneOff: { id: string; status: "pending" | "applied" | "cancelled" } | null;
  expense: { id: string; number: string } | null;
  submittedAt: string | null;
  submittedByName: string | null;
  decidedAt: string | null;
  decidedByName: string | null;
  /** The approval step it waits at, while claim approvals are on. */
  approval: { id: string; step: number } | null;
  createdAt: string;
  version: number;
  can: { edit: boolean; submit: boolean; cancel: boolean; decide: boolean; payBack: ExpenseClaimPayVia[] };
}

// ---------------------------------------------------------------------------
// Settings and who

async function claimSettings(): Promise<HrSettings> {
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  if (!hr.featureEnabled || !hr.claims.enabled) throw new HrFeatureOffError("claims");
  return hr;
}

const canApprove = (viewer: Pick<Viewer, "permissions">) => hasPermission(viewer.permissions, APPROVE);

/** The viewer's own HR file, or a 404 for someone with none. */
async function ownFile(userId: string): Promise<{ _id: string; name: string; homeLocationId: string; status: string }> {
  const file = await employeeOfUser(userId);
  if (!file) throw new NotFoundError("Your HR file");
  return file;
}

/** The claims HR → Claims shows a viewer: their branches' with `hr.approve_claims`, and their own team's as its manager on the file. */
function hrVisible(viewer: Viewer, myEmployeeId: string | null): SQL {
  const team = myEmployeeId ? sql`${hrExpenseClaims.employeeId} in (select ${employees._id} from ${employees} where ${employees.managerId} = ${myEmployeeId})` : sql`false`;
  const branch = canApprove(viewer) ? (employeeInScope(viewer.scope, hrExpenseClaims.employeeId) ?? sql`true`) : sql`false`;
  // Someone with a login keeps their draft to themselves.
  const shown = or(ne(hrExpenseClaims.status, "draft"), sql`${hrExpenseClaims.employeeId} in (select ${employees._id} from ${employees} where ${employees.userId} is null)`)!;
  const notOwn = myEmployeeId ? ne(hrExpenseClaims.employeeId, myEmployeeId) : undefined;
  return and(or(team, branch), shown, notOwn)!;
}

const oneOff = alias(employeeOneOffItems, "claim_one_off");

async function readClaims(executor: Executor, where: SQL | undefined, limit = LIST_LIMIT) {
  return executor
    .select({
      claim: hrExpenseClaims,
      employeeName: employees.name,
      employeeCode: employees.code,
      employeeUserId: employees.userId,
      employeeManagerId: employees.managerId,
      locationName: locations.name,
      categoryCode: ledgerAccounts.code,
      categoryName: ledgerAccounts.name,
      oneOffStatus: oneOff.status,
      expenseNumber: expenses.number,
    })
    .from(hrExpenseClaims)
    .innerJoin(employees, eq(employees._id, hrExpenseClaims.employeeId))
    .innerJoin(locations, eq(locations._id, hrExpenseClaims.locationId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts._id, hrExpenseClaims.categoryAccountId))
    .leftJoin(oneOff, eq(oneOff._id, hrExpenseClaims.oneOffId))
    .leftJoin(expenses, eq(expenses._id, hrExpenseClaims.expenseId))
    .where(where)
    .orderBy(desc(hrExpenseClaims.createdAt), desc(hrExpenseClaims._id))
    .limit(limit);
}

type ReadRow = Awaited<ReturnType<typeof readClaims>>[number];

interface ViewContext {
  currency: string;
  hr: HrSettings;
  /** Whose view: the person's own (My work), or HR's. */
  as: "owner" | "hr";
  viewer: Viewer;
  myEmployeeId: string | null;
  pendingSteps: Map<string, { id: string; step: number; rule: string; assigneeEmployeeId: string | null }>;
}

function viewOf(row: ReadRow, context: ViewContext): ClaimView {
  const { claim } = row;
  const applied = row.oneOffStatus === "applied";
  const mine = context.myEmployeeId !== null && claim.employeeId === context.myEmployeeId;
  const forSomeoneWithoutLogin = !row.employeeUserId;
  const owner = ownerActions({ status: claim.status, oneOffApplied: applied });
  const makes = context.as === "owner" ? mine : forSomeoneWithoutLogin;
  const step = context.pendingSteps.get(claim._id) ?? null;
  const approvalsOn = approvalsOnFor(context.hr, "expense_claim");
  const decide =
    claim.status === "pending" &&
    !mine &&
    context.as === "hr" &&
    (approvalsOn && step
      ? (step.rule === "manager_of_record" ? step.assigneeEmployeeId === context.myEmployeeId : canApprove(context.viewer))
      : canApprove(context.viewer));
  const payBack = context.as === "hr" && !mine && canApprove(context.viewer) && awaitingPayBack(claim) ? payBackWays(context.hr.claims.payVia) : [];
  return {
    id: claim._id,
    number: claim.number,
    employee: { id: claim.employeeId, name: row.employeeName, code: row.employeeCode, hasLogin: Boolean(row.employeeUserId) },
    day: claim.day,
    location: { id: claim.locationId, name: row.locationName },
    category: { id: claim.categoryAccountId, code: row.categoryCode, name: row.categoryName },
    amount: claim.amount,
    currency: context.currency,
    description: claim.description ?? "",
    receipt: claim.receipt ? { name: claim.receipt.name, contentType: claim.receipt.contentType, size: claim.receipt.size } : null,
    status: claim.status,
    payVia: claim.payVia ?? null,
    oneOff: claim.oneOffId && row.oneOffStatus ? { id: claim.oneOffId, status: row.oneOffStatus } : null,
    expense: claim.expenseId && row.expenseNumber ? { id: claim.expenseId, number: row.expenseNumber } : null,
    submittedAt: claim.submittedAt?.toISOString() ?? null,
    submittedByName: claim.submittedByName ?? null,
    decidedAt: claim.decidedAt?.toISOString() ?? null,
    decidedByName: claim.decidedByName ?? null,
    approval: approvalsOn && step ? { id: step.id, step: step.step } : null,
    createdAt: claim.createdAt.toISOString(),
    version: claim.version,
    can: {
      edit: makes && owner.edit,
      submit: makes && owner.submit,
      cancel: (makes || (context.as === "hr" && canApprove(context.viewer) && !mine)) && owner.cancel,
      decide,
      payBack,
    },
  };
}

async function pendingStepsOf(claimIds: readonly string[]): Promise<ViewContext["pendingSteps"]> {
  const map: ViewContext["pendingSteps"] = new Map();
  if (claimIds.length === 0) return map;
  const rows = await getDb()
    .select({ id: hrApprovals._id, subjectId: hrApprovals.subjectId, step: hrApprovals.step, rule: hrApprovals.rule, assigneeEmployeeId: hrApprovals.assigneeEmployeeId })
    .from(hrApprovals)
    .where(and(eq(hrApprovals.subjectKind, "expense_claim"), inArray(hrApprovals.subjectId, [...claimIds]), eq(hrApprovals.status, "pending")));
  for (const row of rows) map.set(row.subjectId, { id: row.id, step: row.step, rule: row.rule, assigneeEmployeeId: row.assigneeEmployeeId });
  return map;
}

async function viewsOf(rows: ReadRow[], context: Omit<ViewContext, "pendingSteps">): Promise<ClaimView[]> {
  const pendingSteps = await pendingStepsOf(rows.filter((row) => row.claim.status === "pending").map((row) => row.claim._id));
  return rows.map((row) => viewOf(row, { ...context, pendingSteps }));
}

async function contextFor(viewer: Viewer, as: ViewContext["as"], hr: HrSettings): Promise<Omit<ViewContext, "pendingSteps">> {
  const [{ currency }, mine] = await Promise.all([accountingContext(), employeeOfUser(viewer.userId)]);
  return { currency, hr, as, viewer, myEmployeeId: mine?._id ?? null };
}

async function oneView(id: string, viewer: Viewer, as: ViewContext["as"], hr: HrSettings): Promise<ClaimView> {
  const [row] = await readClaims(getDb(), eq(hrExpenseClaims._id, id), 1);
  if (!row) throw new NotFoundError("Claim");
  return (await viewsOf([row], await contextFor(viewer, as, hr)))[0]!;
}

// ---------------------------------------------------------------------------
// Reading

/** My work → Claims: the signed-in person's own claims, newest first. */
export async function myClaims(viewer: Viewer): Promise<ClaimView[]> {
  const hr = await claimSettings();
  const file = await ownFile(viewer.userId);
  const rows = await readClaims(getDb(), eq(hrExpenseClaims.employeeId, file._id));
  return viewsOf(rows, await contextFor(viewer, "owner", hr));
}

/** HR → Claims: the claims of the viewer's branches (`hr.approve_claims`) and of their own team. */
export async function listClaims(viewer: Viewer, query: ClaimListQuery = {}): Promise<ClaimView[]> {
  const hr = await claimSettings();
  const mine = await employeeOfUser(viewer.userId);
  const conditions: SQL[] = [hrVisible(viewer, mine?._id ?? null)];
  const filter = query.filter ?? "open";
  if (query.status) conditions.push(eq(hrExpenseClaims.status, query.status));
  else if (filter === "open") conditions.push(inArray(hrExpenseClaims.status, ["draft", "pending", "approved"]));
  else if (filter === "to_pay") conditions.push(eq(hrExpenseClaims.status, "approved"), isNull(hrExpenseClaims.oneOffId), isNull(hrExpenseClaims.expenseId));
  if (query.employeeId && isValidId(query.employeeId)) conditions.push(eq(hrExpenseClaims.employeeId, query.employeeId));
  const rows = await readClaims(getDb(), and(...conditions));
  return viewsOf(rows, await contextFor(viewer, "hr", hr));
}

/** One claim as HR → Claims shows it, if the viewer may see it there. */
export async function getClaim(id: string, viewer: Viewer): Promise<ClaimView> {
  const hr = await claimSettings();
  await visibleClaimRow(id, viewer);
  return oneView(id, viewer, "hr", hr);
}

async function visibleClaimRow(id: string, viewer: Viewer, executor: Executor = getDb()): Promise<ClaimRow> {
  if (!isValidId(id)) throw new NotFoundError("Claim");
  const mine = await employeeOfUser(viewer.userId, executor);
  const [row] = await executor
    .select()
    .from(hrExpenseClaims)
    .where(and(eq(hrExpenseClaims._id, id), hrVisible(viewer, mine?._id ?? null)))
    .limit(1);
  if (!row) throw new NotFoundError("Claim");
  return row;
}

async function ownClaimRow(id: string, userId: string): Promise<ClaimRow> {
  if (!isValidId(id)) throw new NotFoundError("Claim");
  const file = await ownFile(userId);
  const [row] = await getDb()
    .select()
    .from(hrExpenseClaims)
    .where(and(eq(hrExpenseClaims._id, id), eq(hrExpenseClaims.employeeId, file._id)))
    .limit(1);
  if (!row) throw new NotFoundError("Claim");
  return row;
}

export interface ClaimSetup {
  categories: ExpenseCategoryOption[];
  locations: { id: string; name: string }[];
  maxPerClaim: number | null;
  payVia: HrSettings["claims"]["payVia"];
  approvals: boolean;
  currency: string;
  /** HR → Claims: the people without a login the viewer may claim for. */
  people: { id: string; name: string; code: string; homeLocationId: string }[];
  /** Paying back at once: the cash and bank accounts, for someone who may also record expenses. */
  moneyAccounts: MoneyAccountOption[];
  canApprove: boolean;
}

/** What the claim forms need: the categories, the branches, the limit, and on HR → Claims the people and the money accounts. */
export async function claimSetup(viewer: Viewer, as: "owner" | "hr"): Promise<ClaimSetup> {
  const hr = await claimSettings();
  const [categories, branchRows, { currency }, mine] = await Promise.all([
    expenseCategories(),
    getDb().select({ id: locations._id, name: locations.name }).from(locations).where(eq(locations.isActive, true)).orderBy(locations.name),
    accountingContext(),
    employeeOfUser(viewer.userId),
  ]);
  const approver = as === "hr" && canApprove(viewer);
  let people: ClaimSetup["people"] = [];
  if (as === "hr") {
    const team = mine ? eq(employees.managerId, mine._id) : sql`false`;
    const branch = approver ? (employeeInScope(viewer.scope) ?? sql`true`) : sql`false`;
    people = await getDb()
      .select({ id: employees._id, name: employees.name, code: employees.code, homeLocationId: employees.homeLocationId })
      .from(employees)
      .where(and(isNull(employees.userId), eq(employees.status, "active"), or(team, branch)))
      .orderBy(employees.name)
      .limit(500);
  }
  const payDirect = approver && payBackWays(hr.claims.payVia).includes("direct") && hasPermission(viewer.permissions, "accounting.expenses");
  return {
    categories,
    locations: branchRows.filter((row) => as === "owner" || canAccessLocation(viewer.scope, row.id)),
    maxPerClaim: hr.claims.maxPerClaim,
    payVia: hr.claims.payVia,
    approvals: approvalsOnFor(hr, "expense_claim"),
    currency,
    people,
    moneyAccounts: payDirect ? await moneyAccountOptions({ scope: viewer.scope }) : [],
    canApprove: approver,
  };
}

// ---------------------------------------------------------------------------
// Receipts

/** Stores an uploaded receipt privately, as an expense's is; the claim form keeps what this returns. */
export async function storeClaimReceipt(file: { bytes: Buffer; name: string; contentType: string }): Promise<HrPrivateFile> {
  await claimSettings();
  return storeExpenseReceipt(file);
}

/**
 * A receipt a claim may carry: one stored by the receipt upload, not one
 * another claim or an expense already carries (a key read elsewhere is never
 * a way into someone else's file).
 */
async function checkReceipt(executor: Executor, receipt: HrPrivateFile | null | undefined, claimId: string | null): Promise<HrPrivateFile | null> {
  if (!receipt) return null;
  if (!isExpenseReceiptKey(receipt.key) || !isExpenseReceiptMimeType(receipt.contentType)) throw new ValidationError({ receipt: ["Upload the receipt again"] });
  const [usedByClaim] = await executor
    .select({ id: hrExpenseClaims._id })
    .from(hrExpenseClaims)
    .where(and(sql`${hrExpenseClaims.receipt}->>'key' = ${receipt.key}`, claimId ? ne(hrExpenseClaims._id, claimId) : undefined))
    .limit(1);
  const [usedByExpense] = await executor.select({ id: expenses._id }).from(expenses).where(sql`${expenses.receipt}->>'key' = ${receipt.key}`).limit(1);
  if (usedByClaim || usedByExpense) throw new ValidationError({ receipt: ["Upload the receipt again"] });
  return { key: receipt.key, name: receipt.name.slice(0, 200), contentType: receipt.contentType, size: receipt.size };
}

export type ClaimReceiptDownload = PrivateDownload & { fileName: string; contentType: string };

async function receiptDownload(row: ClaimRow): Promise<ClaimReceiptDownload> {
  if (!row.receipt) throw new NotFoundError("Receipt");
  const storage = await getStorageService();
  const download = await storage.getPrivateDownload(row.receipt.key, { disposition: "inline", filename: row.receipt.name, expiresInSeconds: 300 });
  return { ...download, fileName: row.receipt.name, contentType: row.receipt.contentType };
}

/** The receipt of one of the person's own claims. */
export async function openMyClaimReceipt(userId: string, id: string): Promise<ClaimReceiptDownload> {
  await claimSettings();
  return receiptDownload(await ownClaimRow(id, userId));
}

/** The receipt of a claim HR → Claims shows the viewer. */
export async function openClaimReceipt(viewer: Viewer, id: string): Promise<ClaimReceiptDownload> {
  await claimSettings();
  return receiptDownload(await visibleClaimRow(id, viewer));
}

// ---------------------------------------------------------------------------
// Making and sending

interface CheckedFields {
  day: string;
  categoryAccountId: string;
  amount: number;
  description: string;
  locationId: string;
  receipt: HrPrivateFile | null;
}

async function checkFields(
  input: { day: string; categoryAccountId: string; amount: number; description: string; locationId?: string | null; receipt?: HrPrivateFile | null },
  context: { hr: HrSettings; homeLocationId: string; claimId: string | null; scope?: Viewer["scope"] },
): Promise<CheckedFields> {
  const { currency, timezone } = await accountingContext();
  const amount = quantizeToCurrency(Number(input.amount), currency);
  const problem = claimAmountProblem(amount, context.hr.claims.maxPerClaim);
  if (problem === "not_positive") throw new ValidationError({ amount: ["Type what it cost"] });
  if (problem === "over_limit") throw new ApiError(`A claim may be at most ${context.hr.claims.maxPerClaim} ${currency}`, 409, "CLAIM_OVER_LIMIT");
  if (claimDayProblem(input.day, businessDay(new Date(), timezone)) === "future") throw new ValidationError({ day: ["A claim is for money already spent: not a day ahead"] });
  const category = await requireExpenseCategory(input.categoryAccountId);
  const locationId = input.locationId || context.homeLocationId;
  const [branch] = isValidId(locationId) ? await getDb().select({ id: locations._id, active: locations.isActive }).from(locations).where(eq(locations._id, locationId)).limit(1) : [];
  if (!branch?.active) throw new ValidationError({ locationId: ["Choose a branch"] });
  if (context.scope && !canAccessLocation(context.scope, branch.id)) throw new ValidationError({ locationId: ["Choose one of your branches"] });
  const description = input.description.trim();
  if (!description) throw new ValidationError({ description: ["Say what it was for"] });
  return { day: input.day, categoryAccountId: category._id, amount, description: description.slice(0, 1000), locationId: branch.id, receipt: await checkReceipt(getDb(), input.receipt, context.claimId) };
}

/** A claim's activity log line: the number and whose, never the amount. */
async function auditClaim(actor: Actor, claim: Pick<ClaimRow, "_id" | "number">, employeeName: string, action: "CREATE" | "UPDATE" | "STATUS_CHANGE" | "APPROVAL" | "REJECTION", summary: string, change: { before?: Record<string, unknown>; after?: Record<string, unknown> } = {}): Promise<void> {
  await audit(actor.audit, {
    action,
    resource: "expenseClaim",
    resourceId: claim._id,
    resourceName: `${claim.number} ${employeeName}`,
    changes: { ...change, summary },
  });
}

async function employeeName(employeeId: string, executor: Executor = getDb()): Promise<string> {
  const [row] = await executor.select({ name: employees.name }).from(employees).where(eq(employees._id, employeeId)).limit(1);
  return row?.name ?? "";
}

/** A new draft, or the one this request key already made (`created` false: nothing new to log). */
async function insertClaim(employee: { _id: string; homeLocationId: string }, input: ClaimInput, hr: HrSettings, scope?: Viewer["scope"]): Promise<{ row: ClaimRow; created: boolean }> {
  if (input.requestKey) {
    const [existing] = await getDb().select().from(hrExpenseClaims).where(eq(hrExpenseClaims.requestKey, input.requestKey)).limit(1);
    if (existing) return { row: existing, created: false };
  }
  const fields = await checkFields(input, { hr, homeLocationId: employee.homeLocationId, claimId: null, scope });
  const settings = await getSettingsLean();
  try {
    const row = await withTransaction("hr.claim.create", async (tx) => {
      const number = await nextDocumentNumberFor("expenseClaim", { seedFrom: { column: hrExpenseClaims.number }, settings, tx });
      const [row] = await tx
        .insert(hrExpenseClaims)
        .values({ number, employeeId: employee._id, ...fields, status: "draft", requestKey: input.requestKey ?? null })
        .returning();
      return row!;
    });
    return { row, created: true };
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const [winner] = await getDb().select().from(hrExpenseClaims).where(eq(hrExpenseClaims.requestKey, input.requestKey)).limit(1);
      if (winner) return { row: winner, created: false };
    }
    throw error;
  }
}

/** My work → Claims → New: a claim of the signed-in person's own, kept as a draft or sent at once. */
export async function createMyClaim(actor: Actor, input: ClaimInput): Promise<ClaimView> {
  const hr = await claimSettings();
  const file = await ownFile(actor.userId);
  if (file.status !== "active") throw new ConflictError("Your employment has ended: claims are made by HR now");
  const { row, created } = await insertClaim(file, input, hr);
  if (created) await auditClaim(actor, row, file.name, "CREATE", `Made claim ${row.number} for ${file.name}`);
  if (input.submit && row.status === "draft") await sendClaim(row, actor, hr);
  return oneView(row._id, actor, "owner", hr);
}

/** May the viewer make and send claims for this person: someone without a login, in their team or (with `hr.approve_claims`) their branches. */
async function assertMayClaimFor(viewer: Viewer, employeeId: string): Promise<{ _id: string; name: string; homeLocationId: string; userId: string | null; status: string }> {
  if (!isValidId(employeeId)) throw new NotFoundError("Employee");
  const mine = await employeeOfUser(viewer.userId);
  const [row] = await getDb()
    .select({ _id: employees._id, name: employees.name, homeLocationId: employees.homeLocationId, userId: employees.userId, status: employees.status, managerId: employees.managerId, inScope: sql<boolean>`${employeeInScope(viewer.scope) ?? sql`true`}` })
    .from(employees)
    .where(eq(employees._id, employeeId))
    .limit(1);
  if (!row) throw new NotFoundError("Employee");
  const manager = mine !== null && row.managerId === mine._id;
  if (!manager && !(canApprove(viewer) && row.inScope)) throw new NotFoundError("Employee");
  if (mine?._id === row._id) throw new ConflictError("Your own claims are made on My work → Claims");
  if (row.userId) {
    const error = new ConflictError(`${row.name} signs in: they make their own claims on My work → Claims`);
    error.code = "CLAIM_HAS_LOGIN";
    throw error;
  }
  return row;
}

/** HR → Claims → New: a claim for someone without a login, made by their manager on the file or `hr.approve_claims`. */
export async function createClaimFor(actor: Actor, input: ClaimInput & { employeeId: string }): Promise<ClaimView> {
  const hr = await claimSettings();
  const person = await assertMayClaimFor(actor, input.employeeId);
  if (person.status !== "active") throw new ConflictError(`${person.name}'s employment has ended`);
  const { row, created } = await insertClaim(person, input, hr, actor.scope);
  if (created) await auditClaim(actor, row, person.name, "CREATE", `Made claim ${row.number} for ${person.name}`);
  if (input.submit && row.status === "draft") await sendClaim(row, actor, hr);
  return oneView(row._id, actor, "hr", hr);
}

async function updateDraft(row: ClaimRow, actor: Actor, input: ClaimUpdate, hr: HrSettings, scope?: Viewer["scope"]): Promise<void> {
  if (!claimEditable(row.status)) throw new ConflictError("Only a draft claim is changed; this one was sent");
  if (input.version !== row.version) throw new ConflictError("This claim changed meanwhile: reload it and try again");
  const [person] = await getDb().select({ homeLocationId: employees.homeLocationId, name: employees.name }).from(employees).where(eq(employees._id, row.employeeId)).limit(1);
  const fields = await checkFields(
    {
      day: input.day ?? row.day,
      categoryAccountId: input.categoryAccountId ?? row.categoryAccountId,
      amount: input.amount ?? row.amount,
      description: input.description ?? row.description ?? "",
      locationId: input.locationId === undefined ? row.locationId : input.locationId,
      receipt: input.receipt === undefined ? row.receipt : input.receipt,
    },
    { hr, homeLocationId: person!.homeLocationId, claimId: row._id, scope },
  );
  const [saved] = await getDb()
    .update(hrExpenseClaims)
    .set({ ...fields, version: sql`${hrExpenseClaims.version} + 1`, updatedAt: new Date() })
    .where(and(eq(hrExpenseClaims._id, row._id), eq(hrExpenseClaims.status, "draft"), eq(hrExpenseClaims.version, row.version)))
    .returning({ id: hrExpenseClaims._id });
  if (!saved) throw new ConflictError("This claim changed meanwhile: reload it and try again");
  // A receipt replaced: the old file goes, unless something else still holds it.
  if (row.receipt && row.receipt.key !== fields.receipt?.key) await dropReceiptFile(row.receipt.key);
  await auditClaim(actor, row, person!.name, "UPDATE", `Changed draft claim ${row.number}`);
}

async function dropReceiptFile(key: string): Promise<void> {
  const [held] = await getDb().select({ id: expenses._id }).from(expenses).where(sql`${expenses.receipt}->>'key' = ${key}`).limit(1);
  if (held) return;
  const storage = await getStorageService();
  await storage.deletePrivateFile(key).catch((error: unknown) => console.error("Claim receipt: the file was not deleted", key, error));
}

export async function updateMyClaim(actor: Actor, id: string, input: ClaimUpdate): Promise<ClaimView> {
  const hr = await claimSettings();
  await updateDraft(await ownClaimRow(id, actor.userId), actor, input, hr);
  return oneView(id, actor, "owner", hr);
}

export async function updateClaimFor(actor: Actor, id: string, input: ClaimUpdate): Promise<ClaimView> {
  const hr = await claimSettings();
  const row = await visibleClaimRow(id, actor);
  await assertMayClaimFor(actor, row.employeeId);
  await updateDraft(row, actor, input, hr, actor.scope);
  return oneView(id, actor, "hr", hr);
}

/**
 * A draft sent (§4.18): `pending`, checked against the limit again, its
 * approval steps started while claim approvals are on (the manager on the
 * file, then `hr.approve_claims` above the limit there); otherwise the
 * branch's `hr.approve_claims` hear of it.
 */
async function sendClaim(row: ClaimRow, actor: Actor, hr: HrSettings, version?: number): Promise<void> {
  if (row.status !== "draft") throw new ConflictError("This claim was already sent");
  if (version !== undefined && version !== row.version) throw new ConflictError("This claim changed meanwhile: reload it and try again");
  if (claimAmountProblem(row.amount, hr.claims.maxPerClaim) === "over_limit") {
    throw new ApiError(`A claim may be at most ${hr.claims.maxPerClaim} ${(await accountingContext()).currency}`, 409, "CLAIM_OVER_LIMIT");
  }
  const name = await employeeName(row.employeeId);
  const now = new Date();
  const withChain = approvalsOnFor(hr, "expense_claim");
  const started = await withTransaction("hr.claim.submit", async (tx) => {
    const [sent] = await tx
      .update(hrExpenseClaims)
      .set({ status: "pending", submittedAt: now, submittedByUserId: actor.userId, submittedByName: actor.name, decidedAt: null, decidedByName: null, decidedByUserId: null, version: sql`${hrExpenseClaims.version} + 1`, updatedAt: now })
      .where(and(eq(hrExpenseClaims._id, row._id), eq(hrExpenseClaims.status, "draft"), eq(hrExpenseClaims.version, row.version)))
      .returning({ id: hrExpenseClaims._id });
    if (!sent) throw new ConflictError("This claim changed meanwhile: reload it and try again");
    return withChain ? startApproval(tx, { kind: "expense_claim", id: row._id, employeeId: row.employeeId, amount: row.amount }, { hr, requesterUserId: actor.userId, now }) : null;
  });
  await auditClaim(actor, row, name, "STATUS_CHANGE", `Sent claim ${row.number} of ${name} for approval`, { before: { status: "draft" }, after: { status: "pending", ...(started ? { steps: started.steps.length } : {}) } });
  if (started) await announceApprovalStarted(actor, started, `${row.number} ${name}`);
  else await notifyClaimWaiting(row, name);
}

export async function submitMyClaim(actor: Actor, id: string, input: { version: number }): Promise<ClaimView> {
  const hr = await claimSettings();
  await sendClaim(await ownClaimRow(id, actor.userId), actor, hr, input.version);
  return oneView(id, actor, "owner", hr);
}

export async function submitClaimFor(actor: Actor, id: string, input: { version: number }): Promise<ClaimView> {
  const hr = await claimSettings();
  const row = await visibleClaimRow(id, actor);
  await assertMayClaimFor(actor, row.employeeId);
  await sendClaim(row, actor, hr, input.version);
  return oneView(id, actor, "hr", hr);
}

// ---------------------------------------------------------------------------
// Cancelling

/** A claim withdrawn before it is paid: its open approval steps close, a one-off no run took yet goes with it. */
async function cancelRow(row: ClaimRow, actor: Actor, version: number): Promise<void> {
  if (row.status === "cancelled") return;
  if (!CLAIM_CANCELLABLE.has(row.status)) throw new ConflictError(row.status === "paid" ? "This claim was paid back: it can no longer be cancelled" : "This claim was already decided");
  if (version !== row.version) throw new ConflictError("This claim changed meanwhile: reload it and try again");
  const name = await employeeName(row.employeeId);
  const now = new Date();
  await withTransaction("hr.claim.cancel", async (tx) => {
    const [done] = await tx
      .update(hrExpenseClaims)
      .set({ status: "cancelled", version: sql`${hrExpenseClaims.version} + 1`, updatedAt: now })
      .where(and(eq(hrExpenseClaims._id, row._id), eq(hrExpenseClaims.status, row.status), eq(hrExpenseClaims.version, row.version)))
      .returning({ id: hrExpenseClaims._id });
    if (!done) throw new ConflictError("This claim changed meanwhile: reload it and try again");
    if (row.oneOffId) {
      const [left] = await tx
        .update(employeeOneOffItems)
        .set({ status: "cancelled" })
        .where(and(eq(employeeOneOffItems._id, row.oneOffId), eq(employeeOneOffItems.status, "pending")))
        .returning({ id: employeeOneOffItems._id });
      if (!left) throw new ConflictError("A pay run already paid this claim back: it can no longer be cancelled");
    }
    await closeOpenApprovals(tx, "expense_claim", row._id, "cancelled", now);
  });
  await auditClaim(actor, row, name, "STATUS_CHANGE", `Cancelled claim ${row.number} of ${name}`, { before: { status: row.status }, after: { status: "cancelled" } });
}

export async function cancelMyClaim(actor: Actor, id: string, input: { version: number }): Promise<ClaimView> {
  const hr = await claimSettings();
  await cancelRow(await ownClaimRow(id, actor.userId), actor, input.version);
  return oneView(id, actor, "owner", hr);
}

export async function cancelClaim(actor: Actor, id: string, input: { version: number }): Promise<ClaimView> {
  const hr = await claimSettings();
  const row = await visibleClaimRow(id, actor);
  const mine = await employeeOfUser(actor.userId);
  const [person] = await getDb().select({ userId: employees.userId, managerId: employees.managerId }).from(employees).where(eq(employees._id, row.employeeId)).limit(1);
  const maker = !person?.userId && (canApprove(actor) || (mine !== null && person?.managerId === mine._id));
  if (!maker && !canApprove(actor)) throw new AuthorizationError("You cannot cancel this claim");
  await cancelRow(row, actor, input.version);
  return oneView(id, actor, "hr", hr);
}

// ---------------------------------------------------------------------------
// Deciding

/**
 * A pending claim decided on HR → Claims: while claim approvals are on, the
 * step it waits at, through lib/hr/approvals.ts (refused when it is someone
 * else's); otherwise in one step by `hr.approve_claims`, never their own.
 * "Return" sends it back to its maker as a draft, with the reason.
 */
export async function decideClaim(actor: Actor, id: string, input: ClaimDecisionInput): Promise<ClaimView> {
  const hr = await claimSettings();
  const row = await visibleClaimRow(id, actor);
  if (row.status !== "pending") throw new ConflictError("This claim is not waiting for a decision");
  if (input.version !== row.version) throw new ConflictError("This claim changed meanwhile: reload it and try again");
  const note = input.note?.trim() || null;
  if (input.decision !== "approve" && !note) throw new ValidationError({ note: [input.decision === "return" ? "Say why it goes back" : "Say why it is refused"] });
  if (approvalsOnFor(hr, "expense_claim")) {
    const step = await pendingStepOf("expense_claim", row._id);
    if (step) {
      await decideApproval(step._id, { decision: input.decision, note }, actor);
      return oneView(id, actor, "hr", hr);
    }
  }
  if (!canApprove(actor)) throw new AuthorizationError("You cannot decide claims");
  const mine = await employeeOfUser(actor.userId);
  if (mine?._id === row.employeeId) {
    const error = new AuthorizationError("Nobody approves their own request");
    error.code = "APPROVAL_OWN";
    throw error;
  }
  // Decided in one step: anything left open from when approvals were on is passed over.
  const mark: MarkSteps = async (tx) => {
    await closeOpenApprovals(tx, "expense_claim", row._id, "skipped");
  };
  if (input.decision === "approve") await finishClaimApproval(row._id, { note }, actor, mark);
  else if (input.decision === "return") await finishClaimReturn(row._id, { note: note! }, actor, mark);
  else await finishClaimRejection(row._id, { note }, actor, mark);
  return oneView(id, actor, "hr", hr);
}

async function claimForFinish(tx: Tx, id: string): Promise<ClaimRow> {
  const [row] = await tx.select().from(hrExpenseClaims).where(eq(hrExpenseClaims._id, id)).limit(1).for("update");
  if (!row) throw new NotFoundError("Claim");
  if (row.status !== "pending") throw new ConflictError("This claim changed meanwhile: reload it and try again");
  return row;
}

/**
 * The last approval (lib/hr/approvals.ts, or one step with approvals off):
 * `approved`, its steps marked in the same transaction. With "next pay run"
 * the only way to pay back, the `reimbursement` one-off is made at once.
 */
export async function finishClaimApproval(id: string, input: { note: string | null }, actor: Actor, mark: MarkSteps, now = new Date()): Promise<void> {
  const hr = normalizeHrSettings((await getSettingsLean()).hr);
  const { row, name, onRun } = await withTransaction("hr.claim.approve", async (tx) => {
    const row = await claimForFinish(tx, id);
    await mark(tx);
    await tx
      .update(hrExpenseClaims)
      .set({ status: "approved", decidedAt: now, decidedByUserId: actor.userId, decidedByName: actor.name, version: sql`${hrExpenseClaims.version} + 1`, updatedAt: now })
      .where(eq(hrExpenseClaims._id, row._id));
    const onRun = paysOnApproval(hr.claims.payVia) ? await putOnPayRun(tx, row, actor) : false;
    return { row, name: await employeeName(row.employeeId, tx), onRun };
  });
  await auditClaim(actor, row, name, "APPROVAL", `Approved claim ${row.number} of ${name}${onRun ? "; it is paid back in the next pay run" : ""}`, { before: { status: "pending" }, after: { status: "approved", ...(input.note ? { note: input.note } : {}) } });
  await notifyClaimDecided(row, "approved", actor, input.note);
}

export async function finishClaimRejection(id: string, input: { note: string | null }, actor: Actor, mark: MarkSteps, now = new Date()): Promise<void> {
  const { row, name } = await withTransaction("hr.claim.reject", async (tx) => {
    const row = await claimForFinish(tx, id);
    await mark(tx);
    await tx
      .update(hrExpenseClaims)
      .set({ status: "rejected", decidedAt: now, decidedByUserId: actor.userId, decidedByName: actor.name, version: sql`${hrExpenseClaims.version} + 1`, updatedAt: now })
      .where(eq(hrExpenseClaims._id, row._id));
    return { row, name: await employeeName(row.employeeId, tx) };
  });
  await auditClaim(actor, row, name, "REJECTION", `Refused claim ${row.number} of ${name}${input.note ? `: ${input.note}` : ""}`, { before: { status: "pending" }, after: { status: "rejected" } });
  await notifyClaimDecided(row, "rejected", actor, input.note);
}

/** Sent back with the reason (§4.3): a draft again for its maker, its steps starting from 1 when it is sent again. */
export async function finishClaimReturn(id: string, input: { note: string }, actor: Actor, mark: MarkSteps, now = new Date()): Promise<void> {
  const { row, name } = await withTransaction("hr.claim.return", async (tx) => {
    const row = await claimForFinish(tx, id);
    await mark(tx);
    await tx
      .update(hrExpenseClaims)
      .set({ status: "draft", version: sql`${hrExpenseClaims.version} + 1`, updatedAt: now })
      .where(eq(hrExpenseClaims._id, row._id));
    return { row, name: await employeeName(row.employeeId, tx) };
  });
  await auditClaim(actor, row, name, "STATUS_CHANGE", `Sent claim ${row.number} of ${name} back: ${input.note}`, { before: { status: "pending" }, after: { status: "draft", reason: input.note } });
  await notifyClaimDecided(row, "returned", actor, input.note);
}

// ---------------------------------------------------------------------------
// Paying back (Q26)

/** The claim on the next regular pay run: a `reimbursement` one-off, never taxable or the PF base, booked to its category. */
async function putOnPayRun(tx: Tx, row: ClaimRow, actor: Pick<Actor, "userId" | "name">): Promise<boolean> {
  const [item] = await tx
    .insert(employeeOneOffItems)
    .values({
      employeeId: row.employeeId,
      section: "earning",
      name: `Expense claim ${row.number}`.slice(0, 80),
      amount: row.amount,
      accountId: row.categoryAccountId,
      note: (row.description ?? "").slice(0, 500) || null,
      kind: "reimbursement",
      sourceId: row._id,
      taxable: false,
      pfBase: false,
      createdByUserId: actor.userId,
      createdByName: actor.name,
    })
    .returning({ _id: employeeOneOffItems._id });
  const [linked] = await tx
    .update(hrExpenseClaims)
    .set({ payVia: "pay_run", oneOffId: item!._id, version: sql`${hrExpenseClaims.version} + 1`, updatedAt: new Date() })
    .where(and(eq(hrExpenseClaims._id, row._id), eq(hrExpenseClaims.status, "approved"), isNull(hrExpenseClaims.oneOffId), isNull(hrExpenseClaims.expenseId)))
    .returning({ id: hrExpenseClaims._id });
  if (!linked) throw new ConflictError("This claim was already paid back");
  return true;
}

/**
 * An approved claim paid back by `hr.approve_claims` (Q26), in a way
 * Settings → HR allows: on the next pay run, or at once through the expense
 * service (who pays needs `accounting.expenses` too; Dr the claim's category,
 * Cr the account it leaves from; payee the person; the receipt with it).
 * Never twice: the one-off and the expense never both.
 */
export async function payBackClaim(actor: Actor, id: string, input: ClaimPayBackInput): Promise<ClaimView> {
  const hr = await claimSettings();
  if (!canApprove(actor)) throw new AuthorizationError("You cannot pay claims back");
  const row = await visibleClaimRow(id, actor);
  const mine = await employeeOfUser(actor.userId);
  if (mine?._id === row.employeeId) {
    const error = new AuthorizationError("Nobody pays their own claim back");
    error.code = "APPROVAL_OWN";
    throw error;
  }
  if (input.version !== row.version) throw new ConflictError("This claim changed meanwhile: reload it and try again");
  if (row.status === "paid" || row.oneOffId || row.expenseId) throw new ApiError("This claim was already paid back", 409, "CLAIM_PAID");
  if (row.status !== "approved") throw new ConflictError("Only an approved claim is paid back");
  if (!payBackWays(hr.claims.payVia).includes(input.via)) throw new ValidationError({ via: ["Settings → HR does not pay claims back this way"] });
  const name = await employeeName(row.employeeId);

  if (input.via === "pay_run") {
    await withTransaction("hr.claim.pay_run", async (tx) => {
      const [locked] = await tx.select().from(hrExpenseClaims).where(eq(hrExpenseClaims._id, row._id)).limit(1).for("update");
      if (!locked || locked.version !== row.version) throw new ConflictError("This claim changed meanwhile: reload it and try again");
      await putOnPayRun(tx, locked, actor);
    });
    await auditClaim(actor, row, name, "STATUS_CHANGE", `Claim ${row.number} of ${name} goes on the next pay run`, { after: { payVia: "pay_run" } });
    return oneView(id, actor, "hr", hr);
  }

  if (!input.paidAccountId) throw new ValidationError({ paidAccountId: ["Choose the account it is paid from"] });
  const { timezone } = await accountingContext();
  // The same claim at the same version makes the same expense: two clicks never pay twice.
  const expense = await createExpense(
    {
      day: businessDay(new Date(), timezone),
      locationId: row.locationId,
      categoryAccountId: row.categoryAccountId,
      amount: row.amount,
      description: `Expense claim ${row.number}: ${row.description ?? ""}`.slice(0, 500),
      payee: name,
      paidAccountId: input.paidAccountId,
      reference: row.number,
      receipt: row.receipt ?? null,
      requestKey: `hr-claim:${row._id}:${row.version}`,
    },
    actor,
  );
  const [paid] = await getDb()
    .update(hrExpenseClaims)
    .set({ status: "paid", payVia: "direct", expenseId: expense.id, version: sql`${hrExpenseClaims.version} + 1`, updatedAt: new Date() })
    .where(and(eq(hrExpenseClaims._id, row._id), eq(hrExpenseClaims.status, "approved"), eq(hrExpenseClaims.version, row.version), isNull(hrExpenseClaims.oneOffId), isNull(hrExpenseClaims.expenseId)))
    .returning({ id: hrExpenseClaims._id });
  if (!paid) {
    const [now] = await getDb().select({ expenseId: hrExpenseClaims.expenseId }).from(hrExpenseClaims).where(eq(hrExpenseClaims._id, row._id)).limit(1);
    // The other click already linked this very expense: nothing more to do.
    if (now?.expenseId !== expense.id) throw new ConflictError("This claim changed meanwhile: reload it and check the expense list");
  } else {
    await auditClaim(actor, row, name, "STATUS_CHANGE", `Paid claim ${row.number} of ${name} back at once as ${expense.number}`, { before: { status: "approved" }, after: { status: "paid", payVia: "direct", expense: expense.number } });
  }
  return oneView(id, actor, "hr", hr);
}

/** Pay run approved (lib/hr/pay-runs.ts, in its transaction): the claims whose one-off it applied are paid. */
export async function markClaimsPaidByRun(tx: Tx, oneOffIds: readonly string[], now = new Date()): Promise<void> {
  if (oneOffIds.length === 0) return;
  await tx
    .update(hrExpenseClaims)
    .set({ status: "paid", version: sql`${hrExpenseClaims.version} + 1`, updatedAt: now })
    .where(and(inArray(hrExpenseClaims.oneOffId, [...oneOffIds]), eq(hrExpenseClaims.status, "approved")));
}

/** Pay run voided (in its transaction, before its one-offs wait again): its claims are approved again, waiting for the next run. */
export async function reopenClaimsOfVoidedRun(tx: Tx, itemIds: readonly string[], now = new Date()): Promise<void> {
  if (itemIds.length === 0) return;
  await tx
    .update(hrExpenseClaims)
    .set({ status: "approved", version: sql`${hrExpenseClaims.version} + 1`, updatedAt: now })
    .where(
      and(
        eq(hrExpenseClaims.status, "paid"),
        sql`${hrExpenseClaims.oneOffId} in (select ${employeeOneOffItems._id} from ${employeeOneOffItems} where ${inArray(employeeOneOffItems.payRunItemId, [...itemIds])})`,
      ),
    );
}

/**
 * An expense voided (lib/expenses/expenses.ts): the claim it paid back is
 * approved again, free to be paid back once more, the voided expense named
 * in the activity log. Returns the claim's number, if one followed.
 */
export async function releaseClaimOfVoidedExpense(executor: Executor | Db, expenseId: string, actor: Pick<Actor, "audit">): Promise<string | null> {
  const [row] = await executor
    .update(hrExpenseClaims)
    .set({ status: "approved", payVia: null, expenseId: null, version: sql`${hrExpenseClaims.version} + 1`, updatedAt: new Date() })
    .where(and(eq(hrExpenseClaims.expenseId, expenseId), eq(hrExpenseClaims.status, "paid")))
    .returning({ _id: hrExpenseClaims._id, number: hrExpenseClaims.number, employeeId: hrExpenseClaims.employeeId });
  if (!row) return null;
  const name = await employeeName(row.employeeId);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "expenseClaim",
    resourceId: row._id,
    resourceName: `${row.number} ${name}`,
    changes: { before: { status: "paid" }, after: { status: "approved" }, summary: `Claim ${row.number} of ${name} is waiting to be paid back again: the expense that paid it was voided` },
  });
  return row.number;
}

// ---------------------------------------------------------------------------
// What approvals need (lib/hr/approvals.ts)

/** The claims of some approval steps, those in the scope: for HR → Approvals and the activity log. */
export async function claimSubjects(executor: Executor, ids: readonly string[], scope: Viewer["scope"]) {
  if (ids.length === 0) return [];
  return executor
    .select({
      id: hrExpenseClaims._id,
      number: hrExpenseClaims.number,
      employeeId: hrExpenseClaims.employeeId,
      employeeName: employees.name,
      employeeCode: employees.code,
      homeLocationId: employees.homeLocationId,
      day: hrExpenseClaims.day,
      amount: hrExpenseClaims.amount,
      description: hrExpenseClaims.description,
      categoryName: ledgerAccounts.name,
      submittedByUserId: hrExpenseClaims.submittedByUserId,
      employeeUserId: employees.userId,
    })
    .from(hrExpenseClaims)
    .innerJoin(employees, eq(employees._id, hrExpenseClaims.employeeId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts._id, hrExpenseClaims.categoryAccountId))
    .where(and(inArray(hrExpenseClaims._id, [...ids]), employeeInScope(scope)));
}

// ---------------------------------------------------------------------------
// Notices (bell only; no amount)

async function loginsOf(userIds: readonly (string | null)[]): Promise<NotificationRecipient[]> {
  const ids = [...new Set(userIds.filter((id): id is string => Boolean(id) && isValidId(id!)))];
  if (ids.length === 0) return [];
  const rows = await getDb()
    .select({ id: users.id, name: users.name, email: users.email, phone: users.phone, preferences: users.preferences })
    .from(users)
    .where(and(inArray(users.id, ids), eq(users.status, USER_ACCOUNT_STATUS.ACTIVE)));
  return rows.map((row) => ({ userId: row.id, name: row.name, email: row.email, phone: row.phone || undefined, locale: row.preferences?.language || undefined }));
}

/** With claim approvals off: the branch's `hr.approve_claims` hear that a claim waits (never the person it is for). */
async function notifyClaimWaiting(row: ClaimRow, name: string): Promise<void> {
  try {
    const [person] = await getDb().select({ userId: employees.userId, homeLocationId: employees.homeLocationId }).from(employees).where(eq(employees._id, row.employeeId)).limit(1);
    const recipients = (await staffRecipients({ permission: APPROVE, locationId: person?.homeLocationId ?? null })).filter((recipient) => recipient.userId && recipient.userId !== person?.userId);
    if (recipients.length === 0) return;
    await dispatchNotification({
      type: "hr_approval_needed",
      recipients,
      link: "/hr/claims",
      data: { subjectKind: "expense_claim", subjectId: row._id },
      dedupeKey: `hr_claim_waiting:${row._id}:${row.version}`,
      channels: IN_APP_ONLY,
      render: (t) => ({
        title: t("hr.claims.notices.waiting.title", "Claim {number} of {name} is waiting", { number: row.number, name }),
        message: t("hr.claims.notices.waiting.message", "Open HR → Claims to approve or refuse it."),
        actionLabel: t("hr.claims.notices.open", "Open claims"),
      }),
    });
  } catch (error) {
    console.error("hr claim notice failed:", error);
  }
}

/** A claim decided: whoever made it and the person it is for hear (`hr_approval_decided`). */
async function notifyClaimDecided(row: ClaimRow, outcome: "approved" | "rejected" | "returned", actor: Pick<Actor, "userId" | "name">, note: string | null): Promise<void> {
  try {
    const [person] = await getDb().select({ userId: employees.userId }).from(employees).where(eq(employees._id, row.employeeId)).limit(1);
    const recipients = (await loginsOf([person?.userId ?? null, row.submittedByUserId])).filter((recipient) => recipient.userId !== actor.userId);
    if (recipients.length === 0) return;
    await dispatchNotification({
      type: "hr_approval_decided",
      recipients,
      link: person?.userId ? "/my-work?tab=claims" : "/hr/claims",
      data: { subjectKind: "expense_claim", subjectId: row._id },
      dedupeKey: `hr_claim_decided:${row._id}:${row.version}:${outcome}`,
      channels: IN_APP_ONLY,
      render: (t) => ({
        title:
          outcome === "approved"
            ? t("hr.claims.notices.approved", "Claim {number} is approved", { number: row.number })
            : outcome === "returned"
              ? t("hr.claims.notices.returned", "Claim {number} was sent back", { number: row.number })
              : t("hr.claims.notices.rejected", "Claim {number} was refused", { number: row.number }),
        message: note ? t("hr.claims.notices.byWithNote", "{name}: {note}", { name: actor.name, note }) : t("hr.claims.notices.by", "Decided by {name}.", { name: actor.name }),
        actionLabel: t("hr.claims.notices.open", "Open claims"),
      }),
    });
  } catch (error) {
    console.error("hr claim notice failed:", error);
  }
}
