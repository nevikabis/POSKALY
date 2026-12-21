import "server-only";

import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { NotFoundError } from "@/lib/api/errors";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import { serialProducts, unambiguousSerial } from "@/lib/inventory/serials";
import { idOf } from "@/lib/inventory/stock-db";
import { db } from "@/lib/pg/client";
import { products, stockSerialEvents, stockSerials } from "@/lib/pg/schema";

/**
 * What the serial screens read (docs/CRM_PLAN.md P35–P37, X2-B): which items
 * keep serial numbers, the units a branch can send, return or count, the
 * units a sale sold, and the unit a till scans. Reads only: every change goes
 * through lib/inventory/serials.ts.
 */

/** One unit as a screen lists it: its serial and a dual-SIM phone's second IMEI. */
export interface ListedSerial {
  serial: string;
  serial2: string | null;
}

/** The items among these that keep serial numbers, with their warranty months (the screens ask for serials only on them). */
export async function serialItems(productIds: readonly string[]): Promise<Array<{ productId: string; warrantyMonths: number | null }>> {
  const tracked = await serialProducts(db, productIds);
  return [...tracked.values()].map((product) => ({ productId: product._id, warrantyMonths: product.warrantyMonths }));
}

const sameVariant = (variantId: string | null | undefined) => (variantId ? eq(stockSerials.variantId, idOf(variantId)) : isNull(stockSerials.variantId));

/**
 * The units of an item on a branch's shelf: what a transfer can send, an
 * adjustment can write off, or a supplier return can give back. With
 * `receiptLineId`, only the units that receipt line brought (a supplier
 * return); with `countId`, only the ones that count has not scanned yet (the
 * "not found" list). With `transferId`, the units on their way on that
 * transfer instead, for its arrival at `locationId`.
 */
export async function shelfSerials(
  params: { productId: string; variantId?: string | null; locationId: string; receiptLineId?: string | null; countId?: string | null; transferId?: string | null },
  viewer: { scope: LocationScope },
): Promise<ListedSerial[]> {
  if (!isValidId(params.productId) || !isValidId(params.locationId)) return [];
  if (!canAccessLocation(viewer.scope, params.locationId)) throw new NotFoundError("Branch");
  const onWay = params.transferId && isValidId(params.transferId) ? idOf(params.transferId) : null;
  const rows = await db
    .select({ serial: stockSerials.serial, serial2: stockSerials.serial2 })
    .from(stockSerials)
    .where(
      and(
        eq(stockSerials.productId, idOf(params.productId)),
        sameVariant(params.variantId),
        onWay
          ? and(
              eq(stockSerials.status, "in_transit"),
              sql`exists (select 1 from ${stockSerialEvents} e where e.serial_id = ${stockSerials._id} and e.ref_type = 'transfer_out' and e.ref_id = ${onWay} and e.to_location_id = ${idOf(params.locationId)})`,
            )
          : and(eq(stockSerials.status, "in_stock"), eq(stockSerials.locationId, idOf(params.locationId))),
        params.receiptLineId && isValidId(params.receiptLineId)
          ? sql`exists (select 1 from ${stockSerialEvents} e where e.serial_id = ${stockSerials._id} and e.ref_type = 'receipt' and e.ref_line_id = ${idOf(params.receiptLineId)})`
          : undefined,
        params.countId && isValidId(params.countId)
          ? sql`not exists (select 1 from ${stockSerialEvents} e where e.serial_id = ${stockSerials._id} and e.ref_type = 'count' and e.ref_id = ${idOf(params.countId)})`
          : undefined,
      ),
    )
    .orderBy(asc(stockSerials.serial))
    .limit(1000);
  return rows.map((row) => ({ serial: row.serial, serial2: row.serial2 ?? null }));
}

/**
 * Whether the business keeps serials on any item, and how many flagged
 * units wait at the viewer's branches: the Stock page links to the serial
 * numbers page only then.
 */
export async function serialOverview(viewer: { scope: LocationScope }): Promise<{ tracked: boolean; flagged: number }> {
  const [any] = await db.select({ _id: products._id }).from(products).where(eq(products.trackSerials, true)).limit(1);
  if (!any) return { tracked: false, flagged: 0 };
  const scoped = viewer.scope.locationIds ? inArray(stockSerials.locationId, [...viewer.scope.locationIds].map(idOf)) : undefined;
  const [{ flagged } = { flagged: 0 }] = await db
    .select({ flagged: sql<number>`count(*)::int` })
    .from(stockSerials)
    .where(and(isNotNull(stockSerials.flaggedAt), scoped));
  return { tracked: true, flagged };
}

/** The units a sale sold that it still holds, by its line id: what its return can bring back. */
export async function soldSerialsOf(saleId: string): Promise<Record<string, ListedSerial[]>> {
  if (!isValidId(saleId)) return {};
  const rows = await db
    .select({ lineId: stockSerialEvents.refLineId, serial: stockSerials.serial, serial2: stockSerials.serial2 })
    .from(stockSerials)
    .innerJoin(
      stockSerialEvents,
      and(eq(stockSerialEvents.serialId, stockSerials._id), eq(stockSerialEvents.kind, "sold"), eq(stockSerialEvents.refType, "sale"), eq(stockSerialEvents.refId, idOf(saleId))),
    )
    .where(and(eq(stockSerials.saleId, idOf(saleId)), eq(stockSerials.status, "sold")))
    .orderBy(asc(stockSerials.serial));
  const byLine: Record<string, ListedSerial[]> = {};
  for (const row of rows) {
    if (!row.lineId) continue;
    (byLine[row.lineId] ??= []).push({ serial: row.serial, serial2: row.serial2 ?? null });
  }
  return byLine;
}

/**
 * P36: the unit a till scanned by its serial (either IMEI of a phone), when
 * it is on the branch's shelf: the till adds its item with that serial on
 * the line. Null when no unit there has it.
 */
export async function shelfUnitByCode(code: string, locationId: string): Promise<{ productId: string; variantId: string | null; serial: string } | null> {
  const serial = normalizeSerial(code);
  if (!serial || !isValidId(locationId)) return null;
  const [row] = await db
    .select({ productId: stockSerials.productId, variantId: stockSerials.variantId, serial: stockSerials.serial })
    .from(stockSerials)
    .where(and(or(eq(stockSerials.serial, serial), eq(stockSerials.serial2, serial)), eq(stockSerials.status, "in_stock"), eq(stockSerials.locationId, idOf(locationId)), unambiguousSerial()))
    .limit(1);
  return row ? { productId: row.productId, variantId: row.variantId ?? null, serial: row.serial } : null;
}
