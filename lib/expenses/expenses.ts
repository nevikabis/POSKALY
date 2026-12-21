import "server-only";

import { and, count, desc, eq, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { containsText } from "@/lib/access/pg-helpers";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { businessDay, isDay } from "@/lib/dates/business-time";
import { allocateMoney, quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { listOrder } from "@/lib/pg/list-order";
import { parseNumeric } from "@/lib/pg/numeric";
import { expenses, type ExpenseReceiptFile, type PurchaseTaxSnapshot } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { EXPENSE_LIST_SORTS } from "@/lib/accounting/money-schemas";
import { actorValues, idOf, idOrNull } from "@/lib/accounting/books-db";
import {
  expenseRecordOf,
  recurringColumns,
  settlementColumns,
  type AccountRecord,
  type ExpenseRecord,
  type ExpenseRecurringRecord,
  type ExpenseSettlementRecord,
} from "@/lib/accounting/books-records";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { businessDaysOf } from "@/lib/accounting/journal-read";
import { postExpenseSafely } from "@/lib/accounting/post-events";
import { cashBranchOf, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import {
  accountLabels,
  labelOf,
  type AccountLabel,
  branchCondition,
  dayStartOf,
  documentInstant,
  isDuplicateKey,
  locationNames,
  OBJECT_ID,
  requireOpenBranch,
} from "@/lib/accounting/money-docs";
import { requireExpenseCategory } from "@/lib/expenses/expense-categories";
import { isExpenseReceiptKey, isExpenseReceiptMimeType } from "@/lib/expenses/expense-receipts";
import { firstOccurrenceDayOnOrAfter, type RecurringInterval } from "@/lib/expenses/recurring-schedule";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";
import { buildLineTaxSnapshot, computeDocumentTax } from "@/lib/tax/document-tax";
import { loadTaxTables, taxGroupFrom } from "@/lib/tax/tax-data";

/**
 * Expenses (main-app's module, on the chart of accounts and the journals).
 *
 * - **Create**: paid from a money account (Dr category / Cr that account) or
 *   not paid yet (Cr accounts payable: a payable, never a cash movement).
 * - **Edit**: anything; an edit that moves money (amount, day, category,
 *   branch, how it was paid) bumps `revision`, so the books get the reversal
 *   of the journal on them and the new one. Rewording, the payee, the note or
 *   the receipt move nothing. A bill already paid later (`settlement`) keeps
 *   its money fields until the payment is undone (main-app's rule: the
 *   payment cleared exactly that amount).
 * - **Mark paid / undo**: a bill entered as not paid is paid as its own dated
 *   event (`settlement`, a new `sequence` each time).
 * - **Void**: everything it posted is reversed; the row stays, marked void.
 *
 * Every write names the `version` it read (409 when someone saved since).
 * Who: `accounting.expenses` records, marks paid and edits the words.
 * Undoing money is `accounting.reverse`'s (Money review gap 1, the owner's
 * separation of duties): a void, a payment undone, and an edit that moves
 * money (it reverses the posted journal and posts the new one). Scope: an
 * expense is a branch's (or, for the whole business only, nobody's: head
 * office); a viewer limited to some branches sees and writes only theirs.
 *
 * The number is taken in the save's own transaction (Money review gap 4, as
 * gift card R12): a save that fails gives it back, so the series has no gaps.
 */

/** Money review gap 1: who may undo or re-post an expense's money (Accountant, Administrator; not a Manager). */
export const EXPENSE_REVERSE_PERMISSION = "accounting.reverse";

/** The fields whose change reverses the posted journal and posts a new one. */
export const EXPENSE_MONEY_FIELDS = ["day", "locationId", "categoryAccountId", "amount", "paidAccountId", "taxAmount"] as const;

type IExpenseReceipt = ExpenseReceiptFile;
/** A schedule as the services build one (a copy's suggested account is set apart). */
type Schedule = Omit<ExpenseRecurringRecord, "suggestedAccountId"> & { suggestedAccountId?: string | null };

export interface ExpenseActor {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
  audit: AuditContext;
}

export type ExpenseViewer = Omit<ExpenseActor, "audit">;

export interface ExpenseView {
  id: string;
  number: string;
  day: string;
  location: { id: string; name: string } | null;
  category: AccountLabel;
  amount: number;
  /** G13: the input tax inside `amount` (reclaimable); 0: none. */
  taxAmount: number;
  /** G13: the tax group it was worked from; null when typed with none, or no tax. */
  taxGroup: { id: string; name: string; rate: number } | null;
  currency: string;
  description: string;
  payee: string | null;
  paidAccount: AccountLabel | null;
  reference: string | null;
  receipt: { name: string; contentType: string; size: number } | null;
  settlement: { paidDay: string; account: AccountLabel; sequence: number; by: string | null } | null;
  /** Not paid at all yet: a payable. */
  unpaid: boolean;
  recurring: {
    enabled: boolean;
    interval: RecurringInterval;
    nextDueDay: string | null;
    endsDay: string | null;
    templateId: string | null;
    /** A template's copies are marked paid from its account (Money review gap 2). */
    autoPay: boolean;
  } | null;
  /** A repeating copy left unpaid: the account its template is paid from, offered first when it is marked paid. */
  suggestedAccount: AccountLabel | null;
  note: string | null;
  revision: number;
  version: number;
  status: "active" | "void";
  voidedAt: string | null;
  voidReason: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ExpenseListRow {
  id: string;
  number: string;
  day: string;
  location: { id: string; name: string } | null;
  category: AccountLabel;
  amount: number;
  currency: string;
  description: string;
  payee: string | null;
  reference: string | null;
  /** The account the money left: the one it was paid from, or its later payment's (Money review gap 3's export). */
  paidAccount: AccountLabel | null;
  unpaid: boolean;
  paid: boolean;
  hasReceipt: boolean;
  recurring: "template" | "copy" | null;
  status: "active" | "void";
}

const PAID_BILL_LOCKED = "This bill is marked paid. Mark it unpaid first to change this.";

/** The audit's words for a payment recorded with its cash account short (G2's "record anyway"). */
const overdrawnNote = (cash: { overdrawn: number } | null, currency: string) =>
  cash ? `; recorded anyway, the cash below zero by ${cash.overdrawn} ${currency}` : "";

function assertCanWrite(actor: Pick<ExpenseActor, "permissions">): void {
  if (!hasPermission(actor.permissions, "accounting.expenses")) throw new AuthorizationError("You cannot record expenses");
}

/** Money review gap 1: a void, a payment undone or a money edit needs `accounting.reverse`. */
function assertCanReverse(actor: Pick<ExpenseActor, "permissions">, what: string): void {
  if (!hasPermission(actor.permissions, EXPENSE_REVERSE_PERMISSION)) {
    throw new AuthorizationError(`Only someone who can reverse entries may ${what}`);
  }
}

/** A branch-limited person writes and sees only their branches' expenses; head office costs are the whole business's. */
function assertBranchAllowed(scope: LocationScope, locationId: string | null, field = "locationId"): void {
  if (scope.locationIds === null) return;
  if (!locationId) throw new ValidationError({ [field]: ["Choose one of your branches"] });
  if (!canAccessLocation(scope, locationId)) throw new AuthorizationError("You can only record expenses for a branch you work at");
}

/** Who saved it, as its two columns. */
function updatedByOf(actor: { userId: string; name: string }) {
  const { userId, name } = actorValues(actor);
  return { updatedByUserId: userId, updatedByName: name };
}

async function viewsOf(docs: ExpenseRecord[]): Promise<ExpenseView[]> {
  const [names, accounts] = await Promise.all([
    locationNames(docs.map((doc) => doc.locationId)),
    accountLabels(docs.flatMap((doc) => [doc.categoryAccountId, doc.paidAccountId, doc.settlement?.accountId, doc.recurring?.suggestedAccountId])),
  ]);
  const { timezone } = await accountingContext();
  const label = (id: unknown) => labelOf(accounts, id);
  return docs.map((doc) => ({
    id: doc._id,
    number: doc.number,
    day: doc.day,
    location: doc.locationId ? { id: doc.locationId, name: names.get(doc.locationId) ?? "" } : null,
    category: label(doc.categoryAccountId),
    amount: doc.amount,
    taxAmount: doc.taxAmount ?? 0,
    taxGroup: doc.tax?.groupId ? { id: doc.tax.groupId, name: doc.tax.groupName ?? "", rate: doc.tax.rate } : null,
    currency: doc.currency,
    description: doc.description,
    payee: doc.payee ?? null,
    paidAccount: doc.paidAccountId ? label(doc.paidAccountId) : null,
    reference: doc.reference ?? null,
    receipt: doc.receipt ? { name: doc.receipt.name, contentType: doc.receipt.contentType, size: doc.receipt.size } : null,
    settlement: doc.settlement
      ? {
          paidDay: businessDay(new Date(doc.settlement.paidAt), timezone),
          account: label(doc.settlement.accountId),
          sequence: doc.settlement.sequence,
          by: doc.settlement.settledBy?.name ?? null,
        }
      : null,
    unpaid: !doc.paidAccountId && !doc.settlement,
    recurring: doc.recurring
      ? {
          enabled: doc.recurring.enabled,
          interval: doc.recurring.interval,
          nextDueDay: doc.recurring.nextDueDay ?? null,
          endsDay: doc.recurring.endsDay ?? null,
          templateId: doc.recurring.templateId ?? null,
          autoPay: Boolean(doc.recurring.autoPay),
        }
      : null,
    suggestedAccount: doc.recurring?.suggestedAccountId && !doc.paidAccountId && !doc.settlement ? label(doc.recurring.suggestedAccountId) : null,
    note: doc.note ?? null,
    revision: doc.revision,
    version: doc.version,
    status: doc.status,
    voidedAt: doc.voidedAt ? new Date(doc.voidedAt).toISOString() : null,
    voidReason: doc.voidReason ?? null,
    createdBy: doc.createdBy?.name ?? null,
    createdAt: doc.createdAt.toISOString(),
    updatedAt: doc.updatedAt.toISOString(),
  }));
}

async function viewOf(doc: ExpenseRecord): Promise<ExpenseView> {
  return (await viewsOf([doc]))[0]!;
}

async function expenseWhere(where: SQL): Promise<ExpenseRecord | null> {
  const [row] = await getDb().select().from(expenses).where(where).limit(1);
  return row ? expenseRecordOf(row) : null;
}

/** The expense, if the viewer may see its branch (404 otherwise; a head office one is the whole business's). */
export async function loadExpense(id: string, viewer: Pick<ExpenseViewer, "scope">): Promise<ExpenseRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Expense");
  const doc = await expenseWhere(eq(expenses._id, idOf(id)));
  if (!doc) throw new NotFoundError("Expense");
  const ids = viewer.scope.locationIds;
  if (ids !== null && (!doc.locationId || !ids.includes(doc.locationId))) throw new NotFoundError("Expense");
  return doc;
}

function checkReceipt(receipt: IExpenseReceipt | null | undefined): IExpenseReceipt | null {
  if (!receipt) return null;
  if (!isExpenseReceiptKey(receipt.key) || !isExpenseReceiptMimeType(receipt.contentType)) {
    throw new ValidationError({ receipt: ["Upload the receipt again"] });
  }
  return { key: receipt.key, name: String(receipt.name).slice(0, 200), contentType: receipt.contentType.toLowerCase(), size: Math.max(0, Number(receipt.size) || 0) };
}

export interface RecurringInput {
  enabled: boolean;
  interval: RecurringInterval;
  endsDay?: string | null;
  /** Create the copies a template dated in the past already owes. */
  backfill?: boolean;
  /**
   * Mark each copy paid from the template's paid-from account (Money review
   * gap 2). Absent: as the template had it (off for a new one). Only with a
   * paid-from account: a template not paid makes bills owed regardless.
   */
  autoPay?: boolean;
}

/** A schedule as compared for "did the edit change it": a template from before `autoPay` existed reads as off. */
function scheduleKey(recurring: Schedule | null | undefined): string {
  if (!recurring) return "null";
  return JSON.stringify([
    recurring.enabled,
    recurring.interval,
    recurring.nextDueDay ?? null,
    recurring.endsDay ?? null,
    recurring.templateId ? String(recurring.templateId) : null,
    Boolean(recurring.autoPay),
  ]);
}

/**
 * A template's schedule (main-app's `repeatingFrom` / `nextSchedule`).
 * Switched on: from the first due day on or after today, unless the past is
 * filled in (from where it stopped, or the template's own day). Switched
 * off: the schedule is kept (where the series stopped), so switching back on
 * does not replay the pause.
 */
function scheduleFor(current: Schedule | null | undefined, day: string, requested: RecurringInput, today: string): Schedule | null {
  const endsDay = requested.endsDay === undefined ? (current?.endsDay ?? null) : requested.endsDay || null;
  if (endsDay && !isDay(endsDay)) throw new ValidationError({ "recurring.endsDay": ["Choose a date"] });
  if (requested.enabled && endsDay && endsDay < day) {
    throw new ValidationError({ "recurring.endsDay": ["The last copy cannot be before the first"] });
  }
  const autoPay = requested.autoPay ?? Boolean(current?.autoPay);
  if (!requested.enabled) {
    if (!current) return null;
    return { enabled: false, interval: requested.interval, nextDueDay: current.nextDueDay ?? null, endsDay, templateId: null, autoPay };
  }
  const wasOn = Boolean(current?.enabled);
  const intervalChanged = Boolean(current && current.interval !== requested.interval);
  const nextDueDay =
    wasOn && !intervalChanged
      ? (current?.nextDueDay ?? null)
      : requested.backfill
        ? intervalChanged
          ? null
          : (current?.nextDueDay ?? null)
        : firstOccurrenceDayOnOrAfter(day, requested.interval, today);
  return { enabled: true, interval: requested.interval, nextDueDay, endsDay, templateId: null, autoPay };
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

export interface CreateExpenseInput {
  day: string;
  locationId?: string | null;
  categoryAccountId: string;
  amount: number;
  /**
   * G13, optional: the tax group of the tax inside the amount (VAT on the
   * electricity bill); the tax is worked out of the amount. Null or absent: none.
   */
  taxGroupId?: string | null;
  /** G13, optional: the tax as the bill states it, in place of the worked one (or with no group). */
  taxAmount?: number | null;
  description: string;
  payee?: string | null;
  /** The money account it was paid from; null or absent: not paid yet (a payable). */
  paidAccountId?: string | null;
  reference?: string | null;
  note?: string | null;
  receipt?: IExpenseReceipt | null;
  recurring?: RecurringInput | null;
  /** Paid from a cash account the books say is short: record it anyway (`accounting.journal`). */
  allowOverdraw?: boolean;
  requestKey?: string;
}

const byRequestKey = (requestKey: string) => expenseWhere(eq(expenses.requestKey, requestKey));

export async function createExpense(input: CreateExpenseInput, actor: ExpenseActor): Promise<ExpenseView> {
  assertCanWrite(actor);
  if (input.requestKey) {
    const existing = await byRequestKey(input.requestKey);
    if (existing) return viewOf(existing);
  }
  const locationId = input.locationId || null;
  assertBranchAllowed(actor.scope, locationId);
  const ctx = await accountingContext();
  const today = businessDay(new Date(), ctx.timezone);
  const date = dayStartOf(input.day, ctx.timezone, today);
  const amount = quantizeToCurrency(Number(input.amount), ctx.currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["An expense costs something"] });
  const description = String(input.description ?? "").trim();
  if (!description) throw new ValidationError({ description: ["Say what it was for"] });
  const [category, paid] = await Promise.all([
    requireExpenseCategory(input.categoryAccountId),
    input.paidAccountId ? requireMoneyAccount(input.paidAccountId, { scope: actor.scope, withTransit: true, field: "paidAccountId" }) : null,
    locationId ? requireOpenBranch(locationId) : null,
  ]);
  const taxed = await expenseTax(amount, { taxGroupId: input.taxGroupId ?? null, taxAmount: input.taxAmount ?? null }, ctx.currency);
  const recurring = input.recurring?.enabled ? scheduleFor(null, input.day, input.recurring, today) : null;
  // Gap 2: copies are paid automatically only from an account; a bill owed repeats as bills owed.
  if (recurring && !paid) recurring.autoPay = false;
  // A branch's cash sits at its own branch on the journal, whichever branch the cost is.
  const paidLocationId = paid ? await cashBranchOf(paid) : null;
  const cash = paid ? await checkCashCovers(paid, amount, { permissions: actor.permissions, currency: ctx.currency, allowOverdraw: input.allowOverdraw }) : null;
  const createdBy = actorValues(actor);
  let saved: ExpenseRecord;
  try {
    // Gap 4: the number inside the save's transaction, so a failed save does not burn one.
    saved = await withTransaction("expense.create", async (tx) => {
      const number = await nextDocumentNumberFor("expense", { seedFrom: { column: expenses.number }, locationId, tx });
      const [created] = await tx
        .insert(expenses)
        .values({
          number,
          day: input.day,
          date,
          locationId: idOrNull(locationId),
          categoryAccountId: category._id,
          amount,
          taxAmount: taxed.taxAmount,
          tax: taxed.tax,
          currency: ctx.currency,
          description,
          payee: input.payee?.trim() || null,
          paidAccountId: paid?._id ?? null,
          paidLocationId: paidLocationId ?? null,
          reference: input.reference?.trim() || null,
          receipt: checkReceipt(input.receipt),
          ...settlementColumns(null),
          settlementSequence: 0,
          ...recurringColumns(recurring),
          note: input.note?.trim() || null,
          revision: 0,
          version: 0,
          status: "active",
          createdByUserId: createdBy.userId,
          createdByName: createdBy.name,
          requestKey: input.requestKey ?? null,
        })
        .returning();
      return expenseRecordOf(created!);
    });
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await byRequestKey(input.requestKey);
      if (winner) return viewOf(winner);
    }
    throw error;
  }
  // accounting: expense (Dr category / Cr the paying account, or accounts payable when unpaid)
  await postExpenseSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "expense",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Recorded ${saved.number}: ${saved.description}, ${saved.amount} ${saved.currency}${saved.paidAccountId ? "" : " (not paid yet)"}${overdrawnNote(cash, saved.currency)}`,
      after: {
        amount: saved.amount,
        day: saved.day,
        category: saved.categoryAccountId,
        paid: Boolean(saved.paidAccountId),
        recurring: Boolean(recurring),
        ...(recurring ? { autoPay: Boolean(recurring.autoPay) } : {}),
        ...(cash ? { overdrawn: cash.overdrawn } : {}),
      },
    },
  });
  return viewOf(saved);
}

/**
 * G13: the input tax inside an expense's amount — none (the default), a tax
 * group worked over the amount (the tax is inside it, as on a bill), or the
 * tax the bill states (with a group, shared over its rates; without one, a
 * plain amount the tax report shows as "not by rate").
 */
async function expenseTax(
  amount: number,
  input: { taxGroupId: string | null; taxAmount: number | null | undefined },
  currency: string,
): Promise<{ taxAmount: number; tax: PurchaseTaxSnapshot | null }> {
  const stated = typeof input.taxAmount === "number" && Number.isFinite(input.taxAmount) ? quantizeToCurrency(input.taxAmount, currency) : null;
  if (stated !== null && (stated < 0 || stated >= amount)) throw new ValidationError({ taxAmount: ["The tax must be less than the amount"] });
  if (!input.taxGroupId) {
    if (!stated) return { taxAmount: 0, tax: null };
    return { taxAmount: stated, tax: { groupId: null, rate: 0, inclusive: true, taxable: quantizeToCurrency(amount - stated, currency), tax: stated, components: [] } };
  }
  const group = taxGroupFrom(await loadTaxTables(), input.taxGroupId);
  if (!group) throw new ValidationError({ taxGroupId: ["That tax group does not exist"] });
  const worked = computeDocumentTax({ side: "input", lines: [{ amount, quantity: 1, group }], inclusive: true, currency }).lines[0]!;
  const snapshot = buildLineTaxSnapshot(worked, true);
  if (stated === null && snapshot.tax >= amount) throw new ValidationError({ taxGroupId: ["This group's tax is the whole amount or more: type the tax on the bill"] });
  if (stated === null || stated === snapshot.tax) return { taxAmount: snapshot.tax, tax: snapshot.tax > 0 ? snapshot : null };
  // The bill's own figure: the rates share it as they shared the worked tax.
  const shares = snapshot.components.length > 0 && snapshot.tax > 0 ? allocateMoney(stated, snapshot.components.map((component) => component.tax), currency) : [];
  return {
    taxAmount: stated,
    tax: {
      ...snapshot,
      taxable: quantizeToCurrency(amount - stated, currency),
      tax: stated,
      components: snapshot.components.map((component, index) => ({ ...component, tax: shares[index] ?? 0 })),
    },
  };
}

// ---------------------------------------------------------------------------
// Edit
// ---------------------------------------------------------------------------

export interface UpdateExpenseInput {
  /** The version the editor read: a save since answers 409. */
  version: number;
  day?: string;
  locationId?: string | null;
  categoryAccountId?: string;
  amount?: number;
  /** G13: the tax group of the tax inside the amount; null takes the tax away. */
  taxGroupId?: string | null;
  /** G13: the tax as the bill states it; null works it out from the group again. */
  taxAmount?: number | null;
  description?: string;
  payee?: string | null;
  paidAccountId?: string | null;
  reference?: string | null;
  note?: string | null;
  receipt?: IExpenseReceipt | null;
  recurring?: RecurringInput | null;
  /** What the edit adds to a cash account's payment beyond what it holds: record it anyway. */
  allowOverdraw?: boolean;
}

/** The fields an edit set, as the row's columns. */
function columnsOf(set: Record<string, unknown>): Partial<typeof expenses.$inferInsert> {
  const columns: Partial<typeof expenses.$inferInsert> = {};
  for (const [field, value] of Object.entries(set)) {
    if (field === "recurring") Object.assign(columns, recurringColumns(value as Schedule | null));
    else (columns as Record<string, unknown>)[field] = value;
  }
  return columns;
}

export async function updateExpense(id: string, input: UpdateExpenseInput, actor: ExpenseActor): Promise<ExpenseView> {
  assertCanWrite(actor);
  const current = await loadExpense(id, actor);
  if (current.status !== "active") throw new ConflictError("This expense was voided");
  if (current.version !== input.version) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  const ctx = await accountingContext();
  const today = businessDay(new Date(), ctx.timezone);
  const set: Record<string, unknown> = {};

  const day = input.day ?? current.day;
  if (input.day !== undefined && input.day !== current.day) {
    set.day = input.day;
    set.date = dayStartOf(input.day, ctx.timezone, today);
  }
  if (input.locationId !== undefined) {
    const locationId = input.locationId || null;
    if (String(locationId ?? "") !== String(current.locationId ?? "")) {
      assertBranchAllowed(actor.scope, locationId);
      if (locationId) await requireOpenBranch(locationId);
      set.locationId = idOrNull(locationId);
    }
  }
  if (input.categoryAccountId !== undefined && input.categoryAccountId !== current.categoryAccountId) {
    set.categoryAccountId = (await requireExpenseCategory(input.categoryAccountId))._id;
  }
  if (input.amount !== undefined) {
    const amount = quantizeToCurrency(Number(input.amount), current.currency);
    if (!(amount > 0)) throw new ValidationError({ amount: ["An expense costs something"] });
    if (amount !== current.amount) set.amount = amount;
  }
  // G13: the tax inside the amount, worked out again when the amount, the group or the stated tax changes.
  if (input.taxGroupId !== undefined || input.taxAmount !== undefined || ("amount" in set && (current.taxAmount ?? 0) > 0)) {
    const amountAfter = "amount" in set ? (set.amount as number) : current.amount;
    const groupId = input.taxGroupId !== undefined ? input.taxGroupId : (current.tax?.groupId ?? null);
    // A stated tax stands only while the amount it was stated on does.
    const stated = input.taxAmount !== undefined ? input.taxAmount : "amount" in set || input.taxGroupId !== undefined ? null : current.taxAmount;
    const taxed = await expenseTax(amountAfter, { taxGroupId: groupId, taxAmount: groupId ? stated : (stated ?? (input.taxGroupId === null ? 0 : current.taxAmount)) }, current.currency);
    if (taxed.taxAmount !== (current.taxAmount ?? 0)) set.taxAmount = taxed.taxAmount;
    if (JSON.stringify(taxed.tax) !== JSON.stringify(current.tax ?? null)) set.tax = taxed.tax;
  }
  let paidAccount: AccountRecord | null = null;
  if (input.paidAccountId !== undefined) {
    const paidAccountId = input.paidAccountId || null;
    if (String(paidAccountId ?? "") !== String(current.paidAccountId ?? "")) {
      paidAccount = paidAccountId ? await requireMoneyAccount(paidAccountId, { scope: actor.scope, withTransit: true, field: "paidAccountId" }) : null;
      set.paidAccountId = paidAccount?._id ?? null;
      // Another account: its cash's branch (G1), read now as it is chosen.
      set.paidLocationId = paidAccount ? await cashBranchOf(paidAccount) : null;
    }
  }
  const movesMoney = EXPENSE_MONEY_FIELDS.some((field) => field in set);
  // Gap 1: the edit reverses the posted journal and posts another: undoing money, not recording it.
  if (movesMoney) assertCanReverse(actor, "change an expense's date, amount, category, branch or how it was paid");
  if (movesMoney && current.settlement) {
    throw new ValidationError(Object.fromEntries(EXPENSE_MONEY_FIELDS.filter((field) => field in set).map((field) => [field, [PAID_BILL_LOCKED]])));
  }
  // G2: what the edit adds to a cash account's payment (all of it, from another account) must be there.
  let cash: { overdrawn: number } | null = null;
  const paidAfter = "paidAccountId" in set ? (set.paidAccountId as string | null) : current.paidAccountId;
  if (movesMoney && paidAfter) {
    const amountAfter = "amount" in set ? (set.amount as number) : current.amount;
    const sameAccount = Boolean(current.paidAccountId) && current.paidAccountId === paidAfter;
    const more = quantizeToCurrency(sameAccount ? amountAfter - current.amount : amountAfter, current.currency);
    cash = await checkCashCovers(paidAccount ?? paidAfter, more, { permissions: actor.permissions, currency: current.currency, allowOverdraw: input.allowOverdraw });
  }
  if (input.description !== undefined) {
    const description = input.description.trim();
    if (!description) throw new ValidationError({ description: ["Say what it was for"] });
    if (description !== current.description) set.description = description;
  }
  if (input.payee !== undefined && (input.payee?.trim() || null) !== (current.payee ?? null)) set.payee = input.payee?.trim() || null;
  if (input.reference !== undefined && (input.reference?.trim() || null) !== (current.reference ?? null)) set.reference = input.reference?.trim() || null;
  if (input.note !== undefined && (input.note?.trim() || null) !== (current.note ?? null)) set.note = input.note?.trim() || null;
  if (input.receipt !== undefined && (input.receipt?.key ?? null) !== (current.receipt?.key ?? null)) set.receipt = checkReceipt(input.receipt);
  if (input.recurring !== undefined) {
    if (current.recurring?.templateId) {
      // A copy the schedule made: its link to the template is what stops the schedule making it again.
      if (input.recurring?.enabled) {
        throw new ValidationError({ recurring: ["This expense was created by a repeating one. Change the schedule on the original."] });
      }
    } else {
      const next = input.recurring ? scheduleFor(current.recurring, day, input.recurring, today) : current.recurring ? scheduleFor(current.recurring, day, { enabled: false, interval: current.recurring.interval }, today) : null;
      // Gap 2: no account to pay copies from, no paying them automatically.
      if (next && !paidAfter) next.autoPay = false;
      if (scheduleKey(next) !== scheduleKey(current.recurring)) set.recurring = next;
    }
  }
  if (Object.keys(set).length === 0) return viewOf(current);
  if (movesMoney) set.revision = current.revision + 1;

  let saved: ExpenseRecord | null;
  try {
    const [row] = await getDb()
      .update(expenses)
      .set({ ...columnsOf(set), ...updatedByOf(actor), version: sql`${expenses.version} + 1` })
      .where(and(eq(expenses._id, current._id), eq(expenses.version, current.version), eq(expenses.status, "active")))
      .returning();
    saved = row ? expenseRecordOf(row) : null;
  } catch (error) {
    // A repeating expense's copies are one per day: moving one onto another's day is refused, not a 500.
    if (isDuplicateKey(error)) throw new ConflictError("Another copy of this repeating expense is already on that day. Choose another date.");
    throw error;
  }
  if (!saved) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  // accounting: expense (moved money: the reversal of the revision on the books, then the new one)
  if (movesMoney) await postExpenseSafely(saved._id);
  const changed = Object.keys(set).filter((field) => !["revision", "date", "paidLocationId"].includes(field));
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "expense",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Changed ${saved.number}: ${changed.join(", ")}${movesMoney ? ` (revision ${saved.revision})` : ""}${overdrawnNote(cash, saved.currency)}`,
      before: Object.fromEntries(changed.map((field) => [field, (current as unknown as Record<string, unknown>)[field] ?? null])),
      after: { ...Object.fromEntries(changed.map((field) => [field, set[field] ?? null])), ...(cash ? { overdrawn: cash.overdrawn } : {}) },
    },
  });
  return viewOf(saved);
}

// ---------------------------------------------------------------------------
// Pay a bill entered as not paid, and undo that
// ---------------------------------------------------------------------------

/** Marks an unpaid expense paid, on a day and from a money account: its own dated event. */
export async function settleExpense(
  id: string,
  input: { version: number; day?: string | null; accountId: string; allowOverdraw?: boolean },
  actor: ExpenseActor,
): Promise<ExpenseView> {
  assertCanWrite(actor);
  const current = await loadExpense(id, actor);
  if (current.status !== "active") throw new ConflictError("This expense was voided");
  if (current.paidAccountId || current.settlement) throw new ValidationError("This bill is already paid");
  if (current.version !== input.version) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  const ctx = await accountingContext();
  const { date: paidAt, day } = documentInstant(input.day, ctx.timezone, new Date(), "day");
  if (day < current.day) throw new ValidationError({ day: ["A bill cannot be paid before its date"] });
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, withTransit: true });
  const cash = await checkCashCovers(account, current.amount, { permissions: actor.permissions, currency: current.currency, allowOverdraw: input.allowOverdraw });
  const cashBranch = await cashBranchOf(account);
  const settledBy = actorValues(actor);
  const settlement: ExpenseSettlementRecord = {
    paidAt,
    accountId: account._id,
    locationId: cashBranch ?? null,
    sequence: (current.settlementSequence ?? 0) + 1,
    settledBy: { ...(settledBy.userId ? { userId: settledBy.userId } : {}), ...(settledBy.name ? { name: settledBy.name } : {}) },
  };
  const [row] = await getDb()
    .update(expenses)
    .set({ ...settlementColumns(settlement), settlementSequence: settlement.sequence, ...updatedByOf(actor), version: sql`${expenses.version} + 1` })
    .where(
      and(
        eq(expenses._id, current._id),
        eq(expenses.version, current.version),
        eq(expenses.status, "active"),
        isNull(expenses.settlementSeq),
        isNull(expenses.paidAccountId),
      ),
    )
    .returning();
  if (!row) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  const saved = expenseRecordOf(row);
  // accounting: expense (settlement: Dr accounts payable / Cr the account, keyed by its sequence)
  await postExpenseSafely(saved._id);
  await audit(actor.audit, {
    action: "PAYMENT",
    resource: "expense",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Marked ${saved.number} paid on ${day} from ${account.code} ${account.name}${overdrawnNote(cash, saved.currency)}`,
      after: { settlement: settlement.sequence, day, ...(cash ? { overdrawn: cash.overdrawn } : {}) },
    },
  });
  return viewOf(saved);
}

/** Undoes a later payment: the bill is owed again (its payment journal reversed). */
export async function unsettleExpense(id: string, input: { version: number }, actor: ExpenseActor): Promise<ExpenseView> {
  // Gap 1: undoing a payment is a reversal (`accounting.reverse`), not recording one.
  assertCanReverse(actor, "undo an expense's payment");
  const current = await loadExpense(id, actor);
  if (current.status !== "active") throw new ConflictError("This expense was voided");
  if (!current.settlement) throw new ValidationError("This bill is not marked paid");
  if (current.version !== input.version) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  const [row] = await getDb()
    .update(expenses)
    .set({ ...settlementColumns(null), ...updatedByOf(actor), version: sql`${expenses.version} + 1` })
    .where(
      and(
        eq(expenses._id, current._id),
        eq(expenses.version, current.version),
        eq(expenses.status, "active"),
        eq(expenses.settlementSeq, current.settlement.sequence),
      ),
    )
    .returning();
  if (!row) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  const saved = expenseRecordOf(row);
  // accounting: expense (the settlement's journal reversed, on its own date)
  await postExpenseSafely(saved._id);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "expense",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { summary: `Marked ${saved.number} unpaid (payment ${current.settlement.sequence} undone)` },
  });
  return viewOf(saved);
}

// ---------------------------------------------------------------------------
// Void
// ---------------------------------------------------------------------------

/**
 * Voids an expense entered by mistake: everything it posted (its live
 * revision, its payment) is reversed on its own date, a repeating one stops,
 * and the row stays, marked void (main-app deleted the row; the books here
 * keep the document behind every journal). Needs `accounting.reverse`.
 */
export async function voidExpense(id: string, input: { version: number; reason: string }, actor: ExpenseActor): Promise<ExpenseView> {
  // Gap 1: a void reverses everything the expense posted (`accounting.reverse`).
  assertCanReverse(actor, "void an expense");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the expense is voided"] });
  const current = await loadExpense(id, actor);
  if (current.status === "void") return viewOf(current);
  if (current.version !== input.version) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  const voidedBy = actorValues(actor);
  const [row] = await getDb()
    .update(expenses)
    .set({
      status: "void",
      voidedAt: new Date(),
      voidedByUserId: voidedBy.userId,
      voidedByName: voidedBy.name,
      voidReason: reason,
      ...updatedByOf(actor),
      ...(current.recurring?.enabled ? { recurringEnabled: false } : {}),
      version: sql`${expenses.version} + 1`,
    })
    .where(and(eq(expenses._id, current._id), eq(expenses.version, current.version), eq(expenses.status, "active")))
    .returning();
  if (!row) throw new ConflictError("Someone saved this expense meanwhile. Reload it and try again.");
  const saved = expenseRecordOf(row);
  // HRM2 (W2-B): an expense that paid an expense claim back leaves the claim waiting to be paid again.
  const { releaseClaimOfVoidedExpense } = await import("@/lib/hr/expense-claims");
  await releaseClaimOfVoidedExpense(getDb(), saved._id, actor);
  // accounting: expense (void: every live journal reversed)
  await postExpenseSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "expense",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: "active" }, after: { status: "void" }, summary: `Voided ${saved.number}: ${reason}` },
  });
  return viewOf(saved);
}

// ---------------------------------------------------------------------------
// Read
// ---------------------------------------------------------------------------

export async function getExpense(id: string, viewer: ExpenseViewer): Promise<ExpenseView> {
  return viewOf(await loadExpense(id, viewer));
}

export interface ExpenseListQuery {
  page: number;
  limit: number;
  search?: string;
  categoryAccountId?: string;
  location?: string;
  status?: "active" | "void";
  payment?: "paid" | "unpaid";
  recurring?: "templates";
  fromDay?: string;
  toDay?: string;
  /** A clicked column header. */
  sortBy?: (typeof EXPENSE_LIST_SORTS)[number];
  sortOrder?: "asc" | "desc";
}

/** The list's tabs, as the `view` query param carries them. */
export const EXPENSE_LIST_TABS = ["all", "unpaid", "templates", "void"] as const;
export type ExpenseListTab = (typeof EXPENSE_LIST_TABS)[number];

/**
 * The list a screen's query asks for: its tab (`view`), search, category,
 * branch and date filter (a preset or a range, counted in the business's
 * days). The page and its export (Money review gap 3) read it here, so the
 * file is exactly the list on screen.
 */
export function expenseListQueryOf(
  params: {
    view?: string | null;
    search?: string | null;
    category?: string | null;
    location?: string | null;
    date?: string | null;
    sortBy?: string | null;
    sortOrder?: string | null;
  },
  options: { page: number; limit: number; now: Date; timezone: string },
): { query: ExpenseListQuery; view: ExpenseListTab; days: { from: string; to: string } | null } {
  const view = EXPENSE_LIST_TABS.find((entry) => entry === params.view) ?? "all";
  const days = businessDaysOf(params.date || undefined, options.now, options.timezone);
  const sortBy = EXPENSE_LIST_SORTS.find((entry) => entry === params.sortBy);
  return {
    view,
    days,
    query: {
      page: options.page,
      limit: options.limit,
      ...(params.search ? { search: params.search } : {}),
      ...(params.category ? { categoryAccountId: params.category } : {}),
      ...(params.location ? { location: params.location } : {}),
      status: view === "void" ? "void" : "active",
      ...(view === "unpaid" ? { payment: "unpaid" as const } : {}),
      ...(view === "templates" ? { recurring: "templates" as const } : {}),
      ...(days ? { fromDay: days.from, toDay: days.to } : {}),
      ...(sortBy ? { sortBy, sortOrder: params.sortOrder === "asc" ? ("asc" as const) : ("desc" as const) } : {}),
    },
  };
}

export interface ExpenseListResult extends ListResult<ExpenseListRow> {
  /** Σ amount of the active expenses the filter matches. */
  sum: number;
  currency: string;
}

export async function listExpenses(query: ExpenseListQuery, viewer: ExpenseViewer): Promise<ExpenseListResult> {
  const conditions: Array<SQL | undefined> = [branchCondition(viewer.scope, query.location, expenses.locationId)];
  if (query.categoryAccountId && OBJECT_ID.test(query.categoryAccountId)) conditions.push(eq(expenses.categoryAccountId, idOf(query.categoryAccountId)));
  if (query.payment === "unpaid") conditions.push(isNull(expenses.paidAccountId), isNull(expenses.settlementSeq));
  if (query.payment === "paid") conditions.push(or(isNotNull(expenses.paidAccountId), isNotNull(expenses.settlementSeq)));
  if (query.recurring === "templates") conditions.push(eq(expenses.recurringEnabled, true));
  if (query.fromDay || query.toDay) {
    if (query.fromDay) conditions.push(sql`${expenses.day} >= ${query.fromDay}`);
    if (query.toDay) conditions.push(sql`${expenses.day} <= ${query.toDay}`);
  }
  if (query.search) {
    const search = query.search;
    conditions.push(or(containsText(expenses.number, search), containsText(expenses.description, search), containsText(expenses.payee, search), containsText(expenses.reference, search)));
  }
  const where = and(...conditions, query.status ? eq(expenses.status, query.status) : undefined);
  // The filter's own total: the voided ones when it asks for them, else what stands (voided left out).
  const sumWhere = and(...conditions, eq(expenses.status, query.status ?? "active"));
  const db = getDb();
  const [rows, [{ total }], [summed], { currency }] = await Promise.all([
    db
      .select()
      .from(expenses)
      .where(where)
      .orderBy(...listOrder(query, { day: expenses.day, amount: expenses.amount }, [desc(expenses.day), desc(expenses._id)]))
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ total: count() }).from(expenses).where(where),
    db.select({ sum: sql<string | null>`sum(${expenses.amount})` }).from(expenses).where(sumWhere),
    accountingContext(),
  ]);
  const docs = rows.map(expenseRecordOf);
  const [names, accounts] = await Promise.all([
    locationNames(docs.map((doc) => doc.locationId)),
    accountLabels(docs.flatMap((doc) => [doc.categoryAccountId, doc.paidAccountId, doc.settlement?.accountId])),
  ]);
  const items = docs.map(
    (doc): ExpenseListRow => ({
      id: doc._id,
      number: doc.number,
      day: doc.day,
      location: doc.locationId ? { id: doc.locationId, name: names.get(doc.locationId) ?? "" } : null,
      category: labelOf(accounts, doc.categoryAccountId),
      amount: doc.amount,
      currency: doc.currency,
      description: doc.description,
      payee: doc.payee ?? null,
      reference: doc.reference ?? null,
      paidAccount: doc.paidAccountId || doc.settlement ? labelOf(accounts, doc.paidAccountId ?? doc.settlement?.accountId) : null,
      unpaid: !doc.paidAccountId && !doc.settlement,
      paid: Boolean(doc.paidAccountId || doc.settlement),
      hasReceipt: Boolean(doc.receipt),
      recurring: doc.recurring?.templateId ? "copy" : doc.recurring?.enabled ? "template" : null,
      status: doc.status,
    }),
  );
  const sum = summed?.sum ? parseNumeric(summed.sum) : 0;
  return { ...listResult(items, query.page, query.limit, total), sum: quantizeToCurrency(sum, currency), currency };
}
