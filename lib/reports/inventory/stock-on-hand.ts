import "server-only";

import * as z from "zod";
import { sql } from "drizzle-orm";
import { addDays, dayStart } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import { stockFilterSql } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { STOCK_FILTERS, stockStatusOf } from "@/lib/inventory/stock-status";
import { getDb } from "@/lib/pg/client";
import { branchWhere, num } from "@/lib/reports/inventory/inventory-report-sql";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportNote, ReportRow } from "@/lib/reports/report-types";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * What is on the shelves: one row per item (a variant its own), the units
 * at the branch chosen or across the viewer's branches, where it stands
 * (the inventory list's badge, and its filters: lib/inventory/stock-status.ts)
 * and — for a viewer who may see cost — its value at each branch's moving
 * average (I1's rule: only positive stock is valued; units whose cost was
 * never known are counted apart, never as 0). Archived products are left out.
 *
 * Today it reads the stock levels the ledger keeps (Σ of movements). As of
 * a past day (`asOf`, G6) it sums the movements up to the end of that day in
 * the business's time zone, each branch valued at the average its last
 * movement by then left; never the level's `qtyAfter`, which a replayed
 * offline sale (kept at its own, earlier time) makes out of order. The
 * reorder point is today's either way: the branch's when one is chosen,
 * else the variant's, the product's, Settings → Inventory.
 */

type ItemRow = {
  product_id: string;
  variant_id: string | null;
  on_hand: string;
  value: string;
  unknown_cost_units: string;
  reorder_point: string;
  product_name: string | null;
  product_sku: string | null;
  variant_name: string | null;
  variant_sku: string | null;
  /** Posmic CG-37 (D-490): the stock unit's symbol and the default buying pack's, with its factor. */
  base_symbol: string | null;
  pack_symbol: string | null;
  pack_factor: string | null;
};

/** Posmic CG-37 (D-490): "4 ctn + 5 pc": whole default buying packs, then what is left in the stock unit. */
export function inPacksText(onHand: number, pack: { symbol: string; factor: number }, baseSymbol: string): string {
  if (!(pack.factor > 0)) return "";
  const sign = onHand < 0 ? "-" : "";
  const units = Math.abs(onHand);
  const whole = Math.floor(Math.round((units / pack.factor) * 1e6) / 1e6 + 1e-9);
  const rest = roundQuantity(units - whole * pack.factor);
  if (rest <= 0) return `${sign}${whole} ${pack.symbol}`;
  return whole > 0 ? `${sign}${whole} ${pack.symbol} + ${rest} ${baseSymbol}` : `${sign}${rest} ${baseSymbol}`;
}

export const stockOnHand = defineReport({
  key: "stock-on-hand",
  params: z.object({ status: z.enum(STOCK_FILTERS).default("all") }),
  run: async (input, viewer, clock) => {
    const threshold = normalizeInventorySettings((await getSettingsLean()).inventory).lowStockThreshold;
    const single = Boolean(input.locationId);
    const branches = (column: string) => branchWhere(viewer.scope, input.locationId, sql.raw(column));
    const past = input.asOf && input.asOf < clock.today ? input.asOf : null;

    // One row per item and branch: product_id, variant_id, on_hand, avg_cost, reorder_level.
    const levels = past
      ? sql`
          select g.product_id, g.variant_id, g.on_hand, g.avg_cost, ${single ? sql`sl.reorder_level` : sql`null::numeric`} as reorder_level
          from (
            select m.product_id, m.variant_id, m.location_id, sum(m.qty) as on_hand,
              (array_agg(m.avg_cost_after order by m.at desc, m.id collate "C" desc))[1] as avg_cost
            from stock_movements m
            where ${branches("m.location_id")} and m.at < ${dayStart(addDays(past, 1), clock.timezone)}
            group by m.product_id, m.variant_id, m.location_id
          ) g
          ${
            single
              ? sql`left join stock_levels sl on sl.product_id = g.product_id and sl.variant_id is not distinct from g.variant_id and sl.location_id = g.location_id`
              : sql``
          }`
      : sql`select l.product_id, l.variant_id, l.on_hand, l.avg_cost, l.reorder_level from stock_levels l where ${branches("l.location_id")}`;

    // Every item, as before, is what holds or owes stock; a filter may also find one at exactly 0.
    const filter = stockFilterSql(input.params.status, sql`s.on_hand`, sql`s.reorder_point`) ?? sql`s.on_hand <> 0`;
    const shown = sql`
      with lv as (${levels}),
      items as (
        select lv.product_id, lv.variant_id,
          sum(lv.on_hand) as on_hand,
          sum(case when lv.avg_cost is not null then greatest(lv.on_hand, 0) * lv.avg_cost else 0 end) as value,
          sum(case when lv.avg_cost is not null then 0 else greatest(lv.on_hand, 0) end) as unknown_cost_units,
          max(lv.reorder_level) as level_point
        from lv
        group by lv.product_id, lv.variant_id
      ),
      s as (
        select i.product_id, i.variant_id, i.on_hand, i.value, i.unknown_cost_units,
          p.name as product_name, p.sku as product_sku, v.name as variant_name, v.sku as variant_sku,
          coalesce(bu.symbol, 'pc') as base_symbol, dp.symbol as pack_symbol, dp.factor as pack_factor,
          coalesce(${single ? sql`i.level_point` : sql`null::numeric`}, v.reorder_level, p.reorder_level, ${threshold}::numeric) as reorder_point
        from items i
        left join products p on p.id = i.product_id
        left join product_variants v on v.id = i.variant_id and v.product_id = i.product_id
        left join units bu on bu.id = p.unit_id
        -- Posmic CG-37 (D-490): the item's default buying pack (its variant's own over the product's).
        left join lateral (
          select pu_u.symbol, pu.factor
          from product_units pu join units pu_u on pu_u.id = pu.unit_id
          where pu.product_id = i.product_id and pu.default_buy and (pu.variant_id is null or pu.variant_id = i.variant_id)
          order by (pu.variant_id is null)
          limit 1
        ) dp on true
        where p.status is distinct from 'archived'
      )
      select * from s where ${filter}`;
    const db = getDb();
    const [{ rows: rowsRaw }, { rows: totals }] = await Promise.all([
      db.execute<ItemRow>(sql`
        select * from (${shown}) s
        order by s.product_name collate "C" nulls first, s.variant_id collate "C" nulls first, s.product_id collate "C"
        limit ${input.limit}`),
      db.execute<{ items: string; on_hand: string | null; value: string | null; unknown_cost_units: string | null }>(sql`
        select count(*) as items, sum(s.on_hand) as on_hand, sum(s.value) as value, sum(s.unknown_cost_units) as unknown_cost_units from (${shown}) s`),
    ]);
    const sums = num(totals[0]?.items) > 0 ? totals[0]! : undefined;
    const cost = viewer.canViewCost;
    // Posmic CG-37 (D-490): an "In packs" column when an item shown is bought in packs by default.
    const packed = rowsRaw.some((row) => row.pack_symbol !== null);
    const rows: ReportRow[] = rowsRaw.map((row) => {
      const rawOnHand = num(row.on_hand);
      const onHand = roundQuantity(rawOnHand);
      const variant = row.variant_id && row.variant_name !== null ? { name: row.variant_name, sku: row.variant_sku } : undefined;
      return {
        cells: {
          item: [row.product_name ?? "", variant?.name].filter(Boolean).join(" — "),
          sku: variant?.sku ?? row.product_sku ?? "",
          onHand,
          ...(packed ? { inPacks: row.pack_symbol !== null ? inPacksText(onHand, { symbol: row.pack_symbol, factor: num(row.pack_factor) }, row.base_symbol ?? "pc") : "" } : {}),
          status: `inventory.status.${stockStatusOf(onHand, num(row.reorder_point))}`,
          ...(cost ? { value: quantizeToCurrency(num(row.value), clock.currency), unknownCostUnits: roundQuantity(num(row.unknown_cost_units)) } : {}),
        },
        translate: ["status"],
        href: `/products/${row.product_id}`,
        style: rawOnHand < 0 ? "warning" : undefined,
      };
    });
    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      { key: "onHand", kind: "number" },
      ...(packed ? ([{ key: "inPacks", kind: "text" }] as ReportColumn[]) : []),
      { key: "status", kind: "text" },
      ...(cost ? ([{ key: "value", kind: "money" }, { key: "unknownCostUnits", kind: "number" }] as ReportColumn[]) : []),
    ];
    const notes: ReportNote[] = [{ key: cost ? "reports.notes.stockValue" : "reports.notes.stockNoCost" }];
    if (past) notes.push({ key: "reports.notes.stockAsOf" });
    if (packed) notes.push({ key: "reports.notes.stockInPacks" });
    return {
      ...resultFrame("stock-on-hand", input, viewer, clock),
      columns,
      rows,
      totals: sums
        ? {
            onHand: roundQuantity(num(sums.on_hand)),
            ...(cost ? { value: quantizeToCurrency(num(sums.value), clock.currency), unknownCostUnits: roundQuantity(num(sums.unknown_cost_units)) } : {}),
          }
        : null,
      notes,
      totalRows: num(sums?.items),
    };
  },
});
