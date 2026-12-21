import "server-only";

import { and, desc, eq, sql, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { loanRepayments, loans, ownerMoney } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { actorValues, dayBetween, idOf, idOrNull } from "@/lib/accounting/books-db";
import { loanRecordsOf, ownerMoneyRecordOf, type LoanRecord, type OwnerMoneyRecord } from "@/lib/accounting/books-records";
import { businessDay, dayEnd } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { nextDocumentNumber } from "@/lib/numbering";
import { accountingContext } from "@/lib/accounting/accounting-context";
import type { AccountingActor, AccountingViewer } from "@/lib/accounting/accounting-actor";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { getClosedThrough } from "@/lib/accounting/journal";
import { cashBranchOf, moneyAccountOptions, requireMoneyAccount, type MoneyAccountOption } from "@/lib/accounting/money-accounts";
import {
  accountLabels,
  branchCondition,
  documentInstant,
  isDuplicateKey,
  labelOf,
  locationNames,
  OBJECT_ID,
  requireOpenBranch,
  type AccountLabel,
} from "@/lib/accounting/money-docs";
import { postLoanSafely, postOwnerMoneySafely } from "@/lib/accounting/post-events";

export type OwnerMoneyKind = "capital" | "drawing";

/**
 * The owner's money and loans (Money review gap 16): what used to need a
 * journal typed by hand.
 *
 * - **Owner's money**: the owner (or a partner) put money in — capital, Dr the
 *   money account / Cr owner_equity — or took money out for themselves —
 *   drawings, Dr owner_drawings / Cr the money account. Drawings out of a
 *   cash account pass the cash guard.
 * - **Loans**: a loan the business received (Dr the money account / Cr
 *   loans_payable, a long-term liability), and its repayments, each split
 *   into principal (Dr loans_payable) and interest (Dr interest_expense) /
 *   Cr the money account, through the cash guard. A repayment never takes
 *   more principal than is left.
 *
 * Never edited: a mistake is reversed with a reason (the mirror journal, dated
 * now; the original stays) and entered again. A loan is reversed once every
 * repayment on it is.
 *
 * Who: `accounting.view` sees them; `accounting.journal` (the bookkeeper's
 * key) records them — owner's equity and the business's debts are the
 * books', not a manager's banking (`accounting.transfers`); `accounting.reverse`
 * reverses. Scope, as fund transfers: a person limited to some branches sees
 * the documents of their branches and names one of them on a new one.
 */

const RECORD_PERMISSION = "accounting.journal";
const REVERSE_PERMISSION = "accounting.reverse";
/** A list shows this many at most; the totals still count every one in the period. */
const LIST_LIMIT = 500;

export interface OwnerMoneyView {
  id: string;
  number: string;
  kind: OwnerMoneyKind;
  day: string;
  movedAt: string;
  amount: number;
  currency: string;
  account: AccountLabel;
  location: { id: string; name: string } | null;
  ownerName: string | null;
  reference: string | null;
  note: string | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  can: { reverse: boolean };
}

export interface OwnerMoneyList {
  items: OwnerMoneyView[];
  /** Of every posted entry in the period (not only the ones shown). */
  totals: { putIn: number; takenOut: number; net: number };
  currency: string;
  truncated: boolean;
  canCreate: boolean;
}

export interface LoanRepaymentView {
  id: string;
  seq: number;
  day: string;
  principal: number;
  interest: number;
  total: number;
  account: AccountLabel;
  reference: string | null;
  note: string | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  can: { reverse: boolean };
}

export type LoanState = "open" | "repaid" | "reversed";

export interface LoanView {
  id: string;
  number: string;
  lenderName: string;
  day: string;
  amount: number;
  currency: string;
  account: AccountLabel;
  location: { id: string; name: string } | null;
  interestRate: number | null;
  reference: string | null;
  note: string | null;
  status: "posted" | "reversed";
  state: LoanState;
  /** Of the repayments still posted. */
  repaidPrincipal: number;
  interestPaid: number;
  /** What is left to repay (0 once reversed). */
  balance: number;
  repayments: LoanRepaymentView[];
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  can: { repay: boolean; reverse: boolean };
}

export interface LoanList {
  items: LoanView[];
  /** Of every loan not reversed in the period (not only the ones shown). */
  totals: { borrowed: number; repaid: number; interest: number; balance: number };
  currency: string;
  truncated: boolean;
  canCreate: boolean;
}

export interface OwnerLoansFormOptions {
  branches: Array<{ id: string; name: string }>;
  moneyAccounts: MoneyAccountOption[];
  /** A person limited to some branches names one of them. */
  branchRequired: boolean;
  today: string;
  closedThrough: string | null;
}

type Viewer = Pick<AccountingViewer, "permissions" | "scope">;

function visible(locationId: unknown, scope: LocationScope): boolean {
  if (scope.locationIds === null) return true;
  return Boolean(locationId) && canAccessLocation(scope, String(locationId));
}

function canRecord(viewer: Pick<AccountingViewer, "permissions">): boolean {
  return hasPermission(viewer.permissions, RECORD_PERMISSION);
}

function canReverse(viewer: Viewer, locationId: unknown): boolean {
  return hasPermission(viewer.permissions, REVERSE_PERMISSION) && visible(locationId, viewer.scope);
}

function assertCanRecord(actor: Pick<AccountingViewer, "permissions">, what: string): void {
  if (!canRecord(actor)) throw new AuthorizationError(`You cannot record ${what}`);
}

function assertCanReverse(actor: Pick<AccountingViewer, "permissions">, what: string): void {
  if (!hasPermission(actor.permissions, REVERSE_PERMISSION)) throw new AuthorizationError(`You cannot reverse ${what}`);
}

/** The branch a new document carries: a scoped person names one of theirs (as a fund transfer). */
async function branchOfNew(locationId: string | null | undefined, actor: Pick<AccountingViewer, "scope">): Promise<string | null> {
  const id = locationId || null;
  if (actor.scope.locationIds !== null) {
    if (!id) throw new ValidationError({ locationId: ["Choose one of your branches"] });
    if (!canAccessLocation(actor.scope, id)) throw new AuthorizationError("You can only record money at a branch you work at");
  }
  if (id) await requireOpenBranch(id);
  return id;
}

/** A day after the last closed period (a journal there would be moved past the close). */
async function assertOpenDay(day: string, field: string, timezone: string): Promise<void> {
  const closed = await getClosedThrough({ fresh: true });
  if (closed && dayEnd(day, timezone).getTime() <= closed.getTime()) {
    throw new ValidationError({ [field]: [`The books are closed through ${businessDay(closed, timezone)}: choose a later date`] });
  }
}

/** Who did it, as a row's two columns under a prefix (`createdBy` → createdByUserId, createdByName). */
function actorColumns<P extends string>(prefix: P, actor: { userId: string; name: string }) {
  const { userId, name } = actorValues(actor);
  return { [`${prefix}UserId`]: userId, [`${prefix}Name`]: name } as Record<`${P}UserId` | `${P}Name`, string | null>;
}

const text = (value: string | null | undefined) => value?.trim() || null;
const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

// ---------------------------------------------------------------------------
// Owner's money
// ---------------------------------------------------------------------------

async function ownerMoneyViews(docs: OwnerMoneyRecord[], viewer: Viewer): Promise<OwnerMoneyView[]> {
  const [names, accounts] = await Promise.all([locationNames(docs.map((doc) => doc.locationId)), accountLabels(docs.map((doc) => doc.accountId))]);
  return docs.map((doc) => ({
    id: doc._id,
    number: doc.number,
    kind: doc.kind,
    day: doc.day,
    movedAt: new Date(doc.movedAt).toISOString(),
    amount: doc.amount,
    currency: doc.currency,
    account: labelOf(accounts, doc.accountId),
    location: doc.locationId ? { id: doc.locationId, name: names.get(doc.locationId) ?? "" } : null,
    ownerName: doc.ownerName ?? null,
    reference: doc.reference ?? null,
    note: doc.note ?? null,
    status: doc.status,
    reversedAt: iso(doc.reversedAt),
    reversedBy: doc.reversedBy?.name ?? null,
    reversalReason: doc.reversalReason ?? null,
    createdBy: doc.createdBy?.name ?? null,
    can: { reverse: doc.status === "posted" && canReverse(viewer, doc.locationId) },
  }));
}

export interface OwnerMoneyListQuery {
  from?: string;
  to?: string;
  kind?: OwnerMoneyKind;
  location?: string;
}

export async function listOwnerMoney(query: OwnerMoneyListQuery, viewer: AccountingViewer): Promise<OwnerMoneyList> {
  const { currency } = await accountingContext();
  const conditions: Array<SQL | undefined> = [branchCondition(viewer.scope, query.location, ownerMoney.locationId), dayBetween(ownerMoney.day, query.from, query.to)];
  if (query.kind) conditions.push(eq(ownerMoney.kind, query.kind));
  const db = getDb();
  const [rows, sums] = await Promise.all([
    db
      .select()
      .from(ownerMoney)
      .where(and(...conditions))
      .orderBy(desc(ownerMoney.day), desc(ownerMoney.movedAt), desc(ownerMoney._id))
      .limit(LIST_LIMIT + 1),
    db
      .select({ kind: ownerMoney.kind, total: sql<string>`sum(${ownerMoney.amount})` })
      .from(ownerMoney)
      .where(and(...conditions, eq(ownerMoney.status, "posted")))
      .groupBy(ownerMoney.kind),
  ]);
  const docs = rows.map(ownerMoneyRecordOf);
  const q = (value: number) => quantizeToCurrency(value, currency);
  const sumOf = (kind: OwnerMoneyKind) => {
    const row = sums.find((entry) => entry.kind === kind);
    return row ? parseNumeric(row.total) : 0;
  };
  const putIn = q(sumOf("capital"));
  const takenOut = q(sumOf("drawing"));
  return {
    items: await ownerMoneyViews(docs.slice(0, LIST_LIMIT), viewer),
    totals: { putIn, takenOut, net: q(putIn - takenOut) },
    currency,
    truncated: docs.length > LIST_LIMIT,
    canCreate: canRecord(viewer),
  };
}

export interface CreateOwnerMoneyInput {
  kind: OwnerMoneyKind;
  amount: number;
  day?: string | null;
  accountId: string;
  locationId?: string | null;
  ownerName?: string | null;
  reference?: string | null;
  note?: string | null;
  /** Drawings out of a cash account the books say is short: record them anyway (`accounting.journal`). */
  allowOverdraw?: boolean;
  requestKey?: string;
}

async function ownerMoneyWhere(where: SQL): Promise<OwnerMoneyRecord | null> {
  const [row] = await getDb().select().from(ownerMoney).where(where).limit(1);
  return row ? ownerMoneyRecordOf(row) : null;
}

export async function createOwnerMoney(input: CreateOwnerMoneyInput, actor: AccountingActor, now = new Date()): Promise<OwnerMoneyView> {
  assertCanRecord(actor, "the owner's money");
  if (input.requestKey) {
    const existing = await ownerMoneyWhere(eq(ownerMoney.requestKey, input.requestKey));
    if (existing) return (await ownerMoneyViews([existing], actor))[0]!;
  }
  if (input.kind !== "capital" && input.kind !== "drawing") throw new ValidationError({ kind: ["Put in or taken out?"] });
  const { currency, timezone } = await accountingContext();
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter the amount"] });
  const { date, day } = documentInstant(input.day, timezone, now);
  await assertOpenDay(day, "day", timezone);
  const locationId = await branchOfNew(input.locationId, actor);
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
  const accountLocationId = await cashBranchOf(account);
  // Drawings leave a cash account: it gives only what it holds (G2's rule). Capital only adds.
  const cash =
    input.kind === "drawing"
      ? await checkCashCovers(account, amount, { permissions: actor.permissions, currency, allowOverdraw: input.allowOverdraw })
      : null;
  const number = await nextDocumentNumber({ kind: "ownerMoney", prefix: "OWN-", seedFrom: { column: ownerMoney.number } });
  let saved: OwnerMoneyRecord;
  try {
    const [row] = await getDb()
      .insert(ownerMoney)
      .values({
        number,
        kind: input.kind,
        day,
        movedAt: date,
        amount,
        currency,
        accountId: account._id,
        accountLocationId: accountLocationId ?? null,
        locationId: idOrNull(locationId),
        ownerName: text(input.ownerName),
        reference: text(input.reference),
        note: text(input.note),
        status: "posted",
        ...actorColumns("createdBy", actor),
        requestKey: input.requestKey ?? null,
      })
      .returning();
    saved = ownerMoneyRecordOf(row!);
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await ownerMoneyWhere(eq(ownerMoney.requestKey, input.requestKey));
      if (winner) return (await ownerMoneyViews([winner], actor))[0]!;
    }
    throw error;
  }
  // accounting: owner_money (capital Dr money / Cr owner_equity; drawing Dr owner_drawings / Cr money)
  await postOwnerMoneySafely(saved._id);
  const who = saved.ownerName ? ` (${saved.ownerName})` : "";
  await audit(actor.audit, {
    action: "CREATE",
    resource: "ownerMoney",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `${input.kind === "capital" ? "Owner put" : "Owner took"} ${amount} ${currency} ${input.kind === "capital" ? "into" : "out of"} ${account.code} ${account.name}${who} (${saved.number})${
        cash ? `; recorded anyway, the cash below zero by ${cash.overdrawn} ${currency}` : ""
      }`,
      ...(cash ? { after: { overdrawn: cash.overdrawn } } : {}),
    },
  });
  return (await ownerMoneyViews([saved], actor))[0]!;
}

export async function reverseOwnerMoney(id: string, input: { reason: string }, actor: AccountingActor): Promise<OwnerMoneyView> {
  assertCanReverse(actor, "the owner's money");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why it is reversed"] });
  const current = OBJECT_ID.test(id) ? await ownerMoneyWhere(eq(ownerMoney._id, idOf(id))) : null;
  if (!current || !visible(current.locationId, actor.scope)) throw new NotFoundError("Entry");
  if (current.status === "reversed") return (await ownerMoneyViews([current], actor))[0]!;
  const [row] = await getDb()
    .update(ownerMoney)
    .set({ status: "reversed", reversedAt: new Date(), ...actorColumns("reversedBy", actor), reversalReason: reason })
    .where(and(eq(ownerMoney._id, current._id), eq(ownerMoney.status, "posted")))
    .returning();
  if (!row) throw new ConflictError("This entry was reversed meanwhile");
  const saved = ownerMoneyRecordOf(row);
  // accounting: owner_money (reversed: its mirror, dated now)
  await postOwnerMoneySafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "ownerMoney",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: "posted" }, after: { status: "reversed" }, summary: `Reversed ${saved.number}: ${reason}` },
  });
  return (await ownerMoneyViews([saved], actor))[0]!;
}

// ---------------------------------------------------------------------------
// Loans
// ---------------------------------------------------------------------------

/** Principal and interest of the repayments still posted: the source of truth (the stored sums guard the writes). */
function repaidOf(loan: Pick<LoanRecord, "repayments">, currency: string): { principal: number; interest: number } {
  const posted = loan.repayments.filter((repayment) => repayment.status === "posted");
  return {
    principal: quantizeToCurrency(posted.reduce((sum, repayment) => sum + repayment.principal, 0), currency),
    interest: quantizeToCurrency(posted.reduce((sum, repayment) => sum + repayment.interest, 0), currency),
  };
}

function balanceOf(loan: Pick<LoanRecord, "amount" | "status" | "repayments" | "currency">): number {
  if (loan.status === "reversed") return 0;
  return quantizeToCurrency(loan.amount - repaidOf(loan, loan.currency).principal, loan.currency);
}

async function loanViews(docs: LoanRecord[], viewer: Viewer): Promise<LoanView[]> {
  const [names, accounts] = await Promise.all([
    locationNames(docs.map((doc) => doc.locationId)),
    accountLabels(docs.flatMap((doc) => [doc.accountId, ...doc.repayments.map((repayment) => repayment.accountId)])),
  ]);
  const recordable = canRecord(viewer);
  return docs.map((doc) => {
    const repaid = repaidOf(doc, doc.currency);
    const balance = balanceOf(doc);
    const reversible = canReverse(viewer, doc.locationId);
    const posted = doc.status === "posted";
    const hasLiveRepayment = doc.repayments.some((repayment) => repayment.status === "posted");
    return {
      id: doc._id,
      number: doc.number,
      lenderName: doc.lenderName,
      day: doc.day,
      amount: doc.amount,
      currency: doc.currency,
      account: labelOf(accounts, doc.accountId),
      location: doc.locationId ? { id: doc.locationId, name: names.get(doc.locationId) ?? "" } : null,
      interestRate: doc.interestRate ?? null,
      reference: doc.reference ?? null,
      note: doc.note ?? null,
      status: doc.status,
      state: !posted ? "reversed" : balance > 0 ? "open" : "repaid",
      repaidPrincipal: repaid.principal,
      interestPaid: repaid.interest,
      balance,
      repayments: [...doc.repayments]
        .sort((a, b) => b.seq - a.seq)
        .map((repayment) => ({
          id: repayment._id,
          seq: repayment.seq,
          day: repayment.day,
          principal: repayment.principal,
          interest: repayment.interest,
          total: quantizeToCurrency(repayment.principal + repayment.interest, doc.currency),
          account: labelOf(accounts, repayment.accountId),
          reference: repayment.reference ?? null,
          note: repayment.note ?? null,
          status: repayment.status,
          reversedAt: iso(repayment.reversedAt),
          reversedBy: repayment.reversedBy?.name ?? null,
          reversalReason: repayment.reversalReason ?? null,
          createdBy: repayment.createdBy?.name ?? null,
          can: { reverse: repayment.status === "posted" && reversible },
        })),
      reversedAt: iso(doc.reversedAt),
      reversedBy: doc.reversedBy?.name ?? null,
      reversalReason: doc.reversalReason ?? null,
      createdBy: doc.createdBy?.name ?? null,
      can: {
        repay: posted && balance > 0 && recordable && visible(doc.locationId, viewer.scope),
        // A loan is reversed once nothing is repaid on it.
        reverse: posted && !hasLiveRepayment && reversible,
      },
    };
  });
}

async function loanWhere(where: SQL): Promise<LoanRecord | null> {
  const db = getDb();
  const rows = await db.select().from(loans).where(where).limit(1);
  return (await loanRecordsOf(db, rows))[0] ?? null;
}

async function loadLoan(id: string, viewer: Pick<AccountingViewer, "scope">): Promise<LoanRecord> {
  const doc = OBJECT_ID.test(id) ? await loanWhere(eq(loans._id, idOf(id))) : null;
  if (!doc || !visible(doc.locationId, viewer.scope)) throw new NotFoundError("Loan");
  return doc;
}

export interface LoanListQuery {
  from?: string;
  to?: string;
  status?: LoanState | "all";
  location?: string;
}

export async function listLoans(query: LoanListQuery, viewer: AccountingViewer): Promise<LoanList> {
  const { currency } = await accountingContext();
  const common: Array<SQL | undefined> = [branchCondition(viewer.scope, query.location, loans.locationId), dayBetween(loans.day, query.from, query.to)];
  const conditions = [...common];
  if (query.status === "reversed") conditions.push(eq(loans.status, "reversed"));
  else if (query.status === "open") conditions.push(eq(loans.status, "posted"), sql`${loans.repaidPrincipal} < ${loans.amount}`);
  else if (query.status === "repaid") conditions.push(eq(loans.status, "posted"), sql`${loans.repaidPrincipal} >= ${loans.amount}`);
  const db = getDb();
  const [rows, [sums]] = await Promise.all([
    db
      .select()
      .from(loans)
      .where(and(...conditions))
      .orderBy(desc(loans.day), desc(loans.receivedAt), desc(loans._id))
      .limit(LIST_LIMIT + 1),
    db
      .select({
        borrowed: sql<string | null>`sum(${loans.amount})`,
        repaid: sql<string | null>`sum(${loans.repaidPrincipal})`,
        interest: sql<string | null>`sum(${loans.interestPaid})`,
      })
      .from(loans)
      .where(and(...common, eq(loans.status, "posted"))),
  ]);
  const docs = await loanRecordsOf(db, rows.slice(0, LIST_LIMIT));
  const q = (value: number) => quantizeToCurrency(value, currency);
  const total = (value: string | null | undefined) => (value ? parseNumeric(value) : 0);
  const borrowed = q(total(sums?.borrowed));
  const repaid = q(total(sums?.repaid));
  return {
    items: await loanViews(docs, viewer),
    totals: { borrowed, repaid, interest: q(total(sums?.interest)), balance: q(borrowed - repaid) },
    currency,
    truncated: rows.length > LIST_LIMIT,
    canCreate: canRecord(viewer),
  };
}

export async function getLoan(id: string, viewer: AccountingViewer): Promise<LoanView> {
  return (await loanViews([await loadLoan(id, viewer)], viewer))[0]!;
}

export interface CreateLoanInput {
  lenderName: string;
  amount: number;
  day?: string | null;
  accountId: string;
  locationId?: string | null;
  interestRate?: number | null;
  reference?: string | null;
  note?: string | null;
  requestKey?: string;
}

export async function createLoan(input: CreateLoanInput, actor: AccountingActor, now = new Date()): Promise<LoanView> {
  assertCanRecord(actor, "loans");
  if (input.requestKey) {
    const existing = await loanWhere(eq(loans.requestKey, input.requestKey));
    if (existing) return (await loanViews([existing], actor))[0]!;
  }
  const lenderName = String(input.lenderName ?? "").trim();
  if (!lenderName) throw new ValidationError({ lenderName: ["Who lent it?"] });
  const { currency, timezone } = await accountingContext();
  const amount = quantizeToCurrency(Number(input.amount), currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["Enter the amount"] });
  const rate = input.interestRate === null || input.interestRate === undefined ? null : Number(input.interestRate);
  if (rate !== null && !(rate >= 0 && rate <= 1000)) throw new ValidationError({ interestRate: ["Between 0 and 1000 percent"] });
  const { date, day } = documentInstant(input.day, timezone, now);
  await assertOpenDay(day, "day", timezone);
  const locationId = await branchOfNew(input.locationId, actor);
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
  const accountLocationId = await cashBranchOf(account);
  const number = await nextDocumentNumber({ kind: "loan", prefix: "LOAN-", seedFrom: { column: loans.number } });
  let saved: LoanRecord;
  try {
    const db = getDb();
    const rows = await db
      .insert(loans)
      .values({
        number,
        lenderName,
        day,
        receivedAt: date,
        amount,
        currency,
        accountId: account._id,
        accountLocationId: accountLocationId ?? null,
        locationId: idOrNull(locationId),
        interestRate: rate,
        reference: text(input.reference),
        note: text(input.note),
        status: "posted",
        repaidPrincipal: 0,
        interestPaid: 0,
        repaymentSeq: 0,
        ...actorColumns("createdBy", actor),
        requestKey: input.requestKey ?? null,
      })
      .returning();
    saved = (await loanRecordsOf(db, rows))[0]!;
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await loanWhere(eq(loans.requestKey, input.requestKey));
      if (winner) return (await loanViews([winner], actor))[0]!;
    }
    throw error;
  }
  // accounting: loan (received: Dr money / Cr loans_payable)
  await postLoanSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "loan",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { summary: `Loan ${saved.number} of ${amount} ${currency} from ${lenderName} into ${account.code} ${account.name}` },
  });
  return (await loanViews([saved], actor))[0]!;
}

export interface LoanRepaymentInput {
  principal?: number;
  interest?: number;
  day?: string | null;
  accountId: string;
  reference?: string | null;
  note?: string | null;
  allowOverdraw?: boolean;
  requestKey?: string;
}

export async function recordLoanRepayment(loanId: string, input: LoanRepaymentInput, actor: AccountingActor, now = new Date()): Promise<LoanView> {
  assertCanRecord(actor, "loan repayments");
  const loan = await loadLoan(loanId, actor);
  if (input.requestKey && loan.repayments.some((repayment) => repayment.requestKey === input.requestKey)) {
    return (await loanViews([loan], actor))[0]!;
  }
  if (loan.status !== "posted") throw new ConflictError("This loan is reversed");
  const { currency, timezone } = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, currency);
  const principal = q(Number(input.principal ?? 0));
  const interest = q(Number(input.interest ?? 0));
  if (principal < 0) throw new ValidationError({ principal: ["Cannot be negative"] });
  if (interest < 0) throw new ValidationError({ interest: ["Cannot be negative"] });
  if (!(principal + interest > 0)) throw new ValidationError({ principal: ["Enter what was repaid"] });
  const balance = balanceOf(loan);
  if (principal > balance) throw new ValidationError({ principal: [`Only ${balance} ${currency} is left to repay on ${loan.number}`] });
  const { date, day } = documentInstant(input.day, timezone, now);
  if (day < loan.day) throw new ValidationError({ day: [`The loan was received on ${loan.day}: choose that day or later`] });
  await assertOpenDay(day, "day", timezone);
  const account = await requireMoneyAccount(input.accountId, { scope: actor.scope, field: "accountId" });
  const accountLocationId = await cashBranchOf(account);
  const total = q(principal + interest);
  // G2's rule: a cash account gives only what it holds.
  const cash = await checkCashCovers(account, total, { permissions: actor.permissions, currency, allowOverdraw: input.allowOverdraw });
  const repayment = { seq: loan.repaymentSeq + 1 };
  // One unit: the loan as it was read (no repayment meanwhile), still posted, and the principal left; then the repayment.
  const moved = await withTransaction("accounting.loan_repayment", async (tx) => {
    const [row] = await tx
      .update(loans)
      .set({
        repaidPrincipal: sql`${loans.repaidPrincipal} + ${principal}`,
        interestPaid: sql`${loans.interestPaid} + ${interest}`,
        repaymentSeq: sql`${loans.repaymentSeq} + 1`,
      })
      .where(
        and(
          eq(loans._id, loan._id),
          eq(loans.status, "posted"),
          eq(loans.repaymentSeq, loan.repaymentSeq),
          sql`${loans.repaidPrincipal} <= ${loan.amount - principal + 1e-9}`,
        ),
      )
      .returning({ id: loans._id });
    if (!row) return false;
    await tx.insert(loanRepayments).values({
      loanId: loan._id,
      seq: repayment.seq,
      day,
      paidAt: date,
      principal,
      interest,
      accountId: account._id,
      accountLocationId: accountLocationId ?? null,
      reference: text(input.reference),
      note: text(input.note),
      status: "posted",
      ...actorColumns("createdBy", actor),
      requestKey: input.requestKey ?? null,
    });
    return true;
  });
  const saved = moved ? await loanWhere(eq(loans._id, loan._id)) : null;
  if (!saved) {
    const fresh = await loanWhere(eq(loans._id, loan._id));
    if (fresh && input.requestKey && fresh.repayments.some((entry) => entry.requestKey === input.requestKey)) return (await loanViews([fresh], actor))[0]!;
    throw new ConflictError("This loan changed meanwhile: reload it and try again");
  }
  // accounting: loan (repayment: Dr loans_payable + Dr interest_expense / Cr money)
  await postLoanSafely(saved._id);
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "loan",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Repayment ${repayment.seq} of ${saved.number}: ${principal} ${currency} principal, ${interest} ${currency} interest, from ${account.code} ${account.name}${
        cash ? `; recorded anyway, the cash below zero by ${cash.overdrawn} ${currency}` : ""
      }`,
      after: { repaidPrincipal: saved.repaidPrincipal, interestPaid: saved.interestPaid, ...(cash ? { overdrawn: cash.overdrawn } : {}) },
    },
  });
  return (await loanViews([saved], actor))[0]!;
}

export async function reverseLoanRepayment(loanId: string, repaymentId: string, input: { reason: string }, actor: AccountingActor): Promise<LoanView> {
  assertCanReverse(actor, "loan repayments");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why it is reversed"] });
  const loan = await loadLoan(loanId, actor);
  const repayment = loan.repayments.find((entry) => entry._id === idOf(repaymentId));
  if (!repayment) throw new NotFoundError("Repayment");
  if (repayment.status === "reversed") return (await loanViews([loan], actor))[0]!;
  const reversed = await withTransaction("accounting.loan_repayment.reverse", async (tx) => {
    const [row] = await tx
      .update(loanRepayments)
      .set({ status: "reversed", reversedAt: new Date(), ...actorColumns("reversedBy", actor), reversalReason: reason })
      .where(and(eq(loanRepayments._id, repayment._id), eq(loanRepayments.loanId, loan._id), eq(loanRepayments.status, "posted")))
      .returning({ id: loanRepayments._id });
    if (!row) return false;
    await tx
      .update(loans)
      .set({
        repaidPrincipal: sql`${loans.repaidPrincipal} - ${repayment.principal}`,
        interestPaid: sql`${loans.interestPaid} - ${repayment.interest}`,
      })
      .where(eq(loans._id, loan._id));
    return true;
  });
  const saved = reversed ? await loanWhere(eq(loans._id, loan._id)) : null;
  if (!saved) throw new ConflictError("This repayment was reversed meanwhile");
  // accounting: loan (the repayment's mirror, dated now)
  await postLoanSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "loan",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { repayment: repayment.seq, status: "posted" }, after: { repayment: repayment.seq, status: "reversed" }, summary: `Reversed repayment ${repayment.seq} of ${saved.number}: ${reason}` },
  });
  return (await loanViews([saved], actor))[0]!;
}

export async function reverseLoan(id: string, input: { reason: string }, actor: AccountingActor): Promise<LoanView> {
  assertCanReverse(actor, "loans");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why it is reversed"] });
  const loan = await loadLoan(id, actor);
  if (loan.status === "reversed") return (await loanViews([loan], actor))[0]!;
  if (loan.repayments.some((repayment) => repayment.status === "posted")) throw new ConflictError("Reverse the repayments on this loan first");
  const [row] = await getDb()
    .update(loans)
    .set({ status: "reversed", reversedAt: new Date(), ...actorColumns("reversedBy", actor), reversalReason: reason })
    .where(
      and(
        eq(loans._id, loan._id),
        eq(loans.status, "posted"),
        sql`not exists (select 1 from ${loanRepayments} where ${loanRepayments.loanId} = ${loans._id} and ${loanRepayments.status} = 'posted')`,
      ),
    )
    .returning({ id: loans._id });
  const saved = row ? await loanWhere(eq(loans._id, loan._id)) : null;
  if (!saved) throw new ConflictError("This loan changed meanwhile: reload it");
  // accounting: loan (received, reversed: its mirror, dated now)
  await postLoanSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "loan",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: "posted" }, after: { status: "reversed" }, summary: `Reversed ${saved.number}: ${reason}` },
  });
  return (await loanViews([saved], actor))[0]!;
}

// ---------------------------------------------------------------------------
// The page's form
// ---------------------------------------------------------------------------

/** What the forms offer: the viewer's branches, the money accounts they may use, today and the last closed day. */
export async function ownerLoansFormOptions(viewer: AccountingViewer, now = new Date()): Promise<OwnerLoansFormOptions> {
  const { timezone } = await accountingContext();
  const [branches, moneyAccounts, closedThrough] = await Promise.all([visibleBranches(viewer.scope), moneyAccountOptions({ scope: viewer.scope }), getClosedThrough()]);
  return {
    branches: branches.map((branch) => ({ id: branch._id, name: branch.name })),
    moneyAccounts,
    branchRequired: viewer.scope.locationIds !== null,
    today: businessDay(now, timezone),
    closedThrough: closedThrough ? businessDay(closedThrough, timezone) : null,
  };
}
