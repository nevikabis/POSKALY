import "server-only";

import { and, eq, gt, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { scopeOf } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { openingDues, purchaseReturns, supplierBills, supplierPayments } from "@/lib/pg/schema";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * G8 (branch scope audit): what the business owes each supplier at some
 * branches. `suppliers.balance_payable` is the cache across every branch;
 * someone who works at some branches reads theirs instead, the same figure
 * Payables aging shows them (lib/payables/statements.ts `payablesAging`):
 *
 *   payable = Σ open bills' due + Σ opening dues' due
 *             − Σ payments' unapplied advance − Σ returns' unapplied credit
 *
 * each at a branch in `locationIds`. Below zero, the supplier holds money
 * those branches paid or returned. A supplier with nothing there is absent: 0.
 */
export async function supplierPayableWithin(
  locationIds: readonly string[],
  options: { supplierIds?: readonly unknown[] | null; currency: string },
): Promise<Map<string, number>> {
  const at = locationIds.filter(isValidId).map((id) => id.toLowerCase());
  const ids = options.supplierIds
    ? options.supplierIds
        .map(String)
        .filter(isValidId)
        .map((id) => id.toLowerCase())
    : null;
  if (at.length === 0 || (ids && ids.length === 0)) return new Map();
  const db = getDb();
  /** Σ `amount` per supplier over the rows `where` keeps, the supplier being `party`. */
  const sum = (table: typeof supplierBills | typeof supplierPayments | typeof purchaseReturns | typeof openingDues, party: AnyPgColumn, amount: AnyPgColumn, where: SQL) =>
    db
      .select({ _id: sql<string>`${party}`, total: sql<string>`sum(${amount})` })
      .from(table)
      .where(and(where, ids ? inArray(party, ids) : undefined))
      .groupBy(party);
  const [bills, openings, advances, credits] = await Promise.all([
    sum(supplierBills, supplierBills.supplierId, supplierBills.dueAmount, and(inArray(supplierBills.locationId, at), gt(supplierBills.dueAmount, 0))!),
    sum(
      openingDues,
      openingDues.partyId,
      openingDues.due,
      and(
        inArray(openingDues.locationId, at),
        eq(openingDues.partyType, "supplier"),
        eq(openingDues.status, "posted"),
        gt(openingDues.due, 0),
      )!,
    ),
    sum(
      supplierPayments,
      supplierPayments.supplierId,
      supplierPayments.unallocatedAmount,
      and(inArray(supplierPayments.locationId, at), ne(supplierPayments.status, "reversed"), gt(supplierPayments.unallocatedAmount, 0))!,
    ),
    sum(purchaseReturns, purchaseReturns.supplierId, purchaseReturns.unappliedCredit, and(inArray(purchaseReturns.locationId, at), gt(purchaseReturns.unappliedCredit, 0))!),
  ]);
  const payable = new Map<string, number>();
  const add = (rows: Array<{ _id: string; total: string }>, sign: 1 | -1) => {
    for (const row of rows) payable.set(row._id, (payable.get(row._id) ?? 0) + sign * parseNumeric(row.total));
  };
  add(bills, 1);
  add(openings, 1);
  add(advances, -1);
  add(credits, -1);
  for (const [id, value] of payable) payable.set(id, quantizeToCurrency(value, options.currency));
  return payable;
}

/**
 * How a session's user reads supplier balances: their branches (null: every
 * branch, the cache) and the currency to round in. The routes pass this on.
 */
export async function supplierBalanceViewOf(user: {
  isOwner?: boolean | null;
  locationIds?: readonly string[] | null;
  registerIds?: readonly string[] | null;
}): Promise<{ locationIds: readonly string[] | null; currency: string }> {
  const { locationIds } = scopeOf({ isOwner: user.isOwner === true, locationIds: user.locationIds ?? [], registerIds: user.registerIds ?? [] });
  if (locationIds === null) return { locationIds: null, currency: "USD" };
  const settings = await getSettingsLean();
  return { locationIds, currency: (settings.general?.defaultCurrency || "USD").toUpperCase() };
}

/**
 * Rows carrying the cache's `payable`, as a viewer at `locationIds` should
 * read them (null: every branch, unchanged). A row without a payable (the
 * viewer may not see balances) stays without one.
 */
export async function withPayableWithin<T extends { id: string; payable: number | null }>(
  rows: T[],
  locationIds: readonly string[] | null,
  currency: string,
): Promise<T[]> {
  if (locationIds === null || rows.length === 0 || rows.every((row) => row.payable === null)) return rows;
  const within = await supplierPayableWithin(locationIds, { supplierIds: rows.map((row) => row.id), currency });
  return rows.map((row) => (row.payable === null ? row : { ...row, payable: within.get(row.id) ?? 0 }));
}
