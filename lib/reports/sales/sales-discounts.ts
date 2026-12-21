import "server-only";

import * as z from "zod";
import { quantizeToCurrency } from "@/lib/intl/money";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { FactTotals } from "@/lib/reports/sales/sale-facts";
import { comboSavingsBy, savingRowKey } from "@/lib/reports/sales/combo-facts";
import { discountsBySource } from "@/lib/reports/sales/discount-sources";
import { factLabelColumns, factLabeller, foldFactsBy } from "@/lib/reports/sales/fact-groups";
import { promotionSavingsBy } from "@/lib/reports/sales/promotion-facts";
import { VOIDS_NOTE } from "@/lib/reports/sales/sales-table";
import type { ReportRow } from "@/lib/reports/report-types";

/**
 * Discounts given (G1 of the 2026-10-18 report mapping): by the cashier who
 * rang the sale up, by item, by customer or by day. A line's discount is its
 * own and its share of the sale-wide one (`discount` in sale-facts: list
 * price × units − net, before tax); a return gives its share back and a void
 * all of it, on their own days. "Before discounts" is the net plus the
 * discount, so the percent is of what the goods would have sold for. Items
 * and customers without any discount are left out; every cashier, branch and
 * day shows, a zero included.
 *
 * A combo's saving is an offer, not a discount someone gave
 * (docs/COMBO_PLAN.md §6 Phase 4A): it is taken off the rows — a combo counts
 * there at its combo price — and shown on a "Combo savings" row of its own
 * below them, so the rows and that row add up to the totals line. A discount
 * given on top of a combo stays on the rows. Without a combo sold, nothing
 * changes.
 *
 * "By kind" (`source`, CRM §4.10) splits the same discounts into the lines'
 * own, the sale discounts typed at the till, and coupons, one row each
 * (lib/reports/sales/discount-sources.ts).
 * A combo's saving stays off its "line" row there too, on the same row of its own.
 *
 * An automatic offer's saving (CRM 2 P42) is no one's discount either: it
 * comes off the rows the same way and shows on a "Promotions" row of its own
 * (lib/reports/sales/promotion-facts.ts), in every grouping. Without an offer
 * sold, nothing changes.
 */

const BY = ["staff", "product", "customer", "location", "day", "source"] as const;
const DROP_ZERO = new Set<string>(["product", "customer"]);

/** The discounts by kind: line, sale, coupon, and each one's share of them all; a combo's saving on a row of its own. */
async function bySourceResult(input: Parameters<typeof discountsBySource>[0], viewer: Parameters<typeof discountsBySource>[1], currency: string) {
  const [given, combos, offers] = await Promise.all([
    discountsBySource(input, viewer, currency),
    comboSavingsBy(input, viewer, "location", currency),
    promotionSavingsBy(input, viewer, "location", currency),
  ]);
  // A combo's part, and a line an automatic offer took, carry the saving as their own line discount: an offer, not a discount someone gave.
  const offered = quantizeToCurrency(combos.saving + offers.saving, currency);
  const rows = given.map((row) => (row.source === "line" && offered !== 0 ? { ...row, discount: quantizeToCurrency(row.discount - offered, currency) } : row));
  const total = quantizeToCurrency(rows.reduce((sum, row) => sum + row.discount, 0), currency);
  const share = (amount: number) => (total !== 0 ? Math.round((amount / total) * 10000) / 100 : null);
  const comboRow = combos.sales > 0 || combos.saving !== 0;
  const promotionRow = offers.sales > 0 || offers.saving !== 0;
  return {
    columns: [
      { key: "discountSource", kind: "text" as const },
      { key: "sales", kind: "number" as const },
      { key: "discount", kind: "money" as const },
      { key: "discountShare", kind: "percent" as const },
    ],
    rows: [
      ...rows.map(
        (row): ReportRow => ({
          cells: { discountSource: `reports.values.discount_${row.source}`, sales: row.sales, discount: row.discount, discountShare: share(row.discount) },
          translate: ["discountSource"],
        }),
      ),
      ...(comboRow
        ? [
            {
              cells: { discountSource: "reports.values.comboSavings", sales: combos.sales, discount: combos.saving, discountShare: null },
              translate: ["discountSource"],
              style: "muted",
            } satisfies ReportRow,
          ]
        : []),
      ...(promotionRow
        ? [
            {
              cells: { discountSource: "reports.values.promotionSavings", sales: offers.sales, discount: offers.saving, discountShare: null },
              translate: ["discountSource"],
              style: "muted",
            } satisfies ReportRow,
          ]
        : []),
    ],
    totals: { discount: quantizeToCurrency(total + offered, currency), discountShare: total !== 0 ? 100 : null },
    comboRow,
    promotionRow,
  };
}

function discountCells(row: FactTotals, currency: string) {
  const listValue = quantizeToCurrency(row.net + row.discount, currency);
  return {
    sales: row.sales,
    qty: row.qty,
    listValue,
    discount: row.discount,
    discountPercent: listValue !== 0 ? Math.round((row.discount / listValue) * 10000) / 100 : null,
    net: row.net,
  };
}

export const salesDiscounts = defineReport({
  key: "sales-discounts",
  params: z.object({ groupBy: z.enum(BY).default("staff") }),
  run: async (input, viewer, clock) => {
    const by = input.params.groupBy;
    const window = { period: input.period!, timezone: clock.timezone, locationId: input.locationId };
    if (by === "source") {
      const { comboRow, promotionRow, ...result } = await bySourceResult(window, viewer, clock.currency);
      return {
        ...resultFrame("sales-discounts", input, viewer, clock),
        ...result,
        notes: [
          { key: "reports.notes.discountSources" },
          ...(comboRow ? [{ key: "reports.notes.discountsCombo" }] : []),
          ...(promotionRow ? [{ key: "reports.notes.discountsPromotion" }] : []),
          VOIDS_NOTE,
        ],
        totalRows: result.rows.length,
      };
    }
    const [{ rows: folded, all }, combos, offers] = await Promise.all([
      foldFactsBy(window, viewer, by, clock.currency),
      comboSavingsBy(window, viewer, by, clock.currency),
      promotionSavingsBy(window, viewer, by, clock.currency),
    ]);
    // The combos' and the offers' saving off each row: what is left is the discounts people gave.
    const given = folded.map((row) => {
      const key = savingRowKey(by, row);
      const saving = (combos.byKey.get(key) ?? 0) + (offers.byKey.get(key) ?? 0);
      return saving === 0 ? row : { ...row, discount: quantizeToCurrency(row.discount - saving, clock.currency) };
    });
    const kept = DROP_ZERO.has(by) ? given.filter((row) => row.discount !== 0) : given;
    const ordered =
      by === "day"
        ? kept.sort((a, b) => String(a.key).localeCompare(String(b.key)))
        : kept.sort((a, b) => b.discount - a.discount || b.net - a.net);
    const shown = ordered.slice(0, input.limit);
    const label = await factLabeller(by, shown);
    const rows: ReportRow[] = shown.map((row) => {
      const labelled = label(row);
      return { ...labelled, cells: { ...labelled.cells, ...discountCells(row, clock.currency) } };
    });
    const comboRow = combos.sales > 0 || combos.saving !== 0;
    const promotionRow = offers.sales > 0 || offers.saving !== 0;
    const first = factLabelColumns(by)[0]!.key;
    if (comboRow) {
      rows.push({
        cells: { [first]: "reports.values.comboSavings", sales: combos.sales, qty: null, listValue: null, discount: combos.saving, discountPercent: null, net: null },
        translate: [first],
        style: "muted",
      });
    }
    if (promotionRow) {
      rows.push({
        cells: { [first]: "reports.values.promotionSavings", sales: offers.sales, qty: null, listValue: null, discount: offers.saving, discountPercent: null, net: null },
        translate: [first],
        style: "muted",
      });
    }
    return {
      ...resultFrame("sales-discounts", input, viewer, clock),
      columns: [
        ...factLabelColumns(by),
        { key: "sales", kind: "number" },
        { key: "qty", kind: "number" },
        { key: "listValue", kind: "money" },
        { key: "discount", kind: "money" },
        { key: "discountPercent", kind: "percent" },
        { key: "net", kind: "money" },
      ],
      rows,
      totals: discountCells(all, clock.currency),
      notes: [
        { key: "reports.notes.discounts" },
        ...(comboRow ? [{ key: "reports.notes.discountsCombo" }] : []),
        ...(promotionRow ? [{ key: "reports.notes.discountsPromotion" }] : []),
        VOIDS_NOTE,
      ],
      totalRows: ordered.length + (comboRow ? 1 : 0) + (promotionRow ? 1 : 0),
    };
  },
});
