import { and, inArray, ne, sql } from "drizzle-orm";

import { brokenRowsOf, sizeMatrixOf, type MatrixOption } from "@/lib/fashion/size-scale";
import { getDb } from "@/lib/pg/client";
import { locations, products, stockLevels } from "@/lib/pg/schema";
import { canAccessLocation } from "../../access/scope";
import { isValidId } from "../../ids";
import { loadProducts } from "../../products/product-record";
import { productTracksStock } from "../../products/stock-policy";
import { defineReport, NoParams, resultFrame } from "../report-module";
import type { ReportColumn, ReportRow } from "../report-types";

/**
 * BT T2 Fashion (D-766): broken size sets. Per branch, each style's colour (a row of its size grid) the branch holds only
 * part of: some sizes in stock, others at none, so a customer asking for the missing one walks out. The expected set is
 * the sizes the row comes in (fashion/size-scale.ts `brokenRowsOf`); a row with every size out is sold out (Low stock has
 * it), not broken. Stock is available (on hand − reserved) now. Beside each missing size, the other branches that have
 * it, most first: the replenishment list (a transfer from there, or a reorder when none has it).
 *
 * A style is an active stock product whose variants make a grid; one a branch does not sell (its "sold at" list leaves
 * the branch out) is not that branch's. The branches are the viewer's (or the one asked), active and holding stock.
 * Scheduled, the report is the shop's alert (Reports › Schedules).
 */

const COLUMNS: ReportColumn[] = [
  { key: "branch", kind: "text" },
  { key: "style", kind: "text" },
  { key: "colour", kind: "text" },
  { key: "missingSizes", kind: "text" },
  { key: "sizesInStock", kind: "text" },
  { key: "elsewhere", kind: "text" },
];

const qty = (value: number) => String(Math.round(value * 1000) / 1000);

export const brokenSizes = defineReport({
  key: "broken-sizes",
  params: NoParams,
  run: async (input, viewer, clock) => {
    const db = getDb();
    const places = (await db.select({ id: locations._id, name: locations.name, isActive: locations.isActive, stocksInventory: locations.stocksInventory }).from(locations)).filter(
      (place) => place.isActive !== false && place.stocksInventory !== false,
    );
    const names = new Map(places.map((place) => [String(place.id), place.name]));
    const asked = input.locationId && isValidId(input.locationId) ? input.locationId.toLowerCase() : null;
    const shown = places
      .filter((place) => canAccessLocation(viewer.scope, String(place.id)) && (!asked || String(place.id) === asked))
      .sort((a, b) => a.name.localeCompare(b.name));

    const candidates = shown.length
      ? await db
          .select({ id: products._id })
          .from(products)
          .where(and(ne(products.status, "archived"), sql`jsonb_array_length(${products.options}) > 0`))
      : [];
    const styles = (await loadProducts(candidates.map((row) => String(row.id))))
      .filter((product) => product.status !== "archived" && productTracksStock(product) && (product.variants ?? []).length > 0)
      .map((product) => {
        const options: MatrixOption[] = (product.options ?? []).map((option) => ({ _id: String(option._id), name: option.name, values: option.values.map((value) => ({ _id: String(value._id), value: value.value })) }));
        const variants = (product.variants ?? []).map((variant) => ({ _id: String(variant._id), optionValues: (variant.optionValues ?? []).map((entry) => ({ optionId: String(entry.optionId), value: entry.value })) }));
        return { product, matrix: sizeMatrixOf(options, variants) };
      })
      .filter((style): style is typeof style & { matrix: NonNullable<typeof style.matrix> } => style.matrix !== null)
      .sort((a, b) => a.product.name.localeCompare(b.product.name));

    // Every branch's stock of them, for the branch's own figure and the others beside a missing size.
    const levels = styles.length
      ? await db
          .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand, reserved: sql<number>`0`.mapWith(Number) })
          .from(stockLevels)
          .where(and(inArray(stockLevels.productId, styles.map((style) => String(style.product._id))), inArray(stockLevels.locationId, places.map((place) => place.id))))
      : [];
    const available = new Map<string, number>();
    for (const level of levels) {
      if (!level.variantId) continue;
      available.set(`${level.variantId}|${level.locationId}`, (Number(level.onHand) || 0) - (Number(level.reserved) || 0));
    }
    const at = (variantId: string, locationId: string) => available.get(`${variantId}|${locationId}`) ?? 0;

    const rows: ReportRow[] = [];
    for (const place of shown) {
      const here = String(place.id);
      for (const { product, matrix } of styles) {
        const soldAt = product.availableAt ?? [];
        if (soldAt.length > 0 && !soldAt.map(String).includes(here)) continue;
        for (const broken of brokenRowsOf(matrix, (variant) => at(variant._id, here))) {
          const row = matrix.rows.find((entry) => entry.label === broken.label)!;
          const elsewhere = broken.missing
            .map((size) => {
              const variant = row.cells[matrix.sizes.indexOf(size)]!;
              const others = places
                .filter((other) => String(other.id) !== here && at(variant._id, String(other.id)) > 0)
                .map((other) => ({ name: other.name, quantity: at(variant._id, String(other.id)) }))
                .sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name));
              return others.length ? `${size}: ${others.map((other) => `${other.name} ${qty(other.quantity)}`).join(", ")}` : null;
            })
            .filter(Boolean)
            .join(" · ");
          rows.push({
            cells: {
              branch: names.get(here) ?? "",
              style: product.name,
              colour: broken.label,
              missingSizes: broken.missing.join(", "),
              sizesInStock: broken.inStock.map((entry) => `${entry.size} ${qty(entry.quantity)}`).join(", "),
              elsewhere,
            },
            href: `/products/${String(product._id)}`,
          });
        }
      }
    }
    return {
      ...resultFrame("broken-sizes", input, viewer, clock),
      columns: COLUMNS,
      rows: rows.slice(0, input.limit),
      totals: null,
      notes: [{ key: "reports.notes.brokenSizes" }],
      totalRows: rows.length,
    };
  },
});

