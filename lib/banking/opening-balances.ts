import "server-only";

import { and, desc, eq, inArray, type SQL } from "drizzle-orm";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { audit } from "@/lib/audit";
import { getDb } from "@/lib/pg/client";
import { ledgerAccounts, openingBalances } from "@/lib/pg/schema";
import { actorValues, idOf, idOrNull } from "@/lib/accounting/books-db";
import { accountRecordOf, openingBalanceRecordOf, type AccountRecord, type OpeningBalanceRecord } from "@/lib/accounting/books-records";
import { businessDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { assertWholeBusiness } from "@/lib/accounting/accounting-actor";
import { SUB_LEDGER_KEYS } from "@/lib/accounting/manual-journal";
import { cashBranchOf } from "@/lib/accounting/money-accounts";
import { MONEY_ACCOUNT_SUBTYPES } from "@/lib/accounting/money-methods";
import { postOpeningBalanceSafely } from "@/lib/accounting/post-events";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import { accountLabels, dayStartOf, isDuplicateKey, labelOf, locationNames, OBJECT_ID, requireOpenBranch, type AccountLabel } from "@/lib/accounting/money-docs";
import type { BankingActor, BankingViewer } from "@/lib/banking/fund-transfers";
import { nextDocumentNumberFor } from "@/lib/settings/document-numbers";

/**
 * Opening balances (G2): what an account held on the day the business
 * started keeping its books here, against `opening_balance_equity` — cash in
 * a branch's safe, the bank, a loan, fixed assets, the owner's capital.
 *
 * Balance-sheet accounts only (an income or an expense has no opening), and
 * never an account a sub-ledger keeps (customers' dues, suppliers'
 * payables, stock, gift cards, points, store credit, advances: their
 * documents are the figure — a customer's or supplier's opening is an
 * opening due (lib/accounting/opening-dues.ts), stock's I1's opening stock
 * import, store credit's M3's `opening_balance` lot). Never edited;
 * reversed and entered again.
 *
 * A cash or bank account opens once (Money review gap 5): a second live
 * opening would add to the first, and the drawer or the bank statement holds
 * one figure. It is refused (409 `OPENING_EXISTS`, the standing one in
 * `details.existing`) until the first is reversed; a unique key held while
 * it is live (`liveAccountKey`) closes the race. A loan, fixed assets or
 * capital may still be opened in parts.
 *
 * Who: `accounting.journal`, for the whole business (an opening changes
 * every branch's books; G1's rule for the chart and period close).
 */

/** Gap 5: the opening already standing on a cash or bank account, for the form to link to. */
export interface OpeningExistsDetails {
  id: string;
  number: string;
  day: string;
  amount: number;
  currency: string;
  account: { id: string; code: string; name: string; systemKey: SystemAccountKey | null };
}

/** A second live opening on a cash or bank account: 409 `OPENING_EXISTS`, the standing one in `details.existing`. */
export class OpeningExistsError extends ConflictError {
  constructor(readonly existing: OpeningExistsDetails) {
    super(
      `Account ${existing.account.code} ${existing.account.name} already has an opening balance (${existing.number}, ${existing.day}, ${existing.amount} ${existing.currency}). Reverse it first to enter another.`,
      { existing },
    );
    this.code = "OPENING_EXISTS";
  }
}

const isMoneyAccount = (account: Pick<AccountRecord, "subtype">) => (MONEY_ACCOUNT_SUBTYPES as readonly string[]).includes(account.subtype);

async function openingWhere(where: SQL): Promise<OpeningBalanceRecord | null> {
  const [row] = await getDb().select().from(openingBalances).where(where).orderBy(desc(openingBalances.day), desc(openingBalances._id)).limit(1);
  return row ? openingBalanceRecordOf(row) : null;
}

/** The live opening of an account, newest first, as the 409 names it; null when none stands. */
async function standingOpening(account: Pick<AccountRecord, "_id" | "code" | "name" | "systemKey">): Promise<OpeningExistsDetails | null> {
  const doc = await openingWhere(and(eq(openingBalances.accountId, account._id), eq(openingBalances.status, "posted"))!);
  if (!doc) return null;
  return {
    id: doc._id,
    number: doc.number,
    day: doc.day,
    amount: doc.amount,
    currency: doc.currency,
    account: { id: account._id, code: account.code, name: account.name, systemKey: account.systemKey ?? null },
  };
}

export interface OpeningBalanceView {
  id: string;
  number: string;
  day: string;
  account: AccountLabel & { type: string };
  amount: number;
  currency: string;
  location: { id: string; name: string } | null;
  note: string | null;
  status: "posted" | "reversed";
  reversedAt: string | null;
  reversalReason: string | null;
  createdBy: string | null;
  createdAt: string;
}

const NOT_OPENED: ReadonlySet<SystemAccountKey> = new Set<SystemAccountKey>([...SUB_LEDGER_KEYS, "opening_balance_equity"]);

async function viewsOf(docs: OpeningBalanceRecord[]): Promise<OpeningBalanceView[]> {
  const accountIds = [...new Set(docs.map((doc) => doc.accountId))];
  const [names, accounts, types] = await Promise.all([
    locationNames(docs.map((doc) => doc.locationId)),
    accountLabels(accountIds),
    accountIds.length
      ? getDb().select({ _id: ledgerAccounts._id, type: ledgerAccounts.type }).from(ledgerAccounts).where(inArray(ledgerAccounts._id, accountIds))
      : Promise.resolve([]),
  ]);
  const typeOf = new Map(types.map((row) => [row._id, row.type]));
  return docs.map((doc) => ({
    id: doc._id,
    number: doc.number,
    day: doc.day,
    account: { ...labelOf(accounts, doc.accountId), type: typeOf.get(doc.accountId) ?? "" },
    amount: doc.amount,
    currency: doc.currency,
    location: doc.locationId ? { id: doc.locationId, name: names.get(doc.locationId) ?? "" } : null,
    note: doc.note ?? null,
    status: doc.status,
    reversedAt: doc.reversedAt ? doc.reversedAt.toISOString() : null,
    reversalReason: doc.reversalReason ?? null,
    createdBy: doc.createdBy?.name ?? null,
    createdAt: doc.createdAt.toISOString(),
  }));
}

function assertCanWrite(actor: BankingActor): void {
  if (!hasPermission(actor.permissions, "accounting.journal")) throw new AuthorizationError("You cannot enter opening balances");
  assertWholeBusiness(actor, "enter opening balances");
}

export interface CreateOpeningBalanceInput {
  accountId: string;
  /** On the account's normal side; below zero for the other (an overdrawn bank). */
  amount: number;
  day: string;
  locationId?: string | null;
  note?: string | null;
  requestKey?: string;
}

export async function createOpeningBalance(input: CreateOpeningBalanceInput, actor: BankingActor): Promise<OpeningBalanceView> {
  assertCanWrite(actor);
  if (input.requestKey) {
    const existing = await openingWhere(eq(openingBalances.requestKey, input.requestKey));
    if (existing) return (await viewsOf([existing]))[0]!;
  }
  const ctx = await accountingContext();
  const date = dayStartOf(input.day, ctx.timezone, businessDay(new Date(), ctx.timezone));
  const amount = quantizeToCurrency(Number(input.amount), ctx.currency);
  if (amount === 0 || !Number.isFinite(amount)) throw new ValidationError({ amount: ["Enter the balance"] });
  const [accountRow] = OBJECT_ID.test(input.accountId)
    ? await getDb().select().from(ledgerAccounts).where(eq(ledgerAccounts._id, idOf(input.accountId))).limit(1)
    : [];
  const account = accountRow ? accountRecordOf(accountRow) : null;
  if (!account) throw new ValidationError({ accountId: ["Choose an account"] });
  if (account.isActive === false) throw new ValidationError({ accountId: [`Account ${account.code} is deactivated`] });
  if (!["asset", "liability", "equity"].includes(account.type)) {
    throw new ValidationError({ accountId: ["Only an asset, a liability or equity has an opening balance"] });
  }
  if (account.systemKey && NOT_OPENED.has(account.systemKey)) {
    throw new ValidationError({ accountId: [`${account.name} follows its own documents: open it there, not here`] });
  }
  // Gap 5: a cash or bank account opens once; the standing one is reversed first.
  const money = isMoneyAccount(account);
  if (money) {
    const standing = await standingOpening(account);
    if (standing) throw new OpeningExistsError(standing);
  }
  const locationId = input.locationId || null;
  if (locationId) await requireOpenBranch(locationId);
  // A branch's cash opens at its own branch, whichever branch the opening names (G1).
  const accountLocationId = await cashBranchOf(account);
  const number = await nextDocumentNumberFor("openingBalance", { seedFrom: { column: openingBalances.number } });
  let saved: OpeningBalanceRecord;
  try {
    const createdBy = actorValues(actor);
    const [row] = await getDb()
      .insert(openingBalances)
      .values({
        number,
        day: input.day,
        date,
        accountId: account._id,
        amount,
        currency: ctx.currency,
        locationId: idOrNull(locationId),
        accountLocationId: accountLocationId ?? null,
        note: input.note?.trim() || null,
        status: "posted",
        liveAccountKey: money ? account._id : null,
        createdByUserId: createdBy.userId,
        createdByName: createdBy.name,
        requestKey: input.requestKey ?? null,
      })
      .returning();
    saved = openingBalanceRecordOf(row!);
  } catch (error) {
    if (input.requestKey && isDuplicateKey(error)) {
      const winner = await openingWhere(eq(openingBalances.requestKey, input.requestKey));
      if (winner) return (await viewsOf([winner]))[0]!;
    }
    // Gap 5: another save opened the same account between the check and the insert.
    if (money && isDuplicateKey(error)) {
      const standing = await standingOpening(account);
      if (standing) throw new OpeningExistsError(standing);
    }
    throw error;
  }
  // accounting: opening_balance (the account on its normal side / opening_balance_equity)
  await postOpeningBalanceSafely(saved._id);
  await audit(actor.audit, {
    action: "CREATE",
    resource: "openingBalance",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { summary: `Opening balance of ${account.code} ${account.name}: ${amount} ${ctx.currency} on ${input.day}` },
  });
  return (await viewsOf([saved]))[0]!;
}

export async function reverseOpeningBalance(id: string, input: { reason: string }, actor: BankingActor): Promise<OpeningBalanceView> {
  assertCanWrite(actor);
  const reason = String(input.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the opening balance is reversed"] });
  const current = OBJECT_ID.test(id) ? await openingWhere(eq(openingBalances._id, idOf(id))) : null;
  if (!current) throw new NotFoundError("Opening balance");
  if (current.status === "reversed") return (await viewsOf([current]))[0]!;
  const reversedBy = actorValues(actor);
  const [row] = await getDb()
    .update(openingBalances)
    // Gap 5: the account's key goes with it, so the right opening can be entered.
    .set({ status: "reversed", reversedAt: new Date(), reversedByUserId: reversedBy.userId, reversedByName: reversedBy.name, reversalReason: reason, liveAccountKey: null })
    .where(and(eq(openingBalances._id, current._id), eq(openingBalances.status, "posted")))
    .returning();
  if (!row) throw new ConflictError("This opening balance was reversed meanwhile");
  const saved = openingBalanceRecordOf(row);
  // accounting: opening_balance (reversed, dated with the opening itself)
  await postOpeningBalanceSafely(saved._id);
  await audit(actor.audit, {
    action: "STATUS_CHANGE",
    resource: "openingBalance",
    resourceId: saved._id,
    resourceName: saved.number,
    changes: { before: { status: "posted" }, after: { status: "reversed" }, summary: `Reversed ${saved.number}: ${reason}` },
  });
  return (await viewsOf([saved]))[0]!;
}

/** Every opening balance, newest first (whole-business screen; a branch-limited viewer sees none). */
export async function listOpeningBalances(viewer: BankingViewer): Promise<OpeningBalanceView[]> {
  if (viewer.scope.locationIds !== null) return [];
  const rows = await getDb().select().from(openingBalances).orderBy(desc(openingBalances.day), desc(openingBalances._id)).limit(500);
  return viewsOf(rows.map(openingBalanceRecordOf));
}
