import "server-only";

import { and, count, desc, eq, or, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { containsText } from "@/lib/access/pg-helpers";
import { hasPermission } from "@/lib/access/permissions";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { audit, type AuditContext } from "@/lib/audit";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { fundTransfers } from "@/lib/pg/schema";
import { actorValues, idOf, idOrNull } from "@/lib/accounting/books-db";
import { fundTransferRecordOf, type FundTransferRecord } from "@/lib/accounting/books-records";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { checkCashCovers } from "@/lib/accounting/cash-guard";
import { postFundTransferSafely } from "@/lib/accounting/post-events";
import { cashBranchOf, requireMoneyAccount } from "@/lib/accounting/money-accounts";
import {
  accountLabels,
  labelOf,
  type AccountLabel,
  branchCondition,
  documentInstant,
  isDuplicateKey,
  locationNames,
  OBJECT_ID,
  requireOpenBranch,
} from "@/lib/accounting/money-docs";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";

/**
 * Fund transfers (G2): money moved between two of the business's money
 * accounts — a branch's cash banked, a till's cash taken out
 * (`cash_in_transit`) put into the bank, the bank topping up a branch's cash.
 * Dr the account it went to / Cr the one it left, on the branch it was done
 * at. Never edited; a mistake is reversed (dated now) and entered again.
 *
 * Who: `accounting.transfers` to move; `accounting.reverse` to reverse
 * (Money review gap 1, the owner's separation of duties: a manager banks the
 * day's cash, an accountant undoes a mistake). Scope: a person limited to
 * some branches names one of them.
 */

/** Money review gap 1: who may reverse a transfer. */
export const TRANSFER_REVERSE_PERMISSION = "accounting.reverse";

export interface BankingActor {
  userId: string;
  name: string;
  scope: LocationScope;
  permissions: readonly string[];
  audit: AuditContext;
}

export type BankingViewer = Omit<BankingActor, "audit">;

export interface FundTransferView {
  id: string;
  number: string;
  transferredAt: string;
  from: AccountLabel;
  to: AccountLabel;
  amount: number;
  currency: string;
  location: { id: string; name: string } | null;
  reference: string | null;
  note: string | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversedBy: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  /**
   * `reverse`: this viewer may reverse it. `reverseNeedsRight`: a posted
   * transfer the viewer could otherwise reach but may not undo without
   * `accounting.reverse` (Money review gap 1): the screen says why.
   */
  can: { reverse: boolean; reverseNeedsRight: boolean };
}

async function viewsOf(docs: FundTransferRecord[], viewer: Pick<BankingViewer, "permissions" | "scope">): Promise<FundTransferView[]> {
  const [names, accounts] = await Promise.all([
    locationNames(docs.map((doc) => doc.locationId)),
    accountLabels(docs.flatMap((doc) => [doc.fromAccountId, doc.toAccountId])),
  ]);
  const label = (id: unknown) => labelOf(accounts, id);
  const mayReverse = hasPermission(viewer.permissions, TRANSFER_REVERSE_PERMISSION);
  const mayMove = hasPermission(viewer.permissions, "accounting.transfers");
  return docs.map((doc) => ({
    id: doc._id,
    number: doc.number,
    transferredAt: doc.transferredAt.toISOString(),
    from: label(doc.fromAccountId),
    to: label(doc.toAccountId),
    amount: doc.amount,
    currency: doc.currency,
    location: doc.locationId ? { id: doc.locationId, name: names.get(doc.locationId) ?? "" } : null,
    reference: doc.reference ?? null,
    note: doc.note ?? null,
    status: doc.status,
    reversedAt: doc.reversedAt ? doc.reversedAt.toISOString() : null,
    reversedBy: doc.reversedBy?.name ?? null,
    reversalReason: doc.reversalReason ?? null,
    createdBy: doc.createdBy?.name ?? null,
    can: {
      reverse: doc.status === "posted" && mayReverse && visible(doc, viewer.scope),
      reverseNeedsRight: doc.status === "posted" && !mayReverse && mayMove && visible(doc, viewer.scope),
    },
  }));
}

function visible(doc: Pick<FundTransferRecord, "locationId">, scope: LocationScope): boolean {
  if (scope.locationIds === null) return true;
  return Boolean(doc.locationId) && canAccessLocation(scope, String(doc.locationId));
}

async function transferWhere(where: SQL): Promise<FundTransferRecord | null> {
  const [row] = await getDb().select().from(fundTransfers).where(where).limit(1);
  return row ? fundTransferRecordOf(row) : null;
}

async function load(id: string, viewer: Pick<BankingViewer, "scope">): Promise<FundTransferRecord> {
  if (!OBJECT_ID.test(id)) throw new NotFoundError("Transfer");
  const doc = await transferWhere(eq(fundTransfers._id, idOf(id)));
  if (!doc || !visible(doc, viewer.scope)) throw new NotFoundError("Transfer");
  return doc;
}

export interface CreateFundTransferInput {
  fromAccountId: string;
  toAccountId: string;
  amount: number;
  /** The business day it moved; none = now. */
  day?: string | null;
  locationId?: string | null;
  reference?: string | null;
  note?: string | null;
  /** Out of a cash account the books say is short: move it anyway (`accounting.journal`). */
  allowOverdraw?: boolean;
  requestKey?: string;
}

export async function createFundTransfer(input: CreateFundTransferInput, actor: BankingActor): Promise<FundTransferView> {
  if (!hasPermission(actor.permissions, "accounting.transfers")) throw new AuthorizationError("You cannot move money between accounts");
  if (input.requestKey) {
    const existing = await transferWhere(eq(fundTransfers.requestKey, input.requestKey));
    if (existing) return (await viewsOf([existing], actor))[0]!;
  }
  const locationId = input.locationId || null;
  if (actor.scope.locationIds !== null) {
    if (!locationId) throw new ValidationError({ locationId: ["Choose one of your branches"] });
    if (!canAccessLocation(actor.scope, locationId)) throw new AuthorizationError("You can only move money at a branch you work at");
  }
  const ctx = await accountingContext();
  const amount = quantizeToCurrency(Number(input.amount), ctx.currency);
  if (!(amount > 0)) throw new ValidationError({ amount: ["A transfer moves something"] });
  const { date } = documentInstant(input.day, ctx.timezone);
  const [from, to] = await Promise.all([
    requireMoneyAccount(input.fromAccountId, { scope: actor.scope, withTransit: true, field: "fromAccountId" }),
    requireMoneyAccount(input.toAccountId, { scope: actor.scope, withTransit: true, field: "toAccountId" }),
    locationId ? requireOpenBranch(locationId) : null,
  ]);
  // By the accounts found, not the ids as typed (one id in two letter cases is one account).
  if (from._id === to._id) throw new ValidationError({ toAccountId: ["Choose two different accounts"] });
  // Each side of the journal sits at the branch whose cash it is (a bank: the transfer's own branch).
  const [fromBranch, toBranch] = await Promise.all([cashBranchOf(from), cashBranchOf(to)]);
  // G2: a cash account gives only what it holds.
  const cash = await checkCashCovers(from, amount, { permissions: actor.permissions, currency: ctx.currency, allowOverdraw: input.allowOverdraw });
  const number = await nextDocumentNumberFor("fundTransfer", { seedFrom: { column: fundTransfers.number }, locationId: locationId });
  let saved: FundTransferRecord;
  try {
    const createdBy = actorValues(actor);
    const [row] = await getDb()
      .insert(fundTransfers)
      .values({
        number,
        transferredAt: date,
        fromAccountId: from._id,
        toAccountId: to._id,
        amount,
        currency: ctx.currency,
        locationId: idOrNull(locationId),
        fromLocationId: fromBranch ?? null,
        toLocationId: toBranch ?? null,
        reference: input.reference?.trim() || null,
        note: input.note?.trim() || null,
        status: "posted",
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        requestKey: input.requestKey ?? null,
      })
      .returning();
    saved = fundTransferRecordOf(row!);
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await transferWhere(eq(fundTransfers.requestKey, input.requestKey));
      if (winner) return (await viewsOf([winner], actor))[0]!;
    }
    throw error;
  }
  // accounting: fund_transfer (Dr to / Cr from)
  await postFundTransferSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "fundTransfer",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: {
      summary: `Moved ${amount} ${ctx.currency} from ${from.code} ${from.name} to ${to.code} ${to.name} (${saved.number})${
        cash ? `; recorded anyway, the cash below zero by ${cash.overdrawn} ${ctx.currency}` : ""
      }`,
      ...(cash ? { after: { overdrawn: cash.overdrawn } } : {}),
    },
  });
  return (await viewsOf([saved], actor))[0]!;
}

export async function reverseFundTransfer(id: string, input: { reason: string }, actor: BankingActor): Promise<FundTransferView> {
  // Gap 1: undoing a transfer is a reversal, kept apart from moving money.
  if (!hasPermission(actor.permissions, TRANSFER_REVERSE_PERMISSION)) throw new AuthorizationError("Only someone who can reverse entries may reverse a transfer");
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the transfer is reversed"] });
  const current = await load(id, actor);
  if (current.status === "reversed") return (await viewsOf([current], actor))[0]!;
  const reversedBy = actorValues(actor);
  const [row] = await getDb()
    .update(fundTransfers)
    .set({ status: "reversed", reversedAt: new Date(), reversedByUserId: reversedBy.userId, reversedByName: reversedBy.name, reversalReason: reason })
    .where(and(eq(fundTransfers._id, current._id), eq(fundTransfers.status, "posted")))
    .returning();
  if (!row) throw new ConflictError("This transfer was reversed meanwhile");
  const saved = fundTransferRecordOf(row);
  // accounting: fund_transfer (reversed: its mirror, dated now)
  await postFundTransferSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "fundTransfer",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: "posted" }, after: { status: "reversed" }, summary: `Reversed ${saved.number}: ${reason}` },
  });
  return (await viewsOf([saved], actor))[0]!;
}

export async function getFundTransfer(id: string, viewer: BankingViewer): Promise<FundTransferView> {
  return (await viewsOf([await load(id, viewer)], viewer))[0]!;
}

export interface FundTransferListQuery {
  page: number;
  limit: number;
  search?: string;
  accountId?: string;
  location?: string;
  status?: "posted" | "reversed";
}

export async function listFundTransfers(query: FundTransferListQuery, viewer: BankingViewer): Promise<ListResult<FundTransferView>> {
  const conditions: Array<SQL | undefined> = [branchCondition(viewer.scope, query.location, fundTransfers.locationId)];
  if (query.status) conditions.push(eq(fundTransfers.status, query.status));
  if (query.accountId && OBJECT_ID.test(query.accountId)) {
    const id = idOf(query.accountId);
    conditions.push(or(eq(fundTransfers.fromAccountId, id), eq(fundTransfers.toAccountId, id)));
  }
  if (query.search) {
    conditions.push(or(containsText(fundTransfers.number, query.search), containsText(fundTransfers.reference, query.search), containsText(fundTransfers.note, query.search)));
  }
  const where = and(...conditions);
  const db = getDb();
  const [rows, [{ total }]] = await Promise.all([
    db
      .select()
      .from(fundTransfers)
      .where(where)
      .orderBy(desc(fundTransfers.transferredAt), desc(fundTransfers._id))
      .offset((query.page - 1) * query.limit)
      .limit(query.limit),
    db.select({ total: count() }).from(fundTransfers).where(where),
  ]);
  return listResult(await viewsOf(rows.map(fundTransferRecordOf), viewer), query.page, query.limit, total);
}
