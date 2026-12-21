import "server-only";

import { and, desc, sql, type SQL } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { describeApprovals } from "@/lib/access/role-limits";
import { csvLine } from "@/lib/catalog/csv";
import { db } from "@/lib/pg/client";
import { saleLines, sales, saleTenders } from "@/lib/pg/schema";
import { namesFor, saleListFilter, toSaleRow, type NameMaps, type SaleListQuery, type SaleRow, type SaleRowSource } from "@/lib/sales/sale-read";
import { approvalOf, oversoldLinesOf, type SaleRecord } from "@/lib/sales/sale-record";

/** The sales file: one row per sale, for the list's filters inside the viewer's branches. */

export const SALE_EXPORT_MAX_ROWS = 100_000;

/** How many sales are read, and have their branch, register and cashier names looked up, together. */
const NAME_BATCH = 1_000;

export const SALE_EXPORT_HEADERS = [
  "Sale",
  "Receipt Number",
  "Date",
  "Channel",
  "Branch",
  "Register",
  "Cashier",
  "Customer",
  "Status",
  "Payment Status",
  "Currency",
  "Subtotal",
  "Discount",
  "Tax",
  "Total",
  "Paid",
  "Due",
  "Returned",
  "Lines",
  "Units",
  "Payment Methods",
  "Note",
  /** Roles review 10: the managers who approved what the cashier could not do alone. */
  "Approved By",
] as const;

type Doc = SaleRowSource &
  Pick<SaleRecord, "subtotal" | "discount" | "tax" | "note" | "approvals"> & { tenders: ReadonlyArray<{ method: string }> };

/** Each payment method once, in the order the money came in: "cash, card". */
const methods = (tenders: Doc["tenders"]) => [...new Set(tenders.map((tender) => tender.method))].join(", ");

export function saleExportRow(sale: Doc, row: SaleRow): Array<string | number> {
  return [
    row.number,
    row.localReceiptNumber ?? "",
    row.soldAt,
    row.channel,
    row.locationName,
    row.registerName,
    row.cashierName,
    row.customerName,
    row.status,
    row.paymentStatus,
    row.currency,
    sale.subtotal,
    sale.discount,
    sale.tax,
    row.total,
    row.paidAmount,
    row.due,
    row.returnedTotal,
    row.lineCount,
    row.itemCount,
    methods(sale.tenders),
    sale.note ?? "",
    describeApprovals(sale.approvals),
  ];
}

/** One page of the file's sales, after `after` (the last row of the page before) in the list's order. */
async function exportPage(filter: SQL, after: { soldAt: Date; id: string } | null): Promise<Doc[]> {
  const rows = await db
    .select({
      _id: sales._id,
      number: sales.number,
      channel: sales.channel,
      status: sales.status,
      paymentStatus: sales.paymentStatus,
      soldAt: sales.soldAt,
      locationId: sales.locationId,
      registerId: sales.registerId,
      cashierId: sales.cashierId,
      salespersonId: sales.salespersonId,
      customerId: sales.customerId,
      customerName: sales.customerName,
      currency: sales.currency,
      subtotal: sales.subtotal,
      discount: sales.discount,
      tax: sales.tax,
      total: sales.total,
      paidAmount: sales.paidAmount,
      due: sales.due,
      dueKind: sales.dueKind,
      returnedTotal: sales.returnedTotal,
      localReceiptNumber: sales.localReceiptNumber,
      syncedAt: sales.syncedAt,
      oversoldLines: sales.oversoldLines,
      note: sales.note,
      approvals: sales.approvals,
      lineQtys: sql<string[]>`coalesce((select array_agg(${saleLines.qty} order by ${saleLines.position}) from ${saleLines} where ${saleLines.saleId} = ${sales._id}), '{}')`,
      tenderMethods: sql<string[]>`coalesce((select array_agg(${saleTenders.method} order by ${saleTenders.position}) from ${saleTenders} where ${saleTenders.saleId} = ${sales._id}), '{}')`,
    })
    .from(sales)
    .where(and(filter, after ? sql`(${sales.soldAt}, ${sales._id}) < (${after.soldAt}, ${after.id})` : undefined))
    .orderBy(desc(sales.soldAt), desc(sales._id))
    .limit(NAME_BATCH);
  return rows.map(({ lineQtys, tenderMethods, ...row }) => ({
    ...row,
    salespersonId: row.salespersonId ?? null,
    customerName: row.customerName ?? undefined,
    localReceiptNumber: row.localReceiptNumber ?? undefined,
    syncedAt: row.syncedAt ?? undefined,
    oversoldLines: row.oversoldLines ? oversoldLinesOf(row.oversoldLines) : undefined,
    note: row.note ?? undefined,
    approvals: row.approvals ? row.approvals.map(approvalOf) : undefined,
    lines: (lineQtys ?? []).map((qty) => ({ qty: Number(qty) })),
    tenders: (tenderMethods ?? []).map((method) => ({ method })),
  }));
}

/** `query` is the list's filters without paging: the file holds every match, not one page. */
export async function buildSaleExport(query: Omit<SaleListQuery, "page" | "limit">, scope: LocationScope): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const lines = [csvLine(SALE_EXPORT_HEADERS)];
  const filter = await saleListFilter(query, scope);
  if (!filter) return { lines, count: 0, truncated: false };

  let count = 0;
  let truncated = false;
  let after: { soldAt: Date; id: string } | null = null;
  for (;;) {
    const batch = await exportPage(filter, after);
    if (batch.length === 0) break;
    const names: NameMaps = await namesFor(batch);
    for (const sale of batch) {
      if (count === SALE_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
      lines.push(csvLine(saleExportRow(sale, toSaleRow(sale, names))));
      count += 1;
    }
    if (truncated || batch.length < NAME_BATCH) break;
    const last = batch[batch.length - 1]!;
    after = { soldAt: last.soldAt, id: last._id };
  }
  return { lines, count, truncated };
}
