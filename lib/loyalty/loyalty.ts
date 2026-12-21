import "server-only";

import { and, asc, desc, eq, inArray, lt, or, sql, type SQL } from "drizzle-orm";
import { postLoyaltySafely } from "@/lib/accounting/post-events";
import { isUniqueViolation, NotFoundError, ValidationError } from "@/lib/api/errors";
import { adjustCustomerLoyaltyPoints, setCustomerBalanceCaches } from "@/lib/customers/customer-balances";
import { idOrNull, readerOf, requireTx, type IdLike, type InTx } from "@/lib/gift-cards/gift-card-store";
import { quantizeToCurrency } from "@/lib/intl/money";
import { earnRateCategories, isEarnPercent, lineEarnRate, resolveEarnPercent, type LineEarnRate } from "@/lib/loyalty/earn-rates";
import {
  NON_EARNING_TENDERS,
  earnPlan,
  earningPaidShare,
  nextTierFor,
  pointsToHaveReversed,
  pointsToHold,
  pointsWorthAtMost,
  tierFor,
  valueOfPoints,
  wholePoints,
  type EarnLine,
} from "@/lib/loyalty/loyalty-rules";
import {
  findLoyaltyTxByKey,
  toLoyaltyTxRecord,
  type LoyaltyReturnRef,
  type LoyaltySale,
  type LoyaltySaleRef,
  type LoyaltyTransactionKind,
  type LoyaltyTxRecord,
} from "@/lib/loyalty/loyalty-store";
import { pointsExpireAt, pointsExpiryClock, pointsExpiryRule, type PointsExpiryRule } from "@/lib/loyalty/points-expiry-rules";
import { getDb } from "@/lib/pg/client";
import { categories, customers, loyaltyTransactions, products } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { normalizeLoyaltySettings, type LoyaltySettings, type LoyaltyTier } from "@/lib/settings/sections/loyalty";
import { getSettingsLean } from "@/lib/settings/settings-store";

export type { LoyaltyTransactionKind } from "@/lib/loyalty/loyalty-store";

/**
 * Loyalty points (L1, PLAN §4.3-ক, D-E17/D-E21): earned on every sale, POS
 * and back office — on a credit or deposit sale as its money comes in (owner,
 * 2026-10-19); spent at the till as the `loyalty` tender; taken back in
 * proportion by a return and in full by a void; added or taken off by hand.
 *
 * The truth is the `loyalty_transactions` rows (append-only, one per event by
 * its `key`); `customers.balance_loyalty_points` is a cache moved in the SAME
 * transaction as every row, and rebuilt from the rows by
 * `rebuildLoyaltyBalance`; the nightly reconcile (lib/accounting/balance-caches.ts)
 * finds and fixes a drifted cache. Points are never edited directly.
 * `customers.loyalty_lifetime_points` (CRM P9, what the tiers count) is
 * rebuilt in that same transaction by every earn and every reversal of one
 * (`refreshLifetimePoints`).
 *
 * - Spending checks the cache with a conditional update (`>= points`), so two
 *   tills cannot spend the same points; a reversal (a return or a void taking
 *   back points already spent) may leave the balance below zero, which only
 *   means the next points earned pay that back.
 * - Switching loyalty off stops earning and spending, never reversals.
 * - Points expire (CRM 2 P30–P32), when Settings → Loyalty says so, after
 *   months with no earn and no redeem: every earn and redeem moves
 *   `customers.loyalty_last_activity_at`; `expireLoyaltyPoints` writes the
 *   `expire` row (lib/loyalty/points-expiry.ts runs it nightly).
 *
 * A write inside a sale's, return's, void's or payment's transaction takes its
 * `tx` (lib/gift-cards/gift-card-store.ts `InTx`).
 *
 * Accounting (G1, D-E20) posts at the lines marked `// accounting:`.
 */

export interface LoyaltyActor {
  id: string;
  name?: string;
}

export interface LoyaltyRow {
  id: string;
  kind: LoyaltyTransactionKind;
  points: number;
  value: number;
  currency: string;
  basis: number | null;
  tier: string | null;
  reverses: "earn" | "redeem" | null;
  saleId: string | null;
  saleNumber: string | null;
  returnId: string | null;
  returnNumber: string | null;
  byName: string;
  reason: string;
  at: string;
  /** The customer's balance once this row was written; null on rows from before it was kept. */
  balanceAfter: number | null;
}

type TxDoc = LoyaltyTxRecord;

export function toLoyaltyRow(row: TxDoc): LoyaltyRow {
  return {
    id: String(row._id),
    kind: row.kind,
    points: row.points,
    value: row.value,
    currency: row.currency,
    basis: row.basis ?? null,
    tier: row.tier ?? null,
    reverses: row.reverses ?? null,
    saleId: row.saleId ? String(row.saleId) : null,
    saleNumber: row.saleNumber ?? null,
    returnId: row.returnId ? String(row.returnId) : null,
    returnNumber: row.returnNumber ?? null,
    byName: row.byName ?? "",
    reason: row.reason ?? "",
    at: new Date(row.at).toISOString(),
    balanceAfter: typeof row.balanceAfter === "number" ? row.balanceAfter : null,
  };
}

const idOf = (value: IdLike, what = "customer"): string => {
  const id = idOrNull(value);
  if (!id) throw new ValidationError(`Invalid ${what}`);
  return id;
};

/**
 * The settings the loyalty rules read, by shape (lib/settings/settings-store.ts).
 */
export interface LoyaltySettingsSource {
  general?: { defaultCurrency?: string | null } | null;
  loyalty?: unknown;
}

/** The business's loyalty rules and currency, from the request's one settings read. */
export async function readLoyaltySettings(settings?: LoyaltySettingsSource): Promise<{ loyalty: LoyaltySettings; currency: string }> {
  const data = settings ?? (await getSettingsLean());
  return {
    loyalty: normalizeLoyaltySettings((data as { loyalty?: unknown }).loyalty),
    currency: (data.general?.defaultCurrency || "USD").toUpperCase(),
  };
}

type NewLoyaltyRow = Omit<typeof loyaltyTransactions.$inferInsert, "_id" | "createdAt" | "balanceAfter" | "customerId" | "saleId" | "returnId" | "locationId"> & {
  customerId: IdLike;
  saleId?: IdLike;
  returnId?: IdLike;
  locationId?: IdLike;
};

/** Mongoose's validator on `points`, with its message. */
function assertWholePoints(points: number): void {
  if (!Number.isInteger(points) || points === 0) throw new ValidationError({ points: ["Points are a whole number other than 0"] });
}

const trimmed = (value: string | null | undefined) => {
  const text = value?.trim();
  return text ? text : undefined;
};

/**
 * Write one row and move the cache with it, unless the key is already there
 * (a retry): then the first row is the answer and nothing moves. `guard`
 * makes the cache move conditional (spending: the customer must hold them).
 */
async function writeRow(doc: NewLoyaltyRow, tx: Tx, options: { guard?: boolean } = {}): Promise<{ row: TxDoc; created: boolean }> {
  const existing = await findLoyaltyTxByKey(doc.key, tx);
  if (existing) return { row: existing, created: false };
  assertWholePoints(doc.points);
  const customerId = idOf(doc.customerId);
  // The cache after this row (G14): read back by the same update, inside the same transaction.
  const balanceAfter = await adjustCustomerLoyaltyPoints(customerId, doc.points, {
    tx,
    ...(options.guard && doc.points < 0 ? { atLeast: -doc.points } : {}),
  });
  if (balanceAfter === null) {
    const [customer] = await tx.select({ _id: customers._id }).from(customers).where(eq(customers._id, customerId)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    throw new ValidationError("The customer does not have that many points");
  }
  const [created] = await tx
    .insert(loyaltyTransactions)
    .values({
      ...doc,
      customerId,
      saleId: doc.saleId === undefined ? undefined : String(doc.saleId),
      returnId: doc.returnId === undefined ? undefined : String(doc.returnId),
      locationId: doc.locationId === undefined ? undefined : String(doc.locationId),
      key: doc.key.trim(),
      ...(doc.byName ? { byName: trimmed(doc.byName) } : {}),
      ...(doc.reason ? { reason: trimmed(doc.reason) } : {}),
      ...(doc.tier ? { tier: trimmed(doc.tier) } : {}),
      balanceAfter,
      at: doc.at ?? new Date(),
    })
    .returning();
  if (countsTowardLifetime(doc)) await refreshLifetimePoints(customerId, { tx });
  if (startsExpiryClock(doc)) await touchLoyaltyActivity(customerId, created!.at, tx);
  return { row: toLoyaltyTxRecord(created!), created: true };
}

/**
 * An earn or a redeem: the rows that keep points from expiring (CRM 2 P30).
 * Points given or taken off by hand, a return's or a void's reversal and an
 * expiry leave the clock where it was.
 */
function startsExpiryClock(row: Pick<NewLoyaltyRow, "kind">): boolean {
  return row.kind === "earn" || row.kind === "redeem";
}

/** Moves `customers.loyalty_last_activity_at` forward to `at`, never back (a receipt dated back writes an earn dated back). */
async function touchLoyaltyActivity(customerId: string, at: Date, tx: Tx): Promise<void> {
  await tx
    .update(customers)
    .set({ loyaltyLastActivityAt: sql`greatest(coalesce(${customers.loyaltyLastActivityAt}, ${at}), ${at})` })
    .where(eq(customers._id, customerId));
}

/**
 * Set `customers.loyalty_last_activity_at` to the customer's last earn or
 * redeem row, as the crm2 migration's backfill did: a merge, which moves the
 * other customer's rows over, calls it.
 */
export async function refreshLoyaltyLastActivity(customerId: IdLike, options: InTx = {}): Promise<void> {
  const id = idOf(customerId);
  const last = readerOf(options)
    .select({ at: sql`max(${loyaltyTransactions.at})` })
    .from(loyaltyTransactions)
    .where(and(eq(loyaltyTransactions.customerId, id), inArray(loyaltyTransactions.kind, ["earn", "redeem"])));
  await readerOf(options)
    .update(customers)
    .set({ loyaltyLastActivityAt: sql`(${last})` })
    .where(eq(customers._id, id));
}

/** An earn, or the reversal of one: the rows the lifetime points (the tiers) count. */
function countsTowardLifetime(row: Pick<NewLoyaltyRow, "kind" | "reverses">): boolean {
  return row.kind === "earn" || (row.kind === "reverse" && row.reverses === "earn");
}

/** The rows `lifetimePoints()` sums: earns and their reversals. */
const EARNED_AND_KEPT = or(eq(loyaltyTransactions.kind, "earn"), and(eq(loyaltyTransactions.kind, "reverse"), eq(loyaltyTransactions.reverses, "earn")));

/**
 * Set `customers.loyalty_lifetime_points` (CRM P9) to what the rows say,
 * never below 0: rebuilt, not added to, so the floor holds. The writes of
 * an earn or its reversal call it in their own transaction, as the balance
 * cache moves; the rebuild, a merge and the reconcile call it to fix one.
 * The tier is never stored: it is read from this and today's tiers.
 */
export async function refreshLifetimePoints(customerId: IdLike, options: InTx = {}): Promise<void> {
  const id = idOf(customerId);
  const truth = readerOf(options)
    .select({ points: sql`greatest(0, coalesce(sum(${loyaltyTransactions.points}), 0))` })
    .from(loyaltyTransactions)
    .where(and(eq(loyaltyTransactions.customerId, id), EARNED_AND_KEPT));
  await readerOf(options)
    .update(customers)
    .set({ loyaltyLifetimePoints: sql`(${truth})` })
    .where(eq(customers._id, id));
}

const sumPoints = sql<string | null>`sum(${loyaltyTransactions.points})`;

/** Σ points (the truth behind the cache). */
export async function loyaltyBalance(customerId: IdLike, options: InTx = {}): Promise<number> {
  const [row] = await readerOf(options)
    .select({ points: sumPoints })
    .from(loyaltyTransactions)
    .where(eq(loyaltyTransactions.customerId, idOf(customerId)));
  return Number(row?.points ?? 0);
}

/** Points earned and kept (earned less what returns and voids took back): what the tiers count. */
export async function lifetimePoints(customerId: IdLike, options: InTx = {}): Promise<number> {
  const [row] = await readerOf(options)
    .select({ points: sumPoints })
    .from(loyaltyTransactions)
    .where(and(eq(loyaltyTransactions.customerId, idOf(customerId)), EARNED_AND_KEPT));
  return Math.max(0, Number(row?.points ?? 0));
}

export interface LoyaltySummary {
  enabled: boolean;
  /** The cache (what the till spends against). */
  balance: number;
  /** What the balance pays at today's value per point. */
  value: number;
  currency: string;
  lifetime: number;
  tier: LoyaltyTier | null;
  nextTier: { tier: LoyaltyTier; pointsToGo: number } | null;
  /** CRM 2 P33: when the balance expires (an ISO instant); null while it never does or there is none. */
  expiresAt: string | null;
  rules: Pick<LoyaltySettings, "pointsPerUnit" | "valuePerPoint" | "minRedeemPoints" | "maxRedeemPercent">;
}

export async function loyaltySummary(customerId: string, options: { settings?: LoyaltySettingsSource } = {}): Promise<LoyaltySummary> {
  const { loyalty, currency } = await readLoyaltySettings(options.settings);
  const [customer] = await getDb()
    .select({ points: customers.balanceLoyaltyPoints, lastActivityAt: customers.loyaltyLastActivityAt })
    .from(customers)
    .where(eq(customers._id, idOf(customerId)))
    .limit(1);
  if (!customer) throw new NotFoundError("Customer");
  const balance = Number(customer.points ?? 0);
  const lifetime = await lifetimePoints(customerId);
  const expiresAt = pointsExpireAt({ balance, lastActivityAt: customer.lastActivityAt }, pointsExpiryRule(loyalty));
  return {
    enabled: loyalty.enabled,
    balance,
    value: valueOfPoints(balance, loyalty.valuePerPoint, currency),
    currency,
    lifetime,
    tier: tierFor(lifetime, loyalty.tiers),
    nextTier: nextTierFor(lifetime, loyalty.tiers),
    expiresAt: expiresAt?.toISOString() ?? null,
    rules: {
      pointsPerUnit: loyalty.pointsPerUnit,
      valuePerPoint: loyalty.valuePerPoint,
      minRedeemPoints: loyalty.minRedeemPoints,
      maxRedeemPercent: loyalty.maxRedeemPercent,
    },
  };
}

/** A customer's rows, newest first, `before` a row id for the next page. */
export async function loyaltyHistory(
  customerId: string,
  options: { limit?: number; before?: string | null } = {},
): Promise<{ rows: LoyaltyRow[]; next: string | null }> {
  const limit = Math.min(200, Math.max(1, options.limit ?? 50));
  const conditions: SQL[] = [eq(loyaltyTransactions.customerId, idOf(customerId))];
  const before = idOrNull(options.before);
  if (before) {
    const [anchor] = await getDb().select({ at: loyaltyTransactions.at }).from(loyaltyTransactions).where(eq(loyaltyTransactions._id, before)).limit(1);
    if (anchor) conditions.push(or(lt(loyaltyTransactions.at, anchor.at), and(eq(loyaltyTransactions.at, anchor.at), lt(loyaltyTransactions._id, before)))!);
  }
  const rows = (
    await getDb()
      .select()
      .from(loyaltyTransactions)
      .where(and(...conditions))
      .orderBy(desc(loyaltyTransactions.at), desc(loyaltyTransactions._id))
      .limit(limit + 1)
  ).map(toLoyaltyTxRecord);
  const page = rows.slice(0, limit);
  return { rows: page.map(toLoyaltyRow), next: rows.length > limit ? String(page[page.length - 1]!._id) : null };
}

/** A sale as the earning rule reads it: every payment on it, at the sale and since. */
function earnInput(sale: LoyaltySale) {
  return {
    total: sale.total,
    currency: sale.currency,
    lines: sale.lines.map((line) => ({
      _id: String(line._id),
      kind: line.kind as EarnLine["kind"],
      amount: line.amount,
      saleDiscount: line.saleDiscount || 0,
      ...(line.tax ? { taxable: line.tax.taxable } : {}),
    })),
    tenders: sale.tenders.map((tender) => ({ method: tender.method, amount: tender.amount })),
  };
}

const giftCardNet = (line: LoyaltySale["lines"][number]) => line.amount - (line.saleDiscount || 0);

/** What of a sale is paid with money that earns, out of what its customer still keeps (`earningPaidShare`). */
function paidShareOf(sale: LoyaltySale): number {
  const giftCardLines = sale.lines.filter((line) => line.kind === "gift_card");
  return earningPaidShare({
    due: Number(sale.due) || 0,
    keptTotal: (Number(sale.total) || 0) - (Number(sale.returnedTotal) || 0),
    keptGiftCardLines: giftCardLines.reduce((sum, line) => sum + giftCardNet(line) * (line.qty > 0 ? Math.max(0, 1 - line.returnedQty / line.qty) : 0), 0),
    payable: (Number(sale.total) || 0) - giftCardLines.reduce((sum, line) => sum + giftCardNet(line), 0),
    nonEarningPaid: nonEarningPaidOf(sale),
  });
}

function nonEarningPaidOf(sale: Pick<LoyaltySale, "tenders">): number {
  return sale.tenders
    .filter((tender) => (NON_EARNING_TENDERS as readonly string[]).includes(tender.method))
    .reduce((sum, tender) => sum + Math.max(0, Number(tender.amount) || 0), 0);
}

const isLegacyEarn = (earn: TxDoc | null) => earn !== null && earn.planPoints === undefined;

/**
 * Each sale line's earning rate (2026-10-19): its product's own %, else its
 * category's or the nearest parent's, else all products' (Settings → Loyalty)
 * — lib/loyalty/earn-rates.ts. Read when the sale's plan is first set: the
 * plan keeps each line's % and points, so a later change to a product or a
 * category never moves a sale already made. The line's own kind decides a
 * gift card or a service (what was sold); a product deleted since earns as
 * all products.
 */
async function earnRatesForSale(sale: LoyaltySale, loyalty: LoyaltySettings, executor: Executor): Promise<Map<string, LineEarnRate>> {
  const productIds = [...new Set(sale.lines.map((line) => idOrNull(line.productId)).filter((id): id is string => id !== null))];
  const found = productIds.length
    ? await executor
        .select({ _id: products._id, categoryId: products.categoryId, loyaltyEarnPercent: products.loyaltyEarnPercent })
        .from(products)
        .where(inArray(products._id, productIds))
    : [];
  const byId = new Map(found.map((product) => [String(product._id), product]));
  // The tree only when a product leaves its rate to its category.
  const needTree = found.some((product) => !isEarnPercent(product.loyaltyEarnPercent) && product.categoryId);
  const tree = needTree
    ? earnRateCategories(
        await executor.select({ _id: categories._id, parentId: categories.parentId, loyaltyEarnPercent: categories.loyaltyEarnPercent }).from(categories),
      )
    : new Map();
  const rates = new Map<string, LineEarnRate>();
  for (const line of sale.lines) {
    const product = byId.get(String(line.productId));
    const { percent } = resolveEarnPercent(
      { kind: line.kind, loyaltyEarnPercent: product?.loyaltyEarnPercent ?? null, categoryId: product?.categoryId ?? null },
      tree,
      loyalty,
    );
    rates.set(String(line._id), lineEarnRate(percent, loyalty.valuePerPoint));
  }
  return rates;
}

const actorFields = (actor?: LoyaltyActor | null) => (actor ? { by: actor.id, byName: actor.name } : {});

/**
 * Bring a sale's earned points to what it should hold now (owner, 2026-10-19:
 * points come as the money comes in): the plan — the points the whole sale
 * earns once paid, set by its first earn row (the tier then, the rate then) —
 * on the goods still kept, times the share of them paid with money that earns
 * (`pointsToHold`). Writes one row for the difference, keyed `${key}:earn`,
 * so a retry finds the target met and writes nothing. Inside the event's
 * transaction.
 *
 * - Loyalty off earns nothing more; taking back still happens.
 * - `takeOnly` (a return): never adds; what a return leaves to earn comes with the next payment.
 * - A sale whose earn row is from before this rule (no plan) is left to the old functions.
 */
async function syncSaleEarn(
  sale: LoyaltySale,
  context: {
    tx: Tx;
    key: string;
    actor?: LoyaltyActor | null;
    now?: Date;
    settings?: LoyaltySettingsSource;
    takeOnly?: boolean;
    saleReturn?: LoyaltyReturnRef;
  },
): Promise<LoyaltyRow | null> {
  if (!sale.customerId) return null;
  const { tx } = context;
  const { earn, earned, reversed } = await earnedAndReversed(String(sale._id), tx);
  if (isLegacyEarn(earn)) return null;
  const held = earned - reversed;
  const { loyalty, currency } = await readLoyaltySettings(context.settings);
  const nonEarning = nonEarningPaidOf(sale);

  let plan: {
    points: number;
    basis: number;
    lines: Array<{ saleLineId: string; basis: number; percent?: number; points?: number }>;
    rate: number;
    tier: string | null;
    valuePerPoint: number;
    currency: string;
    fresh: boolean;
  } | null = null;
  if (earn) {
    // Paid with points or a gift card since the plan was set: that share never earns.
    const giftCardLines = sale.lines.filter((line) => line.kind === "gift_card").reduce((sum, line) => sum + giftCardNet(line), 0);
    const payable = Math.max(0, sale.total - giftCardLines);
    const before = payable - (earn.planNonEarning ?? 0);
    const scale = before > 0 ? Math.max(0, Math.min(1, (payable - nonEarning) / before)) : 0;
    plan = {
      points: scale >= 1 ? earn.planPoints! : Math.floor(Number((earn.planPoints! * scale).toPrecision(12))),
      basis: earn.basis ?? 0,
      lines: (earn.basisLines ?? []).map((line) => ({
        saleLineId: String(line.saleLineId),
        basis: line.basis,
        ...(typeof line.percent === "number" ? { percent: line.percent } : {}),
        ...(typeof line.points === "number" ? { points: line.points } : {}),
      })),
      rate: earn.rate ?? 0,
      tier: earn.tier ?? null,
      valuePerPoint: earn.valuePerPoint,
      currency: earn.currency,
      fresh: false,
    };
  } else if (loyalty.enabled) {
    // Each line at its own rate: its product's %, its category's, or all products' (2026-10-19).
    const planned = earnPlan(earnInput(sale), loyalty, { rates: await earnRatesForSale(sale, loyalty, tx) });
    if (planned.basis > 0) {
      const lifetime = await lifetimePoints(sale.customerId, { tx });
      const tier = tierFor(lifetime, loyalty.tiers);
      const multiplier = tier?.multiplier ?? 1;
      plan = {
        points: wholePoints(planned.rawPoints * multiplier, loyalty.rounding),
        basis: planned.basis,
        lines: planned.lines,
        // Points for each 1 of the currency across the sale's lines, after the tier.
        rate: Number(((planned.rawPoints * multiplier) / planned.basis).toPrecision(6)),
        tier: tier?.name ?? null,
        valuePerPoint: loyalty.valuePerPoint,
        currency,
        fresh: true,
      };
    }
  }

  // No plan: nothing was ever earned on this sale, so there is nothing to take back either.
  if (!plan) return null;
  const target = pointsToHold({
    planPoints: plan.points,
    basisLines: plan.lines,
    soldLines: sale.lines.map((line) => ({ _id: String(line._id), qty: line.qty, returnedQty: line.returnedQty })),
    paidShare: paidShareOf(sale),
  });
  const delta = target - held;
  if (delta === 0 || (delta > 0 && (!loyalty.enabled || context.takeOnly))) return null;
  const { valuePerPoint, currency: rowCurrency } = plan;
  const { row } = await writeRow(
    {
      customerId: sale.customerId,
      ...(delta > 0
        ? {
            kind: "earn" as const,
            points: delta,
            value: valueOfPoints(delta, valuePerPoint, rowCurrency),
            rate: plan.rate,
            ...(plan.tier ? { tier: plan.tier } : {}),
            // The first earn row carries the plan the later ones follow.
            ...(plan.fresh
              ? {
                  basis: plan.basis,
                  basisLines: plan.lines.map((line) => ({
                    saleLineId: line.saleLineId,
                    basis: line.basis,
                    ...(typeof line.percent === "number" ? { percent: line.percent } : {}),
                    ...(typeof line.points === "number" ? { points: line.points } : {}),
                  })),
                  planPoints: plan.points,
                  planNonEarning: nonEarning,
                }
              : {}),
          }
        : {
            kind: "reverse" as const,
            reverses: "earn" as const,
            points: delta,
            value: -quantizeToCurrency(-delta * valuePerPoint, rowCurrency),
          }),
      valuePerPoint,
      currency: rowCurrency,
      saleId: sale._id,
      saleNumber: sale.number,
      ...(context.saleReturn ? { returnId: context.saleReturn._id, returnNumber: context.saleReturn.number } : {}),
      locationId: sale.locationId,
      key: `${context.key}:earn`,
      ...actorFields(context.actor),
      at: context.now ?? new Date(),
    },
    tx,
  );
  // accounting: loyalty_earn / loyalty_reverse (at row.value; branch sale.locationId)
  // G1: a row with a return is posted by the sale_return event, any other by the sale event (lib/accounting/post-events.ts).
  return toLoyaltyRow(row);
}

/**
 * The points a completed sale earns, inside the sale's transaction (a sale
 * hook): nothing for a walk-in, with loyalty off, on gift card lines, or on
 * the part paid with points or gift cards — nor yet on its due (owner,
 * 2026-10-19): a credit or deposit sale earns the rest as it is paid
 * (`earnForPayment`). The customer's tier before the sale sets the
 * multiplier. Idempotent on the sale.
 */
export async function earnForSale(
  sale: LoyaltySale,
  context: InTx & { actor?: LoyaltyActor | null; now?: Date; settings?: LoyaltySettingsSource },
): Promise<LoyaltyRow | null> {
  if (!sale.customerId) return null;
  return syncSaleEarn(sale, { ...context, tx: requireTx(context), key: `sale:${String(sale._id)}` });
}

/**
 * A credit or deposit sale's due moved (a balance taken at the till, a
 * customer receipt paid toward it or reversed): its points follow the money,
 * inside that payment's transaction. `key` names the payment.
 */
export async function earnForPayment(
  sale: LoyaltySale,
  context: InTx & { key: string; actor?: LoyaltyActor | null; now?: Date },
): Promise<LoyaltyRow | null> {
  if (!sale.customerId) return null;
  return syncSaleEarn(sale, { ...context, tx: requireTx(context) });
}

/** The rows a sale wrote, by kind (the receipt, a return, a void). */
export async function loyaltyOnSale(saleId: IdLike, options: InTx = {}): Promise<LoyaltyRow[]> {
  const rows = await readerOf(options)
    .select()
    .from(loyaltyTransactions)
    .where(eq(loyaltyTransactions.saleId, idOf(saleId, "sale")))
    .orderBy(asc(loyaltyTransactions.at), asc(loyaltyTransactions._id));
  return rows.map(toLoyaltyTxRecord).map(toLoyaltyRow);
}

/**
 * The customer's balance right after the sale itself (G15): the `balanceAfter`
 * of the last row its own transaction wrote — its earn row and the `loyalty`
 * tenders it was rung up with, not a balance paid later, a return, a void or
 * an adjustment. `null` when the sale wrote no rows, or its last one is from
 * before `balanceAfter` was kept: the caller then shows the balance now.
 */
export async function balanceAfterSale(sale: { _id: IdLike; tenders: LoyaltySale["tenders"] }): Promise<number | null> {
  return (await loyaltyAtSale(sale))?.balance ?? null;
}

/**
 * The sale's points as it was rung up (review V6): what its own transaction
 * earned and spent, and the balance it left — all three from the same rows,
 * so a reprint never shows points a later payment, return or void moved next
 * to the balance before them. `null` when the sale wrote no rows of its own,
 * or they are from before `balanceAfter` was kept: the receipt then shows the
 * sale as it stands now.
 */
export async function loyaltyAtSale(sale: { _id: IdLike; tenders: LoyaltySale["tenders"] }): Promise<{ earned: number; redeemed: number; balance: number } | null> {
  const id = idOrNull(sale._id);
  if (!id) return null;
  const keys = [`sale:${id}:earn`];
  sale.tenders.forEach((tender, index) => {
    if (tender.method === "loyalty" && tender.kind !== "balance") keys.push(`sale:${id}:tender:${index}`);
  });
  // One transaction, one process: the ids sort in the order the rows were written.
  const rows = await getDb()
    .select({ kind: loyaltyTransactions.kind, points: loyaltyTransactions.points, balanceAfter: loyaltyTransactions.balanceAfter })
    .from(loyaltyTransactions)
    .where(and(eq(loyaltyTransactions.saleId, id), inArray(loyaltyTransactions.key, keys)))
    .orderBy(asc(loyaltyTransactions._id));
  const last = rows[rows.length - 1];
  if (typeof last?.balanceAfter !== "number") return null;
  return {
    earned: rows.filter((row) => row.kind === "earn").reduce((sum, row) => sum + row.points, 0),
    // `|| 0`: nothing spent is 0, not -0.
    redeemed: -rows.filter((row) => row.kind === "redeem").reduce((sum, row) => sum + row.points, 0) || 0,
    balance: last.balanceAfter,
  };
}

/**
 * A sale's plan row (the earn row carrying `planPoints`) or, for a sale from
 * before plans, its one earn row; all it earned, and all taken back. The plan
 * row is found by its plan, not by date: a customer receipt dated back writes
 * an earn row dated before it (review V1).
 */
async function earnedAndReversed(saleId: string, executor: Executor) {
  const rows = (
    await executor
      .select()
      .from(loyaltyTransactions)
      .where(
        and(
          eq(loyaltyTransactions.saleId, saleId),
          or(eq(loyaltyTransactions.kind, "earn"), and(eq(loyaltyTransactions.kind, "reverse"), eq(loyaltyTransactions.reverses, "earn"))),
        ),
      )
      .orderBy(asc(loyaltyTransactions.at), asc(loyaltyTransactions._id))
  ).map(toLoyaltyTxRecord);
  const earns = rows.filter((row) => row.kind === "earn");
  const earned = earns.reduce((sum, row) => sum + row.points, 0);
  const reversed = -rows.filter((row) => row.kind === "reverse").reduce((sum, row) => sum + row.points, 0);
  const earn = earns.find((row) => row.planPoints !== undefined) ?? earns[0] ?? null;
  return { earn, earned, reversed: Math.max(0, reversed) };
}

/**
 * A return takes back the points its units earned (a sale hook, inside the
 * return's transaction): the sale's earned points in proportion to the basis
 * now returned, less what earlier returns took. Runs with loyalty off too.
 */
export async function reverseForReturn(
  sale: LoyaltySale,
  saleReturn: LoyaltyReturnRef,
  context: InTx & { actor?: LoyaltyActor | null; now?: Date },
): Promise<LoyaltyRow | null> {
  if (!sale.customerId) return null;
  const tx = requireTx(context);
  const { earn, earned, reversed } = await earnedAndReversed(String(sale._id), tx);
  // A sale that earns as it is paid: down to what the goods still kept, and paid for, should hold.
  if (!isLegacyEarn(earn)) {
    return syncSaleEarn(sale, { ...context, tx, key: `return:${String(saleReturn._id)}`, takeOnly: true, saleReturn });
  }
  if (!earn || !earn.basisLines?.length) return null;
  const target = pointsToHaveReversed({
    earned,
    basisLines: earn.basisLines.map((line) => ({ saleLineId: String(line.saleLineId), basis: line.basis })),
    soldLines: sale.lines.map((line) => ({ _id: String(line._id), qty: line.qty, returnedQty: line.returnedQty })),
  });
  const delta = target - reversed;
  if (delta <= 0) return null;
  const { row } = await writeRow(
    {
      customerId: sale.customerId,
      kind: "reverse",
      reverses: "earn",
      points: -delta,
      value: -quantizeToCurrency(delta * earn.valuePerPoint, earn.currency),
      valuePerPoint: earn.valuePerPoint,
      currency: earn.currency,
      saleId: sale._id,
      saleNumber: sale.number,
      returnId: saleReturn._id,
      returnNumber: saleReturn.number,
      locationId: sale.locationId,
      key: `return:${String(saleReturn._id)}:earn`,
      ...actorFields(context.actor),
      at: context.now ?? new Date(),
    },
    tx,
  );
  // accounting: loyalty_reverse (Dr loyalty_liability / Cr loyalty_expense, at row.value; the return's branch)
  // G1: inside the return's transaction; posted after it commits by the sale_return event (its loyalty rows).
  return toLoyaltyRow(row);
}

/**
 * A deposit's balance paid later with points or a gift card (`collectBalance`,
 * a `loyalty` or `gift_card` tender of kind "balance"): the sale earned on its
 * whole goods when it was rung up, so the share now paid that way gives its
 * points back — the earning rule's "not on the part paid with points or gift
 * cards". Inside the balance's transaction; once per tender.
 *
 * Only for a sale from before 2026-10-19: one that earns as it is paid never
 * earned on that share (`earnForPayment` follows the balance).
 */
export async function reverseEarnForBalanceTender(
  params: {
    sale: LoyaltySaleRef & Pick<LoyaltySale, "customerId" | "total" | "lines">;
    index: number;
    amount: number;
    actor?: LoyaltyActor | null;
    now?: Date;
  } & InTx,
): Promise<LoyaltyRow | null> {
  const { sale } = params;
  if (!sale.customerId) return null;
  const tx = requireTx(params);
  const { earn, reversed } = await earnedAndReversed(String(sale._id), tx);
  if (!earn || !isLegacyEarn(earn)) return null;
  const giftCardLines = sale.lines.filter((line) => line.kind === "gift_card").reduce((sum, line) => sum + line.amount - (line.saleDiscount || 0), 0);
  const payable = Math.max(0, sale.total - giftCardLines);
  if (!(payable > 0)) return null;
  const share = Math.min(1, Math.max(0, params.amount / payable));
  const points = Math.min(earn.points - reversed, Math.floor(Number((earn.points * share).toPrecision(12))));
  if (points <= 0) return null;
  const { row } = await writeRow(
    {
      customerId: sale.customerId,
      kind: "reverse",
      reverses: "earn",
      points: -points,
      value: -quantizeToCurrency(points * earn.valuePerPoint, earn.currency),
      valuePerPoint: earn.valuePerPoint,
      currency: earn.currency,
      saleId: sale._id,
      saleNumber: sale.number,
      locationId: sale.locationId,
      key: `balance:${String(sale._id)}:tender:${params.index}:earn`,
      ...actorFields(params.actor),
      at: params.now ?? new Date(),
    },
    tx,
  );
  // accounting: loyalty_reverse (Dr loyalty_liability / Cr loyalty_expense, at row.value)
  // G1: inside the balance's transaction; posted after it commits by the sale event (its loyalty rows).
  return toLoyaltyRow(row);
}

/** A void takes back every point the sale earned and still holds (a sale hook, inside the void's transaction). */
export async function reverseForVoid(
  sale: LoyaltySale,
  context: InTx & { actor?: LoyaltyActor | null; now?: Date },
): Promise<LoyaltyRow | null> {
  if (!sale.customerId) return null;
  const tx = requireTx(context);
  const { earn, earned, reversed } = await earnedAndReversed(String(sale._id), tx);
  if (!earn) return null;
  const delta = earned - reversed;
  if (delta <= 0) return null;
  const { row } = await writeRow(
    {
      customerId: sale.customerId,
      kind: "reverse",
      reverses: "earn",
      points: -delta,
      value: -quantizeToCurrency(delta * earn.valuePerPoint, earn.currency),
      valuePerPoint: earn.valuePerPoint,
      currency: earn.currency,
      saleId: sale._id,
      saleNumber: sale.number,
      locationId: sale.locationId,
      key: `void:${String(sale._id)}:earn`,
      ...actorFields(context.actor),
      at: context.now ?? new Date(),
    },
    tx,
  );
  // accounting: loyalty_reverse (Dr loyalty_liability / Cr loyalty_expense, at row.value)
  // G1: inside the void's transaction; posted after it commits by the sale event (its loyalty rows).
  return toLoyaltyRow(row);
}

/**
 * Spend points as a tender, inside the sale's transaction (the `loyalty`
 * tender's settle). The cache moves only if the customer holds them; the key
 * names the sale and the tender, so a retry spends nothing twice.
 */
export async function redeemForSale(
  params: {
    customerId: IdLike;
    points: number;
    value: number;
    valuePerPoint: number;
    currency: string;
    sale: LoyaltySaleRef;
    index: number;
    actor?: LoyaltyActor | null;
    now?: Date;
  } & InTx,
): Promise<LoyaltyRow> {
  if (!Number.isInteger(params.points) || params.points <= 0) throw new ValidationError("Enter a whole number of points");
  const { row } = await writeRow(
    {
      customerId: idOf(params.customerId),
      kind: "redeem",
      points: -params.points,
      value: -quantizeToCurrency(params.value, params.currency),
      valuePerPoint: params.valuePerPoint,
      currency: params.currency,
      saleId: params.sale._id,
      saleNumber: params.sale.number,
      locationId: params.sale.locationId,
      key: `sale:${String(params.sale._id)}:tender:${params.index}`,
      ...actorFields(params.actor),
      at: params.now ?? new Date(),
    },
    requireTx(params),
    { guard: true },
  );
  // accounting: loyalty_redeem (Dr loyalty_liability / Cr the sale's loyalty tender share, at -row.value)
  // G1: the sale's own tender line (postings.ts saleJournal): posts nothing by itself.
  return toLoyaltyRow(row);
}

/** A void gives back the points a `loyalty` tender spent (the tender's reverse). */
export async function restoreRedeemedForVoid(
  params: {
    sale: LoyaltySaleRef & Pick<LoyaltySale, "customerId">;
    index: number;
    actor?: LoyaltyActor | null;
    now?: Date;
  } & InTx,
): Promise<LoyaltyRow | null> {
  const tx = requireTx(params);
  const [spentRow] = await tx
    .select()
    .from(loyaltyTransactions)
    .where(and(eq(loyaltyTransactions.key, `sale:${String(params.sale._id)}:tender:${params.index}`), eq(loyaltyTransactions.kind, "redeem")))
    .limit(1);
  if (!spentRow) return null;
  const spent = toLoyaltyTxRecord(spentRow);
  const { row } = await writeRow(
    {
      customerId: spent.customerId,
      kind: "reverse",
      reverses: "redeem",
      points: -spent.points,
      value: -spent.value,
      valuePerPoint: spent.valuePerPoint,
      currency: spent.currency,
      saleId: params.sale._id,
      saleNumber: params.sale.number,
      locationId: params.sale.locationId,
      key: `void:${String(params.sale._id)}:tender:${params.index}`,
      ...actorFields(params.actor),
      at: params.now ?? new Date(),
    },
    tx,
  );
  // accounting: loyalty_reverse (of a redemption: Dr the voided tender share / Cr loyalty_liability, at row.value)
  // G1: the void's reversal of the sale's journal carries it: posts nothing by itself.
  return toLoyaltyRow(row);
}

/**
 * A sale's `loyalty` tender at `index`: what it spent, and the whole points
 * returns have not given back yet. Nothing is left once the sale's void gave
 * them back. Counted in points, valued at the redemption's own rate.
 */
async function redemptionLeft(saleId: string, index: number, executor: Executor) {
  const [spentRow] = await executor
    .select()
    .from(loyaltyTransactions)
    .where(and(eq(loyaltyTransactions.key, `sale:${saleId}:tender:${index}`), eq(loyaltyTransactions.kind, "redeem")))
    .limit(1);
  if (!spentRow) return null;
  const spent = toLoyaltyTxRecord(spentRow);
  const back = (
    await executor
      .select()
      .from(loyaltyTransactions)
      .where(
        and(
          eq(loyaltyTransactions.saleId, saleId),
          eq(loyaltyTransactions.kind, "reverse"),
          eq(loyaltyTransactions.reverses, "redeem"),
          sql`${loyaltyTransactions.key} ~ ${`^(return:.*|void:${saleId}):tender:${index}$`}`,
        ),
      )
  ).map(toLoyaltyTxRecord);
  const voided = back.some((row) => row.key.startsWith("void:"));
  const points = voided ? 0 : Math.max(0, -spent.points - back.reduce((sum, row) => sum + row.points, 0));
  return { spent, points, value: valueOfPoints(points, spent.valuePerPoint, spent.currency) };
}

/** What a `loyalty` tender can still give back on a return: its money value and the rate it was spent at. */
export async function loyaltyRefundable(saleId: IdLike, index: number, options: InTx = {}): Promise<{ amount: number; valuePerPoint: number }> {
  const id = idOrNull(saleId);
  const left = id ? await redemptionLeft(id, index, readerOf(options)) : null;
  return { amount: left?.value ?? 0, valuePerPoint: left?.spent.valuePerPoint ?? 0 };
}

/**
 * A return gives back the points a `loyalty` tender spent, as many whole
 * points as fit in `amount` at the redemption's rate (owner, 2026-10-12:
 * points first, never as cash); a part under one point's value goes by the
 * cashier's method. Inside the return's transaction; idempotent on the return
 * and tender.
 */
export async function restoreRedeemedForReturn(
  params: {
    sale: LoyaltySaleRef;
    index: number;
    saleReturn: LoyaltyReturnRef;
    amount: number;
    actor?: LoyaltyActor | null;
    now?: Date;
  } & InTx,
): Promise<LoyaltyRow | null> {
  const tx = requireTx(params);
  const left = await redemptionLeft(String(params.sale._id), params.index, tx);
  if (!left || left.points <= 0) return null;
  const { spent } = left;
  const points = Math.min(left.points, pointsWorthAtMost(params.amount, spent.valuePerPoint, spent.currency));
  if (points <= 0) return null;
  const value = valueOfPoints(points, spent.valuePerPoint, spent.currency);
  const { row } = await writeRow(
    {
      customerId: spent.customerId,
      kind: "reverse",
      reverses: "redeem",
      points,
      value,
      valuePerPoint: spent.valuePerPoint,
      currency: spent.currency,
      saleId: params.sale._id,
      saleNumber: params.sale.number,
      returnId: params.saleReturn._id,
      returnNumber: params.saleReturn.number,
      locationId: params.sale.locationId,
      key: `return:${String(params.saleReturn._id)}:tender:${params.index}`,
      ...actorFields(params.actor),
      at: params.now ?? new Date(),
    },
    tx,
  );
  // accounting: loyalty_reverse (a redemption given back on a return: Dr sales_returns' refund side / Cr loyalty_liability, at row.value)
  // G1: the return's journal carries it (refund.balances): posts nothing by itself.
  return toLoyaltyRow(row);
}

/**
 * Add or take off points by hand (`loyalty.adjust`), with the reason. Taking
 * off never goes below zero, and an archived customer's points are not
 * touched (G13). Idempotent on `idempotencyKey`.
 */
export async function adjustLoyaltyPoints(params: {
  customerId: IdLike;
  points: number;
  reason: string;
  actor: LoyaltyActor;
  idempotencyKey: string;
  now?: Date;
  settings?: LoyaltySettingsSource;
}): Promise<{ row: LoyaltyRow; created: boolean }> {
  const points = Number(params.points);
  if (!Number.isInteger(points) || points === 0) throw new ValidationError({ points: ["Enter a whole number of points other than 0"] });
  if (Math.abs(points) > 10_000_000) throw new ValidationError({ points: ["That is too many points"] });
  const reason = String(params.reason ?? "").trim().slice(0, 500);
  if (!reason) throw new ValidationError({ reason: ["Say why the points change"] });
  const key = String(params.idempotencyKey ?? "").trim();
  if (!key || key.length > 200) throw new ValidationError("An idempotency key is required");
  const { loyalty, currency } = await readLoyaltySettings(params.settings);
  const customerId = idOf(params.customerId);
  let result: { row: LoyaltyRow; created: boolean };
  try {
    result = await withTransaction("loyalty.adjust", async (tx) => {
      // A retry of an adjustment that already went through answers with it, archived or not.
      const done = await findLoyaltyTxByKey(`adjust:${key}`, tx);
      if (done) return { row: toLoyaltyRow(done), created: false };
      const [customer] = await tx.select({ isActive: customers.isActive }).from(customers).where(eq(customers._id, customerId)).limit(1);
      if (!customer) throw new NotFoundError("Customer");
      // G13: an archived customer's points stay as they are until they are restored.
      if (customer.isActive === false) throw new ValidationError("This customer is archived. Restore them to adjust their points.");
      const { row, created } = await writeRow(
        {
          customerId,
          kind: "adjust",
          points,
          value: (points < 0 ? -1 : 1) * valueOfPoints(Math.abs(points), loyalty.valuePerPoint, currency),
          valuePerPoint: loyalty.valuePerPoint,
          currency,
          key: `adjust:${key}`,
          by: params.actor.id,
          byName: params.actor.name,
          reason,
          at: params.now ?? new Date(),
        },
        tx,
        { guard: true },
      );
      // accounting: loyalty_adjust (points > 0: Dr loyalty_expense / Cr loyalty_liability; < 0 the reverse; at row.value)
      // G1: posted below, once the adjustment committed.
      return { row: toLoyaltyRow(row), created };
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      const row = await findLoyaltyTxByKey(`adjust:${key}`, getDb());
      if (row) return { row: toLoyaltyRow(row), created: false };
    }
    throw error;
  }
  await postLoyaltySafely(result.row.id);
  return result;
}

/**
 * Expire a customer's whole balance (CRM 2 P30, P32), the nightly job's one
 * write (lib/loyalty/points-expiry.ts): one `expire` row taking every point
 * they hold, valued as a hand adjustment taking them off would be. The
 * customer is locked and read again first, so a sale that earned or spent
 * points meanwhile (the clock moved), a balance spent to 0 or an archived
 * customer (G13) expires nothing. The lifetime points, and so the tier,
 * never move: an expiry is not an earn. Keyed by the customer and their
 * clock, so a retry or a second run writes nothing. Posts its journal once
 * committed: Dr Loyalty points liability / Cr Loyalty rewards.
 */
export async function expireLoyaltyPoints(params: {
  customerId: IdLike;
  rule: PointsExpiryRule;
  now?: Date;
  settings?: LoyaltySettingsSource;
}): Promise<LoyaltyRow | null> {
  const now = params.now ?? new Date();
  const { loyalty, currency } = await readLoyaltySettings(params.settings);
  const customerId = idOf(params.customerId);
  let row: LoyaltyRow | null;
  try {
    row = await withTransaction("loyalty.expire", async (tx) => {
      const [customer] = await tx
        .select({ points: customers.balanceLoyaltyPoints, lastActivityAt: customers.loyaltyLastActivityAt, isActive: customers.isActive })
        .from(customers)
        .where(eq(customers._id, customerId))
        .limit(1)
        .for("update");
      if (!customer || customer.isActive === false) return null;
      const points = Number(customer.points ?? 0);
      const expiresAt = pointsExpireAt({ balance: points, lastActivityAt: customer.lastActivityAt }, params.rule);
      if (!expiresAt || expiresAt > now) return null;
      const clock = pointsExpiryClock(customer.lastActivityAt, params.rule);
      const { row: written } = await writeRow(
        {
          customerId,
          kind: "expire",
          points: -points,
          value: -valueOfPoints(points, loyalty.valuePerPoint, currency),
          valuePerPoint: loyalty.valuePerPoint,
          currency,
          key: `expire:${customerId}:${clock.toISOString()}`,
          at: now,
        },
        tx,
        { guard: true },
      );
      // accounting: loyalty_adjust − (Dr loyalty_liability / Cr loyalty_expense, at row.value)
      // G1: posted below, once the expiry committed.
      return toLoyaltyRow(written);
    });
  } catch (error) {
    if (!isUniqueViolation(error)) throw error;
    // Another run wrote the same expiry first.
    return null;
  }
  if (row) await postLoyaltySafely(row.id);
  return row;
}

/**
 * Overwrite a customer's cache with what the rows say (G2's reconcile and
 * `pnpm accounting:reconcile`), the lifetime points with it. Returns the
 * balance cache before and after.
 */
export async function rebuildLoyaltyBalance(customerId: IdLike, options: InTx = {}): Promise<{ before: number; after: number }> {
  const work = async (tx: Tx) => {
    const id = idOf(customerId);
    const [customer] = await tx.select({ points: customers.balanceLoyaltyPoints }).from(customers).where(eq(customers._id, id)).limit(1);
    if (!customer) throw new NotFoundError("Customer");
    const after = await loyaltyBalance(id, { tx });
    const before = Number(customer.points ?? 0);
    if (before !== after) await setCustomerBalanceCaches(id, { loyaltyPoints: after }, { tx });
    await refreshLifetimePoints(id, { tx });
    return { before, after };
  };
  return options.tx ? work(options.tx) : withTransaction("loyalty.rebuild", work);
}

/** Customers whose cache differs from their rows (the reconcile's report), at most `limit`. */
export async function findLoyaltyDrift(options: { limit?: number } = {}): Promise<Array<{ customerId: string; cache: number; truth: number }>> {
  const limit = Math.min(10_000, Math.max(1, options.limit ?? 1000));
  const truths = getDb()
    .select({ customerId: loyaltyTransactions.customerId, points: sql<string>`sum(${loyaltyTransactions.points})`.as("points") })
    .from(loyaltyTransactions)
    .groupBy(loyaltyTransactions.customerId)
    .as("truths");
  // Customers with rows, and customers with a cache but no rows.
  const rows = await getDb()
    .select({ customerId: customers._id, cache: customers.balanceLoyaltyPoints, truth: truths.points })
    .from(customers)
    .leftJoin(truths, eq(truths.customerId, customers._id))
    .where(
      and(
        or(sql`${truths.customerId} is not null`, sql`coalesce(${customers.balanceLoyaltyPoints}, 0) <> 0`),
        sql`coalesce(${customers.balanceLoyaltyPoints}, 0) <> coalesce(${truths.points}, 0)`,
      ),
    )
    .orderBy(asc(customers._id))
    .limit(limit);
  return rows.map((row) => ({ customerId: String(row.customerId), cache: Number(row.cache ?? 0), truth: Number(row.truth ?? 0) }));
}
