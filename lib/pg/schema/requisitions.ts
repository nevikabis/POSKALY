import { sql } from "drizzle-orm";
import { check, date, foreignKey, index, integer, text, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { at, idPk, idRef, qty, timestamps, table } from "../columns";
import { locations, products } from "./catalog";
import { purchaseOrders } from "./stock";

/**
 * BT W3 Wholesale (D-765; docs/business-types 00-shared "requisition"): a branch asks for goods, someone else approves,
 * purchasing orders them. A shared feature (Settings → Inventory "Purchase requisitions"), on for wholesale.
 *
 * - `purchase_requisitions`: the request (branch, needed by, reason), `pending` until decided. The approver is never the
 *   requester (`purchase_requisitions_approver_check`). Approved, it is ordered in parts (`partly_ordered`) until every
 *   line is (`ordered`); `rejected` and `cancelled` end it.
 * - `purchase_requisition_lines`: what is asked for; `ordered_qty` grows as orders take it, never past `qty`.
 * - `purchase_requisition_orders`: which order took how much of which line: a conversion reserves its quantities first
 *   (`reserved`, one `conversion_key`), then names the purchase order and its line once it exists (`linked`); a conversion
 *   whose order could not be made gives them back (`released`). One requisition may make several orders, an order may
 *   take several requisitions' lines.
 */

export const REQUISITION_STATUSES = ["pending", "approved", "rejected", "partly_ordered", "ordered", "cancelled"] as const;
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number];
export const REQUISITION_ORDER_STATUSES = ["reserved", "linked", "released"] as const;
export type RequisitionOrderStatus = (typeof REQUISITION_ORDER_STATUSES)[number];

const oneOf = (column: unknown, values: readonly string[]) => sql`${column} in (${sql.raw(values.map((value) => `'${value}'`).join(", "))})`;

export const purchaseRequisitions = table(
  "purchase_requisitions",
  {
    _id: idPk(),
    number: varchar({ length: 40 }).notNull(),
    locationId: idRef().notNull(),
    status: text().$type<RequisitionStatus>().notNull().default("pending"),
    neededBy: date({ mode: "string" }),
    reason: varchar({ length: 500 }),
    requestedBy: idRef().notNull(),
    requestedByName: varchar({ length: 120 }),
    decidedBy: idRef(),
    decidedByName: varchar({ length: 120 }),
    decidedAt: at(),
    decisionNote: varchar({ length: 500 }),
    requestKey: varchar({ length: 200 }),
    ...timestamps(),
  },
  (t) => [
    check("purchase_requisitions_status_check", oneOf(t.status, REQUISITION_STATUSES)),
    check("purchase_requisitions_approver_check", sql`${t.decidedBy} is null or ${t.decidedBy} <> ${t.requestedBy}`),
    uniqueIndex("purchase_requisitions_number_key").on(t.number),
    uniqueIndex("purchase_requisitions_request_key").on(t.requestKey),
    index("purchase_requisitions_status_idx").on(t.status, t.createdAt),
    foreignKey({ name: "purchase_requisitions_location_id_fkey", columns: [t.locationId], foreignColumns: [locations._id] }),
  ],
);

export const purchaseRequisitionLines = table(
  "purchase_requisition_lines",
  {
    _id: idPk(),
    requisitionId: idRef().notNull(),
    position: integer().notNull(),
    productId: idRef().notNull(),
    variantId: idRef(),
    qty: qty().notNull(),
    orderedQty: qty().notNull().default(0),
    note: varchar({ length: 300 }),
    createdAt: at().notNull().defaultNow(),
  },
  (t) => [
    check("purchase_requisition_lines_qty_check", sql`${t.qty} > 0 and ${t.orderedQty} >= 0 and ${t.orderedQty} <= ${t.qty}`),
    uniqueIndex("purchase_requisition_lines_position_key").on(t.requisitionId, t.position),
    foreignKey({ name: "purchase_requisition_lines_requisition_id_fkey", columns: [t.requisitionId], foreignColumns: [purchaseRequisitions._id] }),
    foreignKey({ name: "purchase_requisition_lines_product_id_fkey", columns: [t.productId], foreignColumns: [products._id] }),
  ],
);

export const purchaseRequisitionOrders = table(
  "purchase_requisition_orders",
  {
    _id: idPk(),
    requisitionId: idRef().notNull(),
    requisitionLineId: idRef().notNull(),
    conversionKey: varchar({ length: 200 }).notNull(),
    purchaseOrderId: idRef(),
    purchaseOrderLineId: idRef(),
    qty: qty().notNull(),
    status: text().$type<RequisitionOrderStatus>().notNull().default("reserved"),
    createdBy: idRef(),
    ...timestamps(),
  },
  (t) => [
    check("purchase_requisition_orders_status_check", oneOf(t.status, REQUISITION_ORDER_STATUSES)),
    check("purchase_requisition_orders_qty_check", sql`${t.qty} > 0`),
    check("purchase_requisition_orders_linked_check", sql`${t.status} <> 'linked' or (${t.purchaseOrderId} is not null and ${t.purchaseOrderLineId} is not null)`),
    uniqueIndex("purchase_requisition_orders_conversion_key").on(t.conversionKey, t.requisitionLineId),
    index("purchase_requisition_orders_requisition_idx").on(t.requisitionId),
    index("purchase_requisition_orders_po_idx").on(t.purchaseOrderId),
    foreignKey({ name: "purchase_requisition_orders_line_id_fkey", columns: [t.requisitionLineId], foreignColumns: [purchaseRequisitionLines._id] }),
    foreignKey({ name: "purchase_requisition_orders_po_id_fkey", columns: [t.purchaseOrderId], foreignColumns: [purchaseOrders._id] }),
  ],
);
