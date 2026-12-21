import "server-only";

import { and, asc, count, gt, sql } from "drizzle-orm";
import { businessDay } from "@/lib/dates/business-time";
import { daysBetween } from "@/lib/accounting/aging";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { supplierBills } from "@/lib/pg/schema";
import { branchCondition } from "@/lib/reports/report-context";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import { locationNames } from "@/lib/reports/report-names";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * Supplier bills not paid in full, as of today: oldest due date first, with
 * how many days past due each is (0 while not due yet). From the bills'
 * own `dueAmount` (P1 keeps it with every payment, allocation and credit).
 */
export const outstandingBills = defineReport({
  key: "outstanding-bills",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const db = getDb();
    const where = and(branchCondition(viewer.scope, input.locationId, supplierBills.locationId), gt(supplierBills.dueAmount, 0));
    const [bills, [sums]] = await Promise.all([
      db
        .select({
          _id: supplierBills._id,
          number: supplierBills.number,
          supplierName: supplierBills.supplierName,
          locationId: supplierBills.locationId,
          billDate: supplierBills.billDate,
          dueDate: supplierBills.dueDate,
          total: supplierBills.total,
          paidAmount: supplierBills.paidAmount,
          creditedAmount: supplierBills.creditedAmount,
          dueAmount: supplierBills.dueAmount,
        })
        .from(supplierBills)
        .where(where)
        .orderBy(asc(supplierBills.dueDate), asc(sql`${supplierBills._id} collate "C"`))
        .limit(input.limit),
      db
        .select({
          count: count(),
          total: sql<string | null>`sum(${supplierBills.total})`,
          paid: sql<string | null>`sum(${supplierBills.paidAmount})`,
          credited: sql<string | null>`sum(${supplierBills.creditedAmount})`,
          due: sql<string | null>`sum(${supplierBills.dueAmount})`,
        })
        .from(supplierBills)
        .where(where),
    ]);
    const branches = await locationNames(bills.map((bill) => bill.locationId));
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const rows: ReportRow[] = bills.map((bill) => {
      const dueDay = businessDay(new Date(bill.dueDate), clock.timezone);
      const overdue = Math.max(0, daysBetween(dueDay, clock.today));
      return {
        cells: {
          number: bill.number,
          supplier: bill.supplierName ?? "",
          branch: branches.get(String(bill.locationId)) ?? "",
          billDate: businessDay(new Date(bill.billDate), clock.timezone),
          dueDate: dueDay,
          daysOverdue: overdue,
          total: money(bill.total),
          paid: money((bill.paidAmount ?? 0) + (bill.creditedAmount ?? 0)),
          due: money(bill.dueAmount),
        },
        href: `/purchases/bills/${bill._id}`,
        style: overdue > 0 ? "warning" : undefined,
      };
    });
    // No bill open: no total line, as an aggregation over nothing gave none.
    const open = sums && sums.count > 0 ? sums : null;
    const sum = (value: string | null) => (value === null ? 0 : parseNumeric(value));
    return {
      ...resultFrame("outstanding-bills", input, viewer, clock),
      columns: [
        { key: "number", kind: "text" },
        { key: "supplier", kind: "text" },
        { key: "branch", kind: "text" },
        { key: "billDate", kind: "day" },
        { key: "dueDate", kind: "day" },
        { key: "daysOverdue", kind: "number" },
        { key: "total", kind: "money" },
        { key: "paid", kind: "money" },
        { key: "due", kind: "money" },
      ],
      rows,
      totals: open ? { total: money(sum(open.total)), paid: money(sum(open.paid) + sum(open.credited)), due: money(sum(open.due)) } : null,
      notes: [{ key: "reports.notes.outstandingBills" }],
      totalRows: open?.count ?? 0,
    };
  },
});
