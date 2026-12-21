import "server-only";

import * as z from "zod";
import { sql } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { branchWhere, num } from "@/lib/reports/inventory/inventory-report-sql";
import { periodInstants } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * Stock adjusted, by reason or by item (G5 of the 2026-10-18 report
 * mapping): what damage, theft, loss, expiry and counts took off the
 * shelves or put back in the period, from the applied adjustment documents
 * (a count's variance is one, reason "count"; a pending or rejected one
 * moved nothing). Units in and out, and — for a viewer who may see cost —
 * their value at the cost each line moved at; Net is in less out, so a loss
 * reads below zero. Lines whose cost was never known count in units only.
 */

type Raw = {
  _id: string | { p: string; v: string | null };
  adjustments: number;
  lines: number;
  unitsIn: number;
  unitsOut: number;
  valueIn: number;
  valueOut: number;
  uncosted: number;
  name?: string;
  sku?: string;
};

type Found = {
  reason: string | null;
  product_id: string | null;
  variant_id: string | null;
  adjustments: string;
  lines: string;
  units_in: string;
  units_out: string;
  value_in: string;
  value_out: string;
  uncosted: string;
  name: string | null;
  sku: string | null;
};

export const stockAdjustments = defineReport({
  key: "stock-adjustments",
  params: z.object({ groupBy: z.enum(["reason", "product"]).default("reason") }),
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const byReason = input.params.groupBy === "reason";
    const value = sql`case when ln.unit_cost is not null then ln.qty_change * ln.unit_cost else 0 end`;
    // By item, the name and code its newest adjustment wrote down.
    const newest = sql`order by a.created_at desc, a.id collate "C" desc, ln.position`;
    // `applied_at` is when stock moved; an older document without one moved when it was written.
    const { rows: found } = await getDb().execute<Found>(sql`
      select
        ${byReason ? sql`a.reason, null as product_id, null as variant_id,` : sql`null as reason, ln.product_id, ln.variant_id,`}
        count(distinct a.id) as adjustments,
        count(*) as lines,
        sum(case when ln.qty_change > 0 then ln.qty_change else 0 end) as units_in,
        sum(case when ln.qty_change < 0 then -ln.qty_change else 0 end) as units_out,
        sum(case when ln.qty_change > 0 then ${value} else 0 end) as value_in,
        sum(case when ln.qty_change < 0 then -(${value}) else 0 end) as value_out,
        sum(case when ln.unit_cost is not null then 0 else 1 end) as uncosted,
        ${
          byReason
            ? sql`null as name, null as sku`
            : sql`(array_agg(case when coalesce(length(ln.variant_name), 0) > 0 then ln.product_name || ' — ' || ln.variant_name else ln.product_name end ${newest}))[1] as name,
                  (array_agg(coalesce(ln.sku, '') ${newest}))[1] as sku`
        }
      from stock_adjustments a
      join stock_adjustment_lines ln on ln.stock_adjustment_id = a.id
      where ${branchWhere(viewer.scope, input.locationId, sql`a.location_id`)}
        and a.status = 'applied'
        and ((a.applied_at >= ${start} and a.applied_at < ${end}) or (a.applied_at is null and a.created_at >= ${start} and a.created_at < ${end}))
      group by ${byReason ? sql`a.reason` : sql`ln.product_id, ln.variant_id`}
      order by ${byReason ? sql`a.reason collate "C"` : sql`ln.product_id collate "C", ln.variant_id collate "C" nulls first`}`);
    const raw: Raw[] = found.map((row) => ({
      _id: byReason ? row.reason! : { p: row.product_id!, v: row.variant_id },
      adjustments: num(row.adjustments),
      lines: num(row.lines),
      unitsIn: num(row.units_in),
      unitsOut: num(row.units_out),
      valueIn: num(row.value_in),
      valueOut: num(row.value_out),
      uncosted: num(row.uncosted),
      ...(byReason ? {} : { name: row.name ?? undefined, sku: row.sku ?? undefined }),
    }));
    const cost = viewer.canViewCost;
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const listQuery = new URLSearchParams({
      status: "applied",
      date: `${input.period!.from}_${input.period!.to}`,
      ...(input.locationId ? { location: input.locationId } : {}),
    }).toString();
    // The biggest loss first: by value where cost may be seen, else by units out.
    const ordered = raw.sort((a, b) => (cost ? a.valueIn - a.valueOut - (b.valueIn - b.valueOut) : 0) || b.unitsOut - a.unitsOut || b.unitsIn - a.unitsIn);
    const rows: ReportRow[] = ordered.slice(0, input.limit).map((row) => {
      const label: Record<string, string> =
        typeof row._id === "string"
          ? { reason: `inventory.reasons.${row._id}` }
          : { item: row.name ?? "", sku: row.sku ?? "" };
      const net = row.valueIn - row.valueOut;
      return {
        cells: {
          ...label,
          adjustments: row.adjustments,
          lines: row.lines,
          unitsIn: roundQuantity(row.unitsIn),
          unitsOut: roundQuantity(row.unitsOut),
          ...(cost ? { valueIn: money(row.valueIn), valueOut: money(row.valueOut), netValue: money(net), uncosted: row.uncosted } : {}),
        },
        translate: typeof row._id === "string" ? ["reason"] : undefined,
        // The adjustments list has no reason filter: a reason opens the period's applied ones.
        href: typeof row._id === "string" ? `/inventory/adjustments?${listQuery}` : `/products/${row._id.p}`,
      };
    });
    const sum = (key: "lines" | "unitsIn" | "unitsOut" | "valueIn" | "valueOut" | "uncosted") => raw.reduce((total, row) => total + row[key], 0);
    const columns: ReportColumn[] = [
      ...(byReason
        ? ([{ key: "reason", kind: "text" }] as ReportColumn[])
        : ([
            { key: "item", kind: "text" },
            { key: "sku", kind: "text" },
          ] as ReportColumn[])),
      { key: "adjustments", kind: "number" },
      { key: "lines", kind: "number" },
      { key: "unitsIn", kind: "number" },
      { key: "unitsOut", kind: "number" },
      ...(cost
        ? ([
            { key: "valueIn", kind: "money" },
            { key: "valueOut", kind: "money" },
            { key: "netValue", kind: "money" },
            { key: "uncosted", kind: "number" },
          ] as ReportColumn[])
        : []),
    ];
    return {
      ...resultFrame("stock-adjustments", input, viewer, clock),
      columns,
      rows,
      totals: {
        lines: sum("lines"),
        unitsIn: roundQuantity(sum("unitsIn")),
        unitsOut: roundQuantity(sum("unitsOut")),
        ...(cost
          ? { valueIn: money(sum("valueIn")), valueOut: money(sum("valueOut")), netValue: money(sum("valueIn") - sum("valueOut")), uncosted: sum("uncosted") }
          : {}),
      },
      notes: [{ key: "reports.notes.adjustments" }, ...(cost ? [] : [{ key: "reports.notes.stockNoCost" }])],
      totalRows: ordered.length,
    };
  },
});
