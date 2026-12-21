import { inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { styleAttributes } from "@/lib/pg/schema";
import { quantizeToCurrency } from "@/lib/intl/money";
import { defineReport, NoParams, resultFrame } from "../report-module";
import type { ReportColumn, ReportRow } from "../report-types";
import { foldSaleFactsBy, type SaleFactWindow } from "../sales/sale-facts";

/**
 * BT T3 Fashion (D-767): sales by a style's attribute (a fashion shop's, `fashion.sizing`): the units sold net of returns,
 * the net sales and the share of the units of each gender, fit, fabric, neckline, sleeve or age range (the toolbar's
 * choice), every style, size and colour of it together. The sales facts', so the totals are Sales by product's. A style
 * whose attribute is not said is on the "Not said" row last. The values are the attribute's words as the Style card
 * names them (fabric as written; ages as "3–5").
 */

export const ATTRIBUTE_GROUPS = ["gender", "fit", "fabric", "neckline", "sleeve", "age"] as const;
type AttributeGroup = (typeof ATTRIBUTE_GROUPS)[number];

const COLUMNS: ReportColumn[] = [
  { key: "attribute", kind: "text" },
  { key: "netUnits", kind: "number" },
  { key: "net", kind: "money" },
  { key: "unitsShare", kind: "percent" },
];

const NOT_SAID = "\u0000";
const words = (value: string) => value.replace(/_/g, " ").replace(/^./, (letter) => letter.toUpperCase());
const round3 = (value: number) => Math.round((value + Number.EPSILON) * 1000) / 1000;

export const salesByAttribute = defineReport({
  key: "sales-by-attribute",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const by: AttributeGroup = (ATTRIBUTE_GROUPS as readonly string[]).includes(String(input.options.groupBy)) ? (input.options.groupBy as AttributeGroup) : "gender";
    const window: SaleFactWindow = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    const folds = await foldSaleFactsBy(window, viewer, ["product", "all"], clock.currency);
    const ids = [...new Set(folds.product.map((row) => row.key).filter((key): key is string => typeof key === "string"))];
    const attributes = new Map(
      (ids.length ? await getDb().select().from(styleAttributes).where(inArray(styleAttributes.productId, ids)) : []).map((row) => [String(row.productId), row]),
    );
    const valueOf = (productId: string): string => {
      const row = attributes.get(productId);
      if (!row) return NOT_SAID;
      if (by === "age") {
        if (row.ageFrom === null && row.ageTo === null) return NOT_SAID;
        return row.ageFrom === row.ageTo ? String(row.ageFrom ?? row.ageTo) : `${row.ageFrom ?? 0}–${row.ageTo ?? "99"}`;
      }
      const value = row[by];
      return value ? (by === "fabric" ? value : words(value)) : NOT_SAID;
    };
    const sums = new Map<string, { units: number; net: number }>();
    for (const row of folds.product) {
      const key = typeof row.key === "string" ? valueOf(row.key) : NOT_SAID;
      const sum = sums.get(key) ?? { units: 0, net: 0 };
      sum.units += row.qty;
      sum.net += row.net;
      sums.set(key, sum);
    }
    const all = folds.all[0];
    const units = all?.qty ?? 0;
    const ordered = [...sums.entries()].sort(([a, first], [b, second]) => (a === NOT_SAID ? 1 : b === NOT_SAID ? -1 : second.units - first.units || a.localeCompare(b)));
    const rows: ReportRow[] = ordered.slice(0, input.limit).map(([key, sum]) => ({
      cells: {
        attribute: key === NOT_SAID ? "reports.values.notSaid" : key,
        netUnits: round3(sum.units),
        net: quantizeToCurrency(sum.net, clock.currency),
        unitsShare: units ? Math.round((sum.units / units) * 10000) / 100 : null,
      },
      ...(key === NOT_SAID ? { translate: ["attribute"] } : {}),
    }));
    return {
      ...resultFrame("sales-by-attribute", input, viewer, clock),
      columns: COLUMNS,
      rows,
      totals: { netUnits: round3(units), net: all?.net ?? 0, unitsShare: units ? 100 : null },
      notes: [{ key: "reports.notes.salesByAttribute" }],
      totalRows: ordered.length,
    };
  },
});
