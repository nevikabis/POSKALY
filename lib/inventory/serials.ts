import "server-only";

import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { devicesOn, imeiSlotsOf } from "@/lib/electronics/device-profiles";
import { deviceEntriesProblem } from "@/lib/inventory/imei";
import { isValidId, newId } from "@/lib/ids";
import {
  MAX_SERIAL_LENGTH,
  normalizeEntries,
  normalizeSerial,
  serialEntriesProblem,
  serialListProblem,
  serialProductProblems,
  warrantyUntil,
  type SerialEntry,
  type SerialEntryInput,
} from "@/lib/inventory/serial-rules";
import type { SerialEventKind, SerialRefType, SerialStatus } from "@/lib/inventory/serial-values";
import { idOf } from "@/lib/inventory/stock-db";
import { dispatchEvent } from "@/lib/notifications/dispatch";
import type { POSSerial } from "@/lib/pos/pos-types";
import { db } from "@/lib/pg/client";
import {
  customers,
  goodsReceipts,
  locations,
  productComboItems,
  products,
  productVariants,
  purchaseReturns,
  saleReturns,
  sales,
  stockAdjustments,
  stockCounts,
  stockLevels,
  stockSerialEvents,
  stockSerials,
  stockSerialIdentities,
  transfers,
  units,
  users,
} from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";

/**
 * Serial-numbered stock (docs/CRM_PLAN.md P34–P37, S2): one `stock_serials`
 * row per unit of a product with Track serials on, and one
 * `stock_serial_events` row for every change to it. Every path that moves
 * stock calls in here, in its own transaction, after the ledger
 * (`applyStockMovements`) moved the units: a goods receipt and its reversal,
 * a transfer's shipping, arrival and cancelling, a sale, a return, a void, a
 * supplier return, an adjustment and a count.
 *
 * - A line of a product that keeps no serials is left alone, and naming
 *   serials on one is refused: products without serials move exactly as
 *   before.
 * - The event's `ref_type`, `ref_id` and `ref_line_id` are the only link
 *   between a document's line and its units (S2): "which serials did this
 *   receipt bring" and "where has this serial been" read the same rows.
 * - A unit leaves the shelf with `UPDATE … WHERE status = 'in_stock'` at the
 *   branch: an online sale of a unit sold a moment ago changes no row and is
 *   refused (409 `SERIAL_UNAVAILABLE`), so one unit is never sold twice.
 * - An offline sale replayed later is never refused (P36): the money was
 *   taken. A unit it names that is not on the shelf is flagged
 *   (`flagged_at`, a `flagged` event) and the branch's people who adjust
 *   stock hear of it (`serialConflict`).
 *
 * The nightly check (lib/inventory/stock-ledger-reconcile.ts) compares the
 * units `in_stock` at each branch with the ledger's level.
 */

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------

/** Serial numbers that are not on the shelf the request takes them from (409). */
export class SerialUnavailableError extends ConflictError {
  constructor(
    readonly serials: string[],
    message = serials.length === 1 ? `Serial ${serials[0]} is not in stock here` : `Serials ${serials.join(", ")} are not in stock here`,
  ) {
    super(message, { reason: "SERIAL_UNAVAILABLE", serials });
  }
}

function lineProblem(field: string, index: number, message: string): never {
  throw new ValidationError({ [`${field}.${index}.serials`]: [message] });
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export interface SerialProduct {
  _id: string;
  name: string;
  warrantyMonths: number | null;
}

/** The products among these that keep serial numbers, by id; empty when none does (the common case). */
export async function serialProducts(executor: Executor, productIds: readonly string[], includeUntracked = false): Promise<Map<string, SerialProduct>> {
  const ids = [...new Set(productIds.filter((id) => isValidId(id)).map(idOf))];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ _id: products._id, name: products.name, warrantyMonths: products.warrantyMonths })
    .from(products)
    .where(and(inArray(products._id, ids), includeUntracked ? undefined : eq(products.trackSerials, true)));
  return new Map(rows.map((row) => [row._id, { ...row, warrantyMonths: row.warrantyMonths ?? null }]));
}

const sameVariant = (variantId: string | null | undefined): SQL =>
  variantId ? eq(stockSerials.variantId, idOf(variantId)) : isNull(stockSerials.variantId);

/** A unit's number: its own, or a dual-SIM phone's second IMEI. */
const named = (serials: readonly string[]): SQL => or(inArray(stockSerials.serial, [...serials]), inArray(stockSerials.serial2, [...serials]))!;

export const liveSerial = () => notInArray(stockSerials.status, ["returned_to_supplier", "written_off"]);

export function unambiguousSerial() {
  return sql`not exists (
    select 1 from ${stockSerialIdentities}
    where ${stockSerialIdentities.name} in (${stockSerials.serial}, ${stockSerials.serial2})
      and cardinality(${stockSerialIdentities.owners}) > 1
  )`;
}

const actorId = (userId: string | null | undefined): string | null => (userId && isValidId(userId) ? idOf(userId) : null);

interface EventRow {
  serialId: string;
  kind: SerialEventKind;
  refType: SerialRefType;
  refId: string | null;
  refLineId?: string | null;
  fromLocationId?: string | null;
  toLocationId?: string | null;
  byUserId?: string | null;
  note?: string | null;
  at?: Date;
  receiptDay?: string | null;
}

async function writeEvents(tx: Tx, rows: readonly EventRow[]): Promise<void> {
  if (rows.length === 0) return;
  const now = new Date();
  await tx.insert(stockSerialEvents).values(
    rows.map((row) => ({
      _id: newId(),
      serialId: row.serialId,
      kind: row.kind,
      refType: row.refType,
      refId: row.refId ? idOf(row.refId) : null,
      refLineId: row.refLineId ? idOf(row.refLineId) : null,
      fromLocationId: row.fromLocationId ? idOf(row.fromLocationId) : null,
      toLocationId: row.toLocationId ? idOf(row.toLocationId) : null,
      byUserId: actorId(row.byUserId),
      note: row.note ? row.note.slice(0, 300) : null,
      at: row.at ?? now,
      receiptDay: row.receiptDay ?? null,
    })),
  );
}

/** The document an event belongs to. */
export interface SerialRef {
  refType: SerialRefType;
  refId: string | null;
}

// ---------------------------------------------------------------------------
// Units coming in: a goods receipt, an adjustment in, a registration
// ---------------------------------------------------------------------------

export interface IncomingSerialLine {
  productId: string;
  variantId?: string | null;
  qty: number;
  serials?: ReadonlyArray<SerialEntryInput> | null;
  refLineId?: string | null;
  unitCost?: number | null;
}

/**
 * Puts the units of each line on the shelf at `locationId` (`in_stock`),
 * one serial each. A serial the product has never had is a new row; one that
 * left the business (sent back to its supplier, written off) comes back. One
 * on a shelf, on its way, or with a customer is refused. `field` names the
 * request's lines in a refusal (`lines.2.serials`).
 */
export async function receiveSerials(
  tx: Tx,
  params: { locationId: string; ref: SerialRef; lines: readonly IncomingSerialLine[]; userId?: string | null; at?: Date; note?: string; field?: string },
): Promise<void> {
  const field = params.field ?? "lines";
  const tracked = await serialProducts(
    tx,
    params.lines.map((line) => line.productId),
  );
  const work: Array<{ index: number; line: IncomingSerialLine; entries: SerialEntry[] }> = [];
  const slots = tracked.size && await devicesOn() ? await imeiSlotsOf(tx, [...tracked.keys()]) : new Map<string, number>();
  params.lines.forEach((line, index) => {
    const given = line.serials ?? [];
    if (!tracked.has(idOf(line.productId))) {
      if (given.length > 0) lineProblem(field, index, "This item keeps no serial numbers");
      return;
    }
    const entries = normalizeEntries(given);
    const imeis = slots.get(idOf(line.productId)) ?? 0;
    const problem = imeis && entries.length === 0 && Number.isInteger(line.qty)
      ? `Scan the IMEI of each unit (${line.qty})`
      : serialEntriesProblem(entries, line.qty) ?? deviceEntriesProblem(entries, imeis);
    if (problem) lineProblem(field, index, problem);
    work.push({ index, line, entries });
  });
  if (work.length === 0) return;

  // Identifiers are unique over the whole receipt, across products and both columns.
  const seen = new Map<string, number>();
  for (const { index, entries } of work) {
    for (const value of entries.flatMap((entry) => [entry.serial, entry.serial2 ?? ""]).filter(Boolean)) {
      if (seen.has(value)) lineProblem(field, index, `Serial ${value} is on line ${(seen.get(value) ?? 0) + 1} too`);
      seen.set(value, index);
    }
  }

  const at = params.at ?? new Date();
  const instant = at.toISOString();
  const receiptDay = params.ref.refType === "receipt"
    ? instant.endsWith("T00:00:00.000Z") ? instant.slice(0, 10) : businessDay(at, resolveTimeZone((await getSettingsLean()).general?.timezone))
    : null;
  const events: EventRow[] = [];
  for (const { index, line, entries } of work) {
    const productId = idOf(line.productId);
    const numbers = entries.flatMap((entry) => [entry.serial, entry.serial2 ?? ""]).filter(Boolean);
    const existing = await tx
      .select({ _id: stockSerials._id, productId: stockSerials.productId, serial: stockSerials.serial, serial2: stockSerials.serial2, status: stockSerials.status })
      .from(stockSerials)
      .where(and(or(eq(stockSerials.productId, productId), liveSerial()), named(numbers)))
      .for("update");
    const busy = existing.filter((row) => row.status !== "returned_to_supplier" && row.status !== "written_off");
    if (busy.length > 0) {
      const row = busy[0]!;
      const where = row.status === "sold" ? "was sold" : row.status === "in_transit" ? "is on a transfer" : "is in stock already";
      lineProblem(field, index, `Serial ${row.serial} ${where}`);
    }
    const byNumber = new Map(existing.filter((row) => row.productId === productId).map((row) => [row.serial, row]));
    for (const entry of entries) {
      const back = byNumber.get(entry.serial);
      if (back?.serial2 && entry.serial2 && back.serial2 !== entry.serial2) {
        lineProblem(field, index, "The second IMEI differs from the one recorded for this unit");
      }
      const values = {
        variantId: line.variantId ? idOf(line.variantId) : null,
        serial2: entry.serial2 ?? back?.serial2 ?? null,
        serialDisplay: entry.serialDisplay,
        serial2Display: entry.serial2Display,
        locationId: idOf(params.locationId),
        status: "in_stock" as SerialStatus,
        unitCost: line.unitCost ?? null,
        customerId: null,
        saleId: null,
        soldAt: null,
        warrantyUntil: null,
        flaggedAt: null,
        updatedAt: at,
      };
      let serialId: string;
      if (back) {
        await tx.update(stockSerials).set(values).where(eq(stockSerials._id, back._id));
        serialId = back._id;
      } else {
        serialId = newId();
        await tx.insert(stockSerials).values({ _id: serialId, productId, serial: entry.serial, ...values, createdAt: at });
      }
      events.push({
        serialId,
        kind: "in_stock",
        refType: params.ref.refType,
        refId: params.ref.refId,
        refLineId: line.refLineId ?? null,
        toLocationId: params.locationId,
        byUserId: params.userId,
        note: params.note ?? null,
        receiptDay,
        at: receiptDay ? undefined : at,
      });
    }
  }
  await writeEvents(tx, events);
}

// ---------------------------------------------------------------------------
// Units going out: a sale, a supplier return, a write-off, a transfer leaving
// ---------------------------------------------------------------------------

export interface OutgoingSerialLine {
  productId: string;
  variantId?: string | null;
  qty: number;
  serials?: readonly string[] | null;
  refLineId?: string | null;
}

/** P36: what an offline sale's replay found wrong with a serial, for the manager's notice. */
export interface SerialConflict {
  productId: string;
  productName: string;
  /** Empty: the line named none. */
  serial: string;
  /** missing: the till sent no serial; elsewhere: the unit is not on this shelf (sold, at another branch); unknown: never received. */
  reason: "missing" | "elsewhere" | "unknown";
}

interface TakeParams {
  locationId: string;
  ref: SerialRef;
  to: Extract<SerialStatus, "sold" | "returned_to_supplier" | "written_off" | "in_transit">;
  lines: readonly OutgoingSerialLine[];
  userId?: string | null;
  at?: Date;
  note?: string;
  field?: string;
  /** A transfer leaving: where the units are going (the event's `to`). */
  toLocationId?: string;
  /** A sale: the customer, and the business's timezone for the warranty's last day. */
  sale?: { saleId: string; customerId: string | null; timeZone: string };
  /** Only units an event of this document brought (a supplier return: the receipt line's). */
  broughtBy?: { refType: SerialRefType; refId: string; refLineIds?: (lineIndex: number) => string | null };
  /** An offline sale's replay: never refused (P36); what does not fit is flagged and returned. */
  lenient?: boolean;
}

/**
 * Takes each line's units off the shelf at `locationId` to `to`, one
 * statement per line: `UPDATE … WHERE status = 'in_stock' AND location_id`.
 * A unit that statement does not find is refused (409), or, on an offline
 * replay (`lenient`), flagged and returned as a conflict.
 */
export async function takeSerials(tx: Tx, params: TakeParams): Promise<SerialConflict[]> {
  const field = params.field ?? "lines";
  const receipt = params.broughtBy?.refType === "receipt" ? params.broughtBy : undefined;
  const received = receipt && await documentSerials(tx, { type: "receipt", id: receipt.refId });
  const tracked = await serialProducts(
    tx,
    params.lines.map((line) => line.productId),
    Boolean(receipt),
  );
  if (tracked.size === 0) {
    const named = params.lenient ? -1 : params.lines.findIndex((line) => (line.serials?.length ?? 0) > 0);
    if (named >= 0) lineProblem(field, named, "This item keeps no serial numbers");
    return [];
  }

  const at = params.at ?? new Date();
  const conflicts: SerialConflict[] = [];
  const events: EventRow[] = [];
  const kind: SerialEventKind = params.to;
  // Flagged when the replay found it, not when the offline sale was rung up.
  const flag = (serialId: string, line: OutgoingSerialLine, note: string) =>
    events.push({ serialId, kind: "flagged", refType: params.ref.refType, refId: params.ref.refId, refLineId: line.refLineId, fromLocationId: params.locationId, byUserId: params.userId, note, at: new Date() });

  // An offline replay's numbers already taken by an earlier line of the same request.
  const seen = new Set<string>();
  for (const [index, line] of params.lines.entries()) {
    const receiptLineId = receipt?.refLineIds?.(index);
    const product = received && (!receiptLineId || !received.has(receiptLineId)) ? undefined : tracked.get(idOf(line.productId));
    if (!product) {
      if (line.serials?.length && !params.lenient) lineProblem(field, index, "This item keeps no serial numbers");
      continue;
    }
    const given = (line.serials ?? []).map(normalizeSerial);
    // An offline replay is never refused: a number that cannot be stored (empty, too long, named twice) is left out and reported.
    const serials = params.lenient
      ? given.filter((serial) => {
          const key = `${product._id}|${serial}`;
          if (!serial || serial.length > MAX_SERIAL_LENGTH || seen.has(key)) return false;
          seen.add(key);
          return true;
        })
      : given;
    const problem = serialListProblem(serials, line.qty);
    if (problem && !params.lenient) lineProblem(field, index, problem);
    // An offline till that sent fewer numbers than units: the units it named are taken, the rest reported.
    if (serials.length < line.qty) conflicts.push({ productId: product._id, productName: product.name, serial: "", reason: "missing" });
    if (serials.length === 0) continue;

    const soldDay = params.sale ? businessDay(at, params.sale.timeZone) : null;
    const set = {
      status: params.to,
      updatedAt: at,
      ...(params.sale
        ? { customerId: params.sale.customerId ? idOf(params.sale.customerId) : null, saleId: idOf(params.sale.saleId), soldAt: at, warrantyUntil: warrantyUntil(soldDay!, product.warrantyMonths) }
        : {}),
    };
    const brought = params.broughtBy
      ? sql`exists (select 1 from ${stockSerialEvents} e where e.serial_id = ${stockSerials._id} and e.kind = 'in_stock'
          and e.ref_type = ${params.broughtBy.refType} and e.ref_id = ${idOf(params.broughtBy.refId)}
          ${params.broughtBy.refLineIds?.(index) ? sql`and e.ref_line_id = ${idOf(params.broughtBy.refLineIds(index)!)}` : sql``}
          and not exists (select 1 from ${stockSerialEvents} later
            where later.serial_id = e.serial_id and later.id > e.id
              and later.kind = 'in_stock' and later.ref_type in ('receipt', 'trade_in'))) `
      : undefined;
    const taken = await tx
      .update(stockSerials)
      .set(set)
      .where(
        and(
          eq(stockSerials.productId, product._id),
          sameVariant(line.variantId),
          eq(stockSerials.status, "in_stock"),
          ...(params.ref.refType === "sale" ? [unambiguousSerial()] : []),
          eq(stockSerials.locationId, idOf(params.locationId)),
          named(serials),
          brought,
        ),
      )
      .returning({ _id: stockSerials._id, serial: stockSerials.serial, serial2: stockSerials.serial2 });
    const found = new Set(taken.flatMap((row) => [row.serial, row.serial2 ?? ""]));
    const missing = serials.filter((serial) => !found.has(serial));
    // Both IMEIs of one phone named as two units: fewer rows than units.
    if (missing.length === 0 && taken.length !== serials.length && !params.lenient) lineProblem(field, index, "Each unit is named by one serial number");
    if (missing.length > 0 && !params.lenient) throw new SerialUnavailableError(missing);

    for (const row of taken) {
      events.push({
        serialId: row._id,
        kind,
        refType: params.ref.refType,
        refId: params.ref.refId,
        refLineId: line.refLineId,
        fromLocationId: params.locationId,
        toLocationId: params.toLocationId ?? null,
        byUserId: params.userId,
        note: params.note ?? null,
        at,
      });
    }
    // P36: an offline sale names a unit that is not on this shelf. The sale stands; the unit is flagged.
    for (const serial of missing) {
      const [known] = await tx
        .select({ _id: stockSerials._id, status: stockSerials.status })
        .from(stockSerials)
        .where(and(or(eq(stockSerials.productId, product._id), liveSerial()), named([serial])))
        .limit(1)
        .for("update");
      if (known) {
        await tx.update(stockSerials).set({ flaggedAt: new Date(), updatedAt: new Date() }).where(eq(stockSerials._id, known._id));
        flag(known._id, line, `Sold offline while ${known.status === "in_stock" ? "in stock at another branch" : known.status.replace(/_/g, " ")}`);
        conflicts.push({ productId: product._id, productName: product.name, serial, reason: "elsewhere" });
      } else {
        // Never received: it exists now, as sold, so its history starts with this sale.
        const serialId = newId();
        await tx.insert(stockSerials).values({
          _id: serialId,
          productId: product._id,
          variantId: line.variantId ? idOf(line.variantId) : null,
          serial,
          locationId: idOf(params.locationId),
          ...set,
          flaggedAt: at,
          createdAt: at,
        });
        events.push({ serialId, kind, refType: params.ref.refType, refId: params.ref.refId, refLineId: line.refLineId, fromLocationId: params.locationId, byUserId: params.userId, at });
        flag(serialId, line, "Sold offline but never received");
        conflicts.push({ productId: product._id, productName: product.name, serial, reason: "unknown" });
      }
    }
  }
  await writeEvents(tx, events);
  return conflicts;
}

// ---------------------------------------------------------------------------
// Sales: sold, returned, voided
// ---------------------------------------------------------------------------

/**
 * A sale's units leave the shelf (S2): each line of a product that keeps
 * serials names one serial per unit, sold to the customer, with the warranty's
 * last day. An online sale of a unit not on the shelf is refused; an offline
 * replay is not (P36) and returns its conflicts, for `notifySerialConflicts`
 * after the commit.
 */
export async function sellSerials(
  tx: Tx,
  params: {
    saleId: string;
    locationId: string;
    customerId: string | null;
    soldAt: Date;
    timeZone: string;
    offlineReplay: boolean;
    userId?: string | null;
    lines: ReadonlyArray<OutgoingSerialLine & { refLineId: string }>;
  },
): Promise<SerialConflict[]> {
  return takeSerials(tx, {
    locationId: params.locationId,
    ref: { refType: "sale", refId: params.saleId },
    to: "sold",
    lines: params.lines,
    userId: params.userId,
    at: params.soldAt,
    sale: { saleId: params.saleId, customerId: params.customerId, timeZone: params.timeZone },
    lenient: params.offlineReplay,
  });
}

/** The units a sale sold, by its line (an event of the sale names the line). */
async function soldUnits(tx: Executor, saleId: string) {
  return tx
    .select({
      _id: stockSerials._id,
      productId: stockSerials.productId,
      variantId: stockSerials.variantId,
      serial: stockSerials.serial,
      serial2: stockSerials.serial2,
      saleLineId: stockSerialEvents.refLineId,
    })
    .from(stockSerials)
    .innerJoin(
      stockSerialEvents,
      and(eq(stockSerialEvents.serialId, stockSerials._id), eq(stockSerialEvents.kind, "sold"), eq(stockSerialEvents.refType, "sale"), eq(stockSerialEvents.refId, idOf(saleId))),
    )
    .where(and(eq(stockSerials.saleId, idOf(saleId)), eq(stockSerials.status, "sold")));
}

const UNSOLD = { customerId: null, saleId: null, soldAt: null, warrantyUntil: null };

/**
 * A return's units come back (P35): back on the shelf when the return
 * restocks them (`in_stock`), written off when it does not (damaged). A line
 * of a sale line that sold serials names the ones coming back; a sale line
 * that sold none (sold before Track serials was on) names none.
 */
export async function returnSerials(
  tx: Tx,
  params: {
    saleId: string;
    returnId: string;
    locationId: string;
    userId?: string | null;
    lines: ReadonlyArray<{ saleLineId: string; refLineId: string; productId: string; qty: number; restocked: boolean; serials?: readonly string[] | null }>;
  },
): Promise<void> {
  const sold = await documentSerials(tx, { type: "sale", id: params.saleId });
  const units = await documentSerials(tx, { type: "sale", id: params.saleId }, undefined, true);
  const at = new Date();
  const events: EventRow[] = [];
  for (const [index, line] of params.lines.entries()) {
    const mine = units.get(idOf(line.saleLineId)) ?? [];
    const serials = (line.serials ?? []).map(normalizeSerial);
    if (!sold.has(idOf(line.saleLineId))) {
      if (serials.length > 0) lineProblem("lines", index, "This line sold no serial numbers");
      continue;
    }
    const problem = serialListProblem(serials, line.qty);
    if (problem) lineProblem("lines", index, problem);
    const picked = serials.map((serial) => mine.find((unit) => unit.serial === serial || unit.serial2 === serial));
    const strange = serials.filter((_, at) => !picked[at]);
    if (strange.length > 0) lineProblem("lines", index, `Not sold on this line: ${strange.join(", ")}`);
    const ids = [...new Set(picked.map((unit) => unit!.id))];
    if (ids.length !== serials.length) lineProblem("lines", index, "Each unit is named by one serial number");
    const status: SerialStatus = line.restocked ? "in_stock" : "written_off";
    const moved = await tx
      .update(stockSerials)
      .set({ status, locationId: idOf(params.locationId), ...UNSOLD, updatedAt: at })
      .where(and(inArray(stockSerials._id, ids), eq(stockSerials.status, "sold"), eq(stockSerials.saleId, idOf(params.saleId))))
      .returning({ _id: stockSerials._id });
    if (moved.length !== ids.length) throw new ConflictError("Those units were returned a moment ago");
    for (const id of ids) {
      events.push({
        serialId: id,
        kind: status,
        refType: "sale_return",
        refId: params.returnId,
        refLineId: line.refLineId,
        toLocationId: params.locationId,
        byUserId: params.userId,
        note: line.restocked ? null : "Returned, not fit to sell",
        at,
      });
    }
  }
  await writeEvents(tx, events);
}

/** A voided sale's units go back on the shelf they left. */
export async function voidSerials(tx: Tx, params: { saleId: string; locationId: string; userId?: string | null; reason?: string }): Promise<void> {
  const units = await soldUnits(tx, params.saleId);
  if (units.length === 0) return;
  const at = new Date();
  await tx
    .update(stockSerials)
    .set({ status: "in_stock", locationId: idOf(params.locationId), ...UNSOLD, updatedAt: at })
    .where(inArray(stockSerials._id, units.map((unit) => unit._id)));
  await writeEvents(
    tx,
    units.map((unit) => ({
      serialId: unit._id,
      kind: "in_stock",
      refType: "void",
      refId: params.saleId,
      refLineId: unit.saleLineId,
      toLocationId: params.locationId,
      byUserId: params.userId,
      note: params.reason ?? null,
      at,
    })),
  );
}

export interface DocumentSerial {
  id: string;
  serial: string;
  serial2: string | null;
  serialDisplay: string | null;
  serial2Display: string | null;
  warrantyUntil: string | null;
  soldOn: string | null;
}

/** The unit identities on a document's lines. Returns use the current stock state and provenance. */
export async function documentSerials(
  executor: Executor,
  ref: { type: "sale" | "receipt"; id: string },
  availableAt?: string,
  onlyStillSold = false,
): Promise<Map<string, DocumentSerial[]>> {
  const rows = await executor
    .select({ id: stockSerials._id, serial: stockSerials.serial, serial2: stockSerials.serial2, serialDisplay: stockSerials.serialDisplay, serial2Display: stockSerials.serial2Display, warrantyUntil: stockSerials.warrantyUntil, soldOn: stockSerials.saleId, lineId: stockSerialEvents.refLineId })
    .from(stockSerialEvents)
    .innerJoin(stockSerials, eq(stockSerials._id, stockSerialEvents.serialId))
    .where(and(
      eq(stockSerialEvents.refType, ref.type),
      eq(stockSerialEvents.refId, ref.id),
      eq(stockSerialEvents.kind, ref.type === "sale" ? "sold" : "in_stock"),
      availableAt ? and(eq(stockSerials.status, "in_stock"), eq(stockSerials.locationId, availableAt)) : undefined,
      onlyStillSold ? and(eq(stockSerials.status, "sold"), eq(stockSerials.saleId, ref.id)) : undefined,
      availableAt || onlyStillSold ? sql`not exists (
        select 1 from public.stock_serial_events later
        where later.serial_id = ${stockSerialEvents.serialId}
          and later.id > ${stockSerialEvents._id}
          and ${onlyStillSold
            ? sql`later.kind = 'sold' and later.ref_type in ('sale', 'warranty_claim')`
            : sql`later.kind = 'in_stock' and later.ref_type in ('receipt', 'trade_in')`}
      )` : undefined,
    ))
    .orderBy(stockSerials.serial);
  const lines = new Map<string, DocumentSerial[]>();
  for (const { lineId, ...unit } of rows) {
    if (!lineId) continue;
    const units = lines.get(lineId) ?? [];
    if (!units.some((entry) => entry.id === unit.id)) units.push(unit);
    lines.set(lineId, units);
  }
  return lines;
}

/** A sale's units by its line id, for the receipt: the serial, the second IMEI and the warranty's last day. */
export async function saleSerials(saleId: string, executor: Executor = db): Promise<Map<string, Array<{ serial: string; serial2: string | null; warrantyUntil: string | null }>>> {
  if (!isValidId(saleId)) return new Map();
  const rows = await executor
    .select({ lineId: stockSerialEvents.refLineId, serial: stockSerials.serial, serial2: stockSerials.serial2, serialDisplay: stockSerials.serialDisplay, serial2Display: stockSerials.serial2Display, warrantyUntil: stockSerials.warrantyUntil, soldOn: stockSerials.saleId })
    .from(stockSerialEvents)
    .innerJoin(stockSerials, eq(stockSerials._id, stockSerialEvents.serialId))
    .where(and(eq(stockSerialEvents.refType, "sale"), eq(stockSerialEvents.refId, idOf(saleId)), eq(stockSerialEvents.kind, "sold")))
    .orderBy(asc(stockSerials.serial));
  const byLine = new Map<string, Array<{ serial: string; serial2: string | null; warrantyUntil: string | null }>>();
  for (const row of rows) {
    if (!row.lineId) continue;
    const list = byLine.get(row.lineId) ?? [];
    // The warranty is the unit's while this sale still holds it.
    list.push({ serial: row.serialDisplay ?? row.serial, serial2: row.serial2Display ?? row.serial2, warrantyUntil: row.soldOn === idOf(saleId) ? (row.warrantyUntil ?? null) : null });
    byLine.set(row.lineId, list);
  }
  return byLine;
}

/**
 * P36: tells the branch's people who adjust stock that an offline sale named
 * units that were not on its shelf. After the sale's commit; never throws.
 */
export async function notifySerialConflicts(params: { saleId: string; saleNumber: string; locationId: string; conflicts: readonly SerialConflict[] }): Promise<void> {
  if (params.conflicts.length === 0) return;
  const listed = params.conflicts.map((conflict) => (conflict.serial ? `${conflict.productName} ${conflict.serial}` : conflict.productName)).join(", ");
  await dispatchEvent({
    event: "serialConflict",
    locationId: params.locationId,
    link: `/sales/${params.saleId}`,
    data: { saleId: params.saleId, serials: params.conflicts.map((conflict) => conflict.serial).filter(Boolean) },
    dedupeKey: `serial_conflict:${params.saleId}`,
    render: (t) => ({
      title: t("inventory.serials.errors.conflict.title", "Serial number problem on {sale}", { sale: params.saleNumber }),
      message: t("inventory.serials.errors.conflict.message", "{sale} was sold offline with units that were not in stock here: {serials}. Check them and correct the stock.", {
        sale: params.saleNumber,
        serials: listed,
      }),
      actionLabel: t("inventory.serials.errors.conflict.action", "See the sale"),
    }),
  }).catch(() => undefined);
}

// ---------------------------------------------------------------------------
// Purchasing: a receipt's reversal
// ---------------------------------------------------------------------------

/**
 * A goods receipt reversed (entered by mistake): the units it brought leave
 * as they came, and must all still be on its branch's shelf.
 */
export async function reverseReceiptSerials(tx: Tx, params: { receiptId: string; locationId: string; userId?: string | null; reason?: string }): Promise<void> {
  const brought = await tx
    .select({ _id: stockSerials._id, serial: stockSerials.serial, status: stockSerials.status, locationId: stockSerials.locationId, lineId: stockSerialEvents.refLineId })
    .from(stockSerialEvents)
    .innerJoin(stockSerials, eq(stockSerials._id, stockSerialEvents.serialId))
    .where(and(eq(stockSerialEvents.refType, "receipt"), eq(stockSerialEvents.refId, idOf(params.receiptId)), eq(stockSerialEvents.kind, "in_stock")))
    .for("update", { of: stockSerials });
  if (brought.length === 0) return;
  const gone = brought.filter((unit) => unit.status !== "in_stock" || unit.locationId !== idOf(params.locationId));
  if (gone.length > 0) throw new SerialUnavailableError(gone.map((unit) => unit.serial), `Serial ${gone[0]!.serial} from this receipt is no longer in stock here: the receipt cannot be reversed`);
  const at = new Date();
  await tx
    .update(stockSerials)
    .set({ status: "returned_to_supplier", updatedAt: at })
    .where(inArray(stockSerials._id, brought.map((unit) => unit._id)));
  await writeEvents(
    tx,
    brought.map((unit) => ({
      serialId: unit._id,
      kind: "returned_to_supplier",
      refType: "receipt",
      refId: params.receiptId,
      refLineId: unit.lineId,
      fromLocationId: params.locationId,
      byUserId: params.userId,
      note: params.reason ? `Receipt reversed: ${params.reason}` : "Receipt reversed",
      at,
    })),
  );
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

/** The units a transfer has on its way, by item (`productId|variantId`), with the item line they left on. */
async function unitsInTransit(tx: Tx, transferId: string) {
  return tx
    .select({ _id: stockSerials._id, productId: stockSerials.productId, variantId: stockSerials.variantId, serial: stockSerials.serial, serial2: stockSerials.serial2, lineId: stockSerialEvents.refLineId })
    .from(stockSerials)
    .innerJoin(
      stockSerialEvents,
      and(eq(stockSerialEvents.serialId, stockSerials._id), eq(stockSerialEvents.kind, "in_transit"), eq(stockSerialEvents.refType, "transfer_out"), eq(stockSerialEvents.refId, idOf(transferId))),
    )
    .where(eq(stockSerials.status, "in_transit"))
    .for("update", { of: stockSerials });
}

const itemOf = (row: { productId: string; variantId?: string | null }) => `${idOf(row.productId)}|${row.variantId ? idOf(row.variantId) : ""}`;

export type ItemSerials = ReadonlyArray<{ productId: string; variantId?: string | null; serials: ReadonlyArray<SerialEntryInput> }>;

/** The numbers an item's entry names (a unit's first IMEI; a second is ignored on the way out). */
function serialsOfItem(items: ItemSerials | undefined, item: { productId: string; variantId?: string | null }): string[] | undefined {
  const entry = items?.find((candidate) => itemOf(candidate) === itemOf(item));
  return entry ? normalizeEntries(entry.serials).map((unit) => unit.serial) : undefined;
}

/** A transfer ships: the units it names leave the source's shelf and are on their way (`in_transit`). */
export async function shipTransferSerials(
  tx: Tx,
  params: {
    transferId: string;
    fromLocationId: string;
    toLocationId: string;
    items: ReadonlyArray<{ _id: string; productId: string; variantId?: string | null; quantity: number }>;
    serials?: ItemSerials;
    userId?: string | null;
  },
): Promise<void> {
  // A line listed twice on the transfer takes its share of the item's numbers, in order.
  const taken = new Map<string, number>();
  const lines = params.items.map((item) => {
    const all = serialsOfItem(params.serials, item);
    const from = taken.get(itemOf(item)) ?? 0;
    taken.set(itemOf(item), from + item.quantity);
    return { productId: item.productId, variantId: item.variantId, qty: item.quantity, refLineId: item._id, serials: all?.slice(from, from + item.quantity) ?? null };
  });
  await takeSerials(tx, {
    locationId: params.fromLocationId,
    toLocationId: params.toLocationId,
    ref: { refType: "transfer_out", refId: params.transferId },
    to: "in_transit",
    lines,
    userId: params.userId,
    field: "serials",
  });
}

/** A transfer in transit is cancelled: its units go back on the source's shelf. */
export async function cancelTransferSerials(tx: Tx, params: { transferId: string; fromLocationId: string; userId?: string | null }): Promise<void> {
  const units = await unitsInTransit(tx, params.transferId);
  if (units.length === 0) return;
  const at = new Date();
  await tx
    .update(stockSerials)
    .set({ status: "in_stock", locationId: idOf(params.fromLocationId), updatedAt: at })
    .where(inArray(stockSerials._id, units.map((unit) => unit._id)));
  await writeEvents(
    tx,
    units.map((unit) => ({ serialId: unit._id, kind: "in_stock", refType: "transfer_in", refId: params.transferId, refLineId: unit.lineId, toLocationId: params.fromLocationId, byUserId: params.userId, note: "Transfer cancelled", at })),
  );
}

/**
 * Units of a transfer arrive: the accepted ones land on the destination's
 * shelf, the rejected ones are written off there. An item whose every unit
 * on its way arrives accepted needs no numbers; otherwise each accepted and
 * rejected unit is named.
 */
export async function receiveTransferSerials(
  tx: Tx,
  params: {
    transferId: string;
    fromLocationId: string;
    toLocationId: string;
    lines: ReadonlyArray<{ productId: string; variantId?: string | null; accepted: number; rejected: number; serials?: readonly string[] | null; rejectedSerials?: readonly string[] | null }>;
    userId?: string | null;
  },
): Promise<void> {
  const units = await unitsInTransit(tx, params.transferId);
  const tracked = await serialProducts(
    tx,
    params.lines.map((line) => line.productId),
  );
  if (units.length === 0 && tracked.size === 0) {
    const named = params.lines.findIndex((line) => (line.serials?.length ?? 0) + (line.rejectedSerials?.length ?? 0) > 0);
    if (named >= 0) lineProblem("lines", named, "This item keeps no serial numbers");
    return;
  }
  // The lines of one item add up (a line received in two steps).
  const perItem = new Map<string, { index: number; accepted: number; rejected: number; serials: string[]; rejectedSerials: string[]; named: boolean }>();
  params.lines.forEach((line, index) => {
    const entry = perItem.get(itemOf(line)) ?? { index, accepted: 0, rejected: 0, serials: [], rejectedSerials: [], named: false };
    entry.accepted += line.accepted;
    entry.rejected += line.rejected;
    entry.serials.push(...(line.serials ?? []).map(normalizeSerial));
    entry.rejectedSerials.push(...(line.rejectedSerials ?? []).map(normalizeSerial));
    entry.named ||= Boolean(line.serials?.length || line.rejectedSerials?.length);
    perItem.set(itemOf(line), entry);
  });

  const at = new Date();
  const events: EventRow[] = [];
  for (const [key, entry] of perItem) {
    const onWay = units.filter((unit) => itemOf(unit) === key);
    if (!tracked.has(key.split("|")[0]!) && onWay.length === 0) {
      if (entry.named) lineProblem("lines", entry.index, "This item keeps no serial numbers");
      continue;
    }
    // Every unit on its way, all accepted: no numbers needed.
    const all = !entry.named && entry.rejected === 0 && entry.accepted === onWay.length;
    const accepted = all ? onWay.map((unit) => unit.serial) : entry.serials;
    for (const [list, qty] of [
      [accepted, entry.accepted],
      [entry.rejectedSerials, entry.rejected],
    ] as const) {
      const problem = qty > 0 || list.length > 0 ? serialListProblem(list, qty) : null;
      if (problem) lineProblem("lines", entry.index, problem);
    }
    const pick = (serial: string) => onWay.find((unit) => unit.serial === serial || unit.serial2 === serial);
    const strange = [...accepted, ...entry.rejectedSerials].filter((serial) => !pick(serial));
    if (strange.length > 0) throw new SerialUnavailableError(strange, `Not on its way on this transfer: ${strange.join(", ")}`);
    for (const [list, status] of [
      [accepted, "in_stock"],
      [entry.rejectedSerials, "written_off"],
    ] as const) {
      const ids = [...new Set(list.map((serial) => pick(serial)!._id))];
      if (ids.length !== list.length) lineProblem("lines", entry.index, "Each unit is named by one serial number");
      if (ids.length === 0) continue;
      await tx.update(stockSerials).set({ status, locationId: idOf(params.toLocationId), updatedAt: at }).where(inArray(stockSerials._id, ids));
      for (const id of ids) {
        events.push({
          serialId: id,
          kind: status,
          refType: "transfer_in",
          refId: params.transferId,
          refLineId: onWay.find((unit) => unit._id === id)!.lineId,
          fromLocationId: params.fromLocationId,
          toLocationId: params.toLocationId,
          byUserId: params.userId,
          note: status === "written_off" ? "Rejected on arrival" : null,
          at,
        });
      }
    }
  }
  await writeEvents(tx, events);
}

// ---------------------------------------------------------------------------
// Adjustments and counts
// ---------------------------------------------------------------------------

/**
 * An adjustment's units (P35): a line that takes units out writes the named
 * ones off, a line that brings units in puts the named ones on the shelf.
 * Named when the stock moves: at its creation when it applies at once, at
 * its approval otherwise.
 */
export async function adjustSerials(
  tx: Tx,
  params: {
    adjustmentId: string;
    locationId: string;
    lines: ReadonlyArray<{ _id: string; productId: string; variantId?: string | null; qtyChange: number }>;
    serials?: ItemSerials;
    reason?: string;
    userId?: string | null;
  },
): Promise<void> {
  const entryOf = (line: { productId: string; variantId?: string | null }) => params.serials?.find((candidate) => itemOf(candidate) === itemOf(line))?.serials;
  const ref: SerialRef = { refType: "adjustment", refId: params.adjustmentId };
  const out = params.lines.filter((line) => line.qtyChange < 0);
  const into = params.lines.filter((line) => line.qtyChange > 0);
  const note = params.reason?.replace(/_/g, " ") ?? undefined;
  await takeSerials(tx, {
    locationId: params.locationId,
    ref,
    to: "written_off",
    lines: out.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: -line.qtyChange, refLineId: line._id, serials: normalizeEntries(entryOf(line)).map((unit) => unit.serial) })),
    userId: params.userId,
    note,
    field: "serials",
  });
  await receiveSerials(tx, {
    locationId: params.locationId,
    ref,
    lines: into.map((line) => ({ productId: line.productId, variantId: line.variantId, qty: line.qtyChange, refLineId: line._id, serials: entryOf(line) ?? null })),
    userId: params.userId,
    note,
    field: "serials",
  });
  // An item named that the adjustment does not move.
  const moved = new Set(params.lines.map(itemOf));
  const stray = params.serials?.findIndex((entry) => entry.serials.length > 0 && !moved.has(itemOf(entry))) ?? -1;
  if (stray >= 0) lineProblem("serials", stray, "This item is not on the adjustment");
}

/** The serial a count scans, and the item it is: on the count's branch's shelf, or refused. */
export async function countSerialItem(params: { serial: string; locationId: string }): Promise<{ serialId: string; productId: string; variantId: string | null; serial: string }> {
  const serial = normalizeSerial(params.serial);
  if (!serial) throw new ValidationError({ serial: ["Type the serial number"] });
  const rows = await db
    .select({ _id: stockSerials._id, productId: stockSerials.productId, variantId: stockSerials.variantId, serial: stockSerials.serial, status: stockSerials.status, locationId: stockSerials.locationId })
    .from(stockSerials)
    .where(named([serial]));
  const here = rows.find((row) => row.status === "in_stock" && row.locationId === idOf(params.locationId));
  if (!here) {
    throw new SerialUnavailableError(
      [serial],
      rows.length === 0
        ? `Serial ${serial} is not known: bring the unit in with an adjustment that names it`
        : `Serial ${serial} is not in stock at this branch (${rows[0]!.status.replace(/_/g, " ")}): move it here first`,
    );
  }
  return { serialId: here._id, productId: here.productId, variantId: here.variantId ?? null, serial: here.serial };
}

/** Whether this count scanned the unit already (its `count` event). */
export async function countedSerial(serialId: string, countId: string): Promise<boolean> {
  const [row] = await db
    .select({ one: sql`1` })
    .from(stockSerialEvents)
    .where(and(eq(stockSerialEvents.serialId, serialId), eq(stockSerialEvents.refType, "count"), eq(stockSerialEvents.refId, idOf(countId))))
    .limit(1);
  return Boolean(row);
}

/** A count found the unit on the shelf: an `in_stock` event of the count, its history's "counted on C-12". */
export async function recordCountedSerial(params: { serialId: string; countId: string; locationId: string; userId?: string | null }): Promise<void> {
  await withTransaction("inventory.count.serial", (tx) =>
    writeEvents(tx, [{ serialId: params.serialId, kind: "in_stock", refType: "count", refId: params.countId, toLocationId: params.locationId, byUserId: params.userId, note: "Counted" }]),
  );
}

/**
 * A count is applied: for each item that keeps serials and was found short,
 * the units on the shelf the count did not scan are written off, and they
 * must be as many as the count found short. An item found over must have its
 * extra units brought in by an adjustment that names them.
 */
export async function writeOffUncountedSerials(
  tx: Tx,
  params: { countId: string; locationId: string; changes: ReadonlyArray<{ productId: string; variantId: string | null; qtyChange: number }>; userId?: string | null },
): Promise<void> {
  const tracked = await serialProducts(
    tx,
    params.changes.map((change) => change.productId),
  );
  if (tracked.size === 0) return;
  const at = new Date();
  const events: EventRow[] = [];
  for (const change of params.changes) {
    const product = tracked.get(idOf(change.productId));
    if (!product) continue;
    if (change.qtyChange > 0) {
      throw new ConflictError(`${product.name}: the count found more units than are recorded; bring the extra units in with an adjustment that names their serial numbers`, {
        reason: "SERIAL_COUNT",
      });
    }
    const shelf = await tx
      .select({ _id: stockSerials._id, serial: stockSerials.serial })
      .from(stockSerials)
      .where(
        and(
          eq(stockSerials.productId, product._id),
          sameVariant(change.variantId),
          eq(stockSerials.status, "in_stock"),
          eq(stockSerials.locationId, idOf(params.locationId)),
          sql`not exists (select 1 from ${stockSerialEvents} e where e.serial_id = ${stockSerials._id} and e.ref_type = 'count' and e.ref_id = ${idOf(params.countId)})`,
        ),
      )
      .for("update");
    if (shelf.length !== -change.qtyChange) {
      throw new ConflictError(
        `${product.name}: the count finds ${-change.qtyChange} short, but ${shelf.length} of its serial numbers were not scanned. Scan every unit found, then finish the count again`,
        { reason: "SERIAL_COUNT", unscanned: shelf.map((unit) => unit.serial) },
      );
    }
    await tx.update(stockSerials).set({ status: "written_off", updatedAt: at }).where(inArray(stockSerials._id, shelf.map((unit) => unit._id)));
    for (const unit of shelf) {
      events.push({ serialId: unit._id, kind: "written_off", refType: "count", refId: params.countId, fromLocationId: params.locationId, byUserId: params.userId, note: "Not found at the count", at });
    }
  }
  await writeEvents(tx, events);
}

/** The units of an item the count has not scanned yet, for the "not found" list (P35). */
export async function uncountedSerials(params: { countId: string; locationId: string; productId: string; variantId?: string | null }): Promise<string[]> {
  const rows = await db
    .select({ serial: stockSerials.serial })
    .from(stockSerials)
    .where(
      and(
        eq(stockSerials.productId, idOf(params.productId)),
        sameVariant(params.variantId),
        eq(stockSerials.status, "in_stock"),
        eq(stockSerials.locationId, idOf(params.locationId)),
        sql`not exists (select 1 from ${stockSerialEvents} e where e.serial_id = ${stockSerials._id} and e.ref_type = 'count' and e.ref_id = ${idOf(params.countId)})`,
      ),
    )
    .orderBy(asc(stockSerials.serial));
  return rows.map((row) => row.serial);
}

// ---------------------------------------------------------------------------
// Registration (units on hand before Track serials was turned on)
// ---------------------------------------------------------------------------

/**
 * Gives serial numbers to units a branch already holds (they came in before
 * Track serials was on): no stock moves, so there may be at most as many
 * units `in_stock` as the branch's level holds.
 */
export async function registerSerials(
  input: { productId: string; variantId?: string | null; locationId: string; serials: ReadonlyArray<SerialEntryInput> },
  actor: { userId?: string | null; scope: LocationScope },
): Promise<{ registered: number }> {
  if (!canAccessLocation(actor.scope, input.locationId)) throw new NotFoundError("Branch");
  return withTransaction("inventory.serials.register", async (tx) => {
    const tracked = await serialProducts(tx, [input.productId]);
    if (!tracked.has(idOf(input.productId))) throw new ValidationError({ productId: ["This item keeps no serial numbers"] });
    const [level] = await tx
      .select({ onHand: stockLevels.onHand })
      .from(stockLevels)
      .where(
        and(
          eq(stockLevels.productId, idOf(input.productId)),
          input.variantId ? eq(stockLevels.variantId, idOf(input.variantId)) : isNull(stockLevels.variantId),
          eq(stockLevels.locationId, idOf(input.locationId)),
        ),
      )
      .for("update");
    const [{ held } = { held: 0 }] = await tx
      .select({ held: sql<number>`count(*)::int` })
      .from(stockSerials)
      .where(and(eq(stockSerials.productId, idOf(input.productId)), sameVariant(input.variantId), eq(stockSerials.status, "in_stock"), eq(stockSerials.locationId, idOf(input.locationId))));
    const room = Math.max(0, Math.floor(level?.onHand ?? 0) - held);
    if (input.serials.length > room) {
      throw new ValidationError({ serials: [room === 0 ? "Every unit this branch holds has its serial number already" : `This branch holds ${room} units without serial numbers`] });
    }
    await receiveSerials(tx, {
      locationId: input.locationId,
      ref: { refType: "manual", refId: null },
      lines: [{ productId: input.productId, variantId: input.variantId ?? null, qty: input.serials.length, serials: input.serials }],
      userId: actor.userId,
      note: "Registered: on hand before serial numbers were kept",
      field: "items",
    });
    return { registered: input.serials.length };
  });
}

/** A manager has looked at a flagged unit (P36): the flag comes off, and its history says who and why. */
export async function clearSerialFlag(id: string, note: string | undefined, actor: { userId?: string | null; scope: LocationScope }): Promise<void> {
  if (!isValidId(id)) throw new NotFoundError("Serial");
  await withTransaction("inventory.serials.unflag", async (tx) => {
    const [row] = await tx
      .update(stockSerials)
      .set({ flaggedAt: null, updatedAt: new Date() })
      .where(and(eq(stockSerials._id, idOf(id)), isNotNull(stockSerials.flaggedAt)))
      .returning({ locationId: stockSerials.locationId });
    if (!row || (row.locationId && !canAccessLocation(actor.scope, row.locationId))) throw new NotFoundError("Serial");
    await writeEvents(tx, [{ serialId: idOf(id), kind: "unflagged", refType: "manual", refId: null, byUserId: actor.userId, note: note?.trim() || "Checked" }]);
  });
}

// ---------------------------------------------------------------------------
// Products (P34)
// ---------------------------------------------------------------------------

/**
 * Refuses a product save that breaks the serial rules: Track serials on an
 * item that is not a whole-unit stock item (or kept by batch, or in a
 * combo), and Track serials turned off while units of it are on a shelf or
 * on their way.
 */
export async function assertSerialProduct(
  tx: Tx,
  productId: string,
  next: Record<string, unknown>,
  before?: { trackSerials?: boolean | null } | null,
): Promise<void> {
  const turningOn = next.trackSerials === true && before?.trackSerials !== true;
  const turningOff = next.trackSerials !== true && before?.trackSerials === true;
  if (next.trackSerials !== true && !turningOff && (next.warrantyMonths === null || next.warrantyMonths === undefined)) return;
  const unitId = typeof next.unitId === "string" && isValidId(next.unitId) ? idOf(next.unitId) : null;
  const [unit] = unitId ? await tx.select({ decimals: units.decimals }).from(units).where(eq(units._id, unitId)).limit(1) : [];
  const problems = serialProductProblems({ ...next, unitDecimals: unit?.decimals ?? 0 });
  if (problems.length > 0) {
    const byPath: Record<string, string[]> = {};
    for (const [path, message] of problems) byPath[path] ??= [message];
    throw new ValidationError(byPath);
  }
  if (turningOn && before) {
    const [combo] = await tx.select({ one: sql`1` }).from(productComboItems).where(eq(productComboItems.productId, idOf(productId))).limit(1);
    if (combo) throw new ConflictError("A combo holds this product: an item with serial numbers cannot be in a combo", { reason: "IN_COMBO" });
  }
  if (turningOff) {
    const [held] = await tx
      .select({ one: sql`1` })
      .from(stockSerials)
      .where(and(eq(stockSerials.productId, idOf(productId)), inArray(stockSerials.status, ["in_stock", "in_transit"])))
      .limit(1);
    if (held) {
      throw new ConflictError("Units of this product with serial numbers are in stock or on a transfer; sell, return or write them off before turning serial numbers off", {
        reason: "SERIALS_HELD",
      });
    }
  }
}

/** A combo's parts never keep serials (P34, first version). */
export async function assertNoSerialParts(tx: Tx, items: ReadonlyArray<{ productId: string }>): Promise<void> {
  const tracked = await serialProducts(
    tx,
    items.map((item) => item.productId),
  );
  if (tracked.size === 0) return;
  const index = items.findIndex((item) => tracked.has(idOf(item.productId)));
  throw new ValidationError({ [`combo.items.${index}.productId`]: [`${tracked.get(idOf(items[index]!.productId))!.name} keeps serial numbers: it cannot be in a combo`] });
}

// ---------------------------------------------------------------------------
// The till's offline catalogue
// ---------------------------------------------------------------------------

/** The units on a branch's shelf of these products, for the offline catalogue (P36): a scan finds the item without the server. */
export async function offlineSerials(locationId: string, productIds: readonly string[]): Promise<Map<string, POSSerial[]>> {
  const tracked = await serialProducts(db, productIds);
  if (tracked.size === 0 || !isValidId(locationId)) return new Map();
  const rows = await db
    .select({ productId: stockSerials.productId, variantId: stockSerials.variantId, serial: stockSerials.serial, serial2: stockSerials.serial2 })
    .from(stockSerials)
    .where(and(inArray(stockSerials.productId, [...tracked.keys()]), eq(stockSerials.status, "in_stock"), eq(stockSerials.locationId, idOf(locationId)), unambiguousSerial()))
    .orderBy(asc(stockSerials.serial));
  const byProduct = new Map<string, POSSerial[]>();
  for (const row of rows) {
    const list = byProduct.get(row.productId) ?? [];
    list.push({ serial: row.serial, ...(row.serial2 ? { serial2: row.serial2 } : {}), ...(row.variantId ? { variantId: row.variantId } : {}) });
    byProduct.set(row.productId, list);
  }
  return byProduct;
}

/** A page of the offline catalogue with each item's units on the shelf (P36); a page without such items is returned as it was. */
export async function withOfflineSerials<T extends { products: Array<{ _id: string; serials?: POSSerial[] }> }>(page: T, locationId: string): Promise<T> {
  const serials = await offlineSerials(
    locationId,
    page.products.map((product) => product._id),
  );
  if (serials.size === 0) return page;
  return { ...page, products: page.products.map((product) => (serials.has(product._id) ? { ...product, serials: serials.get(product._id) } : product)) };
}

// ---------------------------------------------------------------------------
// Search (P37)
// ---------------------------------------------------------------------------

export interface SerialHistoryEvent {
  kind: SerialEventKind;
  refType: SerialRefType;
  refId: string | null;
  /** The document's number (GRN-12, S-1042), when it has one. */
  refNumber: string | null;
  /** A receipt's supplier, a sale's customer. */
  party: string | null;
  fromLocation: string | null;
  toLocation: string | null;
  by: string | null;
  note: string | null;
  at: string;
}

export interface SerialSearchRow {
  _id: string;
  serial: string;
  serial2: string | null;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  status: SerialStatus;
  locationId: string | null;
  locationName: string | null;
  customerId: string | null;
  customerName: string | null;
  saleId: string | null;
  saleNumber: string | null;
  soldAt: string | null;
  warrantyUntil: string | null;
  flaggedAt: string | null;
  history: SerialHistoryEvent[];
}

/** The documents events name, by type and id: their numbers, and a receipt's supplier or a sale's customer. */
async function documentNames(refs: ReadonlyArray<{ refType: SerialRefType; refId: string | null }>) {
  const ids = (types: SerialRefType[]) => [...new Set(refs.filter((ref) => types.includes(ref.refType) && ref.refId).map((ref) => ref.refId!))];
  const names = new Map<string, { number: string | null; party: string | null }>();
  const read = async (types: SerialRefType[], query: (list: string[]) => Promise<Array<{ _id: string; number: string | null; party?: string | null }>>) => {
    const list = ids(types);
    if (list.length === 0) return;
    for (const row of await query(list)) names.set(row._id, { number: row.number, party: row.party ?? null });
  };
  await Promise.all([
    read(["receipt"], (list) => db.select({ _id: goodsReceipts._id, number: goodsReceipts.number, party: goodsReceipts.supplierName }).from(goodsReceipts).where(inArray(goodsReceipts._id, list))),
    read(["sale", "void"], (list) => db.select({ _id: sales._id, number: sales.number, party: sales.customerName }).from(sales).where(inArray(sales._id, list))),
    read(["sale_return"], (list) => db.select({ _id: saleReturns._id, number: saleReturns.number }).from(saleReturns).where(inArray(saleReturns._id, list))),
    read(["transfer_out", "transfer_in"], (list) => db.select({ _id: transfers._id, number: transfers.number }).from(transfers).where(inArray(transfers._id, list))),
    read(["supplier_return"], (list) =>
      db.select({ _id: purchaseReturns._id, number: purchaseReturns.number, party: purchaseReturns.supplierName }).from(purchaseReturns).where(inArray(purchaseReturns._id, list)),
    ),
    read(["adjustment"], (list) => db.select({ _id: stockAdjustments._id, number: stockAdjustments.number }).from(stockAdjustments).where(inArray(stockAdjustments._id, list))),
    read(["count"], (list) => db.select({ _id: stockCounts._id, number: stockCounts.number }).from(stockCounts).where(inArray(stockCounts._id, list))),
  ]);
  return names;
}

/**
 * P37: the units whose serial (or second IMEI) is the one typed, or starts
 * with it when it is 4 characters or more, each with its whole history:
 * where it came from and when, where it went, who bought it, and the last day
 * of its warranty. A viewer kept to some branches sees the units at them.
 */
export async function searchSerials(query: string, viewer: { scope: LocationScope }, options: { limit?: number } = {}): Promise<SerialSearchRow[]> {
  const needle = normalizeSerial(query);
  if (needle.length < 2) return [];
  const limit = Math.min(Math.max(1, options.limit ?? 20), 50);
  const like = `${needle.replace(/[%_\\]/g, (char) => `\\${char}`)}%`;
  const scoped = viewer.scope.locationIds ? inArray(stockSerials.locationId, [...viewer.scope.locationIds].map(idOf)) : undefined;
  const rows = await db
    .select({
      _id: stockSerials._id,
      serial: stockSerials.serial,
      serial2: stockSerials.serial2,
      productId: stockSerials.productId,
      productName: products.name,
      variantId: stockSerials.variantId,
      variantName: productVariants.name,
      status: stockSerials.status,
      locationId: stockSerials.locationId,
      locationName: locations.name,
      customerId: stockSerials.customerId,
      customerName: customers.name,
      saleId: stockSerials.saleId,
      saleNumber: sales.number,
      soldAt: stockSerials.soldAt,
      warrantyUntil: stockSerials.warrantyUntil,
      flaggedAt: stockSerials.flaggedAt,
    })
    .from(stockSerials)
    .innerJoin(products, eq(products._id, stockSerials.productId))
    .leftJoin(productVariants, eq(productVariants._id, stockSerials.variantId))
    .leftJoin(locations, eq(locations._id, stockSerials.locationId))
    .leftJoin(customers, eq(customers._id, stockSerials.customerId))
    .leftJoin(sales, eq(sales._id, stockSerials.saleId))
    .where(
      and(
        needle.length >= 4
          ? or(eq(stockSerials.serial, needle), eq(stockSerials.serial2, needle), sql`${stockSerials.serial} like ${like}`, sql`${stockSerials.serial2} like ${like}`)
          : or(eq(stockSerials.serial, needle), eq(stockSerials.serial2, needle)),
        scoped,
      ),
    )
    // The exact match first.
    .orderBy(sql`case when ${stockSerials.serial} = ${needle} or ${stockSerials.serial2} = ${needle} then 0 else 1 end`, asc(stockSerials.serial))
    .limit(limit);
  if (rows.length === 0) return [];

  const events = await db
    .select({
      serialId: stockSerialEvents.serialId,
      kind: stockSerialEvents.kind,
      refType: stockSerialEvents.refType,
      refId: stockSerialEvents.refId,
      fromLocationId: stockSerialEvents.fromLocationId,
      toLocationId: stockSerialEvents.toLocationId,
      by: users.name,
      note: stockSerialEvents.note,
      at: stockSerialEvents.at,
    })
    .from(stockSerialEvents)
    .leftJoin(users, eq(users.id, stockSerialEvents.byUserId))
    .where(inArray(stockSerialEvents.serialId, rows.map((row) => row._id)))
    .orderBy(asc(stockSerialEvents.at), asc(stockSerialEvents._id));
  const places = new Set(events.flatMap((event) => [event.fromLocationId, event.toLocationId]).filter((id): id is string => Boolean(id)));
  const placeNames =
    places.size > 0
      ? new Map((await db.select({ _id: locations._id, name: locations.name }).from(locations).where(inArray(locations._id, [...places]))).map((row) => [row._id, row.name]))
      : new Map<string, string>();
  const docs = await documentNames(events);

  return rows.map((row) => ({
    ...row,
    serial2: row.serial2 ?? null,
    variantId: row.variantId ?? null,
    variantName: row.variantName ?? null,
    locationId: row.locationId ?? null,
    locationName: row.locationName ?? null,
    customerId: row.customerId ?? null,
    customerName: row.customerName ?? null,
    saleId: row.saleId ?? null,
    saleNumber: row.saleNumber ?? null,
    soldAt: row.soldAt ? row.soldAt.toISOString() : null,
    warrantyUntil: row.warrantyUntil ?? null,
    flaggedAt: row.flaggedAt ? row.flaggedAt.toISOString() : null,
    history: events
      .filter((event) => event.serialId === row._id)
      .map((event) => ({
        kind: event.kind,
        refType: event.refType,
        refId: event.refId ?? null,
        refNumber: (event.refId && docs.get(event.refId)?.number) || null,
        party: (event.refId && docs.get(event.refId)?.party) || null,
        fromLocation: event.fromLocationId ? (placeNames.get(event.fromLocationId) ?? null) : null,
        toLocation: event.toLocationId ? (placeNames.get(event.toLocationId) ?? null) : null,
        by: event.by ?? null,
        note: event.note ?? null,
        at: event.at.toISOString(),
      })),
  }));
}

/** The flagged units (P36) at the viewer's branches, newest flag first, for the managers' list. */
export async function listFlaggedSerials(viewer: { scope: LocationScope }, options: { limit?: number } = {}) {
  const scoped = viewer.scope.locationIds ? inArray(stockSerials.locationId, [...viewer.scope.locationIds].map(idOf)) : undefined;
  return db
    .select({
      _id: stockSerials._id,
      serial: stockSerials.serial,
      productId: stockSerials.productId,
      productName: products.name,
      status: stockSerials.status,
      locationId: stockSerials.locationId,
      locationName: locations.name,
      saleId: stockSerials.saleId,
      flaggedAt: stockSerials.flaggedAt,
    })
    .from(stockSerials)
    .innerJoin(products, eq(products._id, stockSerials.productId))
    .leftJoin(locations, eq(locations._id, stockSerials.locationId))
    .where(and(isNotNull(stockSerials.flaggedAt), scoped))
    .orderBy(desc(stockSerials.flaggedAt))
    .limit(Math.min(Math.max(1, options.limit ?? 100), 500));
}
