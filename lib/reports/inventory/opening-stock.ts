import "server-only";

import { sql } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { locationNames } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { branchWhere, isoOf, itemCells, itemLabels, num } from "@/lib/reports/inventory/inventory-report-sql";
import { defineReport, NoParams, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * The stock the business started with (G10 of the 2026-10-18 report
 * mapping): every `opening` movement in the ledger (Inventory → Opening
 * stock), per item and branch, whenever it was entered — the units, and for
 * a viewer who may see cost the cost they came in at and their value. Units
 * whose cost was never known are counted apart, never valued at zero. Each
 * row opens its movements.
 */

type Raw = {
  product_id: string;
  variant_id: string | null;
  location_id: string;
  units: string;
  costed_units: string;
  value: string;
  uncosted: string;
  first_at: string;
  opened_by: string | null;
};

export const openingStock = defineReport({
  key: "opening-stock",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const cost = viewer.canViewCost;
    // Per item and branch; who entered it is the earliest movement's actor.
    const perItem = sql`
      select m.product_id, m.variant_id, m.location_id,
        sum(m.qty) as units,
        sum(case when m.unit_cost is not null then m.qty else 0 end) as costed_units,
        sum(case when m.unit_cost is not null then m.qty * m.unit_cost else 0 end) as value,
        sum(case when m.unit_cost is not null then 0 else m.qty end) as uncosted,
        min(m.at) as first_at,
        (array_agg(m.actor_name order by m.at, m.id collate "C"))[1] as opened_by
      from stock_movements m
      where m.kind = 'opening' and ${branchWhere(viewer.scope, input.locationId, sql`m.location_id`)}
      group by m.product_id, m.variant_id, m.location_id`;
    const order = cost ? sql`o.value desc, o.units desc` : sql`o.units desc`;
    const db = getDb();
    const [{ rows: raw }, { rows: totals }] = await Promise.all([
      db.execute<Raw>(sql`
        select o.product_id, o.variant_id, o.location_id, o.units, o.costed_units, o.value, o.uncosted, ${isoOf(sql`o.first_at`)} as first_at, o.opened_by
        from (${perItem}) o
        order by ${order}, o.product_id collate "C", o.variant_id collate "C" nulls first, o.location_id collate "C"
        limit ${input.limit}`),
      db.execute<{ rows: string; units: string | null; value: string | null; uncosted: string | null }>(sql`
        select count(*) as "rows", sum(o.units) as units, sum(o.value) as value, sum(o.uncosted) as uncosted from (${perItem}) o`),
    ]);
    const sums = num(totals[0]?.rows) > 0 ? totals[0]! : undefined;
    const [labels, branches] = await Promise.all([itemLabels(raw.map((row) => row.product_id)), locationNames(raw.map((row) => row.location_id))]);
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const rows: ReportRow[] = raw.map((row) => {
      const units = num(row.units);
      const costedUnits = num(row.costed_units);
      const value = num(row.value);
      const movements = new URLSearchParams({
        kind: "opening",
        productId: row.product_id,
        ...(row.variant_id ? { variantId: row.variant_id } : {}),
        location: row.location_id,
      });
      return {
        cells: {
          ...itemCells(labels, row.product_id, row.variant_id),
          branch: branches.get(row.location_id) ?? "",
          units: roundQuantity(units),
          ...(cost
            ? {
                unitCost: costedUnits > 0 ? money(value / costedUnits) : null,
                value: money(value),
                unknownCostUnits: roundQuantity(num(row.uncosted)),
              }
            : {}),
          openedAt: row.first_at,
          openedBy: row.opened_by ?? "",
        },
        href: `/inventory/movements?${movements.toString()}`,
      };
    });
    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      { key: "branch", kind: "text" },
      { key: "units", kind: "number" },
      ...(cost
        ? ([
            { key: "unitCost", kind: "money" },
            { key: "value", kind: "money" },
            { key: "unknownCostUnits", kind: "number" },
          ] as ReportColumn[])
        : []),
      { key: "openedAt", label: "reports.columns.enteredAt", kind: "datetime" },
      { key: "openedBy", label: "reports.columns.enteredBy", kind: "text" },
    ];
    return {
      ...resultFrame("opening-stock", input, viewer, clock),
      columns,
      rows,
      totals: sums
        ? { units: roundQuantity(num(sums.units)), ...(cost ? { value: money(num(sums.value)), unknownCostUnits: roundQuantity(num(sums.uncosted)) } : {}) }
        : null,
      notes: [{ key: "reports.notes.openingStock" }, ...(cost ? [] : [{ key: "reports.notes.stockNoCost" }])],
      totalRows: num(sums?.rows),
    };
  },
});
