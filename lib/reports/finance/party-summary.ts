import "server-only";

import * as z from "zod";
import { quantizeToCurrency } from "@/lib/intl/money";
import { receivablesAging } from "@/lib/receivables/statements";
import { payablesAging } from "@/lib/payables/statements";
import { branchCondition, periodInstants, type ReportClock, type ReportViewer } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportInput } from "@/lib/reports/report-query";
import { customerNames, supplierNames } from "@/lib/reports/report-names";
import type { ReportResult, ReportRow } from "@/lib/reports/report-types";
import { purchaseSums } from "@/lib/reports/purchasing/purchases-by-supplier";
import { foldSaleFactsBy, NO_FACTS, type FactTotals } from "@/lib/reports/sales/sale-facts";
import { salesCells } from "@/lib/reports/sales/sales-table";

/**
 * Every customer, or every supplier, on one line (G6 of the 2026-10-18
 * report mapping): what they bought or sold in the period, and what they
 * owe or are owed today — the dues from the agings (open sales or bills and
 * opening dues, never a balance cache) and any advance. A party with nothing
 * in the period but a due still shows. Each row opens the party's statement.
 */

async function customers(input: ReportInput, viewer: ReportViewer, clock: ReportClock): Promise<ReportResult> {
  const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
  const [folds, aging] = await Promise.all([
    foldSaleFactsBy(window, viewer, ["customer", "all"], clock.currency),
    receivablesAging(viewer, { locationId: input.locationId }),
  ]);
  const byId = new Map<string | null, { facts: FactTotals; owed: number; advance: number }>();
  for (const row of folds.customer) byId.set(row.key === null ? null : String(row.key), { facts: row, owed: 0, advance: 0 });
  for (const row of aging.rows) {
    const entry = byId.get(row.customer.id) ?? { facts: NO_FACTS, owed: 0, advance: 0 };
    byId.set(row.customer.id, { ...entry, owed: row.aging.total, advance: row.advance });
  }
  const ordered = [...byId.entries()].sort(([, a], [, b]) => b.facts.net - a.facts.net || b.owed - a.owed);
  const shown = ordered.slice(0, input.limit);
  const names = await customerNames(shown.map(([id]) => id));
  const rows: ReportRow[] = shown.map(([id, entry]) => {
    const name = id ? names.get(id) : undefined;
    return {
      cells: {
        customer: id ? (name?.name ?? "") : "reports.values.walkIn",
        phone: name?.phone ?? "",
        ...salesCells(entry.facts, clock.currency),
        owedNow: entry.owed,
        advance: entry.advance,
      },
      translate: id ? undefined : ["customer"],
      href: id ? `/reports/finance?report=customer-statement&party=${id}` : undefined,
      style: entry.owed > 0 ? undefined : "muted",
    };
  });
  const all = folds.all[0] ?? NO_FACTS;
  return {
    ...resultFrame("party-summary", input, viewer, clock),
    columns: [
      { key: "customer", kind: "text" },
      { key: "phone", kind: "text" },
      { key: "sales", kind: "number" },
      { key: "qty", kind: "number" },
      { key: "net", kind: "money" },
      { key: "returns", kind: "money" },
      { key: "tax", kind: "money" },
      { key: "collected", kind: "money" },
      { key: "due", label: "reports.columns.dueAdded", kind: "money" },
      { key: "owedNow", label: "reports.columns.owesNow", kind: "money" },
      { key: "advance", kind: "money" },
    ],
    rows,
    totals: { ...salesCells(all, clock.currency), owedNow: aging.totals.aging.total, advance: aging.totals.advance },
    notes: [{ key: "reports.notes.partySummaryCustomers" }],
    totalRows: ordered.length,
    scoped: aging.scoped,
  };
}

async function suppliers(input: ReportInput, viewer: ReportViewer, clock: ReportClock): Promise<ReportResult> {
  const { start, end } = periodInstants(input.period!, clock.timezone);
  const [sums, aging] = await Promise.all([
    purchaseSums((column) => branchCondition(viewer.scope, input.locationId, column), start, end),
    payablesAging(viewer, { locationId: input.locationId }),
  ]);
  type Entry = Record<"received" | "returned" | "billed" | "paid" | "owedNow" | "advance" | "credits", number>;
  const byId = new Map<string, Entry>();
  const entry = (id: string) => byId.get(id) ?? { received: 0, returned: 0, billed: 0, paid: 0, owedNow: 0, advance: 0, credits: 0 };
  for (const field of ["received", "returned", "billed", "paid"] as const) {
    for (const row of sums[field]) {
      const id = String(row._id);
      const current = entry(id);
      byId.set(id, { ...current, [field]: current[field] + row.amount });
    }
  }
  for (const row of aging.rows) byId.set(row.supplier.id, { ...entry(row.supplier.id), owedNow: row.aging.total, advance: row.advance, credits: row.credits });
  const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
  const ordered = [...byId.entries()].sort(([, a], [, b]) => b.received - a.received || b.owedNow - a.owedNow);
  const shown = ordered.slice(0, input.limit);
  const names = await supplierNames(shown.map(([id]) => id));
  const rows: ReportRow[] = shown.map(([id, row]) => ({
    cells: {
      supplier: names.get(id) ?? "",
      received: money(row.received),
      returned: money(row.returned),
      billed: money(row.billed),
      paid: money(row.paid),
      owedNow: money(row.owedNow),
      advance: money(row.advance),
      credits: money(row.credits),
    },
    href: `/reports/finance?report=supplier-statement&party=${id}`,
    style: row.owedNow > 0 ? undefined : "muted",
  }));
  const sum = (field: keyof Entry) => money([...byId.values()].reduce((total, row) => total + row[field], 0));
  return {
    ...resultFrame("party-summary", input, viewer, clock),
    columns: [
      { key: "supplier", kind: "text" },
      { key: "received", kind: "money" },
      { key: "returned", kind: "money" },
      { key: "billed", kind: "money" },
      { key: "paid", kind: "money" },
      { key: "owedNow", label: "reports.columns.owedToNow", kind: "money" },
      { key: "advance", kind: "money" },
      { key: "credits", kind: "money" },
    ],
    rows,
    totals: {
      received: sum("received"),
      returned: sum("returned"),
      billed: sum("billed"),
      paid: sum("paid"),
      owedNow: aging.totals.aging.total,
      advance: aging.totals.advance,
      credits: aging.totals.credits,
    },
    notes: [{ key: "reports.notes.partySummarySuppliers" }],
    totalRows: ordered.length,
    scoped: aging.scoped,
  };
}

export const partySummary = defineReport({
  key: "party-summary",
  params: z.object({ contacts: z.enum(["customers", "suppliers"]).default("customers") }),
  run: (input, viewer, clock) => (input.params.contacts === "suppliers" ? suppliers(input, viewer, clock) : customers(input, viewer, clock)),
});
