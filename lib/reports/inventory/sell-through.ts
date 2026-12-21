import { and, inArray, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { categories, products, stockLevels, stockMovements } from "@/lib/pg/schema";
import { collectionsOfProducts } from "../../collections/collections";
import { branchCondition, periodInstants } from "../report-context";
import { defineReport, NoParams, resultFrame } from "../report-module";
import type { ReportColumn, ReportRow } from "../report-types";
import { foldSaleFactsBy, type SaleFactWindow } from "../sales/sale-facts";

/**
 * BT T3 Fashion (D-767; 00-shared-foundations.md "Sell-through"): sell-through, a shared report (every shop reads it;
 * a fashion shop lives by it). For each style (all its sizes and colours), collection or category: the units received in
 * the period, the units sold net of returns in it (the sales facts', as Sales by product counts them), their ratio, and
 * what is on hand now.
 *
 * Received is what came in to be sold: opening stock and goods received, less what went back to the supplier; with one
 * branch asked, the transfers in too (to the shop as a whole a transfer is no new stock). With nothing received in the
 * period the ratio is not given ("—"): a period's sales of older stock are no sell-through of it. A product in two
 * collections counts in both; the totals line counts it once.
 */

const COLUMNS = (label: string): ReportColumn[] => [
  { key: label, kind: "text" },
  { key: "received", kind: "number" },
  { key: "netUnits", kind: "number" },
  { key: "sellThrough", kind: "percent" },
  { key: "onHand", kind: "number" },
];

const round3 = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;
const ratio = (sold: number, received: number) => (received > 0 ? Math.round((sold / received) * 10000) / 100 : null);

type Figures = { received: number; sold: number; onHand: number };
const add = (into: Figures, from: Figures) => {
  into.received += from.received;
  into.sold += from.sold;
  into.onHand += from.onHand;
};

export const sellThrough = defineReport({
  key: "sell-through",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const db = getDb();
    const period = input.period!;
    const by = (input.options.groupBy as "product" | "collection" | "category" | undefined) ?? "product";
    const window: SaleFactWindow = { period, timezone: clock.timezone, locationId: input.locationId };
    const { start, end } = periodInstants(period, clock.timezone);
    const oneBranch = Boolean(input.locationId);
    const inbound = oneBranch ? sql`('opening', 'purchase_receipt', 'purchase_return', 'transfer_in')` : sql`('opening', 'purchase_receipt', 'purchase_return')`;
    const branch = (column: typeof stockMovements.locationId | typeof stockLevels.locationId) => branchCondition(viewer.scope, input.locationId, column) ?? sql`true`;

    const [folds, received, levels] = await Promise.all([
      foldSaleFactsBy(window, viewer, ["product"], clock.currency),
      db
        .select({ productId: stockMovements.productId, qty: sql<string>`sum(${stockMovements.qty})` })
        .from(stockMovements)
        .where(and(sql`${stockMovements.kind} in ${inbound}`, sql`${stockMovements.at} >= ${start} and ${stockMovements.at} < ${end}`, branch(stockMovements.locationId)))
        .groupBy(stockMovements.productId),
      db
        .select({ productId: stockLevels.productId, qty: sql<string>`sum(${stockLevels.onHand})` })
        .from(stockLevels)
        .where(branch(stockLevels.locationId))
        .groupBy(stockLevels.productId),
    ]);

    // Per product: a style's sizes and colours together.
    const perProduct = new Map<string, Figures>();
    const figuresOf = (id: string) => {
      let figures = perProduct.get(id);
      if (!figures) perProduct.set(id, (figures = { received: 0, sold: 0, onHand: 0 }));
      return figures;
    };
    for (const row of received) figuresOf(String(row.productId)).received += Number(row.qty) || 0;
    for (const row of folds.product) if (row.key) figuresOf(String(row.key)).sold += row.qty;
    // On hand only for products the period moved: a list of every product in the shop is the stock report's.
    for (const row of levels) if (perProduct.has(String(row.productId))) figuresOf(String(row.productId)).onHand += Number(row.qty) || 0;

    const ids = [...perProduct.keys()];
    const named = ids.length
      ? await db.select({ id: products._id, name: products.name, categoryId: products.categoryId, kind: products.kind }).from(products).where(inArray(products._id, ids))
      : [];
    const stock = named.filter((product) => product.kind === "stock");
    const groups = new Map<string, { label: string; figures: Figures }>();
    const into = (key: string, label: string, figures: Figures) => {
      const group = groups.get(key) ?? { label, figures: { received: 0, sold: 0, onHand: 0 } };
      add(group.figures, figures);
      groups.set(key, group);
    };
    if (by === "collection") {
      const memberships = await collectionsOfProducts(stock.map((product) => String(product.id)));
      for (const product of stock) for (const collection of memberships.get(String(product.id)) ?? []) into(collection.id, collection.name, perProduct.get(String(product.id))!);
    } else if (by === "category") {
      const categoryIds = [...new Set(stock.map((product) => product.categoryId).filter((id): id is string => Boolean(id)))];
      const names = new Map(
        (categoryIds.length ? await db.select({ id: categories._id, name: categories.name }).from(categories).where(inArray(categories._id, categoryIds)) : []).map((row) => [String(row.id), row.name]),
      );
      for (const product of stock) into(product.categoryId ?? "", product.categoryId ? (names.get(String(product.categoryId)) ?? "") : "", perProduct.get(String(product.id))!);
    } else {
      for (const product of stock) into(String(product.id), product.name, perProduct.get(String(product.id))!);
    }

    const label = by === "collection" ? "collection" : by === "category" ? "category" : "item";
    const ordered = [...groups.entries()].sort(([, a], [, b]) => (ratio(b.figures.sold, b.figures.received) ?? -1) - (ratio(a.figures.sold, a.figures.received) ?? -1) || b.figures.sold - a.figures.sold || a.label.localeCompare(b.label));
    const rows: ReportRow[] = ordered.slice(0, input.limit).map(([key, group]) => ({
      cells: {
        [label]: by === "category" && !key ? "reports.values.noCategory" : group.label,
        received: round3(group.figures.received),
        netUnits: round3(group.figures.sold),
        sellThrough: ratio(group.figures.sold, group.figures.received),
        onHand: round3(group.figures.onHand),
      },
      ...(by === "category" && !key ? { translate: [label] } : {}),
      ...(by === "product" ? { href: `/products/${key}` } : {}),
    }));
    const total: Figures = { received: 0, sold: 0, onHand: 0 };
    for (const product of stock) add(total, perProduct.get(String(product.id))!);
    return {
      ...resultFrame("sell-through", input, viewer, clock),
      columns: COLUMNS(label),
      rows,
      totals: { received: round3(total.received), netUnits: round3(total.sold), sellThrough: ratio(total.sold, total.received), onHand: round3(total.onHand) },
      notes: [{ key: "reports.notes.sellThrough" }],
      totalRows: ordered.length,
    };
  },
});

