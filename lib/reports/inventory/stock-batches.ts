import "server-only";

import * as z from "zod";
import { and, asc, count, desc, eq, gt, gte, inArray, isNotNull, lt, lte, sql, sum } from "drizzle-orm";
import { hasPermission } from "@/lib/access/permissions";
import { addDays } from "@/lib/dates/business-time";
import { parseNumberRange } from "@/lib/filters/number-range";
import { quantizeToCurrency } from "@/lib/intl/money";
import { withinExpiryAlert } from "@/lib/inventory/batch-alerts";
import { shownBatchNumber } from "@/lib/inventory/batch-number";
import { locationNames } from "@/lib/inventory/stock-db";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { parseNumeric } from "@/lib/pg/numeric";
import { goodsReceiptLines, goodsReceipts, products, stockBatches as batchesTable, stockLevels } from "@/lib/pg/schema";
import { normalizeNotificationSettings } from "@/lib/settings/sections/notifications";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { branchWhere, itemCells, itemLabels } from "@/lib/reports/inventory/inventory-report-sql";
import { daysInPeriod } from "@/lib/reports/report-period";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * Batches and expiry (G11 of the 2026-10-18 report mapping — the lot report
 * and the stock expiry report in one): every batch still on a shelf, per item
 * and branch, soonest expiry first — its number (blank for a batch known only
 * by its expiry), its expiry, the days left (below zero once expired), the
 * units, and for a viewer who may see cost what a unit of the batch cost and
 * the units' value.
 *
 * The value is at the item's average cost at the branch, as Stock on hand and
 * the books value it, so the two reports agree; the batch's own cost is shown
 * beside it. With every status, an item's units no batch holds (from before
 * batches were tracked) close its list as "Without a batch", so the units and
 * the value add up to Stock on hand's for those items. `status` narrows it to
 * what expires within 30 or 90 days, or what has expired.
 */

type Row = {
  _id: string;
  productId: string;
  variantId: string | null;
  locationId: string;
  number: string;
  expiry: string | null;
  manufactured: string | null;
  onHand: number;
  unitCost?: number | null;
  receivedAt: Date;
};

type Level = { productId: string; variantId: string | null; locationId: string; onHand?: number; avgCost?: number | null };

/** Per item and branch, as the batches are summed. */
type Group = { _id: { p: string; v: string | null; l: string }; units: number };

const keyOf = (row: { productId: unknown; variantId?: unknown; locationId: unknown }) => `${String(row.productId)}|${row.variantId ? String(row.variantId) : ""}|${String(row.locationId)}`;

type ReturnableLine = { receiptId: string; lineId: string; returnable: number };

/**
 * For each batch row, the latest posted receipt line that brought that batch
 * to that branch and still has units to send back, by
 * `<product>|<variant>|<branch>|<number>`. A batch that came another way
 * (opening stock, a count, a transfer) has none: a purchase return goes back
 * against its receipt.
 */
async function returnableReceipts(rows: readonly Row[]): Promise<Map<string, ReturnableLine>> {
  const found = new Map<string, ReturnableLine>();
  if (rows.length === 0) return found;
  const lines = await getDb()
    .select({
      receiptId: goodsReceipts._id,
      lineId: goodsReceiptLines._id,
      productId: goodsReceiptLines.productId,
      variantId: goodsReceiptLines.variantId,
      locationId: goodsReceipts.locationId,
      number: goodsReceiptLines.batchNumber,
      quantity: goodsReceiptLines.quantity,
      returned: goodsReceiptLines.returnedQuantity,
    })
    .from(goodsReceiptLines)
    .innerJoin(goodsReceipts, eq(goodsReceipts._id, goodsReceiptLines.goodsReceiptId))
    .where(
      and(
        eq(goodsReceipts.status, "posted"),
        inArray(goodsReceiptLines.productId, [...new Set(rows.map((row) => row.productId))]),
        inArray(goodsReceiptLines.batchNumber, [...new Set(rows.map((row) => row.number))]),
        gt(goodsReceiptLines.quantity, goodsReceiptLines.returnedQuantity),
      ),
    )
    .orderBy(desc(goodsReceipts.receivedAt), desc(goodsReceipts._id), asc(goodsReceiptLines.position));
  for (const line of lines) {
    const key = `${keyOf(line)}|${line.number}`;
    if (found.has(key)) continue;
    found.set(key, { receiptId: line.receiptId, lineId: line.lineId, returnable: roundQuantity(line.quantity - line.returned) });
  }
  return found;
}

export const stockBatches = defineReport({
  key: "stock-batches",
  params: z.object({
    status: z.enum(["all", "alert", "expiring30", "expiring90", "expired"]).default("all"),
    /** Days left until the expiry, `min_max` (lib/filters/number-range.ts); "all" is no filter. */
    daysLeft: z.string().default("all"),
  }),
  run: async (input, viewer, clock) => {
    const db = getDb();
    const today = clock.today;
    const status = input.params.status;
    // "Within alert days": each item's own expiry alert, else the digest's (Settings → Notifications).
    const alertDays = status === "alert" ? normalizeNotificationSettings((await getSettingsLean()).notifications).batchExpiryNoticeDays : 0;
    const expiry =
      status === "expired"
        ? lt(batchesTable.expiry, today)
        : status === "alert"
          ? withinExpiryAlert(today, alertDays)
          : status === "expiring30"
            ? and(gte(batchesTable.expiry, today), lte(batchesTable.expiry, addDays(today, 30)))
            : status === "expiring90"
              ? and(gte(batchesTable.expiry, today), lte(batchesTable.expiry, addDays(today, 90)))
              : undefined;
    // A typed window of days left: at least `min`, at most `max` (either may be open).
    const range = input.params.daysLeft === "all" ? null : parseNumberRange(input.params.daysLeft);
    const daysWindow = range
      ? and(
          isNotNull(batchesTable.expiry),
          range.min !== undefined ? gte(batchesTable.expiry, addDays(today, Math.ceil(range.min))) : undefined,
          range.max !== undefined ? lte(batchesTable.expiry, addDays(today, Math.floor(range.max))) : undefined,
        )
      : undefined;
    // Units no batch holds are listed only when nothing narrows the batches.
    const everything = status === "all" && !range;
    const branchOf = (column: typeof batchesTable.locationId | typeof stockLevels.locationId) => branchWhere(viewer.scope, input.locationId, sql`${column}`);
    const filter = and(branchOf(batchesTable.locationId), gt(batchesTable.onHand, 0), expiry, daysWindow);
    const perItem = (where: ReturnType<typeof and>) =>
      db
        .select({ p: batchesTable.productId, v: batchesTable.variantId, l: batchesTable.locationId, rows: count(), units: sum(batchesTable.onHand) })
        .from(batchesTable)
        .where(where)
        .groupBy(batchesTable.productId, batchesTable.variantId, batchesTable.locationId);
    const [rows, groupRows, batched] = await Promise.all([
      db
        .select({
          _id: batchesTable._id,
          productId: batchesTable.productId,
          variantId: batchesTable.variantId,
          locationId: batchesTable.locationId,
          number: batchesTable.number,
          expiry: batchesTable.expiry,
          manufactured: batchesTable.manufactured,
          onHand: batchesTable.onHand,
          unitCost: batchesTable.unitCost,
          receivedAt: batchesTable.receivedAt,
        })
        .from(batchesTable)
        .where(filter)
        // Soonest expiry first; batches without one last.
        .orderBy(sql`${batchesTable.expiry} asc nulls last`, asc(batchesTable.receivedAt), sql`${batchesTable._id} collate "C"`)
        .limit(input.limit)
        .then((found): Row[] => found),
      // Per item and branch: the batch units the filter keeps, and every unit its batches hold.
      perItem(filter),
      db.select({ _id: products._id }).from(products).where(eq(products.trackBatches, true)),
    ]);
    const groups = groupRows.map((group) => ({ _id: { p: group.p, v: group.v, l: group.l }, rows: group.rows, units: parseNumeric(group.units ?? 0) }));

    // The levels: their average values every unit; with every status, what they hold beyond their batches is listed too.
    const productIds = [...new Set([...groups.map((group) => String(group._id.p)), ...(everything ? batched.map((row) => String(row._id)) : [])])];
    const [levels, held] = await Promise.all([
      productIds.length
        ? db
            .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, locationId: stockLevels.locationId, onHand: stockLevels.onHand, avgCost: stockLevels.avgCost })
            .from(stockLevels)
            .where(and(branchOf(stockLevels.locationId), inArray(stockLevels.productId, productIds)))
            .then((found): Level[] => found)
        : Promise.resolve([] as Level[]),
      everything && batched.length
        ? perItem(and(branchOf(batchesTable.locationId), gt(batchesTable.onHand, 0), inArray(batchesTable.productId, batched.map((row) => row._id)))).then((found) =>
            found.map((group): Group => ({ _id: { p: group.p, v: group.v, l: group.l }, units: parseNumeric(group.units ?? 0) })),
          )
        : Promise.resolve([] as Group[]),
    ]);
    const levelOf = new Map(levels.map((level) => [keyOf(level), level]));
    const average = (key: string) => {
      const cost = levelOf.get(key)?.avgCost;
      return typeof cost === "number" && Number.isFinite(cost) ? cost : null;
    };
    const inBatches = new Map(held.map((group) => [keyOf({ productId: group._id.p, variantId: group._id.v, locationId: group._id.l }), group.units]));
    const batchedIds = new Set(batched.map((row) => String(row._id)));
    const unbatched =
      everything
        ? levels
            .filter((level) => batchedIds.has(String(level.productId)))
            .map((level) => ({ level, units: roundQuantity((level.onHand ?? 0) - (inBatches.get(keyOf(level)) ?? 0)) }))
            .filter((entry) => entry.units > 0)
            .sort((a, b) => keyOf(a.level).localeCompare(keyOf(b.level)))
        : [];

    const room = Math.max(0, input.limit - rows.length);
    const listed = unbatched.slice(0, room);
    const named = [...rows.map((row) => row.productId), ...listed.map((entry) => entry.level.productId)];
    const located = [...rows.map((row) => row.locationId), ...listed.map((entry) => entry.level.locationId)];
    const [labels, branchNames] = await Promise.all([itemLabels(named), locationNames(located)]);
    const cost = viewer.canViewCost;
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const item = (row: { productId: string; variantId?: string | null; locationId: string }) => ({
      ...itemCells(labels, row.productId, row.variantId),
      branch: branchNames.get(row.locationId) ?? "",
    });
    const valueAt = (units: number, key: string) => {
      const avg = average(key);
      return avg === null ? null : money(units * avg);
    };
    const returns = hasPermission(viewer.permissions, "purchasing.return") ? await returnableReceipts(rows) : new Map<string, ReturnableLine>();

    const result: ReportRow[] = rows.map((row) => {
      // Days from today to the expiry day: 0 is its last day, below zero once past.
      const daysLeft = row.expiry ? (row.expiry >= today ? daysInPeriod(today, row.expiry) - 1 : -(daysInPeriod(row.expiry, today) - 1)) : null;
      // One click to send the batch back: the latest receipt that brought it here and has units still to return.
      const back = returns.get(`${keyOf(row)}|${row.number}`);
      const qty = back ? roundQuantity(Math.min(row.onHand, back.returnable)) : 0;
      return {
        cells: {
          ...item(row),
          batch: shownBatchNumber(row.number, row.expiry),
          manufactured: row.manufactured,
          expiry: row.expiry,
          daysLeft,
          onHand: roundQuantity(row.onHand),
          ...(cost
            ? { batchCost: typeof row.unitCost === "number" ? row.unitCost : null, value: valueAt(row.onHand, keyOf(row)) }
            : {}),
        },
        href: `/products/${String(row.productId)}`,
        style: daysLeft !== null && daysLeft < 0 ? "warning" : undefined,
        ...(back && qty > 0
          ? { actions: [{ key: "returnToSupplier", href: `/purchases/returns/new?receipt=${back.receiptId}&line=${back.lineId}&qty=${qty}&reason=expired` }] }
          : {}),
      };
    });
    for (const { level, units } of listed) {
      result.push({
        cells: {
          ...item(level),
          batch: "reports.values.noBatch",
          manufactured: null,
          expiry: null,
          daysLeft: null,
          onHand: units,
          ...(cost ? { batchCost: null, value: valueAt(units, keyOf(level)) } : {}),
        },
        translate: ["batch"],
        href: `/products/${String(level.productId)}`,
        style: "muted",
      });
    }

    // Totals over everything the filter keeps, not only the rows on this page.
    let units = 0;
    let value = 0;
    let uncosted = 0;
    const add = (qty: number, key: string) => {
      units += qty;
      const avg = average(key);
      if (avg === null) uncosted += qty;
      else value += qty * avg;
    };
    for (const group of groups) add(group.units, keyOf({ productId: group._id.p, variantId: group._id.v, locationId: group._id.l }));
    for (const entry of unbatched) add(entry.units, keyOf(entry.level));
    const totalRows = groups.reduce((sum, group) => sum + group.rows, 0) + unbatched.length;

    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      { key: "branch", kind: "text" },
      { key: "batch", kind: "text" },
      { key: "manufactured", kind: "day" },
      { key: "expiry", kind: "day" },
      { key: "daysLeft", kind: "number" },
      { key: "onHand", kind: "number" },
      ...(cost ? ([{ key: "batchCost", kind: "money" }, { key: "value", kind: "money" }] as ReportColumn[]) : []),
    ];
    return {
      ...resultFrame("stock-batches", input, viewer, clock),
      columns,
      rows: result,
      totals: totalRows > 0 ? { onHand: roundQuantity(units), ...(cost ? { value: money(value) } : {}) } : null,
      notes: [
        { key: everything ? "reports.notes.batches" : "reports.notes.batchesFiltered" },
        ...(cost ? (uncosted > 0 ? [{ key: "reports.notes.batchesUncosted", values: { units: roundQuantity(uncosted) } }] : []) : [{ key: "reports.notes.stockNoCost" }]),
      ],
      totalRows,
    };
  },
});
