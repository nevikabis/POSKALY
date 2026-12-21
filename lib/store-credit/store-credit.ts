import "server-only";

import { and, desc, eq, gt, gte, inArray, isNull, lte, not, or, sql, type SQL } from "drizzle-orm";
import { isUniqueViolation } from "@/lib/access/pg-helpers";
import { postStoreCreditSafely } from "@/lib/accounting/post-events";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { currencyPriceScale } from "@/lib/intl/money";
import { readPartyDefaults } from "@/lib/parties/party-settings";
import { executorOf, inPartyTransaction, type InTx } from "@/lib/parties/party-store";
import { checkStoreCreditFields } from "@/lib/parties/party-validation";
import { getDb } from "@/lib/pg/client";
import { parseNumericOrNull } from "@/lib/pg/numeric";
import {
  customers,
  storeCreditAccounts,
  storeCreditTransactions,
  type StoreCreditRedeemStatus,
  type StoreCreditSource,
  type StoreCreditTransactionType,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { creditMoney, planSpend } from "@/lib/store-credit/store-credit-rules";

/**
 * Store credit (main-app's R8, re-homed on the Customer): giving it, holding
 * and spending it, giving holds back, letting lots expire.
 *
 * Every change is a row with an idempotency key, so a retry of the same
 * refund or sale writes nothing twice. Credit is given as lots; a spend takes
 * from the lot that expires first, each lot moving only by a conditional
 * update (`remaining >= take`), added and rounded to the currency in one
 * write so no residue refuses an exact take — no lot goes below nothing, and two tills
 * cannot spend the same credit. The account's `balance` and the customer's
 * `balance_store_credit` are caches of what the live lots hold, refreshed in
 * the same transaction as every change.
 *
 * Every write runs in a transaction: the caller's, when it passes `tx`
 * (L1's tender settling inside T1's sale), else one of its own.
 *
 * The till's flow (L1, PLAN §4.3-ক): `holdStoreCredit` while the cashier
 * takes payment, then `settleStoreCreditHold` INSIDE the sale's transaction —
 * if it answers false the hold is gone and the sale must not complete — or
 * `releaseStoreCreditHold` when the sale is abandoned. A hold nobody settled
 * goes back by itself after `heldUntil` (`releaseStaleStoreCreditHolds`, the
 * store-credit cron job). A sale paid in one step can `spendStoreCredit`
 * inside its transaction instead.
 *
 * Accounting (G1, D-E20) posts at the lines marked `// accounting:`.
 */

/** A record's id: a string, or a value that writes one with `toHexString()`. */
type IdLike = string | { toHexString(): string };

/** Sources a lot is given from; the rest move money out. */
export type StoreCreditIssueSource = Extract<
  StoreCreditSource,
  "return_refund" | "sale_reversal" | "goodwill" | "opening_balance" | "gift_card_transfer" | "exchange_credit"
>;

export interface StoreCreditActor {
  id: string;
  name?: string;
}

export interface StoreCreditRow {
  id: string;
  type: StoreCreditTransactionType;
  amount: number;
  /** A lot's rest (issue rows). */
  remaining: number | null;
  expiresAt: string | null;
  status: StoreCreditRedeemStatus | null;
  source: StoreCreditSource;
  saleId: string | null;
  returnId: string | null;
  note: string;
  createdByName: string;
  createdAt: string;
}

/** How long a till's hold stands with no sale settling it. */
export const STORE_CREDIT_HOLD_MINUTES = 15;

type TxRow = typeof storeCreditTransactions.$inferSelect;

const toId = (value: IdLike, what = "customer"): string => {
  const id = String(value);
  if (!isValidId(id)) throw new ValidationError(`Invalid ${what} for store credit`);
  return id.toLowerCase();
};

const optionalId = (value: IdLike | null | undefined): string | null =>
  value && isValidId(String(value)) ? String(value).toLowerCase() : null;

const IDEMPOTENCY_KEY = "store_credit_transactions_idempotency_key_key";

/** A lot that can still be spent: something left, and not expired. */
const liveLot = (now: Date): SQL =>
  and(
    eq(storeCreditTransactions.type, "issue"),
    gt(storeCreditTransactions.remaining, 0),
    or(isNull(storeCreditTransactions.expiresAt), gt(storeCreditTransactions.expiresAt, now)),
  )!;

/** `remaining + amount`, rounded to the currency in the same write (Mongo's `roundedIncrements`). */
const remainingPlus = (amount: number, currency: string): SQL =>
  sql`round(${storeCreditTransactions.remaining} + ${amount}::numeric, ${currencyPriceScale(currency)}::int)`;

export function toStoreCreditRow(row: TxRow): StoreCreditRow {
  return {
    id: row._id,
    type: row.type,
    amount: Number(row.amount),
    remaining: row.type === "issue" ? Number(row.remaining ?? 0) : null,
    expiresAt: row.expiresAt ? new Date(row.expiresAt).toISOString() : null,
    status: row.status ?? null,
    source: row.source,
    saleId: row.saleId ?? null,
    returnId: row.returnId ?? null,
    note: row.note ?? "",
    createdByName: row.createdByName ?? "",
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/** Whether the caller runs this inside a unit of work of its own. */
const inCallersUnit = (options: InTx): boolean => Boolean(options.tx);

async function currencyOf(value: string | undefined): Promise<string> {
  const currency = String(value || (await readPartyDefaults()).currency).trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new ValidationError("Store credit needs a currency");
  return currency;
}

async function findByKey(key: string, executor: Executor): Promise<TxRow | null> {
  const [row] = await executor.select().from(storeCreditTransactions).where(eq(storeCreditTransactions.idempotencyKey, key)).limit(1);
  return row ?? null;
}

/** The customer's account in `currency`, opened on first use. */
async function accountFor(customerId: string, currency: string, tx: Tx): Promise<{ _id: string }> {
  const now = new Date();
  await tx
    .insert(storeCreditAccounts)
    .values({ customerId, currency, balance: 0, createdAt: now, updatedAt: now })
    .onConflictDoNothing({ target: [storeCreditAccounts.customerId, storeCreditAccounts.currency] });
  const [account] = await tx
    .select({ _id: storeCreditAccounts._id })
    .from(storeCreditAccounts)
    .where(and(eq(storeCreditAccounts.customerId, customerId), eq(storeCreditAccounts.currency, currency)))
    .limit(1);
  if (!account) throw new Error("Store credit account could not be opened");
  return account;
}

async function assertCustomer(customerId: string, executor: Executor): Promise<void> {
  const [customer] = await executor.select({ _id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
  if (!customer) throw new NotFoundError("Customer");
}

/** What the customer's live lots in `currency` hold now. */
async function liveBalance(customerId: string, currency: string, now: Date, executor: Executor): Promise<number> {
  const [row] = await executor
    .select({ balance: sql<string | null>`sum(${storeCreditTransactions.remaining})` })
    .from(storeCreditTransactions)
    .where(and(eq(storeCreditTransactions.customerId, customerId), eq(storeCreditTransactions.currency, currency), liveLot(now)));
  return creditMoney(parseNumericOrNull(row?.balance) ?? 0, currency);
}

/** A new row's values through the schema's setters and validators, with its timestamps. */
function newRow(values: typeof storeCreditTransactions.$inferInsert): typeof storeCreditTransactions.$inferInsert {
  const fields: Record<string, unknown> = { ...values };
  for (const key of ["note", "createdBy", "createdByName"] as const) if (fields[key] === null) delete fields[key];
  checkStoreCreditFields(fields);
  const now = new Date();
  return {
    ...values,
    currency: fields.currency as string,
    idempotencyKey: fields.idempotencyKey as string,
    note: (fields.note as string | undefined) ?? null,
    createdBy: (fields.createdBy as string | undefined) ?? null,
    createdByName: (fields.createdByName as string | undefined) ?? null,
    createdAt: now,
    updatedAt: now,
  };
}

/**
 * Bring the caches (the account's balance, the customer's
 * `balance_store_credit`) up to what the live lots hold.
 */
export async function refreshStoreCreditBalance(
  customerIdValue: IdLike,
  currencyValue: string,
  options: InTx & { now?: Date } = {},
): Promise<number> {
  const customerId = toId(customerIdValue);
  const currency = currencyValue.trim().toUpperCase();
  const now = options.now ?? new Date();
  const executor = executorOf(options);
  const balance = await liveBalance(customerId, currency, now, executor);
  const stamp = new Date();
  await executor
    .insert(storeCreditAccounts)
    .values({ customerId, currency, balance, createdAt: stamp, updatedAt: stamp })
    .onConflictDoUpdate({
      target: [storeCreditAccounts.customerId, storeCreditAccounts.currency],
      set: { balance, updatedAt: stamp },
    });
  await executor.update(customers).set({ balanceStoreCredit: balance }).where(eq(customers._id, customerId));
  return balance;
}

/**
 * Give a customer store credit: one lot, expiring when given a date, else
 * never. Idempotent on `idempotencyKey` — the same refund retried gives
 * nothing more. L1's till return calls it (`return_refund`), G2's refunds
 * (`sale_reversal`, `return_refund`), the back office's goodwill credit, and
 * G2's opening balances.
 */
export async function issueStoreCredit(
  params: {
    customerId: IdLike;
    amount: number;
    currency?: string;
    expiresAt?: Date | null;
    source: StoreCreditIssueSource;
    saleId?: IdLike | null;
    returnId?: IdLike | null;
    locationId?: IdLike | null;
    note?: string;
    actor?: StoreCreditActor | null;
    idempotencyKey: string;
    now?: Date;
  } & InTx,
): Promise<StoreCreditRow> {
  const customerId = toId(params.customerId);
  const currency = await currencyOf(params.currency);
  const amount = creditMoney(params.amount, currency);
  if (!(amount > 0)) throw new ValidationError("Store credit must be more than 0");
  const now = params.now ?? new Date();
  if (params.expiresAt && new Date(params.expiresAt).getTime() <= now.getTime()) {
    throw new ValidationError("Store credit cannot expire in the past");
  }
  const key = requireKey(params.idempotencyKey);

  const run = async (tx: Tx): Promise<StoreCreditRow> => {
    const existing = await findByKey(key, tx);
    if (existing) return toStoreCreditRow(existing);
    await assertCustomer(customerId, tx);
    const account = await accountFor(customerId, currency, tx);
    const [lot] = await tx
      .insert(storeCreditTransactions)
      .values(
        newRow({
          accountId: account._id,
          customerId,
          currency,
          type: "issue",
          amount,
          remaining: amount,
          expiresAt: params.expiresAt ?? null,
          source: params.source,
          saleId: optionalId(params.saleId),
          returnId: optionalId(params.returnId),
          locationId: optionalId(params.locationId),
          note: params.note?.trim() || null,
          createdBy: params.actor?.id ?? null,
          createdByName: params.actor?.name ?? null,
          idempotencyKey: key,
        }),
      )
      .returning();
    // accounting: store_credit_issue (Dr the refund's or goodwill's side / Cr store_credit_payable)
    // G1: given by hand, it posts below once committed; inside a caller's transaction (a return,
    // a void, a voided gift card) that document's journal carries it.
    await refreshStoreCreditBalance(customerId, currency, { tx, now });
    return toStoreCreditRow(lot!);
  };

  const row = await withDuplicateRecovery(key, () => inPartyTransaction("store-credit.issue", params, run));
  if (!inCallersUnit(params)) await postStoreCreditSafely(row.id);
  return row;
}

function requireKey(value: string): string {
  const key = String(value ?? "").trim();
  if (!key || key.length > 200) throw new ValidationError("Store credit needs an idempotency key");
  return key;
}

/** Two writes of the same key that raced: the one that won is the answer. */
async function withDuplicateRecovery(key: string, work: () => Promise<StoreCreditRow>): Promise<StoreCreditRow> {
  try {
    return await work();
  } catch (error) {
    if (isUniqueViolation(error, IDEMPOTENCY_KEY)) {
      const row = await findByKey(key, getDb());
      if (row) return toStoreCreditRow(row);
    }
    throw error;
  }
}

/**
 * Take `amount` from a customer's live lots, soonest-expiring first, and
 * record it as one redeem row. Every take is a conditional update; if the
 * lots cannot cover the amount the transaction is undone and nothing is
 * taken ("There isn't enough store credit").
 */
async function redeem(params: {
  customerId: string;
  currency: string;
  amount: number;
  status: StoreCreditRedeemStatus;
  source: "sale" | "adjustment";
  saleId?: string;
  locationId?: string | null;
  heldUntil?: Date;
  note?: string;
  actor?: StoreCreditActor | null;
  key: string;
  now: Date;
  tx: Tx;
}): Promise<StoreCreditRow> {
  const { tx, currency, now } = params;
  const existing = await findByKey(params.key, tx);
  if (existing) return toStoreCreditRow(existing);
  await assertCustomer(params.customerId, tx);

  const lots = (
    await tx
      .select({
        _id: storeCreditTransactions._id,
        remaining: storeCreditTransactions.remaining,
        expiresAt: storeCreditTransactions.expiresAt,
        createdAt: storeCreditTransactions.createdAt,
      })
      .from(storeCreditTransactions)
      .where(and(eq(storeCreditTransactions.customerId, params.customerId), eq(storeCreditTransactions.currency, currency), liveLot(now)))
  ).map((lot) => ({ ...lot, remaining: Number(lot.remaining ?? 0) }));
  const plan = planSpend(lots, params.amount, currency);
  if (plan.uncovered > 0) throw new ValidationError("There isn't enough store credit for this");

  const taken: Array<{ lotId: string; amount: number }> = [];
  for (const { lot, amount } of plan.takes) {
    const moved = await tx
      .update(storeCreditTransactions)
      .set({ remaining: remainingPlus(-amount, currency) })
      .where(and(eq(storeCreditTransactions._id, lot._id), liveLot(now), gte(storeCreditTransactions.remaining, amount)))
      .returning({ _id: storeCreditTransactions._id });
    // Another till took from it after this read: undo all of this and say so.
    if (moved.length !== 1) throw new ValidationError("There isn't enough store credit for this");
    taken.push({ lotId: lot._id, amount });
  }

  const account = await accountFor(params.customerId, currency, tx);
  const [row] = await tx
    .insert(storeCreditTransactions)
    .values(
      newRow({
        accountId: account._id,
        customerId: params.customerId,
        currency,
        type: "redeem",
        amount: creditMoney(params.amount, currency),
        lots: taken,
        status: params.status,
        source: params.source,
        saleId: params.saleId ?? null,
        locationId: params.locationId ?? null,
        heldUntil: params.heldUntil ?? null,
        note: params.note?.trim() || null,
        createdBy: params.actor?.id ?? null,
        createdByName: params.actor?.name ?? null,
        idempotencyKey: params.key,
      }),
    )
    .returning();
  await refreshStoreCreditBalance(params.customerId, currency, { tx, now });
  return toStoreCreditRow(row!);
}

/**
 * Hold credit while a sale is being rung up (L1's `store_credit` tender).
 * The lots are taken now; the hold becomes spent with the sale
 * (`settleStoreCreditHold`) or goes back (`releaseStoreCreditHold`, or by
 * itself after `holdMinutes`). Idempotent on `idempotencyKey`.
 */
export async function holdStoreCredit(
  params: {
    customerId: IdLike;
    amount: number;
    currency?: string;
    idempotencyKey: string;
    holdMinutes?: number;
    locationId?: IdLike | null;
    actor?: StoreCreditActor | null;
    now?: Date;
  } & InTx,
): Promise<StoreCreditRow> {
  const customerId = toId(params.customerId);
  const currency = await currencyOf(params.currency);
  const amount = creditMoney(params.amount, currency);
  if (!(amount > 0)) throw new ValidationError("Store credit to hold must be more than 0");
  const now = params.now ?? new Date();
  const minutes = Math.min(24 * 60, Math.max(1, params.holdMinutes ?? STORE_CREDIT_HOLD_MINUTES));
  const key = requireKey(params.idempotencyKey);
  return withDuplicateRecovery(key, () =>
    inPartyTransaction("store-credit.hold", params, (tx) =>
      redeem({
        customerId,
        currency,
        amount,
        status: "held",
        source: "sale",
        locationId: optionalId(params.locationId),
        heldUntil: new Date(now.getTime() + minutes * 60_000),
        actor: params.actor,
        key,
        now,
        tx,
      }),
    ),
  );
}

/**
 * Spend credit on a sale in one step, inside the sale's transaction (a
 * back-office invoice, or a till that does not hold first).
 */
export async function spendStoreCredit(
  params: {
    customerId: IdLike;
    amount: number;
    saleId: IdLike;
    currency?: string;
    idempotencyKey: string;
    locationId?: IdLike | null;
    actor?: StoreCreditActor | null;
    now?: Date;
  } & InTx,
): Promise<StoreCreditRow> {
  const customerId = toId(params.customerId);
  const currency = await currencyOf(params.currency);
  const amount = creditMoney(params.amount, currency);
  if (!(amount > 0)) throw new ValidationError("Store credit to spend must be more than 0");
  const key = requireKey(params.idempotencyKey);
  return withDuplicateRecovery(key, () =>
    inPartyTransaction("store-credit.spend", params, (tx) =>
      // accounting: store_credit_redeem (Dr store_credit_payable / Cr the sale's tender share)
      // G1: the sale's own tender line (postings.ts saleJournal): posts nothing by itself.
      redeem({
        customerId,
        currency,
        amount,
        status: "spent",
        source: "sale",
        saleId: toId(params.saleId, "sale"),
        locationId: optionalId(params.locationId),
        actor: params.actor,
        key,
        now: params.now ?? new Date(),
        tx,
      }),
    ),
  );
}

/**
 * Take credit off by hand: credit given by mistake. A reason is required;
 * it is the row's note and the audit's summary.
 */
export async function deductStoreCredit(
  params: {
    customerId: IdLike;
    amount: number;
    currency?: string;
    note: string;
    actor: StoreCreditActor;
    idempotencyKey: string;
    now?: Date;
  } & InTx,
): Promise<StoreCreditRow> {
  const customerId = toId(params.customerId);
  const currency = await currencyOf(params.currency);
  const amount = creditMoney(params.amount, currency);
  if (!(amount > 0)) throw new ValidationError("Store credit to take off must be more than 0");
  if (!params.note?.trim()) throw new ValidationError({ note: ["Say why the credit is taken off"] });
  const key = requireKey(params.idempotencyKey);
  const row = await withDuplicateRecovery(key, () =>
    inPartyTransaction("store-credit.deduct", params, (tx) =>
      // accounting: store_credit_adjust (Dr store_credit_payable / Cr the goodwill it reverses)
      // G1: posted below once committed (not inside a caller's transaction).
      redeem({
        customerId,
        currency,
        amount,
        status: "spent",
        source: "adjustment",
        note: params.note,
        actor: params.actor,
        key,
        now: params.now ?? new Date(),
        tx,
      }),
    ),
  );
  if (!inCallersUnit(params)) await postStoreCreditSafely(row.id);
  return row;
}

/**
 * A held spend becomes spent: its sale was completed. Call it inside the
 * sale's transaction. False means the hold is no longer there (released, or
 * settled for another sale): the sale must not complete on it.
 */
export async function settleStoreCreditHold(params: { idempotencyKey: string; saleId: IdLike } & InTx): Promise<boolean> {
  const saleId = toId(params.saleId, "sale");
  const key = requireKey(params.idempotencyKey);
  return inPartyTransaction("store-credit.settle", params, async (tx) => {
    const settled = await tx
      .update(storeCreditTransactions)
      .set({ status: "spent", saleId, heldUntil: null })
      .where(
        and(
          eq(storeCreditTransactions.idempotencyKey, key),
          eq(storeCreditTransactions.type, "redeem"),
          or(
            eq(storeCreditTransactions.status, "held"),
            // Settled already for this very sale: a retry of the same sale.
            and(eq(storeCreditTransactions.status, "spent"), eq(storeCreditTransactions.saleId, saleId)),
          ),
        ),
      )
      .returning({ _id: storeCreditTransactions._id });
    // accounting: store_credit_redeem (Dr store_credit_payable / Cr the sale's tender share)
    // G1: the sale's own tender line (postings.ts saleJournal): posts nothing by itself.
    return settled.length === 1;
  });
}

/**
 * A held spend goes back: its sale was abandoned. The move from held to
 * released is claimed first, so the lots go back once.
 */
export async function releaseStoreCreditHold(params: { idempotencyKey: string; now?: Date } & InTx): Promise<boolean> {
  const key = requireKey(params.idempotencyKey);
  return inPartyTransaction("store-credit.release", params, async (tx) => {
    const [row] = await tx
      .update(storeCreditTransactions)
      .set({ status: "released", heldUntil: null })
      .where(
        and(
          eq(storeCreditTransactions.idempotencyKey, key),
          eq(storeCreditTransactions.type, "redeem"),
          eq(storeCreditTransactions.status, "held"),
        ),
      )
      .returning({ customerId: storeCreditTransactions.customerId, currency: storeCreditTransactions.currency, lots: storeCreditTransactions.lots });
    if (!row) return false;
    for (const lot of row.lots ?? []) {
      await tx
        .update(storeCreditTransactions)
        .set({ remaining: remainingPlus(lot.amount, row.currency) })
        .where(eq(storeCreditTransactions._id, lot.lotId));
    }
    await refreshStoreCreditBalance(row.customerId, row.currency, { tx, now: params.now });
    return true;
  });
}

/** Give back every hold no sale settled within its time. The cron job's half. */
export async function releaseStaleStoreCreditHolds(params: { now?: Date; limit?: number } = {}): Promise<number> {
  const now = params.now ?? new Date();
  const stale = await getDb()
    .select({ idempotencyKey: storeCreditTransactions.idempotencyKey })
    .from(storeCreditTransactions)
    .where(
      and(
        eq(storeCreditTransactions.type, "redeem"),
        eq(storeCreditTransactions.status, "held"),
        lte(storeCreditTransactions.heldUntil, now),
      ),
    )
    .limit(params.limit ?? 200);
  let released = 0;
  for (const row of stale) {
    if (await releaseStoreCreditHold({ idempotencyKey: row.idempotencyKey, now })) released += 1;
  }
  return released;
}

/**
 * Take every lot past its expiry date out of the balance, writing an expire
 * row for what each still held. A lot that changed since it was read waits
 * for the next run. The cron job's other half.
 */
export async function expireStoreCredit(params: { now?: Date; limit?: number } = {}): Promise<number> {
  const now = params.now ?? new Date();
  const due = await getDb()
    .select({
      _id: storeCreditTransactions._id,
      accountId: storeCreditTransactions.accountId,
      customerId: storeCreditTransactions.customerId,
      currency: storeCreditTransactions.currency,
      remaining: storeCreditTransactions.remaining,
    })
    .from(storeCreditTransactions)
    .where(
      and(
        eq(storeCreditTransactions.type, "issue"),
        gt(storeCreditTransactions.remaining, 0),
        lte(storeCreditTransactions.expiresAt, now),
      ),
    )
    .limit(params.limit ?? 500);
  let expired = 0;
  for (const lot of due) {
    const remaining = Number(lot.remaining ?? 0);
    let expiry: string | null = null;
    const done = await withTransaction("store-credit.expire", async (tx) => {
      expiry = null;
      const claimed = await tx
        .update(storeCreditTransactions)
        .set({ remaining: 0 })
        .where(and(eq(storeCreditTransactions._id, lot._id), eq(storeCreditTransactions.remaining, remaining)))
        .returning({ _id: storeCreditTransactions._id });
      if (claimed.length !== 1) return false;
      const [row] = await tx
        .insert(storeCreditTransactions)
        .values(
          newRow({
            accountId: lot.accountId,
            customerId: lot.customerId,
            currency: lot.currency,
            type: "expire",
            amount: remaining,
            lots: [{ lotId: lot._id, amount: remaining }],
            source: "expiry",
            createdBy: "system",
            // One per run, as main-app: a hold given back after the lot expired
            // refills it, and the next run expires that amount too. A key per
            // lot alone collided there and stopped every later run (RV-REL-E).
            idempotencyKey: `expire:${lot._id}:${now.getTime()}`,
          }),
        )
        .returning({ _id: storeCreditTransactions._id });
      // accounting: store_credit_expire (Dr store_credit_payable / Cr other_income — the debt that lapsed)
      // G1: posted below once committed.
      expiry = row!._id;
      await refreshStoreCreditBalance(lot.customerId, lot.currency, { tx, now });
      return true;
    });
    if (done) expired += 1;
    if (done && expiry) await postStoreCreditSafely(expiry);
  }
  return expired;
}

/** What a customer can spend now. */
export async function storeCreditBalance(
  customerIdValue: IdLike,
  options: InTx & { currency?: string; now?: Date } = {},
): Promise<number> {
  const customerId = toId(customerIdValue);
  const currency = await currencyOf(options.currency);
  return liveBalance(customerId, currency, options.now ?? new Date(), executorOf(options));
}

/** A customer's credit: the balance, the next part to expire, and what is on hold. */
export async function storeCreditSummary(
  customerIdValue: IdLike,
  options: { currency?: string; now?: Date } = {},
): Promise<{
  currency: string;
  balance: number;
  held: number;
  nextExpiry: { amount: number; expiresAt: string } | null;
}> {
  const customerId = toId(customerIdValue);
  const currency = await currencyOf(options.currency);
  const now = options.now ?? new Date();
  const db = getDb();
  const mine = and(eq(storeCreditTransactions.customerId, customerId), eq(storeCreditTransactions.currency, currency));
  const [lots, holds] = await Promise.all([
    db
      .select({ remaining: storeCreditTransactions.remaining, expiresAt: storeCreditTransactions.expiresAt })
      .from(storeCreditTransactions)
      .where(and(mine, liveLot(now))),
    db
      .select({ amount: storeCreditTransactions.amount })
      .from(storeCreditTransactions)
      .where(and(mine, eq(storeCreditTransactions.type, "redeem"), eq(storeCreditTransactions.status, "held"))),
  ]);
  const expiring = lots
    .filter((lot) => lot.expiresAt)
    .sort((a, b) => new Date(a.expiresAt!).getTime() - new Date(b.expiresAt!).getTime())[0];
  return {
    currency,
    balance: creditMoney(lots.reduce((sum, lot) => sum + Number(lot.remaining || 0), 0), currency),
    held: creditMoney(holds.reduce((sum, row) => sum + Number(row.amount || 0), 0), currency),
    nextExpiry: expiring
      ? { amount: creditMoney(expiring.remaining, currency), expiresAt: new Date(expiring.expiresAt!).toISOString() }
      : null,
  };
}

/**
 * A customer's credit history, newest first. A hold given back never
 * happened as far as the customer is concerned, so it is left out.
 */
export async function storeCreditHistory(
  customerIdValue: IdLike,
  params: { limit?: number } = {},
): Promise<StoreCreditRow[]> {
  const customerId = toId(customerIdValue);
  const rows = await getDb()
    .select()
    .from(storeCreditTransactions)
    .where(
      and(
        eq(storeCreditTransactions.customerId, customerId),
        not(and(eq(storeCreditTransactions.type, "redeem"), eq(storeCreditTransactions.status, "released"))!),
      ),
    )
    .orderBy(desc(storeCreditTransactions.createdAt), desc(storeCreditTransactions._id))
    .limit(Math.min(500, Math.max(1, params.limit ?? 100)));
  return rows.map(toStoreCreditRow);
}

/**
 * Store credit a sale spent, less what went back as credit on its refunds:
 * the `creditPaid` and `creditRefunded` of `splitRefundCreditFirst` (T1's
 * returns, G2's refunds).
 */
export async function storeCreditOnSale(saleIdValue: IdLike, options: InTx = {}): Promise<{ paid: number; refunded: number }> {
  const saleId = toId(saleIdValue, "sale");
  const rows = await executorOf(options)
    .select({ type: storeCreditTransactions.type, amount: storeCreditTransactions.amount, currency: storeCreditTransactions.currency })
    .from(storeCreditTransactions)
    .where(
      and(
        eq(storeCreditTransactions.saleId, saleId),
        or(
          and(eq(storeCreditTransactions.type, "redeem"), eq(storeCreditTransactions.status, "spent")),
          // Every credit given on this sale's refunds, the sale's own credit going
          // back or a refund to credit: main-app's `storeCredit.refunded`.
          and(eq(storeCreditTransactions.type, "issue"), inArray(storeCreditTransactions.source, ["sale_reversal", "return_refund"])),
        ),
      ),
    );
  const currency = rows[0]?.currency ?? "USD";
  const sum = (type: "redeem" | "issue") =>
    creditMoney(rows.filter((row) => row.type === type).reduce((total, row) => total + Number(row.amount), 0), currency);
  return { paid: sum("redeem"), refunded: sum("issue") };
}
