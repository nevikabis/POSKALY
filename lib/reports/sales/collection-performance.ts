import { asc, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { collectionProducts, collections, stockLevels } from "@/lib/pg/schema";
import { quantizeToCurrency } from "@/lib/intl/money";
import { branchCondition } from "../report-context";
import { defineReport, NoParams, resultFrame } from "../report-module";
import type { ReportColumn, ReportRow } from "../report-types";
import { foldSaleFactsBy, type SaleFactWindow } from "../sales/sale-facts";
import { agedStockSql } from "../inventory/stock-aging";

/**
 * BT T3 Fashion (D-767; 00-shared-foundations.md "Season ও Collection"): how each active collection did in the period:
 * its styles, the units sold net of returns and the net sales (the sales facts', as Sales by product counts them), the
 * margin on what had a cost (shown with `products.view_cost`), what is still on hand now and how much of it has been on the
 * shelf over 90 days (Stock aging's own reading: the latest arrivals fill the shelf), and how far it came to its targets. A product in two collections counts in both, so there is no totals line. Hidden while Settings → Inventory
 * "Collections" is off (`feature: "collections"`).
 */

const COLUMNS: ReportColumn[] = [
  { key: "collection", kind: "text" },
  { key: "season", kind: "text" },
  { key: "styles", kind: "number" },
  { key: "netUnits", kind: "number" },
  { key: "net", kind: "money" },
  { key: "margin", kind: "money" },
  { key: "onHand", kind: "number" },
  { key: "daysOver90", kind: "number" },
  { key: "unitsTarget", kind: "percent" },
  { key: "salesTarget", kind: "percent" },
];

const round3 = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;
const share = (value: number, target: number | null) => (target && target > 0 ? Math.round((value / target) * 10000) / 100 : null);

export const collectionPerformance = defineReport({
  key: "collection-performance",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const db = getDb();
    const rows = await db.select().from(collections).where(sql`${collections.status} = 'active'`).orderBy(sql`${collections.startsOn} desc nulls last`, asc(collections.name));
    const members = rows.length
      ? await db.select({ collectionId: collectionProducts.collectionId, productId: collectionProducts.productId }).from(collectionProducts).where(inArray(collectionProducts.collectionId, rows.map((row) => row._id)))
      : [];
    const productIds = [...new Set(members.map((member) => String(member.productId)))];
    const window: SaleFactWindow = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const [folds, levels, aged] = await Promise.all([
      productIds.length ? foldSaleFactsBy(window, viewer, ["product"], clock.currency) : Promise.resolve({ product: [] }),
      productIds.length
        ? db
            .select({ productId: stockLevels.productId, qty: sql<string>`sum(${stockLevels.onHand})` })
            .from(stockLevels)
            .where(sql`${inArray(stockLevels.productId, productIds)} and ${branchCondition(viewer.scope, input.locationId, stockLevels.locationId) ?? sql`true`}`)
            .groupBy(stockLevels.productId)
        : Promise.resolve([] as Array<{ productId: string; qty: string }>),
      productIds.length
        ? db.execute<{ product_id: string; over90: string }>(sql`select a.product_id, sum(a.on_hand - a.d30 - a.d60 - a.d90) as over90 from (${agedStockSql(viewer.scope, input.locationId, clock.now)}) a where ${inArray(sql`a.product_id`, productIds)} group by a.product_id`).then((answer) => answer.rows)
        : Promise.resolve([] as Array<{ product_id: string; over90: string }>),
    ]);
    type Sum = { units: number; net: number; cost: number; costedNet: number; costed: boolean };
    const sold = new Map<string, Sum>();
    for (const row of folds.product) {
      if (!row.key) continue;
      const sum = sold.get(String(row.key)) ?? { units: 0, net: 0, cost: 0, costedNet: 0, costed: false };
      sum.units += row.qty;
      sum.net += row.net;
      sum.cost += row.cost;
      sum.costedNet += row.costedNet;
      sum.costed ||= row.costed;
      sold.set(String(row.key), sum);
    }
    const onHand = new Map(levels.map((level) => [String(level.productId), Number(level.qty) || 0]));
    const over90 = new Map(aged.map((row) => [String(row.product_id), Number(row.over90) || 0]));

    const report: ReportRow[] = rows.map((collection) => {
      const ids = members.filter((member) => member.collectionId === collection._id).map((member) => String(member.productId));
      const totals = { units: 0, net: 0, cost: 0, costedNet: 0, costed: false, onHand: 0, over90: 0 };
      for (const id of ids) {
        const sum = sold.get(id);
        if (sum) {
          totals.units += sum.units;
          totals.net += sum.net;
          totals.cost += sum.cost;
          totals.costedNet += sum.costedNet;
          totals.costed ||= sum.costed;
        }
        totals.onHand += onHand.get(id) ?? 0;
        totals.over90 += over90.get(id) ?? 0;
      }
      const net = quantizeToCurrency(totals.net, clock.currency);
      return {
        cells: {
          collection: collection.name,
          season: collection.season ?? "",
          styles: ids.length,
          netUnits: round3(totals.units),
          net,
          margin: viewer.canViewCost && totals.costed ? quantizeToCurrency(totals.costedNet - totals.cost, clock.currency) : null,
          onHand: round3(totals.onHand),
          daysOver90: round3(totals.over90),
          unitsTarget: share(totals.units, collection.targetUnits === null ? null : Number(collection.targetUnits)),
          salesTarget: share(net, collection.targetSales === null ? null : Number(collection.targetSales)),
        },
        href: `/products/collections?id=${collection._id}`,
      };
    });
    return {
      ...resultFrame("collection-performance", input, viewer, clock),
      columns: viewer.canViewCost ? COLUMNS : COLUMNS.filter((column) => column.key !== "margin"),
      rows: report.slice(0, input.limit),
      totals: null,
      notes: [{ key: "reports.notes.collectionPerformance" }],
      totalRows: report.length,
    };
  },
});
