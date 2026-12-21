import "server-only";

import { and, count, eq, gt, gte, inArray, lt, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { goodsReceipts, purchaseReturns, supplierBills, supplierPayments } from "@/lib/pg/schema";
import type { BranchOf } from "@/lib/payables/payables-as-of";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { supplierNames } from "@/lib/reports/report-names";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * Buying, per supplier: goods received in the period (at the cost stock came
 * in at), bills dated in it, money paid in it, goods sent back in it — and
 * what the supplier's open bills are still due today, whatever their date.
 * Every figure is a sum of P1's and G2's documents; the supplier's payable
 * cache is never read.
 *
 * A receipt reversed, a bill voided or a payment reversed counts as the books
 * post it (R4): undone in the same period, it is left out; undone after the
 * period, it stays in it; undone in the period but dated before it, its
 * amount comes off here, on the day it was undone. So a closed period never
 * changes.
 */

export type { BranchOf };

/** One supplier's sum: `_id` is the supplier's id. */
export type Sum = { _id: unknown; amount: number; count: number };

type UndoableTable = typeof goodsReceipts | typeof supplierBills | typeof supplierPayments;

/** Σ `amount` and the row count per supplier, over the rows `where` keeps, the amount times `sign`. */
async function sumsBySupplier(
  table: UndoableTable | typeof purchaseReturns,
  columns: { supplierId: AnyColumn; amount: AnyColumn },
  where: SQL | undefined,
  options: { sign: 1 | -1; counted: boolean },
): Promise<Sum[]> {
  const rows = await getDb()
    .select({
      _id: sql<string>`${columns.supplierId}`,
      amount: sql<string>`sum(${columns.amount})`,
      count: count(),
    })
    .from(table as typeof supplierBills)
    .where(where)
    .groupBy(sql`${columns.supplierId}`)
    .orderBy(sql`${columns.supplierId} collate "C"`);
  // `0 - x` rather than `-x`: a sum of zero stays 0, never -0.
  return rows.map((row) => ({ _id: row._id, amount: options.sign === 1 ? parseNumeric(row.amount) : 0 - parseNumeric(row.amount), count: options.counted ? row.count : 0 }));
}

/**
 * One kind of document per supplier over [start, end): those dated in it and
 * not undone in it, less those dated before it and undone in it (counted as
 * documents only once, where they are dated).
 */
async function datedLessUndone(
  table: UndoableTable,
  columns: { supplierId: AnyColumn; locationId: AnyColumn; date: AnyColumn; amount: AnyColumn; status: AnyColumn; undoneAt: AnyColumn },
  undoneStatus: string,
  branchOf: BranchOf,
  start: Date,
  end: Date,
): Promise<Sum[]> {
  const inPeriod = (column: AnyColumn) => and(gte(column, start), lt(column, end));
  const [kept, undone] = await Promise.all([
    sumsBySupplier(
      table,
      columns,
      and(branchOf(columns.locationId), inPeriod(columns.date), or(ne(columns.status, undoneStatus), gte(columns.undoneAt, end))),
      { sign: 1, counted: true },
    ),
    sumsBySupplier(
      table,
      columns,
      and(branchOf(columns.locationId), eq(columns.status, undoneStatus), inPeriod(columns.undoneAt), lt(columns.date, start)),
      { sign: -1, counted: false },
    ),
  ]);
  return [...kept, ...undone];
}

/**
 * The period's buying per supplier: received, billed, paid (each less what
 * was undone) and returned, at the branches `branches` names (a condition on
 * a table's branch column, e.g. `(column) => branchCondition(scope,
 * locationId, column)`).
 */
export async function purchaseSums(
  branchOf: BranchOf,
  start: Date,
  end: Date,
): Promise<Record<"received" | "billed" | "paid" | "returned", Sum[]>> {
  const [received, billed, paid, returned] = await Promise.all([
    datedLessUndone(
      goodsReceipts,
      {
        supplierId: goodsReceipts.supplierId,
        locationId: goodsReceipts.locationId,
        date: goodsReceipts.receivedAt,
        amount: goodsReceipts.totalValue,
        status: goodsReceipts.status,
        undoneAt: goodsReceipts.reversedAt,
      },
      "reversed",
      branchOf,
      start,
      end,
    ),
    datedLessUndone(
      supplierBills,
      {
        supplierId: supplierBills.supplierId,
        locationId: supplierBills.locationId,
        date: supplierBills.billDate,
        amount: supplierBills.total,
        status: supplierBills.status,
        undoneAt: supplierBills.voidedAt,
      },
      "void",
      branchOf,
      start,
      end,
    ),
    datedLessUndone(
      supplierPayments,
      {
        supplierId: supplierPayments.supplierId,
        locationId: supplierPayments.locationId,
        date: supplierPayments.paidAt,
        amount: supplierPayments.amount,
        status: supplierPayments.status,
        undoneAt: supplierPayments.reversedAt,
      },
      "reversed",
      branchOf,
      start,
      end,
    ),
    sumsBySupplier(
      purchaseReturns,
      { supplierId: purchaseReturns.supplierId, amount: purchaseReturns.totalValue },
      and(branchOf(purchaseReturns.locationId), gte(purchaseReturns.returnedAt, start), lt(purchaseReturns.returnedAt, end)),
      { sign: 1, counted: true },
    ),
  ]);
  return { received, billed, paid, returned };
}

export const purchasesBySupplier = defineReport({
  key: "purchases-by-supplier",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const branchOf: BranchOf = (column) => branchCondition(viewer.scope, input.locationId, column);
    const [{ received, billed, paid, returned }, due] = await Promise.all([
      purchaseSums(branchOf, start, end),
      sumsBySupplier(
        supplierBills,
        { supplierId: supplierBills.supplierId, amount: supplierBills.dueAmount },
        and(branchOf(supplierBills.locationId), gt(supplierBills.dueAmount, 0)),
        { sign: 1, counted: true },
      ),
    ]);
    const bySupplier = new Map<string, Record<"received" | "billed" | "paid" | "returned" | "due" | "receipts" | "bills", number>>();
    const add = (rows: Sum[], field: "received" | "billed" | "paid" | "returned" | "due", count?: "receipts" | "bills") => {
      for (const row of rows) {
        const id = String(row._id);
        const entry = bySupplier.get(id) ?? { received: 0, billed: 0, paid: 0, returned: 0, due: 0, receipts: 0, bills: 0 };
        entry[field] += row.amount;
        if (count) entry[count] += row.count;
        bySupplier.set(id, entry);
      }
    };
    add(received, "received", "receipts");
    add(billed, "billed", "bills");
    add(paid, "paid");
    add(returned, "returned");
    // Suppliers with nothing in the period but an open bill still show (what is owed is owed).
    add(due, "due");
    const names = await supplierNames(bySupplier.keys());
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const rows: ReportRow[] = [...bySupplier.entries()]
      .map(([id, entry]) => ({
        cells: {
          supplier: names.get(id) ?? "",
          receipts: entry.receipts,
          received: money(entry.received),
          bills: entry.bills,
          billed: money(entry.billed),
          paid: money(entry.paid),
          returned: money(entry.returned),
          due: money(entry.due),
        },
        href: `/suppliers/${id}`,
      }))
      // Biggest bills first, then most owed; equal on both, by name, so the order (and what a limit keeps) never depends on the database.
      .sort(
        (a, b) =>
          Number(b.cells.billed) - Number(a.cells.billed) ||
          Number(b.cells.due) - Number(a.cells.due) ||
          String(a.cells.supplier).localeCompare(String(b.cells.supplier)),
      );
    const sum = (key: string) => rows.reduce((total, row) => total + Number(row.cells[key] ?? 0), 0);
    return {
      ...resultFrame("purchases-by-supplier", input, viewer, clock),
      columns: [
        { key: "supplier", kind: "text" },
        { key: "receipts", kind: "number" },
        { key: "received", kind: "money" },
        { key: "bills", kind: "number" },
        { key: "billed", kind: "money" },
        { key: "paid", kind: "money" },
        { key: "returned", kind: "money" },
        { key: "due", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: {
        receipts: sum("receipts"),
        received: money(sum("received")),
        bills: sum("bills"),
        billed: money(sum("billed")),
        paid: money(sum("paid")),
        returned: money(sum("returned")),
        due: money(sum("due")),
      },
      notes: [{ key: "reports.notes.purchases" }],
      totalRows: rows.length,
    };
  },
});
