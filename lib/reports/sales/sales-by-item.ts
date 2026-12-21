import "server-only";

import { defineReport, NoParams } from "@/lib/reports/report-module";
import { brandNames, categoryNames } from "@/lib/reports/report-names";
import { comboPartsNotes } from "@/lib/reports/sales/combo-facts";
import { salesTable } from "@/lib/reports/sales/sales-table";

/**
 * What sold: by product (each variant its own row, named as last sold), by
 * category and by brand (through the product's current category and brand;
 * a product without one is "none"). "Sales" counts the sales a row's items
 * were on, so the rows do not add up to the total — the total line is its own
 * count. Sales by product counts a combo's parts under their own products (with
 * a note once the business has a combo): the Combo sales report has the combo.
 */

export const salesByProduct = defineReport({
  key: "sales-by-product",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const comboNotes = await comboPartsNotes();
    return salesTable(
      {
        key: "sales-by-product",
        group: "product",
        labelColumns: [
          { key: "item", kind: "text" },
          { key: "sku", kind: "text" },
        ],
        label: async () => (row) => ({
          cells: { item: row.name ?? "", sku: row.sku ?? "" },
          href: row.key ? `/products/${row.key}` : undefined,
        }),
        notes: [{ key: "reports.notes.salesCountPerRow" }, ...comboNotes],
      },
      input,
      viewer,
      clock,
    );
  },
});

export const salesByCategory = defineReport({
  key: "sales-by-category",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      {
        key: "sales-by-category",
        group: "category",
        labelColumns: [{ key: "category", kind: "text" }],
        label: async (rows) => {
          const names = await categoryNames(rows.map((row) => row.key));
          return (row) =>
            row.key
              ? { cells: { category: names.get(String(row.key)) ?? "" } }
              : { cells: { category: "reports.values.noCategory" }, translate: ["category"] };
        },
        notes: [{ key: "reports.notes.salesCountPerRow" }],
      },
      input,
      viewer,
      clock,
    ),
});

export const salesByBrand = defineReport({
  key: "sales-by-brand",
  params: NoParams,
  run: (input, viewer, clock) =>
    salesTable(
      {
        key: "sales-by-brand",
        group: "brand",
        labelColumns: [{ key: "brand", kind: "text" }],
        label: async (rows) => {
          const names = await brandNames(rows.map((row) => row.key));
          return (row) =>
            row.key
              ? { cells: { brand: names.get(String(row.key)) ?? "" } }
              : { cells: { brand: "reports.values.noBrand" }, translate: ["brand"] };
        },
        notes: [{ key: "reports.notes.salesCountPerRow" }],
      },
      input,
      viewer,
      clock,
    ),
});
