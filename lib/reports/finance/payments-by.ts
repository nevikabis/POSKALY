import "server-only";

import * as z from "zod";
import { sql, type SQL } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { customerReceipts as receiptsTable, supplierPayments as paymentsTable } from "@/lib/pg/schema";
import { branchCondition, periodInstants, type ReportClock, type ReportViewer } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportKey } from "@/lib/reports/report-catalog";
import type { ReportInput } from "@/lib/reports/report-query";
import { customerNames, locationNames, supplierNames, userNames } from "@/lib/reports/report-names";
import type { ReportColumn, ReportResult, ReportRow } from "@/lib/reports/report-types";

/**
 * Money in from customers and out to suppliers, by method, by who took it
 * down, by day, by customer or supplier, or by branch (G7 of the 2026-10-18
 * report mapping): the customer receipts (dues collected and advances, at
 * the counter or in the back office) and the supplier payments of the
 * period. A payment reversed counts as the books post it (R4): reversed in
 * the period, it is left out; reversed after, it stays; reversed in the
 * period but dated before it, it shows under Reversed and comes off Net.
 */

type Raw = { _id: unknown; count: number; amount: number; reversed: number; name?: string; methodText?: string | null };

/** The table a report reads and the columns it groups by. */
interface PaymentsTable {
  table: typeof receiptsTable | typeof paymentsTable;
  /** G16: what the money account moved, when it is not `amount` (a supplier payment less the tax withheld). */
  moved?: SQL;
  /** The day the money moved. */
  date: typeof receiptsTable.receivedAt | typeof paymentsTable.paidAt;
  party: typeof receiptsTable.customerId | typeof paymentsTable.supplierId;
}

interface PaymentsSpec {
  key: ReportKey;
  source: PaymentsTable;
  party: "customer" | "supplier";
  /** The method as stored: an enum (receipts), or the person's own words (supplier payments: grouped whatever their case). */
  freeTextMethod: boolean;
  methodLabel: (method: string | null) => { text: string; translate: boolean };
  note: string;
}

const BY = ["method", "staff", "day", "party", "location"] as const;
type By = (typeof BY)[number];

/** The characters Mongo's `$trim` took off by default (its null character aside: PostgreSQL text holds none). */
const MONGO_WHITESPACE = " \t\n\u000b\f\r             ";
const trimmedMethod = sql`btrim(coalesce(method, ''), ${MONGO_WHITESPACE}::text)`;

function keyOf(by: By, spec: PaymentsSpec, timezone: string): SQL {
  switch (by) {
    case "method":
      // `collate "C"`: only A–Z lowered, as Mongo's `$toLower` did.
      return spec.freeTextMethod ? sql`nullif(lower(${trimmedMethod} collate "C"), '')` : sql`method`;
    case "staff":
      return sql`created_by_user_id`;
    case "day":
      return sql`to_char(at at time zone ${timezone}, 'YYYY-MM-DD')`;
    case "party":
      return sql`party_id`;
    case "location":
      return sql`location_id`;
  }
}

async function paymentsReport(spec: PaymentsSpec, by: By, input: ReportInput, viewer: ReportViewer, clock: ReportClock): Promise<ReportResult> {
  const { start, end } = periodInstants(input.period!, clock.timezone);
  const { table, date, party } = spec.source;
  const moved = spec.source.moved ?? sql`amount`;
  const branches = branchCondition(viewer.scope, input.locationId, table.locationId) ?? sql`true`;
  const key = keyOf(by, spec, clock.timezone);
  const { rows: found } = await getDb().execute<{ key: string | null; count: string; amount: string; reversed: string; name: string | null; method_text: string | null }>(sql`
    with moves as (
      select ${date} as at, method, created_by_user_id, created_by_name, ${party} as party_id, location_id, ${moved} as amount, 0::numeric as reversed, 1 as kept
      from ${table}
      where ${branches} and ${date} >= ${start} and ${date} < ${end} and (status <> 'reversed' or reversed_at >= ${end})
      union all
      select reversed_at, method, created_by_user_id, created_by_name, ${party}, location_id, 0::numeric, ${moved}, 0
      from ${table}
      where ${branches} and status = 'reversed' and reversed_at >= ${start} and reversed_at < ${end} and ${date} < ${start}
    )
    select ${key} as key, sum(kept) as count, sum(amount) as amount, sum(reversed) as reversed,
      (array_agg(created_by_name order by at desc))[1] as name,
      (array_agg(${trimmedMethod} order by at desc))[1] as method_text
    from moves
    group by 1`);
  const raw: Raw[] = found.map((row) => ({
    _id: row.key,
    count: Number(row.count),
    amount: Number(row.amount),
    reversed: Number(row.reversed),
    name: row.name ?? undefined,
    methodText: row.method_text,
  }));
  const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
  const ordered = by === "day" ? raw.sort((a, b) => String(a._id).localeCompare(String(b._id))) : raw.sort((a, b) => b.amount - b.reversed - (a.amount - a.reversed));
  const shown = ordered.slice(0, input.limit);
  const ids = shown.map((row) => row._id);
  const [people, parties, places] = await Promise.all([
    by === "staff" ? userNames(ids) : null,
    by === "party" ? (spec.party === "customer" ? customerNames(ids) : supplierNames(ids)) : null,
    by === "location" ? locationNames(ids) : null,
  ]);
  const labelColumn: ReportColumn =
    by === "method"
      ? { key: "method", kind: "text" }
      : by === "day"
        ? { key: "day", kind: "day" }
        : by === "party"
          ? { key: spec.party, kind: "text" }
          : by === "location"
            ? { key: "branch", kind: "text" }
            : { key: "staff", kind: "text" };
  const rows: ReportRow[] = shown.map((row) => {
    const id = row._id === null || row._id === undefined ? null : String(row._id);
    let label = "";
    let translate = false;
    let href: string | undefined;
    if (by === "method") ({ text: label, translate } = spec.methodLabel(id === null ? null : spec.freeTextMethod ? row.methodText || id : id));
    else if (by === "day") label = id ?? "";
    else if (by === "staff") label = (id ? people?.get(id) : undefined) || row.name || "";
    else if (by === "location") label = (id && places?.get(id)) || "";
    else if (id) {
      const party = parties?.get(id);
      label = typeof party === "string" ? party : (party?.name ?? "");
      href = `/${spec.party === "customer" ? "customers" : "suppliers"}/${id}`;
    }
    return {
      cells: { [labelColumn.key]: label, count: row.count, amount: money(row.amount), reversed: money(row.reversed), netAmount: money(row.amount - row.reversed) },
      translate: translate ? [labelColumn.key] : undefined,
      href,
    };
  });
  const sum = (field: "count" | "amount" | "reversed") => raw.reduce((total, row) => total + row[field], 0);
  return {
    ...resultFrame(spec.key, input, viewer, clock),
    columns: [
      labelColumn,
      { key: "count", label: spec.party === "customer" ? "reports.columns.receipts" : "reports.columns.payments", kind: "number" },
      { key: "amount", label: spec.party === "customer" ? "reports.columns.received" : "reports.columns.paid", kind: "money" },
      { key: "reversed", kind: "money" },
      { key: "netAmount", kind: "money" },
    ],
    rows,
    totals: { count: sum("count"), amount: money(sum("amount")), reversed: money(sum("reversed")), netAmount: money(sum("amount") - sum("reversed")) },
    notes: [{ key: spec.note }],
    totalRows: ordered.length,
  };
}

export const customerReceipts = defineReport({
  key: "customer-receipts",
  params: z.object({ groupBy: z.enum(["method", "staff", "day", "customer", "location"]).default("method") }),
  run: (input, viewer, clock) =>
    paymentsReport(
      {
        key: "customer-receipts",
        source: { table: receiptsTable, date: receiptsTable.receivedAt, party: receiptsTable.customerId },
        party: "customer",
        freeTextMethod: false,
        methodLabel: (method) => ({ text: method ? `pos.tenders.${method}` : "reports.values.noMethod", translate: true }),
        note: "reports.notes.customerReceipts",
      },
      input.params.groupBy === "customer" ? "party" : input.params.groupBy,
      input,
      viewer,
      clock,
    ),
});

export const supplierPayments = defineReport({
  key: "supplier-payments",
  params: z.object({ groupBy: z.enum(["method", "staff", "day", "supplier", "location"]).default("method") }),
  run: (input, viewer, clock) =>
    paymentsReport(
      {
        key: "supplier-payments",
        source: { table: paymentsTable, date: paymentsTable.paidAt, party: paymentsTable.supplierId, moved: sql`amount - withheld_amount` },
        party: "supplier",
        // The form stores the method in the words the person saw ("Cash", "নগদ"): shown as written.
        freeTextMethod: true,
        methodLabel: (method) => (method ? { text: method, translate: false } : { text: "reports.values.noMethod", translate: true }),
        note: "reports.notes.supplierPayments",
      },
      input.params.groupBy === "supplier" ? "party" : input.params.groupBy,
      input,
      viewer,
      clock,
    ),
});
