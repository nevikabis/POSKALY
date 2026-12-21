import "server-only";

import { desc } from "drizzle-orm";
import { csvLine } from "@/lib/catalog/csv";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { db } from "@/lib/pg/client";
import { purchaseOrders } from "@/lib/pg/schema";
import { ORDER_LIST_COLUMNS, purchaseOrderListFilter } from "@/lib/purchasing/purchase-orders";
import type { PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import { locationNames } from "@/lib/purchasing/purchasing-context";
import type { PurchaseOrderListQuery } from "@/lib/purchasing/purchasing-schemas";

/** The purchase order file: one row per order, for the list's filters at the viewer's branches. */

export const PURCHASE_ORDER_EXPORT_MAX_ROWS = 100_000;

/** Rows read per query: the file is built a page at a time, as the MongoDB cursor read it. */
const PAGE = 5_000;

export const PURCHASE_ORDER_EXPORT_HEADERS = [
  "Order",
  "Supplier",
  "Supplier Reference",
  "Branch",
  "Status",
  "Order Date",
  "Expected Date",
  "Currency",
  "Subtotal",
  "Tax",
  "Total",
  "Lines",
  "Ordered Units",
  "Received Units",
  "Created By",
  "Created",
  "Note",
] as const;

type Row = {
  number: string;
  supplierName: string;
  supplierReference: string | null;
  status: string;
  orderDate: Date;
  expectedDate: Date | null;
  currency: string;
  subtotal: number;
  taxTotal: number;
  total: number;
  lineCount: number;
  orderedUnits: number;
  receivedUnits: number;
  createdByName: string | null;
  createdAt: Date;
  note: string | null;
};

const day = (date: Date | null | undefined) => (date ? new Date(date).toISOString().slice(0, 10) : "");

export function purchaseOrderExportRow(order: Row, branch: string): Array<string | number> {
  return [
    order.number,
    order.supplierName,
    order.supplierReference ?? "",
    branch,
    order.status,
    day(order.orderDate),
    day(order.expectedDate),
    order.currency,
    order.subtotal,
    order.taxTotal,
    order.total,
    order.lineCount,
    roundQuantity(order.orderedUnits),
    roundQuantity(order.receivedUnits),
    order.createdByName ?? "",
    day(order.createdAt),
    order.note ?? "",
  ];
}

export async function buildPurchaseOrderExport(
  query: Pick<PurchaseOrderListQuery, "status" | "supplierId" | "search" | "location" | "date">,
  viewer: PurchasingViewer,
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const where = await purchaseOrderListFilter(query, viewer);
  const branches = await db.selectDistinct({ locationId: purchaseOrders.locationId }).from(purchaseOrders).where(where);
  const names = await locationNames(branches.map((row) => row.locationId));
  const lines = [csvLine(PURCHASE_ORDER_EXPORT_HEADERS)];
  let count = 0;
  let truncated = false;
  for (let offset = 0; !truncated; offset += PAGE) {
    const page = await db
      .select(ORDER_LIST_COLUMNS)
      .from(purchaseOrders)
      .where(where)
      .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders._id))
      .limit(Math.min(PAGE, PURCHASE_ORDER_EXPORT_MAX_ROWS + 1 - offset))
      .offset(offset);
    for (const order of page) {
      if (count === PURCHASE_ORDER_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
      lines.push(csvLine(purchaseOrderExportRow(order, names.get(order.locationId) ?? "")));
      count += 1;
    }
    if (page.length < PAGE) break;
  }
  return { lines, count, truncated };
}
