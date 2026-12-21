import "server-only";

import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { AuthorizationError } from "@/lib/api/errors";
import { canAccessLocation } from "@/lib/access/scope";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import { idOf } from "@/lib/inventory/stock-db";
import { isKnownCost, roundQuantity } from "@/lib/inventory/stock-math";
import { remainingTransferQuantity } from "@/lib/inventory/transfer-rules";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { transferItems, transfers } from "@/lib/pg/schema";

/**
 * What the stock is worth: Σ onHand × avgCost (D-E7, the moving average of
 * each branch), grouped by branch or by category, for the viewer's branches.
 * R1 charts it; the inventory screens may show its totals.
 *
 * - Only positive stock is valued; units below zero (oversold, not yet
 *   received or counted) are reported apart, never as negative value.
 * - A level whose average cost was never known contributes its units to
 *   `unknownCostUnits` and nothing to `value` — unknown is not 0
 *   (lib/products/item-cost.ts), so a report can say how much of the stock it
 *   could not value.
 * - Cost leaves the server only with `products.view_cost`.
 * - Units shipped between branches and not yet received or rejected are in
 *   no branch's level: `inTransit` holds them apart, at the cost they left
 *   with (G11), so a screen can show the business's whole stock. `total`
 *   stays the branches' own: the books check adds the transit itself.
 * - `oversoldValue` is what the units below zero would cost at their average
 *   (≤ 0): the books carry it inside the inventory account (a sale below zero
 *   books its cost), so value + oversoldValue + transit is what the inventory
 *   account holds — the reports' valuation shows it as its own line.
 *
 * One statement over `stock_levels` sums every group, with the branch's or
 * the category's name beside it. The transit is read from the transfers'
 * lines and summed here, each line by its outstanding units.
 */

export type ValuationGroup = "location" | "category";

/** Units on their way between branches: shipped, not yet received or rejected. */
export interface InTransitValue {
  units: number;
  /** At each line's cost when it shipped; lines whose cost was never known add nothing. */
  value: number;
  unknownCostUnits: number;
}

export interface ValuationRow {
  /** The branch's or category's id; null for products without a category. */
  id: string | null;
  name: string;
  /** Positive units on hand. */
  units: number;
  value: number;
  unknownCostUnits: number;
  /** Units below zero, as a positive number. */
  negativeUnits: number;
  /** Those units at their average cost, as a negative amount (units of unknown cost add nothing). */
  oversoldValue: number;
}

export interface StockValuation {
  groupBy: ValuationGroup;
  rows: ValuationRow[];
  total: Omit<ValuationRow, "id" | "name">;
  inTransit: InTransitValue;
}

/** One group as the statement returns it: sums as `numeric` text. */
type Raw = {
  id: string | null;
  name: string | null;
  units: string;
  value: string;
  unknown_cost_units: string;
  negative_units: string;
  oversold_value: string;
};

const NOTHING_IN_TRANSIT: InTransitValue = { units: 0, value: 0, unknownCostUnits: 0 };

/**
 * The transfers in transit the valuation counts: bound for the chosen
 * branch; or, for the viewer's branches, leaving or bound for one of them —
 * each transfer once.
 */
async function inTransitValue(scopeIds: readonly string[] | null, locationId?: string): Promise<InTransitValue> {
  const conditions: Array<SQL | undefined> = [eq(transfers.status, "in_transit")];
  if (locationId) conditions.push(eq(transfers.toLocationId, idOf(locationId)));
  else if (scopeIds) {
    const ends = scopeIds.map(idOf);
    conditions.push(or(inArray(transfers.fromLocationId, ends), inArray(transfers.toLocationId, ends)));
  }
  const items = await getDb()
    .select({
      quantity: transferItems.quantity,
      receivedQuantity: transferItems.receivedQuantity,
      rejectedQuantity: transferItems.rejectedQuantity,
      unitCost: transferItems.unitCost,
    })
    .from(transferItems)
    .innerJoin(transfers, eq(transfers._id, transferItems.transferId))
    .where(and(...conditions));
  let units = 0;
  let value = 0;
  let unknownCostUnits = 0;
  for (const item of items) {
    const outstanding = remainingTransferQuantity(item);
    if (outstanding <= 0) continue;
    units += outstanding;
    if (isKnownCost(item.unitCost)) value += outstanding * item.unitCost;
    else unknownCostUnits += outstanding;
  }
  return { units: roundQuantity(units), value: Math.round(value * 100) / 100, unknownCostUnits: roundQuantity(unknownCostUnits) };
}

export async function stockValuation(
  options: { groupBy: ValuationGroup; locationId?: string },
  viewer: InventoryViewer,
): Promise<StockValuation> {
  if (!viewer.canViewCost) throw new AuthorizationError("Stock value needs the right to see cost");

  let branches: SQL;
  if (options.locationId) {
    if (!canAccessLocation(viewer.scope, options.locationId)) {
      return { groupBy: options.groupBy, rows: [], total: { units: 0, value: 0, unknownCostUnits: 0, negativeUnits: 0, oversoldValue: 0 }, inTransit: NOTHING_IN_TRANSIT };
    }
    branches = sql`l.location_id = ${idOf(options.locationId)}`;
  } else {
    branches = viewer.scope.locationIds === null ? sql`true` : inArray(sql`l.location_id`, viewer.scope.locationIds.map(idOf));
  }

  // The group: the level's branch, or its product's category (none for a product without one), named.
  const group =
    options.groupBy === "category"
      ? { key: sql`p.category_id`, joins: sql`left join products p on p.id = l.product_id left join categories g on g.id = p.category_id` }
      : { key: sql`l.location_id`, joins: sql`left join locations g on g.id = l.location_id` };
  const { rows: raw } = await getDb().execute<Raw>(sql`
    select ${group.key} as id, min(g.name) as name,
      sum(greatest(l.on_hand, 0)) as units,
      sum(case when l.avg_cost is not null then greatest(l.on_hand, 0) * l.avg_cost else 0 end) as value,
      sum(case when l.avg_cost is not null then 0 else greatest(l.on_hand, 0) end) as unknown_cost_units,
      sum(case when l.on_hand < 0 then -l.on_hand else 0 end) as negative_units,
      sum(case when l.avg_cost is not null and l.on_hand < 0 then l.on_hand * l.avg_cost else 0 end) as oversold_value
    from stock_levels l
    ${group.joins}
    where ${branches}
    group by ${group.key}`);

  const rows = raw
    .map(
      (row): ValuationRow => ({
        id: row.id,
        name: row.id ? (row.name ?? "") : "",
        units: roundQuantity(parseNumeric(row.units)),
        value: Math.round(parseNumeric(row.value) * 100) / 100,
        unknownCostUnits: roundQuantity(parseNumeric(row.unknown_cost_units)),
        negativeUnits: roundQuantity(parseNumeric(row.negative_units)),
        oversoldValue: Math.round(parseNumeric(row.oversold_value) * 100) / 100,
      }),
    )
    .sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));

  const total = rows.reduce(
    (sum, row) => ({
      units: roundQuantity(sum.units + row.units),
      value: Math.round((sum.value + row.value) * 100) / 100,
      unknownCostUnits: roundQuantity(sum.unknownCostUnits + row.unknownCostUnits),
      negativeUnits: roundQuantity(sum.negativeUnits + row.negativeUnits),
      oversoldValue: Math.round((sum.oversoldValue + row.oversoldValue) * 100) / 100,
    }),
    { units: 0, value: 0, unknownCostUnits: 0, negativeUnits: 0, oversoldValue: 0 },
  );
  return { groupBy: options.groupBy, rows, total, inTransit: await inTransitValue(viewer.scope.locationIds, options.locationId) };
}
