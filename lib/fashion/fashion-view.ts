import type * as z from "zod";
import type { SizeChartSchema, FashionStyleSchema, StyleAttributesSchema } from "@/lib/contracts/fashion";
import type { CollectionSchema } from "@/lib/contracts/collections";
import { sizeMatrixOf, type SizeMatrix } from "@/lib/fashion/size-scale";
import { splitByRatio } from "@/lib/fashion/size-ratio";

/**
 * BT T2 Fashion (D-766): what the fashion screens read and send (the size charts, a style's grid, a distribution), and the
 * pure steps between: a chart's draft and its body, a style's grid, the pieces a ratio gives each cell.
 */

export type SizeChart = z.output<typeof SizeChartSchema>;
export type FashionStyle = z.output<typeof FashionStyleSchema>;
export type StyleVariant = FashionStyle["variants"][number] & { _id: string };
/** BT T3 (D-767): a style's attributes. */
export type StyleAttributes = z.output<typeof StyleAttributesSchema>;
export type Collection = z.output<typeof CollectionSchema>;

// ── The size chart's draft ──────────────────────────────────────────────────

export interface SizeChartDraft {
  id: string | null;
  name: string;
  unit: "cm" | "in";
  measurements: string[];
  rows: Array<{ size: string; values: string[] }>;
  note: string;
  status: "active" | "archived";
  categoryIds: string[];
  productIds: string[];
  /** The names the pickers show. */
  categoryNames: Record<string, string>;
  productNames: Record<string, string>;
}

/** A new chart starts with Chest and Length, S to XL. */
export function newChartDraft(): SizeChartDraft {
  return {
    id: null,
    name: "",
    unit: "cm",
    measurements: ["Chest", "Length"],
    rows: ["S", "M", "L", "XL"].map((size) => ({ size, values: ["", ""] })),
    note: "",
    status: "active",
    categoryIds: [],
    productIds: [],
    categoryNames: {},
    productNames: {},
  };
}

export function chartDraftOf(chart: SizeChart): SizeChartDraft {
  return {
    id: chart.id,
    name: chart.name,
    unit: chart.unit,
    measurements: [...chart.measurements],
    rows: chart.rows.map((row) => ({ size: row.size, values: chart.measurements.map((_, index) => row.values[index] ?? "") })),
    note: chart.note ?? "",
    status: chart.status,
    categoryIds: chart.categories.map((category) => category.id),
    productIds: chart.products.map((product) => product.id),
    categoryNames: Object.fromEntries(chart.categories.map((category) => [category.id, category.name])),
    productNames: Object.fromEntries(chart.products.map((product) => [product.id, product.name])),
  };
}

/** A measurement added (a blank value in every row) or removed (its column out of every row). */
export function withMeasurement(draft: SizeChartDraft, name: string): SizeChartDraft {
  return { ...draft, measurements: [...draft.measurements, name], rows: draft.rows.map((row) => ({ ...row, values: [...row.values, ""] })) };
}
export function withoutMeasurement(draft: SizeChartDraft, index: number): SizeChartDraft {
  return {
    ...draft,
    measurements: draft.measurements.filter((_, at) => at !== index),
    rows: draft.rows.map((row) => ({ ...row, values: row.values.filter((_, at) => at !== index) })),
  };
}

/** What the save sends: trimmed, blank values null, blank rows left out. */
export function chartBodyOf(draft: SizeChartDraft) {
  return {
    name: draft.name.trim(),
    unit: draft.unit,
    measurements: draft.measurements.map((measure) => measure.trim()),
    rows: draft.rows
      .filter((row) => row.size.trim() || row.values.some((value) => value.trim()))
      .map((row) => ({ size: row.size.trim(), values: row.values.map((value) => value.trim() || null) })),
    note: draft.note.trim() || null,
    status: draft.status,
    categoryIds: draft.categoryIds,
    productIds: draft.productIds,
  };
}

// ── A style's grid ──────────────────────────────────────────────────────────

/** The style's variants as the till's grid (null when they make none: the server refused such a style already). */
export function styleMatrix(style: FashionStyle): SizeMatrix<StyleVariant> | null {
  return sizeMatrixOf(
    style.options,
    style.variants.map((variant) => ({ ...variant, _id: variant.id })),
  );
}

/** A ratio per size of the grid (one weight per column), its total for each row ticked: the pieces of each variant. */
export function ratioPieces(matrix: SizeMatrix<StyleVariant>, weights: readonly number[], totals: Readonly<Record<string, number>>): Map<string, number> {
  const pieces = new Map<string, number>();
  if (!weights.some((weight) => weight > 0)) return pieces;
  for (const row of matrix.rows) {
    const total = totals[row.label];
    if (!total || total <= 0 || !Number.isInteger(total)) continue;
    // Only the sizes the row comes in share its total.
    const made = row.cells.map((cell, index) => (cell ? (weights[index] ?? 0) : 0));
    if (!made.some((weight) => weight > 0)) continue;
    splitByRatio(total, made).forEach((quantity, index) => {
      const cell = row.cells[index];
      if (cell && quantity > 0) pieces.set(cell._id, quantity);
    });
  }
  return pieces;
}

/** The pieces of each variant at a branch available to send (none below 0). */
export function availableAt(style: FashionStyle, locationId: string): Map<string, number> {
  const branch = style.branches.find((entry) => entry.locationId === locationId);
  return new Map(Object.entries(branch?.stock ?? {}).map(([variantId, stock]) => [variantId, Math.max(0, Math.floor(Number(stock.available) || 0))]));
}
