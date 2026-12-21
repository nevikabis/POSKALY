import * as z from "zod";
import { isDay } from "@/lib/dates/business-time";
import { IncomingSerialsSchema, SerialListSchema } from "@/lib/inventory/serial-rules";
import {
  PURCHASE_ORDER_STATUSES,
  PURCHASE_RETURN_REASONS,
  SUPPLIER_BILL_STATUSES,
} from "@/lib/purchasing/purchase-statuses";

/**
 * The purchasing API's request shapes, shared by the routes and the pages'
 * server components so a pasted URL shows what the API would answer.
 * Client-safe: the forms validate with them too.
 */

export const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

/** Lines on one purchasing document. */
export const MAX_PURCHASE_LINES = 300;

const quantity = z.number().finite("The quantity must be a number").positive("The quantity must be above 0");
const money = z.number().finite("Must be a number").min(0, "Cannot be negative");
const text = (max: number) => z.string().trim().max(max);
const date = z.coerce.date();

const page = z.coerce.number().int().min(1).default(1);
const limit = z.coerce.number().int().min(1).max(100).default(20);
const search = z.string().trim().max(60).optional();
/** A list's Date filter: the period picker's value (lib/dates/date-filter.ts), on the business's calendar. */
const period = z.string().trim().max(40).optional();
/** A list sorted by a clicked column header; each list names the columns it sorts by. */
const sortOrder = z.enum(["asc", "desc"]).optional();

// ---------------------------------------------------------------------------
// Purchase orders
// ---------------------------------------------------------------------------

export const PurchaseOrderLineInputSchema = z.object({
  productId: recordId,
  variantId: recordId.nullish(),
  /** Posmic CG-37 (D-490): ordered in this pack of the item: `quantity` and `unitCost` are the pack's. */
  packUnitId: recordId.nullish(),
  quantity,
  /** Tax inside it when the order's prices include tax. */
  unitCost: money,
  /** Absent: the product's own group at the branch; null: no tax. */
  taxGroupId: recordId.nullish(),
});

export const PurchaseOrderInputSchema = z.object({
  supplierId: recordId,
  locationId: recordId,
  orderDate: date.optional(),
  expectedDate: date.nullish(),
  pricesIncludeTax: z.boolean().default(false),
  supplierReference: text(120).optional(),
  note: text(2000).optional(),
  lines: z.array(PurchaseOrderLineInputSchema).min(1, "Add at least one line").max(MAX_PURCHASE_LINES),
});
export type PurchaseOrderInput = z.infer<typeof PurchaseOrderInputSchema>;

export const CreatePurchaseOrderSchema = PurchaseOrderInputSchema.extend({
  /** Send it at once (needs `purchasing.approve`). */
  send: z.boolean().default(false),
});
export type CreatePurchaseOrderInput = z.infer<typeof CreatePurchaseOrderSchema>;

export const PurchaseNoteSchema = z.object({ note: text(500).optional() });

export const PurchaseOrderListQuerySchema = z.object({
  page,
  limit,
  search,
  /** `open`: sent or part-received, still waiting for goods. */
  status: z.enum([...PURCHASE_ORDER_STATUSES, "all", "open"]).default("all"),
  supplierId: recordId.optional(),
  location: recordId.optional(),
  /** When it was ordered. */
  date: period,
  sortBy: z.enum(["number", "supplier", "total", "orderDate"]).optional(),
  sortOrder,
});
export type PurchaseOrderListQuery = z.infer<typeof PurchaseOrderListQuerySchema>;

// ---------------------------------------------------------------------------
// Goods receipts
// ---------------------------------------------------------------------------

export const ReceiveGoodsLineSchema = z.object({
  /** Against an order: the order line. */
  purchaseOrderLineId: recordId.optional(),
  /** Without an order: the item. */
  productId: recordId.optional(),
  variantId: recordId.nullish(),
  /**
   * Posmic CG-37 (D-490): received in this pack of the item (any it is bought in, whatever the order's): `quantity`
   * and `unitCost` are the pack's. Against an order the cost defaults to the order's, read in the pack.
   */
  packUnitId: recordId.nullish(),
  quantity,
  /** Net of tax, per unit. Against an order it defaults to the order's net cost. */
  unitCost: money.optional(),
  /** G11: the batch (lot) number on the pack; needed for an item with Track batches on. */
  batchNumber: text(60).optional(),
  /** G11: the batch's expiry day. */
  expiryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").nullish(),
  /** The day the batch was made (MFG); with the item's shelf life it gives an expiry not typed. */
  manufacturedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date").nullish(),
  /** CRM 2 P35: an item with serial numbers: one per unit (a phone's second IMEI with it). */
  serials: IncomingSerialsSchema,
});

export const ReceiveGoodsSchema = z
  .object({
    purchaseOrderId: recordId.optional(),
    supplierId: recordId.optional(),
    locationId: recordId.optional(),
    receivedAt: z.custom<string>(isDay).or(date).optional(),
    supplierReference: text(120).optional(),
    note: text(2000).optional(),
    lines: z.array(ReceiveGoodsLineSchema).min(1, "Add at least one line").max(MAX_PURCHASE_LINES),
  })
  .superRefine((value, context) => {
    if (!value.purchaseOrderId && (!value.supplierId || !value.locationId)) {
      context.addIssue({ code: "custom", path: ["supplierId"], message: "Choose the supplier and the branch, or receive against an order" });
    }
    value.lines.forEach((line, index) => {
      if (value.purchaseOrderId && !line.purchaseOrderLineId) {
        context.addIssue({ code: "custom", path: ["lines", index, "purchaseOrderLineId"], message: "Name the order line" });
      }
      if (!value.purchaseOrderId) {
        if (!line.productId) context.addIssue({ code: "custom", path: ["lines", index, "productId"], message: "Choose a product" });
        if (line.unitCost === undefined) context.addIssue({ code: "custom", path: ["lines", index, "unitCost"], message: "Enter what one unit cost" });
      }
    });
  })
  .transform(({ receivedAt, ...input }) => ({
    ...input,
    // A date picker already sends the business day. Only instants need a timezone conversion.
    ...(typeof receivedAt === "string" ? { receivedAt: new Date(receivedAt), receivedOn: receivedAt } : { receivedAt, receivedOn: undefined }),
  }));
type ParsedReceiveGoods = z.infer<typeof ReceiveGoodsSchema>;
export type ReceiveGoodsInput = Omit<ParsedReceiveGoods, "receivedAt" | "receivedOn"> & {
  receivedAt?: Date;
  receivedOn?: string;
};

export const GoodsReceiptListQuerySchema = z.object({
  page,
  limit,
  search,
  billing: z.enum(["all", "unbilled", "partially_billed", "billed", "open"]).default("all"),
  supplierId: recordId.optional(),
  location: recordId.optional(),
  purchaseOrderId: recordId.optional(),
  /** When the goods arrived. */
  date: period,
  sortBy: z.enum(["number", "supplier", "value", "receivedAt"]).optional(),
  sortOrder,
});
export type GoodsReceiptListQuery = z.infer<typeof GoodsReceiptListQuerySchema>;

/** What a supplier can still be billed for at a branch: the bill form's goods. */
export const BillableQuerySchema = z.object({ supplierId: recordId, locationId: recordId });

// ---------------------------------------------------------------------------
// Supplier bills
// ---------------------------------------------------------------------------

export const BillLineInputSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("goods"),
    goodsReceiptLineId: recordId,
    /** Posmic CG-37 (D-490): billed in this pack of the item: `quantity` and `unitPrice` are the pack's. */
    packUnitId: recordId.nullish(),
    quantity,
    unitPrice: money,
    /** Absent: the receipt line's group; null: no tax. */
    taxGroupId: recordId.nullish(),
  }),
  z.object({
    kind: z.literal("charge"),
    description: z.string().trim().min(1, "Say what the charge is for").max(300),
    quantity,
    unitPrice: money,
    taxGroupId: recordId.nullish(),
  }),
]);

export const CreateSupplierBillSchema = z.object({
  supplierId: recordId,
  locationId: recordId,
  billDate: date.optional(),
  /** Absent: the bill date plus the supplier's payment terms. */
  dueDate: date.optional(),
  supplierReference: text(120).optional(),
  pricesIncludeTax: z.boolean().default(false),
  /** G17: the supplier charged no tax and the business accounts for it. Absent: the supplier's own setting. */
  reverseCharge: z.boolean().optional(),
  note: text(2000).optional(),
  lines: z.array(BillLineInputSchema).min(1, "Add at least one line").max(MAX_PURCHASE_LINES),
});
export type CreateSupplierBillInput = z.infer<typeof CreateSupplierBillSchema>;

export const SupplierBillListQuerySchema = z.object({
  page,
  limit,
  search,
  /** `open`: something still to pay; `overdue`: and past its due date. */
  status: z.enum([...SUPPLIER_BILL_STATUSES, "all", "open", "overdue"]).default("all"),
  supplierId: recordId.optional(),
  location: recordId.optional(),
  /** The bill's date. */
  date: period,
  sortBy: z.enum(["number", "supplier", "total", "due", "dueDate"]).optional(),
  sortOrder,
});
export type SupplierBillListQuery = z.infer<typeof SupplierBillListQuerySchema>;

// ---------------------------------------------------------------------------
// Supplier payments
// ---------------------------------------------------------------------------

/** A bill or, G2, an opening due (exactly one). */
export const AllocationInputSchema = z
  .object({ billId: recordId.optional(), openingDueId: recordId.optional(), amount: money })
  .refine((row) => Boolean(row.billId) !== Boolean(row.openingDueId), { message: "Choose a bill or an opening due", path: ["billId"] });

export const RecordSupplierPaymentSchema = z.object({
  supplierId: recordId,
  /** The branch the money leaves from. */
  locationId: recordId,
  paidAt: date.optional(),
  amount: z.number().finite("Must be a number").positive("A payment pays something"),
  /**
   * G16, optional: a withholding rate (Settings → Tax) — that share of `amount` is held back for the tax office;
   * the account pays the rest. Absent: the supplier's own default; null: none.
   */
  withholdingRateId: recordId.nullish(),
  /** G16, optional: the tax withheld as the certificate states it, in place of the rate's share. */
  withheldAmount: z.number().finite("Must be a number").min(0).nullish(),
  method: text(60).optional(),
  /** G2: the cash or bank account it leaves (none: the branch's cash when the method says cash, else the default bank). */
  accountId: recordId.optional(),
  reference: text(120).optional(),
  note: text(2000).optional(),
  allocations: z.array(AllocationInputSchema).max(200).default([]),
  /** Spread it over the open bills, oldest due first (ignores `allocations`). */
  autoAllocate: z.boolean().default(false),
  /** Money review gap 1: paid from a cash account the books say is short — record it anyway (`accounting.journal`). */
  allowOverdraw: z.boolean().optional(),
});
export type RecordSupplierPaymentInput = z.infer<typeof RecordSupplierPaymentSchema>;

/** Suppliers one payment run pays at most. */
export const MAX_PAYMENT_RUN = 50;

/**
 * Money review gap 3: a payment run from Payables — several suppliers paid at
 * once from one account, on one day, the same way; one ordinary payment each,
 * spread over its open bills oldest due first.
 */
export const SupplierPaymentRunSchema = z.object({
  /** The branch the money leaves from. */
  locationId: recordId,
  accountId: recordId,
  paidAt: date.optional(),
  method: text(60).optional(),
  reference: text(120).optional(),
  note: text(2000).optional(),
  payments: z
    .array(z.object({ supplierId: recordId, amount: z.number().finite("Must be a number").positive("A payment pays something") }))
    .min(1, "Choose at least one supplier")
    .max(MAX_PAYMENT_RUN)
    .refine((rows) => new Set(rows.map((row) => row.supplierId.toLowerCase())).size === rows.length, { message: "A supplier is listed twice" }),
  allowOverdraw: z.boolean().optional(),
});
export type SupplierPaymentRunInput = z.infer<typeof SupplierPaymentRunSchema>;

export const AllocateSupplierPaymentSchema = z.object({
  allocations: z.array(AllocationInputSchema).max(200).default([]),
  autoAllocate: z.boolean().default(false),
});
export type AllocateSupplierPaymentInput = z.infer<typeof AllocateSupplierPaymentSchema>;

export const SupplierPaymentListQuerySchema = z.object({
  page,
  limit,
  search,
  /** `advance`: something still unallocated. */
  allocation: z.enum(["all", "advance"]).default("all"),
  supplierId: recordId.optional(),
  location: recordId.optional(),
  status: z.enum(["posted", "reversed"]).optional(),
  /** When it was paid. */
  date: period,
  sortBy: z.enum(["number", "supplier", "amount", "paidAt"]).optional(),
  sortOrder,
});
export type SupplierPaymentListQuery = z.infer<typeof SupplierPaymentListQuerySchema>;

// ---------------------------------------------------------------------------
// Purchase returns
// ---------------------------------------------------------------------------

export const CreatePurchaseReturnSchema = z.object({
  goodsReceiptId: recordId,
  returnedAt: date.optional(),
  reason: z.enum(PURCHASE_RETURN_REASONS),
  note: text(2000).optional(),
  lines: z
    // CRM 2 P35: an item with serial numbers names the units going back.
    // Posmic CG-37 (D-490): `packUnitId`: sent back in this pack of the item (any it is bought in): `quantity` is the pack's.
    .array(z.object({ goodsReceiptLineId: recordId, packUnitId: recordId.nullish(), quantity, serials: SerialListSchema }))
    .min(1, "Add at least one line")
    .max(MAX_PURCHASE_LINES),
});
export type CreatePurchaseReturnInput = z.infer<typeof CreatePurchaseReturnSchema>;

/** A return's credit taken off the supplier's open bills: by hand, or oldest due first. */
export const ApplyReturnCreditSchema = z.object({
  allocations: z.array(z.object({ billId: recordId, amount: money })).max(200).default([]),
  autoAllocate: z.boolean().default(false),
});
export type ApplyReturnCreditInput = z.infer<typeof ApplyReturnCreditSchema>;

/** Money a supplier paid back: a return's credit, or a payment's advance. */
export const RecordSupplierRefundSchema = z.object({
  amount: z.number().finite("Must be a number").positive("A refund brings something back"),
  /** When it came in (none: today). */
  receivedAt: date.optional(),
  /** How it came, in words. */
  method: text(60).optional(),
  /** The cash or bank account it came into (none: the branch's cash when the method says cash, else the default bank). */
  accountId: recordId.optional(),
  reference: text(120).optional(),
  note: text(2000).optional(),
});
export type RecordSupplierRefundInput = z.infer<typeof RecordSupplierRefundSchema>;

/** A reversal or a void: why. */
export const PurchaseReversalSchema = z.object({ reason: text(500).pipe(z.string().min(1, "Say why")) });

export const PurchaseReturnListQuerySchema = z.object({
  page,
  limit,
  search,
  supplierId: recordId.optional(),
  location: recordId.optional(),
  goodsReceiptId: recordId.optional(),
  /** When the goods went back. */
  date: period,
  sortBy: z.enum(["number", "supplier", "value", "returnedAt"]).optional(),
  sortOrder,
});
export type PurchaseReturnListQuery = z.infer<typeof PurchaseReturnListQuerySchema>;

// ---------------------------------------------------------------------------
// Items to buy
// ---------------------------------------------------------------------------

export const PurchasableItemsQuerySchema = z.object({
  search: z.string().trim().max(60).default(""),
  locationId: recordId.optional(),
  limit: z.coerce.number().int().min(1).max(30).default(15),
});
export type PurchasableItemsQuery = z.infer<typeof PurchasableItemsQuerySchema>;
