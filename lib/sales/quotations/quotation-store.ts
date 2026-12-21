import "server-only";

import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { isValidId, newId } from "@/lib/ids";
import { db } from "@/lib/pg/client";
import { quotationLines, quotations } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import type {
  NewQuotationRecord,
  QuotationEventEntry,
  QuotationEventType,
  QuotationLineRecord,
  QuotationRecord,
  QuotationStatus,
} from "./quotation-types";

/**
 * Where quotations are read and written (docs/QUOTATION_PLAN.md §4.2): the
 * one place that knows the two tables, for every tab's service to build on.
 * It checks no rule (quotation-rules.ts does) and prices nothing
 * (lib/sales/sale-pricing.ts does): it stores what it is given.
 *
 * - `loadQuotation` / `readQuotations`: a quotation with its lines in order.
 * - `lockQuotation`: the same, its row held `FOR UPDATE` for the caller's
 *   transaction (P11: two people converting at once take turns).
 * - `insertQuotation` / `replaceQuotationLines`: a new one, a new set of lines.
 * - `appendQuotationEvent` / `setQuotationStatus`: its history, its status
 *   with the time that goes with it.
 */

type QuotationRow = typeof quotations.$inferSelect;
type QuotationLineRow = typeof quotationLines.$inferSelect;

/** What `status` stamps when a quotation moves to it. */
const STATUS_TIMES: Partial<Record<QuotationStatus, "sentAt" | "acceptedAt" | "declinedAt" | "convertedAt" | "cancelledAt">> = {
  sent: "sentAt",
  accepted: "acceptedAt",
  declined: "declinedAt",
  converted: "convertedAt",
  cancelled: "cancelledAt",
};

function lineRecord(row: QuotationLineRow): QuotationLineRecord {
  return {
    _id: row._id,
    position: row.position,
    productId: row.productId,
    variantId: row.variantId ?? null,
    kind: row.kind,
    name: row.name,
    sku: row.sku ?? null,
    unitSymbol: row.unitSymbol,
    unitDecimals: row.unitDecimals,
    qty: row.qty,
    unitPrice: row.unitPrice,
    priceSource: row.priceSource,
    lineDiscount: row.lineDiscount ?? null,
    taxGroup: row.taxGroup ?? null,
    taxAmount: row.taxAmount,
    amount: row.amount,
    combo: row.combo ?? null,
    note: row.note ?? null,
  };
}

function quotationRecord(row: QuotationRow, lines: readonly QuotationLineRow[]): QuotationRecord {
  return {
    _id: row._id,
    number: row.number,
    revision: row.revision,
    status: row.status,
    locationId: row.locationId,
    customerId: row.customerId ?? null,
    customerName: row.customerName,
    customerPhone: row.customerPhone ?? null,
    customerEmail: row.customerEmail ?? null,
    customerAddress: row.customerAddress ?? null,
    customerTaxId: row.customerTaxId ?? null,
    salespersonId: row.salespersonId ?? null,
    createdBy: row.createdBy,
    approvedBy: row.approvedBy ?? null,
    issuedOn: row.issuedOn,
    validUntil: row.validUntil,
    currency: row.currency,
    pricesIncludeTax: row.pricesIncludeTax,
    subtotal: row.subtotal,
    discountTotal: row.discountTotal,
    taxTotal: row.taxTotal,
    rounding: row.rounding,
    total: row.total,
    discount: row.discount ?? null,
    taxExemption: row.taxExemption ?? null,
    note: row.note ?? null,
    internalNote: row.internalNote ?? null,
    terms: row.terms ?? null,
    events: row.events ?? [],
    sentAt: row.sentAt ?? null,
    acceptedAt: row.acceptedAt ?? null,
    declinedAt: row.declinedAt ?? null,
    convertedAt: row.convertedAt ?? null,
    cancelledAt: row.cancelledAt ?? null,
    convertedSaleId: row.convertedSaleId ?? null,
    requestKey: row.requestKey ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lines: lines.map(lineRecord),
  };
}

/** Quotations matching `where`, with their lines; `lock` holds the quotation rows `FOR UPDATE`. */
export async function readQuotations(executor: Executor, where: SQL | undefined, options: { lock?: boolean } = {}): Promise<QuotationRecord[]> {
  const query = executor.select().from(quotations).where(where);
  const rows = options.lock ? await query.for("update") : await query;
  if (rows.length === 0) return [];
  const lines = await executor
    .select()
    .from(quotationLines)
    .where(
      inArray(
        quotationLines.quotationId,
        rows.map((row) => row._id),
      ),
    )
    .orderBy(asc(quotationLines.quotationId), asc(quotationLines.position));
  const linesOf = new Map<string, QuotationLineRow[]>();
  for (const line of lines) {
    const list = linesOf.get(line.quotationId);
    if (list) list.push(line);
    else linesOf.set(line.quotationId, [line]);
  }
  return rows.map((row) => quotationRecord(row, linesOf.get(row._id) ?? []));
}

/** One quotation by id, or null (a malformed id included). */
export async function loadQuotation(id: string, executor: Executor = db): Promise<QuotationRecord | null> {
  if (!isValidId(id)) return null;
  const [found] = await readQuotations(executor, eq(quotations._id, id.toLowerCase()));
  return found ?? null;
}

/** One quotation by id, its row held for the rest of `tx` (P11); null when there is none. */
export async function lockQuotation(tx: Tx, id: string): Promise<QuotationRecord | null> {
  if (!isValidId(id)) return null;
  const [found] = await readQuotations(tx, eq(quotations._id, id.toLowerCase()), { lock: true });
  return found ?? null;
}

/** One quotation by its number ("QT-000012"), as the till's scan finds it. */
export async function loadQuotationByNumber(number: string, executor: Executor = db): Promise<QuotationRecord | null> {
  const wanted = String(number ?? "").trim().toUpperCase();
  if (!wanted) return null;
  const [found] = await readQuotations(executor, eq(quotations.number, wanted));
  return found ?? null;
}

/** A history entry with its own id: `quotationEvent("sent", now, actor)`. */
export function quotationEvent(
  type: QuotationEventType,
  at: Date,
  actor?: { userId?: string | null; name?: string | null } | null,
  details: Omit<QuotationEventEntry, "_id" | "type" | "at" | "actor"> = {},
): QuotationEventEntry {
  const who = actor ? { ...(actor.userId ? { userId: actor.userId } : {}), ...(actor.name ? { name: actor.name } : {}) } : null;
  return { _id: newId(), type, at: at.toISOString(), ...(who && Object.keys(who).length > 0 ? { actor: who } : {}), ...details };
}

function lineValues(quotationId: string, lines: NewQuotationRecord["lines"]) {
  return lines.map((line, position) => ({
    _id: line._id ?? newId(),
    quotationId,
    position,
    productId: line.productId,
    variantId: line.variantId,
    kind: line.kind,
    name: line.name,
    sku: line.sku,
    unitSymbol: line.unitSymbol,
    unitDecimals: line.unitDecimals,
    qty: line.qty,
    unitPrice: line.unitPrice,
    priceSource: line.priceSource,
    lineDiscount: line.lineDiscount,
    taxGroup: line.taxGroup,
    taxAmount: line.taxAmount,
    amount: line.amount,
    combo: line.combo,
    note: line.note,
  }));
}

/** Writes a new quotation and its lines (in the order given), and hands it back as stored. */
export async function insertQuotation(executor: Executor, record: NewQuotationRecord): Promise<QuotationRecord> {
  const id = record._id ?? newId();
  const { lines, events, ...header } = record;
  await executor.insert(quotations).values({ ...header, _id: id, events: events ?? [] });
  if (lines.length > 0) await executor.insert(quotationLines).values(lineValues(id, lines));
  return (await loadQuotation(id, executor))!;
}

/** Puts a new set of lines in place of a quotation's own (an edit). */
export async function replaceQuotationLines(executor: Executor, quotationId: string, lines: NewQuotationRecord["lines"]): Promise<void> {
  await executor.delete(quotationLines).where(eq(quotationLines.quotationId, quotationId));
  if (lines.length > 0) await executor.insert(quotationLines).values(lineValues(quotationId, lines));
}

/** Adds entries to a quotation's history. */
export async function appendQuotationEvent(executor: Executor, quotationId: string, events: QuotationEventEntry | readonly QuotationEventEntry[]): Promise<void> {
  const entries = Array.isArray(events) ? events : [events];
  if (entries.length === 0) return;
  await executor
    .update(quotations)
    .set({ events: sql`${quotations.events} || ${JSON.stringify(entries)}::jsonb` })
    .where(eq(quotations._id, quotationId));
}

/**
 * Moves a quotation to `status`, stamps the time that goes with it, and adds
 * `event` to its history, in one UPDATE. `converted` names the sale; leaving
 * `converted` (a voided sale, P12) clears it. With `from`, only a quotation
 * still in one of those statuses moves: false when it was not (someone else
 * moved it first).
 */
export async function setQuotationStatus(
  executor: Executor,
  quotationId: string,
  status: QuotationStatus,
  options: { at: Date; event?: QuotationEventEntry; saleId?: string | null; from?: readonly QuotationStatus[] },
): Promise<boolean> {
  if (status === "converted" && !options.saleId) throw new Error("A converted quotation names its sale");
  const stamp = STATUS_TIMES[status];
  const moved = await executor
    .update(quotations)
    .set({
      status,
      ...(stamp ? { [stamp]: options.at } : {}),
      convertedSaleId: status === "converted" ? options.saleId! : null,
      ...(status !== "converted" ? { convertedAt: null } : {}),
      ...(options.event ? { events: sql`${quotations.events} || ${JSON.stringify([options.event])}::jsonb` } : {}),
    })
    .where(options.from ? and(eq(quotations._id, quotationId), inArray(quotations.status, [...options.from])) : eq(quotations._id, quotationId))
    .returning({ _id: quotations._id });
  return moved.length > 0;
}
