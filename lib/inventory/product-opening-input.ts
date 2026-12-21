import * as z from "zod";

/**
 * Opening stock typed on the product screen: the units a business already
 * holds of one product when it starts, branch by branch, given while the
 * product is created (`POST /api/products`, `openingStock`) or later from its
 * edit page (`POST /api/products/[id]/opening-stock`) at a branch where the
 * item has no stock history yet. The same `opening` movements and the same
 * journal as the CSV import (lib/inventory/opening-stock.ts).
 *
 * Client-safe: the form and the routes read the same shape.
 */

export const MAX_PRODUCT_OPENING_LINES = 200;

const RecordIdString = z.string().trim().regex(/^[a-f0-9]{24}$/i, "Choose a valid entry");
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Write the date as YYYY-MM-DD");

export const ProductOpeningLineSchema = z.object({
  locationId: RecordIdString,
  /** A stored variant, on the edit page. */
  variantId: RecordIdString.nullish(),
  /** A variant of the product being created, by its position in the payload's `variants`. */
  variantIndex: z.number().int().min(0).max(10_000).optional(),
  qty: z.number().finite().positive("The quantity must be above 0"),
  /** Absent: the item's own cost; neither known leaves it unknown, never 0. */
  unitCost: z.number().finite().min(0, "The unit cost cannot be negative").nullish(),
  batch: z.string().trim().max(60).optional(),
  expiry: Day.nullish(),
  /** The day the batch was made (MFG); with the product's shelf life it gives an expiry not typed. */
  manufactured: Day.nullish(),
});

export const ProductOpeningStockSchema = z.object({
  /** The business day the stock is counted as of; absent is today. */
  asOf: Day.optional(),
  lines: z.array(ProductOpeningLineSchema).min(1, "Add a line").max(MAX_PRODUCT_OPENING_LINES),
});

export type ProductOpeningLineInput = z.infer<typeof ProductOpeningLineSchema>;
export type ProductOpeningStockInput = z.infer<typeof ProductOpeningStockSchema>;

export interface ProductOpeningBranch {
  _id: string;
  name: string;
  isDefault: boolean;
}

/** What the product screen needs to offer opening stock; absent when the viewer may not give it. */
export interface ProductOpeningContext {
  /** Active stock-holding branches the viewer works at, default first. */
  branches: ProductOpeningBranch[];
  /** Today in the business timezone (`YYYY-MM-DD`): the latest "as of". */
  today: string;
  /** The last closed business day, if the books are closed: the "as of" must come after it. */
  closedThrough: string | null;
}

/** An item at a branch on the edit page: open while it has no stock history there. */
export interface ProductOpeningSlot {
  locationId: string;
  variantId: string | null;
  open: boolean;
}

export interface ProductOpeningSummary {
  rows: number;
  units: number;
  /** Σ qty × cost over the rows whose cost is known (absent without `products.view_cost`). */
  value?: number;
  unknownCost: number;
  replayed: boolean;
}
