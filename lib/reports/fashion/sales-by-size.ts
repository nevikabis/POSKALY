import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";

import { compareSizes, sizeKey, sizeOfVariant } from "@/lib/fashion/size-scale";
import { quantizeToCurrency } from "@/lib/intl/money";
import { getDb } from "@/lib/pg/client";
import { productVariants, products, saleReturnLines, saleReturns } from "@/lib/pg/schema";
import { periodInstants } from "../report-context";
import { defineReport, NoParams, resultFrame } from "../report-module";
import type { ReportColumn, ReportRow } from "../report-types";
import { foldSaleFactsBy, windowNarrowing, type SaleFactWindow } from "../sales/sale-facts";

/**
 * BT T1 Fashion (D-760): sales by size. Every style's and colour's M on one row: the units sold, returned and net, the
 * net sales and the size's share of the net units, sizes in a shop's order (XS to 5XL, then numbers, then free size).
 *
 * A line's size is its variant's value of the product's size option (fashion/size-scale.ts), read as one key ("XXL" and
 * "2XL" are one row). The figures are the sales facts' (sale-facts.ts) folded per variant, so the net units and net sales
 * add up to Sales by product's for the same period, branch, channel and employee: a sale counts when rung up, a return on
 * the day it was taken, a sale voided later in the period is taken off its sold units. Units sold are the net units plus
 * those returned in the period. A line with no size (a bag, a product without a size option) is on the "No size" row
 * last, so the totals are the period's.
 */

const r = alias(saleReturns, "r");

type VariantSize = { key: string; label: string };

/** Each variant's size, from its product's options (one read for the rows shown). */
async function sizesOf(variantIds: readonly string[]): Promise<Map<string, VariantSize>> {
  const ids = [...new Set(variantIds)];
  if (ids.length === 0) return new Map();
  const rows = await getDb()
    .select({ id: productVariants._id, optionValues: productVariants.optionValues, options: products.options })
    .from(productVariants)
    .innerJoin(products, eq(products._id, productVariants.productId))
    .where(inArray(productVariants._id, ids));
  const sizes = new Map<string, VariantSize>();
  for (const row of rows) {
    const value = sizeOfVariant(row.options, row.optionValues);
    if (value) sizes.set(String(row.id), { key: sizeKey(value), label: value });
  }
  return sizes;
}

/** A fact row's item: its variant, else (a product without variants) the product. */
const itemKey = (productId: unknown, variantId: unknown) => (variantId ? String(variantId) : `p:${String(productId)}`);

/** The units returned in the window, per item (gift cards left out, as the facts leave them). */
async function returnedUnits(window: SaleFactWindow, viewer: Parameters<typeof windowNarrowing>[1]): Promise<Map<string, number>> {
  const { start, end } = periodInstants(window.period, window.timezone);
  const rows = await getDb()
    .select({ productId: saleReturnLines.productId, variantId: saleReturnLines.variantId, qty: sql<string>`sum(${saleReturnLines.qty})` })
    .from(saleReturnLines)
    .innerJoin(r, eq(r._id, saleReturnLines.returnId))
    .where(
      and(
        windowNarrowing(window, viewer, r),
        sql`${r.returnedAt} >= ${start} and ${r.returnedAt} < ${end}`,
        ne(saleReturnLines.kind, "gift_card"),
      ),
    )
    .groupBy(saleReturnLines.productId, saleReturnLines.variantId);
  return new Map(rows.map((row) => [itemKey(row.productId, row.variantId), Number(row.qty) || 0]));
}

const round3 = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;

const COLUMNS: ReportColumn[] = [
  { key: "size", kind: "text" },
  { key: "unitsSold", kind: "number" },
  { key: "qtyReturned", kind: "number" },
  { key: "netUnits", kind: "number" },
  { key: "net", kind: "money" },
  { key: "unitsShare", kind: "percent" },
];

/** The "No size" row's key: apart from every size's. */
const NO_SIZE = "\u0000";

export const salesBySize = defineReport({
  key: "sales-by-size",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const window: SaleFactWindow = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const [folds, returned] = await Promise.all([foldSaleFactsBy(window, viewer, ["product", "all"], clock.currency), returnedUnits(window, viewer)]);
    const items = folds.product;
    const sizes = await sizesOf(items.map((row) => row.variantId).filter((id): id is string => Boolean(id)));

    type Sum = { label: string; sold: number; returned: number; net: number; value: number };
    const sums = new Map<string, Sum>();
    // The biggest sellers first, so a size reads as the shop writes it most ("XXL" over a stray "2XL").
    for (const row of [...items].sort((a, b) => b.qty - a.qty)) {
      const size = row.variantId ? sizes.get(row.variantId) : undefined;
      const key = size?.key ?? NO_SIZE;
      const back = returned.get(itemKey(row.key, row.variantId)) ?? 0;
      const sum = sums.get(key) ?? { label: size?.label ?? "", sold: 0, returned: 0, net: 0, value: 0 };
      sum.sold += row.qty + back;
      sum.returned += back;
      sum.net += row.qty;
      sum.value += row.net;
      sums.set(key, sum);
    }
    const all = folds.all[0];
    const netUnits = round3([...sums.values()].reduce((total, sum) => total + sum.net, 0));
    const ordered = [...sums.entries()].sort(([a, first], [b, second]) => (a === NO_SIZE ? 1 : b === NO_SIZE ? -1 : compareSizes(first.label, second.label)));
    const shown = ordered.slice(0, input.limit);
    const rows: ReportRow[] = shown.map(([key, sum]) => ({
      cells: {
        size: key === NO_SIZE ? "reports.values.noSize" : sum.label,
        unitsSold: round3(sum.sold),
        qtyReturned: round3(sum.returned),
        netUnits: round3(sum.net),
        net: quantizeToCurrency(sum.value, clock.currency),
        unitsShare: netUnits ? Math.round((sum.net / netUnits) * 10000) / 100 : null,
      },
      ...(key === NO_SIZE ? { translate: ["size"] } : {}),
    }));
    const totalReturned = round3([...sums.values()].reduce((total, sum) => total + sum.returned, 0));
    return {
      ...resultFrame("sales-by-size", input, viewer, clock),
      columns: COLUMNS,
      rows,
      totals: {
        unitsSold: round3((all?.qty ?? 0) + totalReturned),
        qtyReturned: totalReturned,
        netUnits: round3(all?.qty ?? 0),
        net: all?.net ?? 0,
        unitsShare: netUnits ? 100 : null,
      },
      notes: [{ key: "reports.notes.salesBySize" }],
      totalRows: ordered.length,
    };
  },
});
