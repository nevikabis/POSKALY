import "server-only";

import { desc } from "drizzle-orm";
import { csvLine } from "@/lib/catalog/csv";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { db } from "@/lib/pg/client";
import { goodsReceipts } from "@/lib/pg/schema";
import { goodsReceiptListFilter, RECEIPT_LIST_COLUMNS } from "@/lib/purchasing/goods-receipts";
import type { PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import { locationNames } from "@/lib/purchasing/purchasing-context";
import type { GoodsReceiptListQuery } from "@/lib/purchasing/purchasing-schemas";

/** The goods received file: one row per receipt, for the list's filters at the viewer's branches. */

export const GOODS_RECEIPT_EXPORT_MAX_ROWS = 100_000;

/** Rows read per query: the file is built a page at a time, as the MongoDB cursor read it. */
const PAGE = 5_000;

export const GOODS_RECEIPT_EXPORT_HEADERS = [
  "Receipt",
  "Order",
  "Supplier",
  "Supplier Reference",
  "Branch",
  "Billing",
  "Received On",
  "Currency",
  "Value",
  "Lines",
  "Units",
  "Created By",
  "Created",
  "Note",
] as const;

type Row = {
  number: string;
  purchaseOrderNumber: string | null;
  supplierName: string;
  supplierReference: string | null;
  billingStatus: string;
  status: string;
  receivedAt: Date;
  currency: string;
  totalValue: number;
  lineCount: number;
  units: number;
  createdByName: string | null;
  createdAt: Date;
  note: string | null;
};

const day = (date: Date | null | undefined) => (date ? new Date(date).toISOString().slice(0, 10) : "");

export function goodsReceiptExportRow(receipt: Row, branch: string): Array<string | number> {
  return [
    receipt.number,
    receipt.purchaseOrderNumber ?? "",
    receipt.supplierName,
    receipt.supplierReference ?? "",
    branch,
    // A reversed receipt brought nothing in: its billing column says so instead.
    receipt.status === "reversed" ? "reversed" : receipt.billingStatus,
    day(receipt.receivedAt),
    receipt.currency,
    receipt.totalValue,
    receipt.lineCount,
    roundQuantity(receipt.units),
    receipt.createdByName ?? "",
    day(receipt.createdAt),
    receipt.note ?? "",
  ];
}

export async function buildGoodsReceiptExport(
  query: Pick<GoodsReceiptListQuery, "billing" | "supplierId" | "purchaseOrderId" | "search" | "location" | "date">,
  viewer: PurchasingViewer,
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const where = await goodsReceiptListFilter(query, viewer);
  const branches = await db.selectDistinct({ locationId: goodsReceipts.locationId }).from(goodsReceipts).where(where);
  const names = await locationNames(branches.map((row) => row.locationId));
  const lines = [csvLine(GOODS_RECEIPT_EXPORT_HEADERS)];
  let count = 0;
  let truncated = false;
  for (let offset = 0; !truncated; offset += PAGE) {
    const page = await db
      .select(RECEIPT_LIST_COLUMNS)
      .from(goodsReceipts)
      .where(where)
      .orderBy(desc(goodsReceipts.receivedAt), desc(goodsReceipts._id))
      .limit(Math.min(PAGE, GOODS_RECEIPT_EXPORT_MAX_ROWS + 1 - offset))
      .offset(offset);
    for (const receipt of page) {
      if (count === GOODS_RECEIPT_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
      lines.push(csvLine(goodsReceiptExportRow(receipt, names.get(receipt.locationId) ?? "")));
      count += 1;
    }
    if (page.length < PAGE) break;
  }
  return { lines, count, truncated };
}
