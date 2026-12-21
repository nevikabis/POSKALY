import "server-only";

import { receivablesAging as receivablesAgingOf } from "@/lib/receivables/statements";
import { payablesAging as payablesAgingOf } from "@/lib/payables/statements";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * Who owes the business and whom it owes, by age, as of today or a past day
 * (`asOf`, R7): G2's `receivablesAging` and `payablesAging` laid out as
 * report rows (open dues of the documents, never a balance cache; a past day
 * rebuilt from their dated history). Both age from the due day (Money
 * review, C2 item 2) — receivables from the sale's day plus the customer's
 * payment terms, payables from each bill's due date: not due yet, 1–30 days
 * late, 31–60, 61–90, over 90. Each row opens the party's statement. These
 * are "due" figures by definition.
 */

const AGING_COLUMNS: ReportColumn[] = [
  { key: "current", label: "accounting.statements.aging.notDue", kind: "money" },
  { key: "d1_30", label: "accounting.statements.aging.d1_30", kind: "money" },
  { key: "d31_60", label: "accounting.statements.aging.d31_60", kind: "money" },
  { key: "d61_90", label: "accounting.statements.aging.d61_90", kind: "money" },
  { key: "over_90", label: "accounting.statements.aging.over_90", kind: "money" },
];
const AR_BUCKETS = AGING_COLUMNS;
const AP_BUCKETS = AGING_COLUMNS;

export const receivablesAging = defineReport({
  key: "receivables-aging",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const aging = await receivablesAgingOf(viewer, { locationId: input.locationId, asOfDay: input.asOf });
    const rows: ReportRow[] = aging.rows.map((row) => ({
      cells: {
        customer: row.customer.name,
        phone: row.customer.phone ?? "",
        current: row.aging.current,
        d1_30: row.aging.d1_30,
        d31_60: row.aging.d31_60,
        d61_90: row.aging.d61_90,
        over_90: row.aging.over_90,
        due: row.aging.total,
        advance: row.advance,
        net: row.net,
      },
      href: `/reports/finance?report=customer-statement&party=${row.customer.id}`,
      style: row.aging.over_90 > 0 ? "warning" : undefined,
    }));
    return {
      ...resultFrame("receivables-aging", input, viewer, clock),
      columns: [
        { key: "customer", kind: "text" },
        { key: "phone", kind: "text" },
        ...AR_BUCKETS,
        { key: "due", kind: "money" },
        { key: "advance", kind: "money" },
        { key: "net", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: {
        current: aging.totals.aging.current,
        d1_30: aging.totals.aging.d1_30,
        d31_60: aging.totals.aging.d31_60,
        d61_90: aging.totals.aging.d61_90,
        over_90: aging.totals.aging.over_90,
        due: aging.totals.aging.total,
        advance: aging.totals.advance,
        net: aging.totals.net,
      },
      notes: [{ key: "reports.notes.receivablesAging" }],
      totalRows: rows.length,
      scoped: aging.scoped,
    };
  },
});

export const payablesAging = defineReport({
  key: "payables-aging",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const aging = await payablesAgingOf(viewer, { locationId: input.locationId, asOfDay: input.asOf });
    const rows: ReportRow[] = aging.rows.map((row) => ({
      cells: {
        supplier: row.supplier.name,
        current: row.aging.current,
        d1_30: row.aging.d1_30,
        d31_60: row.aging.d31_60,
        d61_90: row.aging.d61_90,
        over_90: row.aging.over_90,
        due: row.aging.total,
        advance: row.advance,
        credits: row.credits,
        net: row.net,
      },
      href: `/reports/finance?report=supplier-statement&party=${row.supplier.id}`,
      style: row.aging.over_90 > 0 ? "warning" : undefined,
    }));
    if (aging.expenses.count > 0) {
      rows.push({
        cells: {
          supplier: "reports.values.unpaidExpenses",
          current: aging.expenses.aging.current,
          d1_30: aging.expenses.aging.d1_30,
          d31_60: aging.expenses.aging.d31_60,
          d61_90: aging.expenses.aging.d61_90,
          over_90: aging.expenses.aging.over_90,
          due: aging.expenses.aging.total,
          advance: 0,
          credits: 0,
          net: aging.expenses.aging.total,
        },
        translate: ["supplier"],
        href: "/accounting/expenses",
        style: "muted",
      });
    }
    return {
      ...resultFrame("payables-aging", input, viewer, clock),
      columns: [
        { key: "supplier", kind: "text" },
        ...AP_BUCKETS,
        { key: "due", kind: "money" },
        { key: "advance", kind: "money" },
        { key: "credits", kind: "money" },
        { key: "net", kind: "money" },
      ],
      rows: rows.slice(0, input.limit),
      totals: {
        current: aging.totals.aging.current,
        d1_30: aging.totals.aging.d1_30,
        d31_60: aging.totals.aging.d31_60,
        d61_90: aging.totals.aging.d61_90,
        over_90: aging.totals.aging.over_90,
        due: aging.totals.aging.total,
        advance: aging.totals.advance,
        credits: aging.totals.credits,
        net: aging.totals.net,
      },
      notes: [{ key: "reports.notes.payablesAging" }],
      totalRows: rows.length,
      scoped: aging.scoped,
    };
  },
});
