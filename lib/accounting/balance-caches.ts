import "server-only";

import { and, eq, gt, inArray, isNotNull, ne, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { customers, loyaltyTransactions, openingDues, purchaseReturns, sales, supplierBills, supplierPayments, suppliers } from "@/lib/pg/schema";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { findCustomerStatsDrift, recomputeCustomerBranchStats, type CustomerStatsDrift } from "@/lib/customers/customer-stats";
import { refreshLifetimePoints } from "@/lib/loyalty/loyalty";
import { withTransaction } from "@/lib/pg/transaction";

/**
 * The balance caches rebuilt from their truth (G2's reconcile hook, run by
 * `pnpm accounting:reconcile` after the journals):
 *
 * - `Customer.balances.due` = Σ the dues of the customer's sales that are not
 *   voided (credit and deposit; a receipt lowers a sale's due as it pays it,
 *   so receipts are inside this already; an advance is not a negative due)
 *   + Σ what their opening dues still owe.
 * - `Supplier.balances.payable` = Σ bills + Σ opening dues not reversed − Σ
 *   payments not reversed − Σ purchase returns' payable credit (P1's
 *   `supplierPayableFromDocuments`).
 * - `Customer.balances.loyaltyPoints` = Σ the customer's `LoyaltyTransaction`
 *   points (L1's ledger, lib/loyalty/loyalty.ts).
 * - `customers.loyalty_lifetime_points` (CRM P9) = Σ the points of their earn
 *   rows and the reversals of those, never below 0 (`lifetimePoints()`).
 * - `customer_branch_stats` (CRM P10) = each customer's sales and returns at
 *   each branch (lib/customers/customer-stats.ts): a row that differs is
 *   rebuilt, a missing one written, one with nothing behind it deleted.
 *
 * Every write that moves the truth moves the cache in its own transaction;
 * this finds and fixes what drifted anyway (a crash between two steps, a
 * restore). A dry run only reports.
 *
 * The fix never overwrites a write that lands while it runs (the nightly
 * cron runs it beside the till): for each drifted party it reads the cache,
 * then the truth, and sets the truth only if the cache still holds what it
 * read. A document and its cache move in one transaction, so a write before
 * the read is in the truth, and one after it changes the cache and the set
 * is skipped (the next run looks again).
 */

export interface CacheDrift {
  id: string;
  name: string;
  cached: number;
  truth: number;
}

export interface BalanceCacheReport {
  customers: { checked: number; drift: CacheDrift[]; fixed: number };
  suppliers: { checked: number; drift: CacheDrift[]; fixed: number };
  /** Customers' loyalty points (whole points, not money). */
  loyalty: { checked: number; drift: CacheDrift[]; fixed: number };
  /** Customers' lifetime points (CRM P9): whole points, what the tiers count. */
  lifetime: { checked: number; drift: CacheDrift[]; fixed: number };
  /** Customers' purchase figures per branch (CRM P10): pairs of a customer and a branch. */
  customerStats: { checked: number; drift: CustomerStatsDrift[]; fixed: number };
}

/** Σ `amount` by `key` over the rows that match, as numbers by id. */
async function sums(key: PgColumn, amount: PgColumn, from: unknown, where?: SQL): Promise<Map<string, number>> {
  const rows = await getDb()
    .select({ id: sql<string | null>`${key}`, total: sql<string>`sum(${amount})` })
    .from(from as never)
    .where(where)
    .groupBy(key);
  return new Map(rows.filter((row) => row.id).map((row) => [String(row.id), parseNumeric(row.total)]));
}

const saleDuesBy = (where?: SQL) => sums(sales.customerId, sales.due, sales, and(ne(sales.status, "voided"), gt(sales.due, 0), isNotNull(sales.customerId), where));
const customerOpeningsBy = (where?: SQL) =>
  sums(openingDues.partyId, openingDues.due, openingDues, and(eq(openingDues.partyType, "customer"), eq(openingDues.status, "posted"), gt(openingDues.due, 0), where));

/** The six figures a supplier's payable is worked from (P1's `supplierPayableFromDocuments`), by supplier. */
function supplierFigures(supplierId?: string) {
  const bills = supplierId ? eq(supplierBills.supplierId, supplierId) : undefined;
  const openings = supplierId ? eq(openingDues.partyId, supplierId) : undefined;
  const payments = supplierId ? eq(supplierPayments.supplierId, supplierId) : undefined;
  const returns = supplierId ? eq(purchaseReturns.supplierId, supplierId) : undefined;
  return Promise.all([
    sums(supplierBills.supplierId, supplierBills.total, supplierBills, and(ne(supplierBills.status, "void"), bills)),
    sums(openingDues.partyId, openingDues.amount, openingDues, and(eq(openingDues.partyType, "supplier"), eq(openingDues.status, "posted"), openings)),
    sums(supplierPayments.supplierId, supplierPayments.amount, supplierPayments, and(ne(supplierPayments.status, "reversed"), payments)),
    sums(purchaseReturns.supplierId, purchaseReturns.payableCredit, purchaseReturns, returns),
    // What suppliers paid back: a return's credit, a payment's advance.
    sums(purchaseReturns.supplierId, purchaseReturns.refundedAmount, purchaseReturns, and(gt(purchaseReturns.refundedAmount, 0), returns)),
    sums(supplierPayments.supplierId, supplierPayments.refundedAmount, supplierPayments, and(ne(supplierPayments.status, "reversed"), gt(supplierPayments.refundedAmount, 0), payments)),
  ]);
}

export async function reconcileBalanceCaches({ dryRun = false }: { dryRun?: boolean } = {}): Promise<BalanceCacheReport> {
  const db = getDb();
  const { currency } = await accountingContext();
  const q = (value: number) => quantizeToCurrency(value, currency);

  const [saleDues, openingDueSums] = await Promise.all([saleDuesBy(), customerOpeningsBy()]);
  const dues = new Map(saleDues);
  for (const [id, due] of openingDueSums) dues.set(id, (dues.get(id) ?? 0) + due);
  const customerRows = await db
    .select({ _id: customers._id, name: customers.name, due: customers.balanceDue })
    .from(customers)
    .where(or(dues.size ? inArray(customers._id, [...dues.keys()]) : undefined, ne(customers.balanceDue, 0)));
  const customerDrift: CacheDrift[] = [];
  for (const customer of customerRows) {
    const truth = q(dues.get(customer._id) ?? 0);
    const cached = q(Number(customer.due ?? 0));
    if (truth !== cached) customerDrift.push({ id: customer._id, name: customer.name, cached, truth });
  }

  const [billed, opened, paid, credited, refunded, advanceRefunded] = await supplierFigures();
  const supplierIds = new Set([...billed.keys(), ...opened.keys(), ...paid.keys(), ...credited.keys(), ...refunded.keys(), ...advanceRefunded.keys()]);
  const supplierRows = await db
    .select({ _id: suppliers._id, name: suppliers.name, payable: suppliers.balancePayable })
    .from(suppliers)
    .where(or(supplierIds.size ? inArray(suppliers._id, [...supplierIds]) : undefined, ne(suppliers.balancePayable, 0)));
  const supplierDrift: CacheDrift[] = [];
  for (const supplier of supplierRows) {
    const id = supplier._id;
    const truth = q(
      (billed.get(id) ?? 0) + (opened.get(id) ?? 0) - (paid.get(id) ?? 0) - (credited.get(id) ?? 0) + (refunded.get(id) ?? 0) + (advanceRefunded.get(id) ?? 0),
    );
    const cached = q(Number(supplier.payable ?? 0));
    if (truth !== cached) supplierDrift.push({ id, name: supplier.name, cached, truth });
  }

  const pointTruths = await sums(loyaltyTransactions.customerId, loyaltyTransactions.points, loyaltyTransactions);
  const pointHolders = await db
    .select({ _id: customers._id, name: customers.name, points: customers.balanceLoyaltyPoints })
    .from(customers)
    .where(or(pointTruths.size ? inArray(customers._id, [...pointTruths.keys()]) : undefined, ne(customers.balanceLoyaltyPoints, 0)));
  const loyaltyDrift: CacheDrift[] = [];
  for (const customer of pointHolders) {
    const truth = pointTruths.get(customer._id) ?? 0;
    const cached = Number(customer.points ?? 0);
    if (truth !== cached) loyaltyDrift.push({ id: customer._id, name: customer.name, cached, truth });
  }

  const lifetimeTruths = await sums(
    loyaltyTransactions.customerId,
    loyaltyTransactions.points,
    loyaltyTransactions,
    or(eq(loyaltyTransactions.kind, "earn"), and(eq(loyaltyTransactions.kind, "reverse"), eq(loyaltyTransactions.reverses, "earn"))),
  );
  const lifetimeHolders = await db
    .select({ _id: customers._id, name: customers.name, lifetime: customers.loyaltyLifetimePoints })
    .from(customers)
    .where(or(lifetimeTruths.size ? inArray(customers._id, [...lifetimeTruths.keys()]) : undefined, ne(customers.loyaltyLifetimePoints, 0)));
  const lifetimeDrift: CacheDrift[] = [];
  for (const customer of lifetimeHolders) {
    const truth = Math.max(0, lifetimeTruths.get(customer._id) ?? 0);
    const cached = Number(customer.lifetime ?? 0);
    if (truth !== cached) lifetimeDrift.push({ id: customer._id, name: customer.name, cached, truth });
  }

  const stats = await findCustomerStatsDrift({ limit: 10_000 });

  let customersFixed = 0;
  let suppliersFixed = 0;
  let loyaltyFixed = 0;
  let lifetimeFixed = 0;
  let statsFixed = 0;
  if (!dryRun) {
    for (const drift of customerDrift) if (await fixCustomerDue(drift.id, q)) customersFixed += 1;
    for (const drift of supplierDrift) if (await fixSupplierPayable(drift.id, q)) suppliersFixed += 1;
    for (const drift of loyaltyDrift) if (await fixCustomerPoints(drift.id)) loyaltyFixed += 1;
    for (const drift of lifetimeDrift) if (await fixCustomerLifetime(drift.id)) lifetimeFixed += 1;
    // Rebuilt from the documents in a unit of its own: a sale landing meanwhile writes the same row, and one of the two runs again.
    for (const drift of stats.drift) {
      if (await withTransaction("customer.stats.reconcile", (tx) => recomputeCustomerBranchStats(tx, drift.customerId, drift.locationId))) statsFixed += 1;
    }
  }
  return {
    customers: { checked: customerRows.length, drift: customerDrift, fixed: customersFixed },
    suppliers: { checked: supplierRows.length, drift: supplierDrift, fixed: suppliersFixed },
    loyalty: { checked: pointHolders.length, drift: loyaltyDrift, fixed: loyaltyFixed },
    lifetime: { checked: lifetimeHolders.length, drift: lifetimeDrift, fixed: lifetimeFixed },
    customerStats: { checked: stats.checked, drift: stats.drift, fixed: statsFixed },
  };
}

/** One customer's points, the same way: the cache, then Σ their rows, set only over the cache read. */
async function fixCustomerPoints(id: string): Promise<boolean> {
  const db = getDb();
  const [row] = await db.select({ points: customers.balanceLoyaltyPoints }).from(customers).where(eq(customers._id, id)).limit(1);
  const cached = row ? Number(row.points) : null;
  const truth = (await sums(loyaltyTransactions.customerId, loyaltyTransactions.points, loyaltyTransactions, eq(loyaltyTransactions.customerId, id))).get(id) ?? 0;
  if (cached !== null && cached === truth) return false;
  if (cached === null) return false;
  const updated = await db
    .update(customers)
    .set({ balanceLoyaltyPoints: truth })
    .where(and(eq(customers._id, id), eq(customers.balanceLoyaltyPoints, cached)))
    .returning({ id: customers._id });
  return updated.length === 1;
}

/**
 * One customer's lifetime points rebuilt from their rows, in a unit of its
 * own: an earn landing meanwhile writes the same customer row, so one of
 * the two runs again on a snapshot that holds the other (REPEATABLE READ).
 */
async function fixCustomerLifetime(id: string): Promise<boolean> {
  return withTransaction("loyalty.lifetime.reconcile", async (tx) => {
    const read = async () => (await tx.select({ lifetime: customers.loyaltyLifetimePoints }).from(customers).where(eq(customers._id, id)).limit(1))[0];
    const before = await read();
    if (!before) return false;
    await refreshLifetimePoints(id, { tx });
    return Number((await read())?.lifetime) !== Number(before.lifetime);
  });
}

/** One customer: the cache as it is, then the truth, then the truth set only over the cache read. */
async function fixCustomerDue(id: string, q: (value: number) => number): Promise<boolean> {
  const db = getDb();
  const [row] = await db.select({ due: customers.balanceDue }).from(customers).where(eq(customers._id, id)).limit(1);
  const cached = row ? Number(row.due) : null;
  const [saleDues, openings] = await Promise.all([saleDuesBy(eq(sales.customerId, id)), customerOpeningsBy(eq(openingDues.partyId, id))]);
  const truth = q((saleDues.get(id) ?? 0) + (openings.get(id) ?? 0));
  if (cached === null || q(cached) === truth) return false;
  const updated = await db
    .update(customers)
    .set({ balanceDue: truth })
    .where(and(eq(customers._id, id), eq(customers.balanceDue, cached)))
    .returning({ id: customers._id });
  return updated.length === 1;
}

/** One supplier, the same way. */
async function fixSupplierPayable(id: string, q: (value: number) => number): Promise<boolean> {
  const db = getDb();
  const [row] = await db.select({ payable: suppliers.balancePayable }).from(suppliers).where(eq(suppliers._id, id)).limit(1);
  const cached = row ? Number(row.payable) : null;
  const [billed, opened, paid, credited, refunded, advanceRefunded] = await supplierFigures(id);
  const truth = q(
    (billed.get(id) ?? 0) + (opened.get(id) ?? 0) - (paid.get(id) ?? 0) - (credited.get(id) ?? 0) + (refunded.get(id) ?? 0) + (advanceRefunded.get(id) ?? 0),
  );
  if (cached === null || q(cached) === truth) return false;
  const updated = await db
    .update(suppliers)
    .set({ balancePayable: truth })
    .where(and(eq(suppliers._id, id), eq(suppliers.balancePayable, cached)))
    .returning({ id: suppliers._id });
  return updated.length === 1;
}
