import * as z from "zod";
import { component } from "./components";
import { defineRoute } from "./route";
import { IdSchema, InstantSchema, listPage, listQuery, Quantity, QuantityIn } from "./common";
import { PdfRenderSchema } from "./pdfs";

/** BT port wave 4: posmic's warranty claim contracts (packages/contracts/src/routes/inventory-ops.ts, warranty part). */

const MEMBER = ["member"] as const;
const READ = { auth: MEMBER, rateLimit: { action: "inventory:read", preset: "browse" }, tags: ["inventory"] } as const;
const WRITE = { auth: MEMBER, rateLimit: { action: "inventory:write", preset: "moderate" }, tags: ["inventory"] } as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const IdParams = z.object({ id: IdSchema });
const PdfAccepted = z.object({ pdf: PdfRenderSchema });

// ── Warranty claims ───────────────────────────────────────────────────────────

const CLAIM_STATUSES = ["received", "with_supplier", "repaired", "replaced", "refunded", "rejected", "returned"] as const;
const FAULTY_STATES = ["held", "to_supplier", "written_off", "restocked"] as const;

export const WarrantyClaimSchema = component(
  "WarrantyClaim",
  z.object({
    id: IdSchema,
    number: z.string(),
    status: z.enum(CLAIM_STATUSES),
    location: z.object({ id: IdSchema, name: z.string() }),
    customer: z.object({ id: IdSchema.nullable(), name: z.string().nullable(), phone: z.string().nullable() }),
    sale: z.object({ id: IdSchema, number: z.string().nullable(), lineId: IdSchema.nullable(), soldAt: InstantSchema.nullable() }).nullable(),
    item: z.object({ productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), variantName: z.string().nullable(), sku: z.string().nullable() }),
    serial: z.string().nullable(),
    warrantyUntil: Day.nullable(),
    inWarranty: z.boolean().describe("Whether it was in warranty the day it was taken in."),
    daysLeft: z.number().int().nullable(),
    fault: z.string(),
    condition: z.string().nullable(),
    supplier: z.object({ id: IdSchema, name: z.string() }).nullable(),
    goodwillNote: z.string().nullable(),
    replacementSerial: z.string().nullable(),
    faultyState: z.enum(FAULTY_STATES).nullable(),
    purchaseReturnId: IdSchema.nullable(),
    adjustmentId: IdSchema.nullable(),
    saleReturnId: IdSchema.nullable(),
    resolvedAt: InstantSchema.nullable(),
    closedAt: InstantSchema.nullable(),
    createdBy: z.string().nullable(),
    createdAt: InstantSchema,
    updatedAt: InstantSchema,
    events: z.array(
      z.object({
        id: IdSchema,
        kind: z.enum(["status", "note", "faulty"]),
        fromStatus: z.enum(CLAIM_STATUSES).nullable(),
        toStatus: z.enum(CLAIM_STATUSES).nullable(),
        faultyState: z.enum(FAULTY_STATES).nullable(),
        note: z.string().nullable(),
        byName: z.string().nullable(),
        at: InstantSchema,
      }),
    ),
    can: z.object({ move: z.array(z.enum(CLAIM_STATUSES)), replace: z.boolean(), refund: z.boolean(), faulty: z.boolean(), note: z.boolean() }),
  }),
  "A warranty claim with every step (CG-44).",
);

export const WarrantyClaimRowSchema = component(
  "WarrantyClaimRow",
  z.object({
    id: IdSchema,
    number: z.string(),
    status: z.enum(CLAIM_STATUSES),
    location: z.object({ id: IdSchema, name: z.string() }),
    customerName: z.string().nullable(),
    itemName: z.string(),
    serial: z.string().nullable(),
    inWarranty: z.boolean(),
    faultyState: z.enum(FAULTY_STATES).nullable(),
    createdAt: InstantSchema,
  }),
  "A warranty claim in the list (CG-44).",
);

const SEE_CLAIMS = ["inventory.view", "inventory.warranty"] as const;

export const warrantyClaimListContract = defineRoute({
  id: "inventory.warranty.list",
  method: "GET",
  path: "/api/v1/inventory/warranty-claims",
  ...READ,
  permission: [...SEE_CLAIMS],
  querystring: listQuery({
    status: z.enum([...CLAIM_STATUSES, "open", "all"]).default("all"),
    search: z.string().trim().max(200).optional(),
    location: IdSchema.optional(),
  }),
  summary: "Warranty claims at the member's branches, newest first",
  response: listPage(WarrantyClaimRowSchema),
});

export const warrantyLookupContract = defineRoute({
  id: "inventory.warranty.lookup",
  method: "GET",
  path: "/api/v1/inventory/warranty-claims/lookup",
  ...READ,
  permission: [...SEE_CLAIMS],
  querystring: z.object({
    serial: z.string().trim().min(1).max(80).optional(),
    saleNumber: z.string().trim().min(1).max(60).optional(),
    saleId: IdSchema.optional(),
  }),
  summary: "A sold unit's warranty today: the units of a sale, or the one a serial number names",
  response: z.object({
    lines: z.array(
      z.object({
        saleId: IdSchema,
        saleNumber: z.string(),
        saleLineId: IdSchema,
        soldAt: InstantSchema,
        locationId: IdSchema,
        customer: z.object({ id: IdSchema.nullable(), name: z.string().nullable() }),
        productId: IdSchema,
        variantId: IdSchema.nullable(),
        name: z.string(),
        qty: Quantity,
        serial: z.string().nullable(),
        warrantyUntil: Day.nullable(),
        inWarranty: z.boolean(),
        daysLeft: z.number().int().nullable(),
        openClaim: z.object({ id: IdSchema, number: z.string() }).nullable(),
      }),
    ),
  }),
});

export const warrantyClaimOpenContract = defineRoute({
  id: "inventory.warranty.open",
  method: "POST",
  path: "/api/v1/inventory/warranty-claims",
  ...WRITE,
  permission: "inventory.warranty",
  idempotency: "optional",
  status: 201,
  body: z.object({
    saleId: IdSchema.nullable().optional(),
    saleLineId: IdSchema.nullable().optional(),
    serial: z.string().trim().max(80).nullable().optional(),
    productId: IdSchema.nullable().optional(),
    variantId: IdSchema.nullable().optional(),
    locationId: IdSchema.nullable().optional(),
    customerId: IdSchema.nullable().optional(),
    customerName: z.string().trim().max(200).nullable().optional(),
    customerPhone: z.string().trim().max(40).nullable().optional(),
    fault: z.string().trim().min(1).max(1000),
    condition: z.string().trim().max(500).nullable().optional(),
  }),
  summary: "Open a warranty claim (numbered WC-… in its transaction)",
  response: WarrantyClaimSchema,
});

export const warrantyClaimGetContract = defineRoute({
  id: "inventory.warranty.get",
  method: "GET",
  path: "/api/v1/inventory/warranty-claims/:id",
  ...READ,
  permission: [...SEE_CLAIMS],
  params: IdParams,
  summary: "One warranty claim with its steps",
  response: WarrantyClaimSchema,
});

export const warrantyClaimOptionsContract = defineRoute({
  id: "inventory.warranty.options",
  method: "GET",
  path: "/api/v1/inventory/warranty-claims/:id/options",
  ...READ,
  permission: [...SEE_CLAIMS],
  params: IdParams,
  summary: "What a claim's refund and its faulty unit may name: the sale's returns of the item, the receipt lines it came on",
  response: z.object({
    saleReturns: z.array(z.object({ saleReturnId: IdSchema, number: z.string(), qty: Quantity, returnedAt: InstantSchema })),
    receiptLines: z.array(z.object({ goodsReceiptLineId: IdSchema, receiptNumber: z.string(), supplierName: z.string(), receivedAt: InstantSchema, quantity: Quantity })),
  }),
});

export const warrantyClaimMoveContract = defineRoute({
  id: "inventory.warranty.move",
  method: "POST",
  path: "/api/v1/inventory/warranty-claims/:id/move",
  ...WRITE,
  permission: "inventory.warranty",
  params: IdParams,
  body: z.object({
    to: z.enum(["with_supplier", "repaired", "rejected", "returned"]),
    note: z.string().trim().max(1000).nullable().optional(),
    supplierId: IdSchema.nullable().optional(),
  }),
  summary: "Move a claim on: to the supplier, repaired, rejected (with a reason), handed back to the customer",
  response: WarrantyClaimSchema,
});

export const warrantyClaimNoteContract = defineRoute({
  id: "inventory.warranty.note",
  method: "POST",
  path: "/api/v1/inventory/warranty-claims/:id/note",
  ...WRITE,
  permission: "inventory.warranty",
  params: IdParams,
  body: z.object({ note: z.string().trim().min(1).max(1000) }),
  summary: "Add a note to a claim",
  response: WarrantyClaimSchema,
});

export const warrantyClaimReplaceContract = defineRoute({
  id: "inventory.warranty.replace",
  method: "POST",
  path: "/api/v1/inventory/warranty-claims/:id/replace",
  ...WRITE,
  permission: "inventory.warranty",
  params: IdParams,
  body: z.object({
    replacementSerial: z.string().trim().max(80).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    goodwillNote: z.string().trim().max(500).nullable().optional().describe("Required for a claim out of warranty."),
  }),
  summary: "Replace the unit: a new one out of stock, the faulty one held off sale",
  response: WarrantyClaimSchema,
});

export const warrantyClaimRefundContract = defineRoute({
  id: "inventory.warranty.refund",
  method: "POST",
  path: "/api/v1/inventory/warranty-claims/:id/refund",
  ...WRITE,
  permission: "inventory.warranty",
  params: IdParams,
  body: z.object({
    saleReturnId: IdSchema,
    note: z.string().trim().max(1000).nullable().optional(),
    goodwillNote: z.string().trim().max(500).nullable().optional(),
  }),
  summary: "Mark the claim refunded through the sale's return that took the item back",
  response: WarrantyClaimSchema,
});

export const warrantyClaimFaultyContract = defineRoute({
  id: "inventory.warranty.faulty",
  method: "POST",
  path: "/api/v1/inventory/warranty-claims/:id/faulty",
  ...WRITE,
  permission: "inventory.warranty",
  params: IdParams,
  body: z.object({
    outcome: z.enum(["to_supplier", "written_off", "restocked"]),
    goodsReceiptLineId: IdSchema.nullable().optional(),
    reason: z.enum(["damaged", "wrong_item", "expired", "excess", "quality", "other"]).optional(),
    note: z.string().trim().max(1000).nullable().optional(),
  }),
  summary: "The faulty unit a replacement holds: back to its supplier (a purchase return), written off, or restocked",
  description: "`to_supplier` needs `purchasing.return`; `written_off` needs `inventory.approve`.",
  response: WarrantyClaimSchema,
});

export const warrantyClaimSlipContract = defineRoute({
  id: "inventory.warranty.slip",
  method: "POST",
  path: "/api/v1/inventory/warranty-claims/:id/slip",
  ...WRITE,
  permission: [...SEE_CLAIMS],
  params: IdParams,
  body: z.object({ locale: z.string().trim().max(10).optional() }),
  status: 202,
  summary: "Print the claim slip as an A4 PDF (the worker prints it: poll the render)",
  response: PdfAccepted,
});

/** CG-44's contracts, in the order of the screens that use them. */
