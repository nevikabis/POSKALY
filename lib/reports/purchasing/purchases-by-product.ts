import "server-only";

import * as z from "zod";
import { and, eq, gte, lt, ne, or, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { quantizeToCurrency } from "@/lib/intl/money";
import { roundQuantity } from "@/lib/inventory/stock-math";
import { getDb } from "@/lib/pg/client";
import { parseNumeric, parseNumericOrNull } from "@/lib/pg/numeric";
import { goodsReceiptLines, goodsReceipts, purchaseReturnLines, purchaseReturns } from "@/lib/pg/schema";
import { branchCondition, periodInstants } from "@/lib/reports/report-context";
import { defineReport, resultFrame } from "@/lib/reports/report-module";
import type { ReportColumn, ReportRow } from "@/lib/reports/report-types";

/**
 * What was bought, per item (G2 of the 2026-10-18 report mapping): the goods
 * received in the period from the receipts' lines — units, the cost they came
 * in at (net of tax, what stock takes in at), the average and the latest unit
 * cost, from whom — and the units sent back to suppliers in it. `groupBy=
 * productSupplier` splits each item by supplier, so the same item bought
 * from two suppliers at two prices shows twice.
 *
 * A receipt reversed counts as the books post it (purchases by supplier,
 * R4): reversed in the period, it is left out; reversed after it, it stays;
 * reversed in the period but received before it, its units come off here.
 */

type Fact = {
  _id: { p: string; v: string | null; s?: string };
  name: string;
  sku: string;
  supplierName: string;
  receipts: number;
  suppliers: number;
  qtyReceived: number;
  received: number;
  lastCost: number | null;
  lastAt: Date | null;
  qtyReturned: number;
  returned: number;
};

type FactRow = {
  p: string;
  v: string | null;
  s: string | null;
  name: string;
  sku: string;
  supplier_name: string;
  receipts: string;
  suppliers: string;
  qty_received: string;
  received: string;
  last_cost: string | null;
  last_at: Date | string | null;
  qty_returned: string;
  returned: string;
};

/** A line's item as the report names it: the product, and its variant after a dash. */
const itemName = (productName: AnyColumn, variantName: AnyColumn) =>
  sql`case when length(coalesce(${variantName}, '')) > 0 then ${productName} || ' — ' || ${variantName} else ${productName} end`;

export const purchasesByProduct = defineReport({
  key: "purchases-by-product",
  params: z.object({ groupBy: z.enum(["product", "productSupplier"]).default("product") }),
  run: async (input, viewer, clock) => {
    const { start, end } = periodInstants(input.period!, clock.timezone);
    const branchOf = (column: AnyColumn) => branchCondition(viewer.scope, input.locationId, column);
    const inPeriod = (column: AnyColumn) => and(gte(column, start), lt(column, end));
    const split = input.params.groupBy === "productSupplier";
    const r = goodsReceipts;
    const rl = goodsReceiptLines;
    const t = purchaseReturns;
    const tl = purchaseReturnLines;
    // A receipt's lines: as received (+1, a receipt), or taken off on the day it was reversed (−1, not one).
    const receiptLines = (sign: 1 | -1, at: AnyColumn, where: SQL | undefined) => {
      // Constants as SQL text: a bound parameter has no type a union can match.
      const n = (value: number) => sql.raw(String(value));
      return sql`
      select ${rl.productId} as p, ${rl.variantId} as v, ${r.supplierId} as s, ${r.supplierName} as supplier_name,
        ${itemName(rl.productName, rl.variantName)} as name, coalesce(${rl.sku}, '') as sku, ${at} as at,
        ${sign === 1 ? sql`${r._id}` : sql`null::varchar`} as receipt_id, ${n(sign === 1 ? 1 : 0)} as is_receipt,
        ${sign === 1 ? sql`${rl.unitCost}` : sql`null::numeric`} as unit_cost,
        ${rl.quantity} * ${n(sign)} as qty_received, ${rl.quantity} * ${rl.unitCost} * ${n(sign)} as received,
        0::numeric as qty_returned, 0::numeric as returned,
        ${n(sign === 1 ? 1 : 2)} as part, ${r._id} as doc_id, ${rl.position} as pos
      from ${rl} join ${r} on ${r._id} = ${rl.goodsReceiptId}
      where ${where}`;
    };
    const lines = sql`
      ${receiptLines(1, r.receivedAt, and(branchOf(r.locationId), inPeriod(r.receivedAt), or(ne(r.status, "reversed"), gte(r.reversedAt, end))))}
      union all
      ${receiptLines(-1, r.reversedAt, and(branchOf(r.locationId), eq(r.status, "reversed"), inPeriod(r.reversedAt), lt(r.receivedAt, start)))}
      union all
      select ${tl.productId}, ${tl.variantId}, ${t.supplierId}, ${t.supplierName},
        ${itemName(tl.productName, tl.variantName)}, coalesce(${tl.sku}, ''), ${t.returnedAt},
        null::varchar, 0, null::numeric,
        0::numeric, 0::numeric, ${tl.quantity}, ${tl.quantity} * ${tl.unitCost},
        3, ${t._id}, ${tl.position}
      from ${tl} join ${t} on ${t._id} = ${tl.purchaseReturnId}
      where ${and(branchOf(t.locationId), inPeriod(t.returnedAt))}`;
    // The order the documents came in, behind each figure's own: what MongoDB's $top saw first among equals.
    const arrival = sql.raw(`part, doc_id collate "C", pos`);
    const { rows: raw } = await getDb().execute<FactRow>(sql`
      select p, v, ${split ? sql`s` : sql`null::varchar`} as s,
        (array_agg(name order by at desc, ${arrival}))[1] as name,
        (array_agg(sku order by at desc, ${arrival}))[1] as sku,
        -- The latest receipt's supplier and cost (a return or a reversal names none).
        (array_agg(supplier_name order by is_receipt desc, at desc, ${arrival}))[1] as supplier_name,
        (array_agg(unit_cost order by is_receipt desc, at desc, ${arrival}))[1] as last_cost,
        max(at) filter (where receipt_id is not null) as last_at,
        count(distinct receipt_id) as receipts,
        count(distinct s) filter (where receipt_id is not null) as suppliers,
        sum(qty_received) as qty_received, sum(received) as received,
        sum(qty_returned) as qty_returned, sum(returned) as returned
      from (${lines}) lines
      group by p, v${split ? sql`, s` : sql``}
      order by p collate "C", v collate "C"${split ? sql` , s collate "C"` : sql``}`);
    const facts: Fact[] = raw.map((row) => ({
      _id: { p: row.p, v: row.v ?? null, ...(split && row.s ? { s: row.s } : {}) },
      name: row.name,
      sku: row.sku,
      supplierName: row.supplier_name,
      receipts: Number(row.receipts),
      suppliers: Number(row.suppliers),
      qtyReceived: parseNumeric(row.qty_received),
      received: parseNumeric(row.received),
      lastCost: parseNumericOrNull(row.last_cost),
      lastAt: row.last_at === null ? null : new Date(row.last_at),
      qtyReturned: parseNumeric(row.qty_returned),
      returned: parseNumeric(row.returned),
    }));
    const money = (amount: number) => quantizeToCurrency(amount, clock.currency);
    const ordered = facts.sort((a, b) => b.received - a.received || b.qtyReceived - a.qtyReceived || a.name.localeCompare(b.name));
    const rows: ReportRow[] = ordered.slice(0, input.limit).map((fact) => {
      const receipts = fact.receipts;
      return {
        cells: {
          item: fact.name,
          sku: fact.sku,
          ...(split ? { supplier: fact.supplierName ?? "" } : { suppliers: fact.suppliers, lastSupplier: receipts > 0 ? (fact.supplierName ?? "") : "" }),
          receipts,
          qtyReceived: roundQuantity(fact.qtyReceived),
          avgCost: fact.qtyReceived > 0 ? money(fact.received / fact.qtyReceived) : null,
          lastCost: receipts > 0 && typeof fact.lastCost === "number" ? money(fact.lastCost) : null,
          received: money(fact.received),
          qtyReturned: roundQuantity(fact.qtyReturned),
          returned: money(fact.returned),
          lastReceivedAt: fact.lastAt ? new Date(fact.lastAt).toISOString() : null,
        },
        href: split && fact._id.s ? `/suppliers/${String(fact._id.s)}` : `/products/${String(fact._id.p)}`,
      };
    });
    const sum = (key: "qtyReceived" | "received" | "qtyReturned" | "returned") => facts.reduce((total, fact) => total + fact[key], 0);
    const columns: ReportColumn[] = [
      { key: "item", kind: "text" },
      { key: "sku", kind: "text" },
      ...(split
        ? ([{ key: "supplier", kind: "text" }] as ReportColumn[])
        : ([
            { key: "suppliers", kind: "number" },
            { key: "lastSupplier", kind: "text" },
          ] as ReportColumn[])),
      { key: "receipts", kind: "number" },
      { key: "qtyReceived", kind: "number" },
      { key: "avgCost", kind: "money" },
      { key: "lastCost", kind: "money" },
      { key: "received", kind: "money" },
      { key: "qtyReturned", kind: "number" },
      { key: "returned", kind: "money" },
      { key: "lastReceivedAt", kind: "datetime" },
    ];
    return {
      ...resultFrame("purchases-by-product", input, viewer, clock),
      columns,
      rows,
      totals: {
        qtyReceived: roundQuantity(sum("qtyReceived")),
        received: money(sum("received")),
        qtyReturned: roundQuantity(sum("qtyReturned")),
        returned: money(sum("returned")),
      },
      notes: [{ key: "reports.notes.purchasesByProduct" }],
      totalRows: ordered.length,
    };
  },
});
