import { and, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { codeImports, codes, fulfilments, saleLines, sales, suppliers } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";
import { DEFAULT_CURRENCY } from "@/config/branding.config";
import { ValidationError } from "../api/errors";
import { getSettingsLean } from "../settings/settings-store";
import { assertDigitalOn } from "./digital-actor";
import { digitalLineCost, marginRows, unitRevenue, type MarginGroup, type MarginRow, type MarginUnit } from "./cost-rules";

/**
 * BT T4 Digital Goods (D-762): a code's cost on the sale, in the posting and in the margin report. Under `digital.goods`.
 *
 * - **The sale line** (`costSaleLines`, from `makeFulfilments` in the sale's transaction): a code line whose every unit got a code
 *   of known cost gets their average as its `unit_cost`, the same snapshot a stock item's line carries, so gross profit reads it.
 * - **The posting** (`digitalCodeCostsOfSale`, read by the `sale` event in accounting/post-events.ts after commit): the codes each
 *   line took (not the replacements: those post their own journal), so the sale journal books cost of goods for a costed line as
 *   it does for a stock line (Dr cost of goods, Cr inventory). A line with a code of unknown cost books none (absent ≠ 0).
 * - **The margin report** (`digitalMarginReport`): every code delivered on a sale of the period (sold or later found defective;
 *   a refunded one counts nothing), grouped by product, batch or supplier: revenue, known cost, margin, and the units whose
 *   cost is unknown counted apart.
 */

export async function businessCurrency(): Promise<string> {
  const settings = await getSettingsLean();
  return (settings.general?.defaultCurrency || DEFAULT_CURRENCY).toUpperCase();
}

/** In the sale's transaction: each code line's unit cost from the codes it took, when every unit has a known one. */
export async function costSaleLines(tx: Executor, lines: ReadonlyArray<{ _id: string; qty: number; costs: ReadonlyArray<number | null> }>): Promise<Map<string, number>> {
  const costed = new Map<string, number>();
  for (const line of lines) {
    const cost = digitalLineCost(line.qty, line.costs);
    if (cost === null) continue;
    await tx.update(saleLines).set({ unitCost: cost }).where(eq(saleLines._id, line._id));
    costed.set(line._id, cost);
  }
  return costed;
}

/** The codes each line of a sale took (its original takes, not replacements), with their costs: the posting's digital cost. */
export async function digitalCodeCostsOfSale(saleId: string, executor: Executor = getDb()): Promise<Map<string, Array<number | null>>> {
  const rows = await executor
    .select({ saleLineId: codes.saleLineId, unitCost: codes.unitCost })
    .from(codes)
    .where(and(eq(codes.saleId, saleId), isNull(codes.replacementOf), inArray(codes.status, ["held", "sold", "defective", "revoked"])));
  const byLine = new Map<string, Array<number | null>>();
  for (const row of rows) {
    if (!row.saleLineId) continue;
    const list = byLine.get(row.saleLineId) ?? [];
    list.push(row.unitCost === null ? null : Number(row.unitCost));
    byLine.set(row.saleLineId, list);
  }
  return byLine;
}

export interface MarginQuery {
  from: string;
  to: string;
  by: MarginGroup;
  productId?: string | null;
  supplierId?: string | null;
}

export interface MarginReport {
  from: string;
  to: string;
  by: MarginGroup;
  currency: string;
  rows: MarginRow[];
  totals: MarginRow;
  /** True when the period had more codes than the report reads (the newest first are left out). */
  truncated: boolean;
}

export const MARGIN_MAX_CODES = 50_000;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The days are the business's calendar days in UTC bounds, `from` to `to` inclusive (at most a year and a day). */
export async function digitalMarginReport(query: MarginQuery): Promise<MarginReport> {
  await assertDigitalOn();
  if (!DAY.test(query.from) || !DAY.test(query.to) || query.from > query.to) throw new ValidationError({ from: ["Choose a period: from a day to a day after it"] });
  const start = new Date(`${query.from}T00:00:00.000Z`);
  const end = new Date(new Date(`${query.to}T00:00:00.000Z`).getTime() + 86_400_000);
  if (end.getTime() - start.getTime() > 367 * 86_400_000) throw new ValidationError({ to: ["At most a year at a time"] });
  const db = getDb();
  const rows = await db
    .select({
      productId: fulfilments.productId,
      productName: fulfilments.productName,
      importId: codes.importId,
      batchRef: codeImports.batchRef,
      supplierId: codeImports.supplierId,
      supplierName: suppliers.name,
      unitCost: codes.unitCost,
      replacementOf: codes.replacementOf,
      amount: saleLines.amount,
      saleDiscount: saleLines.saleDiscount,
      qty: saleLines.qty,
    })
    .from(codes)
    .innerJoin(fulfilments, sql`${fulfilments._id} = coalesce(${codes.fulfilmentId}, ${codes.defectFulfilmentId})`)
    .innerJoin(saleLines, eq(saleLines._id, fulfilments.saleLineId))
    .innerJoin(sales, eq(sales._id, fulfilments.saleId))
    .leftJoin(codeImports, eq(codeImports._id, codes.importId))
    .leftJoin(suppliers, eq(suppliers._id, codeImports.supplierId))
    .where(
      and(
        inArray(codes.status, ["sold", "defective"]),
        ne(sales.status, "voided"),
        gte(sales.soldAt, start),
        lt(sales.soldAt, end),
        query.productId ? eq(fulfilments.productId, query.productId) : undefined,
        query.supplierId ? eq(codeImports.supplierId, query.supplierId) : undefined,
        isNull(fulfilments.revokedAt),
      ),
    )
    .orderBy(sales.soldAt)
    .limit(MARGIN_MAX_CODES + 1);
  const units: MarginUnit[] = rows.slice(0, MARGIN_MAX_CODES).map((row) => ({
    productId: row.productId,
    productName: row.productName,
    importId: row.importId,
    batchRef: row.batchRef ?? null,
    supplierId: row.supplierId ?? null,
    supplierName: row.supplierName ?? null,
    replacement: row.replacementOf !== null,
    revenue: row.replacementOf !== null ? 0 : unitRevenue({ amount: Number(row.amount), saleDiscount: Number(row.saleDiscount), qty: Number(row.qty) }),
    cost: row.unitCost === null ? null : Number(row.unitCost),
  }));
  const { rows: grouped, totals } = marginRows(units, query.by);
  return { from: query.from, to: query.to, by: query.by, currency: await businessCurrency(), rows: grouped, totals, truncated: rows.length > MARGIN_MAX_CODES };
}
