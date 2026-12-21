import * as z from "zod";
import { defineRoute } from "@/lib/contracts/wave2/route";
import { IdSchema, InstantSchema, CostIn, Quantity, QuantityIn } from "./common";

/**
 * BT W3 Wholesale (D-765; docs/business-types/00-shared-foundations.md "requisition"): purchase requisitions, one API module
 * (`requisitions`). A shared feature switched in Settings → Inventory "Purchase requisitions" (no plan feature): core
 * answers 400 while it is off.
 *
 * - `requisitions.create|list|get`: a branch asks for goods (lines, needed by, reason); `inventory.view` raises one at a
 *   branch the person works at; another branch's is 404.
 * - `requisitions.decide`: approve or reject (`purchasing.approve_requisition`), never one's own (403).
 * - `requisitions.cancel`: a pending one, or an approved one nothing was ordered from.
 * - `requisitions.convert`: part or all of an approved requisition into one purchase order with one supplier; again for
 *   more orders. Each order line is linked back to its requisition line.
 */

const MEMBER = ["member"] as const;
const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "A day as YYYY-MM-DD");
const read = (action: string) => ({ action: `requisitions:${action}:read`, preset: "browse" as const });
const write = (action: string) => ({ action: `requisitions:${action}:write`, preset: "moderate" as const });

export const REQUISITION_STATUS_VALUES = ["pending", "approved", "rejected", "partly_ordered", "ordered", "cancelled"] as const;

export const RequisitionSchema = z.object({
  id: IdSchema,
  number: z.string(),
  location: z.object({ id: IdSchema, name: z.string() }),
  status: z.enum(REQUISITION_STATUS_VALUES),
  neededBy: Day.nullable(),
  reason: z.string().nullable(),
  requestedBy: z.object({ id: IdSchema, name: z.string().nullable() }),
  decidedBy: z.object({ id: IdSchema, name: z.string().nullable() }).nullable(),
  decidedAt: InstantSchema.nullable(),
  decisionNote: z.string().nullable(),
  lines: z.array(z.object({ id: IdSchema, productId: IdSchema, variantId: IdSchema.nullable(), name: z.string(), qty: Quantity, orderedQty: Quantity, remainingQty: Quantity, note: z.string().nullable() })),
  orders: z.array(z.object({ purchaseOrderId: IdSchema, number: z.string(), status: z.string(), lines: z.array(z.object({ requisitionLineId: IdSchema, purchaseOrderLineId: IdSchema, qty: Quantity })) })),
  can: z.object({ approve: z.boolean(), order: z.boolean(), cancel: z.boolean() }),
  createdAt: InstantSchema,
});

export const requisitionsListContract = defineRoute({
  id: "requisitions.list",
  method: "GET",
  path: "/api/v1/requisitions",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: read("list"),
  tags: ["requisitions"],
  querystring: z.object({ status: z.enum([...REQUISITION_STATUS_VALUES, "all", "open"]).optional(), locationId: IdSchema.optional() }),
  summary: "Purchase requisitions of the viewer's branches, newest first",
  response: z.object({
    requisitions: z.array(
      z.object({
        id: IdSchema,
        number: z.string(),
        location: z.object({ id: IdSchema, name: z.string() }),
        status: z.enum(REQUISITION_STATUS_VALUES),
        neededBy: Day.nullable(),
        requestedBy: z.object({ id: IdSchema, name: z.string().nullable() }),
        createdAt: InstantSchema,
        lines: z.number().int(),
        remainingQty: Quantity,
        remainingLines: z.number().int().nonnegative(),
      }),
    ),
  }),
});

export const requisitionsGetContract = defineRoute({
  id: "requisitions.get",
  method: "GET",
  path: "/api/v1/requisitions/:id",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: read("get"),
  tags: ["requisitions"],
  params: z.object({ id: IdSchema }),
  summary: "One requisition with its lines and the orders made from it",
  response: RequisitionSchema,
});

export const requisitionsCreateContract = defineRoute({
  id: "requisitions.create",
  method: "POST",
  path: "/api/v1/requisitions",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: write("create"),
  tags: ["requisitions"],
  body: z.object({
    locationId: IdSchema,
    neededBy: Day.nullable().optional(),
    reason: z.string().max(500).nullable().optional(),
    lines: z.array(z.object({ productId: IdSchema, variantId: IdSchema.nullable().optional(), qty: QuantityIn, note: z.string().max(300).nullable().optional() })).min(1).max(200),
    requestKey: z.string().max(100).optional(),
  }),
  summary: "Ask for goods for a branch; it waits for someone else's approval",
  response: RequisitionSchema,
});

export const requisitionsDecideContract = defineRoute({
  id: "requisitions.decide",
  method: "POST",
  path: "/api/v1/requisitions/:id/decision",
  auth: MEMBER,
  permission: "purchasing.approve_requisition",
  rateLimit: write("decide"),
  tags: ["requisitions"],
  params: z.object({ id: IdSchema }),
  body: z.object({ decision: z.enum(["approve", "reject"]), note: z.string().max(500).nullable().optional() }),
  summary: "Approve or reject a pending requisition (never one's own)",
  response: RequisitionSchema,
});

export const requisitionsCancelContract = defineRoute({
  id: "requisitions.cancel",
  method: "POST",
  path: "/api/v1/requisitions/:id/cancel",
  auth: MEMBER,
  permission: "inventory.view",
  rateLimit: write("cancel"),
  tags: ["requisitions"],
  params: z.object({ id: IdSchema }),
  body: z.object({ note: z.string().max(500).nullable().optional() }),
  summary: "Cancel a pending requisition, or an approved one nothing was ordered from",
  response: RequisitionSchema,
});

export const requisitionsConvertContract = defineRoute({
  id: "requisitions.convert",
  method: "POST",
  path: "/api/v1/requisitions/:id/orders",
  auth: MEMBER,
  permission: "purchasing.create",
  rateLimit: write("convert"),
  tags: ["requisitions"],
  params: z.object({ id: IdSchema }),
  body: z.object({
    supplierId: IdSchema,
    lines: z.array(z.object({ lineId: IdSchema, qty: QuantityIn, unitCost: CostIn })).min(1).max(200),
    expectedDate: InstantSchema.nullable().optional(),
    send: z.boolean().optional(),
    note: z.string().max(2000).optional(),
    conversionKey: z.string().max(100).optional(),
  }),
  summary: "Order part or all of an approved requisition from one supplier",
  description: "Makes one purchase order (a draft, or sent with `send`); each of its lines is linked back. 400 above what is left of a line; 409 while not approved. A repeated conversion key returns the same order.",
  response: z.object({ requisition: RequisitionSchema, purchaseOrder: z.object({ id: IdSchema, number: z.string(), status: z.string() }) }),
});

export const REQUISITIONS_CONTRACTS = [requisitionsListContract, requisitionsGetContract, requisitionsCreateContract, requisitionsDecideContract, requisitionsCancelContract, requisitionsConvertContract] as const;
