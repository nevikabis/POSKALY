import "server-only";

import { and, desc, inArray, sql, type SQL } from "drizzle-orm";
import type { LocationScope } from "@/lib/access/scope";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { describeApprovals } from "@/lib/access/role-limits";
import { csvLine } from "@/lib/catalog/csv";
import { businessDay } from "@/lib/dates/business-time";
import { db } from "@/lib/pg/client";
import { locations, saleReturns } from "@/lib/pg/schema";
import { returnListFilter, type ReturnListFilterQuery } from "@/lib/sales/sale-read";
import { saleReturnsOf, type SaleReturnRecord } from "@/lib/sales/sale-record";

/** The sale returns file: one row per return, for the list's filters at the viewer's branches. */

export const SALE_RETURN_EXPORT_MAX_ROWS = 100_000;

/** How many returns are read together. */
const BATCH = 1_000;

export const SALE_RETURN_EXPORT_HEADERS = [
  "Return",
  "Sale",
  "Date",
  "Branch",
  "Items",
  "Units",
  "Reason",
  "Note",
  "Refund Method",
  "Currency",
  "Tax",
  "Total",
  "Refunded",
  /** Roles review 10: the manager who approved it. */
  "Approved By",
] as const;

type Doc = Pick<SaleReturnRecord, "_id" | "number" | "saleNumber" | "locationId" | "returnedAt" | "reason" | "note" | "currency" | "tax" | "total" | "approval"> & {
  lines: ReadonlyArray<Pick<SaleReturnRecord["lines"][number], "name" | "qty" | "condition">>;
  refund: Pick<SaleReturnRecord["refund"], "method" | "amount">;
};

export function saleReturnExportRow(saleReturn: Doc, branch: string, timezone: string): Array<string | number> {
  return [
    saleReturn.number,
    saleReturn.saleNumber,
    businessDay(new Date(saleReturn.returnedAt), timezone),
    branch,
    saleReturn.lines.map((line) => `${line.name} × ${line.qty}${line.condition === "damaged" ? " (damaged)" : ""}`).join("; "),
    saleReturn.lines.reduce((total, line) => total + (Number(line.qty) || 0), 0),
    saleReturn.reason,
    saleReturn.note ?? "",
    saleReturn.refund.method,
    saleReturn.currency,
    saleReturn.tax,
    saleReturn.total,
    saleReturn.refund.amount,
    describeApprovals(saleReturn.approval ? [saleReturn.approval] : []),
  ];
}

export async function buildSaleReturnExport(
  query: ReturnListFilterQuery,
  scope: LocationScope,
): Promise<{ lines: string[]; count: number; truncated: boolean }> {
  const lines = [csvLine(SALE_RETURN_EXPORT_HEADERS)];
  const filter = await returnListFilter(query, scope);
  if (!filter) return { lines, count: 0, truncated: false };
  const [{ timezone }, branches] = await Promise.all([
    accountingContext(),
    db
      .selectDistinct({ id: saleReturns.locationId })
      .from(saleReturns)
      .where(filter)
      .then((ids) => (ids.length ? db.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, ids.map((row) => row.id))) : [])),
  ]);
  const names = new Map(branches.map((location) => [String(location._id), location.name]));
  let count = 0;
  let truncated = false;
  let after: { returnedAt: Date; id: string } | null = null;
  for (;;) {
    const page: SQL | undefined = after ? sql`(${saleReturns.returnedAt}, ${saleReturns._id}) < (${after.returnedAt}, ${after.id})` : undefined;
    const rows: Array<typeof saleReturns.$inferSelect> = await db.select().from(saleReturns).where(and(filter, page)).orderBy(desc(saleReturns.returnedAt), desc(saleReturns._id)).limit(BATCH);
    if (rows.length === 0) break;
    for (const saleReturn of await saleReturnsOf(rows)) {
      if (count === SALE_RETURN_EXPORT_MAX_ROWS) {
        truncated = true;
        break;
      }
      lines.push(csvLine(saleReturnExportRow(saleReturn, names.get(String(saleReturn.locationId)) ?? "", timezone)));
      count += 1;
    }
    if (truncated || rows.length < BATCH) break;
    const last: typeof saleReturns.$inferSelect = rows[rows.length - 1]!;
    after = { returnedAt: last.returnedAt, id: last._id };
  }
  return { lines, count, truncated };
}
