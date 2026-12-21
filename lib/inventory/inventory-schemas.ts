import * as z from "zod";
import { ADJUSTMENT_STATUSES, MANUAL_ADJUSTMENT_REASONS } from "@/lib/inventory/adjustment-reasons";
import { STOCK_MOVEMENT_KINDS } from "@/lib/inventory/stock-kinds";
import { STOCK_COUNT_SCOPES, STOCK_COUNT_STATUSES } from "@/lib/inventory/count-rules";
import { LOW_STOCK_FILTERS, STOCK_FILTERS } from "@/lib/inventory/stock-status";
import { TRANSFER_STATUSES } from "@/lib/inventory/transfer-rules";
import { IncomingSerialsSchema, ItemSerialsSchema, SerialListSchema } from "@/lib/inventory/serial-rules";

/**
 * The inventory API's request shapes, shared by the routes and the pages'
 * server components so a pasted URL shows what the API would answer.
 */

export const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

const quantity = z
  .number()
  .finite("The quantity must be a number")
  .refine((value) => value !== 0, "The quantity cannot be 0");

export const MAX_ADJUSTMENT_LINES = 200;

export const AdjustmentLineInputSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  /** Signed: + brings units in, − takes them out. */
  qtyChange: quantity,
  /** G11: the batch the units come out of or go into (Track batches items); none: soonest expiry first, or no batch. */
  batchNumber: z.string().trim().max(60).optional(),
  /** G11: a new batch's expiry, on a line that brings units in. */
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").nullish(),
  /** A new batch's made day (MFG); with the item's shelf life it gives an expiry not typed. */
  manufacturedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").nullish(),
  /** CRM 2 P35: an item with serial numbers names its units, written off or brought in (used when the adjustment applies at once). */
  serials: IncomingSerialsSchema,
});

export const CreateAdjustmentSchema = z.object({
  locationId: recordId,
  reason: z.enum(MANUAL_ADJUSTMENT_REASONS),
  note: z.string().trim().max(500).optional(),
  lines: z.array(AdjustmentLineInputSchema).min(1, "Add at least one line").max(MAX_ADJUSTMENT_LINES),
  /** Where it was raised: the Adjustments form or a save on the inventory list. */
  origin: z.enum(["manual", "inventory_screen"]).default("manual"),
});
export type CreateAdjustmentInput = z.infer<typeof CreateAdjustmentSchema>;

export const DecisionSchema = z.object({
  note: z.string().trim().max(500).optional(),
  /** CRM 2 P35: an approval names the units of the items with serial numbers it moves. */
  serials: ItemSerialsSchema,
});

export const AdjustmentListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(60).optional(),
  status: z.enum([...ADJUSTMENT_STATUSES, "all"]).optional(),
  location: recordId.optional(),
  /** The period picker's value (lib/inventory/inventory-period.ts): when it was raised. */
  date: z.string().trim().max(40).optional(),
  sortBy: z.enum(["number", "createdAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
export type AdjustmentListQuery = z.infer<typeof AdjustmentListQuerySchema>;

export { STOCK_FILTERS };

export const InventoryListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  search: z.string().trim().max(100).optional(),
  location: recordId.optional(),
  stockLevel: z.enum(STOCK_FILTERS).default("all"),
  barcodeStatus: z.enum(["all", "withBarcode", "withoutBarcode"]).default("all"),
  sortBy: z.enum(["productName", "sku", "barcode", "available", "bin"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
export type InventoryListQuery = z.infer<typeof InventoryListQuerySchema>;

/** The inventory list's file: the list's own filters and sort, every page, in the screen's language; the data file (CSV) or the list printed (PDF). */
export const InventoryExportQuerySchema = InventoryListQuerySchema.omit({ page: true, limit: true }).extend({
  locale: z.string().trim().max(10).optional(),
  format: z.enum(["csv", "pdf"]).default("csv"),
});

export const MovementListQuerySchema = z.object({
  productId: recordId.optional(),
  variantId: recordId.optional(),
  location: recordId.optional(),
  kind: z.enum(STOCK_MOVEMENT_KINDS).optional(),
  oversold: z.enum(["1", "true"]).optional(),
  /** The period picker's value (lib/inventory/inventory-period.ts): when the units moved. */
  date: z.string().trim().max(40).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type MovementListQuery = z.infer<typeof MovementListQuerySchema>;

export const LowStockQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(30),
  search: z.string().trim().max(100).optional(),
  location: recordId.optional(),
  /** Low, out or below zero (lib/inventory/stock-status.ts); none or "all": every row. */
  status: z.enum(LOW_STOCK_FILTERS).optional(),
});
export type LowStockQuery = z.infer<typeof LowStockQuerySchema>;

/** Inventory → Low stock → Draft purchase orders: the list's own filters, every page. */
export const LowStockOrderSchema = LowStockQuerySchema.pick({ search: true, location: true, status: true });

export const ReorderLevelSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  locationId: recordId,
  /** Null puts the branch back on the variant's, the product's or the business default. */
  reorderLevel: z.number().finite().min(0).max(1_000_000).nullable(),
});

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

const positiveQuantity = z.number().finite("The quantity must be a number").positive("The quantity must be more than 0");

export const TransferLineInputSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  quantity: positiveQuantity,
});

export const MAX_TRANSFER_LINES = 200;

export const CreateTransferSchema = z.object({
  fromLocationId: recordId,
  toLocationId: recordId,
  items: z.array(TransferLineInputSchema).min(1, "Add at least one item").max(MAX_TRANSFER_LINES),
  note: z.string().trim().max(2000).optional(),
  reference: z.string().trim().max(120).optional(),
  /** `ready_to_ship` skips the draft stage: the transfer is created ready. */
  status: z.enum(["draft", "ready_to_ship"]).default("draft"),
});
export type CreateTransferInput = z.infer<typeof CreateTransferSchema>;

export const UpdateTransferSchema = CreateTransferSchema.omit({ status: true });
export type UpdateTransferInput = z.infer<typeof UpdateTransferSchema>;

export const ReceiveTransferSchema = z.object({
  lines: z
    .array(
      z.object({
        productId: recordId,
        variantId: recordId.nullish(),
        accepted: z.number().finite().min(0),
        rejected: z.number().finite().min(0),
        /** CRM 2 P35: the accepted and the rejected units of an item with serial numbers; none when every unit on its way arrives accepted. */
        serials: SerialListSchema,
        rejectedSerials: SerialListSchema,
      }),
    )
    .min(1, "Enter at least one unit to receive or reject")
    .max(MAX_TRANSFER_LINES),
  note: z.string().trim().max(2000).optional(),
});
export type ReceiveTransferInput = z.infer<typeof ReceiveTransferSchema>;

export const TransferActionSchema = z.object({ note: z.string().trim().max(2000).optional() });

/** CRM 2 P35: shipping names the units of the items with serial numbers that leave. */
export const ShipTransferSchema = z.object({ serials: ItemSerialsSchema });

export const TransferListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(60).optional(),
  status: z.enum([...TRANSFER_STATUSES, "all"]).optional(),
  /** Either end. */
  location: recordId.optional(),
  /** The period picker's value (lib/inventory/inventory-period.ts): when it was created. */
  date: z.string().trim().max(40).optional(),
  sortBy: z.enum(["number", "updatedAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
export type TransferListQuery = z.infer<typeof TransferListQuerySchema>;

// ---------------------------------------------------------------------------
// Stock counts
// ---------------------------------------------------------------------------

export const StartCountSchema = z.object({
  locationId: recordId,
  scope: z.enum(STOCK_COUNT_SCOPES).default("partial"),
  note: z.string().trim().max(1000).optional(),
});

export const CountItemsSchema = z.object({
  items: z.array(z.object({ productId: recordId, variantId: recordId.nullish() })).min(1).max(200),
});

export const CountLinesSchema = z.object({
  lines: z
    .array(
      z.object({
        productId: recordId,
        variantId: recordId.nullish(),
        counted: z.number().finite().min(0).nullable(),
        /** G11: an item kept by batch counted batch by batch; `counted` is then their sum (with `noBatch`). */
        batches: z
          .array(
            z.object({
              number: z.string().trim().min(1, "Type the batch number").max(60),
              expiry: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").nullish(),
              counted: z.number().finite().min(0),
            }),
          )
          .max(200)
          .optional(),
        noBatch: z.number().finite().min(0).optional(),
      }),
    )
    .min(1)
    .max(500),
});

export const CountScanSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  quantity: z.number().finite().positive().max(100_000).optional(),
});

/** CRM 2 P35: a count scans a unit by its serial number; the item is the serial's. */
export const CountSerialScanSchema = z.object({ serial: z.string().trim().min(1, "Type the serial number").max(160) });

export const CountListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().trim().max(60).optional(),
  status: z.enum([...STOCK_COUNT_STATUSES, "all"]).optional(),
  location: recordId.optional(),
  /** The period picker's value (lib/inventory/inventory-period.ts): when it was started. */
  date: z.string().trim().max(40).optional(),
  sortBy: z.enum(["number", "createdAt"]).optional(),
  sortOrder: z.enum(["asc", "desc"]).optional(),
});
