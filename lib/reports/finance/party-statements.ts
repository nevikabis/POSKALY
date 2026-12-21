import "server-only";

import { customerStatement as customerStatementOf } from "@/lib/receivables/statements";
import { supplierStatement as supplierStatementOf } from "@/lib/payables/statements";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportResult, ReportRow } from "@/lib/reports/report-types";

/**
 * One customer's or supplier's statement for the period: G2's readers
 * (`customerStatement`, `supplierStatement`) as report rows — the balance
 * brought forward, every document with what it put on and took off the
 * account and the running balance, and the balance carried forward. The
 * party comes from `party=<id>`, which the aging reports' rows link to;
 * without one the report says to pick one there.
 */

const COLUMNS: ReportColumn[] = [
  { key: "day", kind: "day" },
  { key: "document", kind: "text" },
  { key: "number", kind: "text" },
  { key: "branch", kind: "text" },
  { key: "debit", kind: "money" },
  { key: "credit", kind: "money" },
  { key: "balance", kind: "money" },
];

/**
 * A statement longer than the screen keeps its brought-forward line and its
 * newest lines (R12): the latest documents are the ones looked for, and each
 * line carries its own running balance.
 */
function newestRows(rows: ReportRow[], limit: number): ReportRow[] {
  if (rows.length <= limit) return rows;
  return [rows[0]!, ...rows.slice(rows.length - Math.max(0, limit - 1))];
}

function noParty(base: ReturnType<typeof resultFrame>, note: string): ReportResult {
  return { ...base, columns: COLUMNS, rows: [], totals: null, notes: [{ key: note }], totalRows: 0 };
}

function openingRow(opening: number): ReportRow {
  return {
    cells: { day: null, document: "reports.values.broughtForward", number: "", branch: "", debit: null, credit: null, balance: opening },
    translate: ["document"],
    style: "muted",
  };
}

export const customerStatement = defineReport({
  key: "customer-statement",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const base = resultFrame("customer-statement", input, viewer, clock);
    if (!input.party) return noParty(base, "reports.notes.pickCustomer");
    const statement = await customerStatementOf(input.party, viewer, { fromDay: input.period?.from, toDay: input.period?.to });
    const rows: ReportRow[] = [
      openingRow(statement.opening),
      ...statement.rows.map((row) => ({
        cells: {
          day: row.day,
          document: `reports.values.customer_${row.kind}`,
          number: row.saleNumber && row.saleNumber !== row.number ? `${row.number} (${row.saleNumber})` : row.number,
          branch: row.location.name,
          debit: row.debit || null,
          credit: row.credit || null,
          balance: row.balance,
        },
        translate: ["document"],
        // G2: an opening due has no page of its own; the customer's page lists it.
        // Money review gaps 1 and 2: an opening due's write-off opens the customer too; an advance refund, its receipt.
        href:
          row.kind === "opening" || row.kind === "opening_reversal" || ((row.kind === "write_off" || row.kind === "write_off_reversal") && !row.saleNumber)
            ? `/customers/${statement.customer.id}`
            : row.kind === "receipt" || row.kind === "receipt_reversal" || row.kind === "advance_refund" || row.kind === "advance_refund_reversal"
              ? `/accounting/receipts/${row.id}`
              : `/sales/${row.id}`,
      })),
    ];
    return {
      ...base,
      party: { id: statement.customer.id, name: statement.customer.name },
      columns: COLUMNS,
      rows: newestRows(rows, input.limit),
      totals: { debit: statement.totals.debit, credit: statement.totals.credit, balance: statement.closing },
      notes: [{ key: "reports.notes.customerStatement" }, ...(rows.length > input.limit ? [{ key: "reports.notes.newestShown" }] : [])],
      totalRows: rows.length,
      scoped: statement.scoped,
    };
  },
});

export const supplierStatement = defineReport({
  key: "supplier-statement",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const base = resultFrame("supplier-statement", input, viewer, clock);
    if (!input.party) return noParty(base, "reports.notes.pickSupplier");
    const statement = await supplierStatementOf(input.party, viewer, { fromDay: input.period?.from, toDay: input.period?.to });
    const hrefOf: Record<string, string> = {
      bill: "bills",
      bill_void: "bills",
      payment: "payments",
      payment_reversal: "payments",
      advance_refund: "payments",
      return: "returns",
      return_refund: "returns",
    };
    const rows: ReportRow[] = [
      openingRow(statement.opening),
      ...statement.rows.map((row) => ({
        cells: {
          day: row.day,
          document: `reports.values.supplier_${row.kind}`,
          number: row.number,
          branch: row.location.name,
          debit: row.debit || null,
          credit: row.credit || null,
          balance: row.balance,
        },
        translate: ["document"],
        // G2: an opening due has no page of its own; the supplier's page lists it.
        href: hrefOf[row.kind] ? `/purchases/${hrefOf[row.kind]}/${row.id}` : `/suppliers/${statement.supplier.id}`,
      })),
    ];
    return {
      ...base,
      party: { id: statement.supplier.id, name: statement.supplier.name },
      columns: COLUMNS,
      rows: newestRows(rows, input.limit),
      totals: { debit: statement.totals.debit, credit: statement.totals.credit, balance: statement.closing },
      notes: [{ key: "reports.notes.supplierStatement" }, ...(rows.length > input.limit ? [{ key: "reports.notes.newestShown" }] : [])],
      totalRows: rows.length,
      scoped: statement.scoped,
    };
  },
});
