import "server-only";

import { and, desc, eq, lt, sql } from "drizzle-orm";
import { canAccessLocation } from "@/lib/access/scope";
import { isValidId } from "@/lib/ids";
import type { InventoryViewer } from "@/lib/inventory/inventory-actor";
import { inventoryDateWindow } from "@/lib/inventory/inventory-period";
import type { MovementListQuery } from "@/lib/inventory/inventory-schemas";
import { idOf, inScope, locationNames, readStockProducts, withinWindow } from "@/lib/inventory/stock-db";
import type { StockMovementKind, StockSourceKind } from "@/lib/inventory/stock-kinds";
import { db } from "@/lib/pg/client";
import { stockMovements } from "@/lib/pg/schema";

/**
 * The movements screen's reader (main-app's `stock-movements.ts` gave the
 * shape; the ERP reads a real, append-only table instead of rebuilding a
 * history from orders): newest first, with a keyset cursor on `(at, id)`
 * so a page never repeats or skips a row while new movements arrive.
 *
 * Newest *posted* first, each row at the moment it was written (`created_at`): a goods
 * receipt dated by its received-on day (midnight) showed "6:00 AM" and sorted below older lines. The day the units
 * count for stays the row's own `movedAt` (the screen shows it when it differs) and the period picker still narrows by it
 * (G9). Ids are time-sortable at the write, so the order is the id's (the key's index), the cursor an id.
 */

export interface MovementRow {
  id: string;
  /** When it was posted. */
  at: string;
  /** The moment the units count for (a goods receipt's received-on day), when it is not the posting's. */
  movedAt?: string;
  kind: StockMovementKind;
  productId: string;
  variantId: string | null;
  productName: string;
  variantName?: string;
  locationId: string;
  locationName: string;
  /** Signed. */
  qty: number;
  /** The level right after: the running balance. */
  qtyAfter: number;
  oversold: boolean;
  source?: { kind: StockSourceKind; id?: string; number?: string };
  actorName?: string;
  reason?: string;
  /** Only with `products.view_cost`. */
  unitCost?: number | null;
  value?: number;
}

export interface MovementPage {
  items: MovementRow[];
  /** Pass back as `cursor` for the next page; absent on the last one. */
  nextCursor?: string;
}

export function encodeCursor(at: Date, id: string): string {
  return Buffer.from(JSON.stringify({ at: at.toISOString(), id: String(id) })).toString("base64url");
}

export function decodeCursor(cursor: string | undefined): { at: Date; id: string } | null {
  if (!cursor) return null;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as { at?: string; id?: string };
    const at = new Date(parsed.at ?? "");
    if (Number.isNaN(at.getTime()) || !isValidId(parsed.id)) return null;
    return { at, id: idOf(parsed.id) };
  } catch {
    return null;
  }
}

export async function listStockMovements(query: MovementListQuery, viewer: InventoryViewer): Promise<MovementPage> {
  if (query.location && !canAccessLocation(viewer.scope, query.location)) return { items: [] };
  const cursor = decodeCursor(query.cursor);
  const where = and(
    inScope(viewer.scope, stockMovements.locationId),
    query.location ? eq(stockMovements.locationId, idOf(query.location)) : undefined,
    query.productId ? eq(stockMovements.productId, idOf(query.productId)) : undefined,
    query.variantId ? eq(stockMovements.variantId, idOf(query.variantId)) : undefined,
    query.kind ? eq(stockMovements.kind, query.kind) : undefined,
    query.oversold ? sql`${stockMovements.oversold}` : undefined,
    // G9: when the units moved. The cursor below narrows inside it.
    withinWindow(stockMovements.at, await inventoryDateWindow(query.date)),
    cursor
      ? lt(stockMovements._id, cursor.id)
      : undefined,
  );

  const rows = await db
    .select()
    .from(stockMovements)
    .where(where)
    // By posting. Ids are lower-case hex, time-sortable at the write, which every collation orders alike.
    .orderBy(desc(stockMovements._id))
    .limit(query.limit + 1);
  const page = rows.slice(0, query.limit);

  const [productById, locationName] = await Promise.all([
    readStockProducts(db, { ids: page.map((row) => row.productId) }),
    locationNames(page.map((row) => row.locationId)),
  ]);

  const items = page.map((row): MovementRow => {
    const product = productById.get(row.productId);
    const variant = row.variantId ? product?.variants.find((entry) => entry._id === row.variantId) : undefined;
    const known = row.unitCost !== null;
    return {
      id: row._id,
      at: row.createdAt.toISOString(),
      // A minute apart or more: a dated movement (received on a day, an opening balance), said as its own line.
      ...(Math.abs(row.at.getTime() - row.createdAt.getTime()) >= 60_000 ? { movedAt: row.at.toISOString() } : {}),
      kind: row.kind,
      productId: row.productId,
      variantId: row.variantId ?? null,
      productName: product?.name ?? "",
      ...(variant ? { variantName: variant.name } : {}),
      locationId: row.locationId,
      locationName: locationName.get(row.locationId) ?? "",
      qty: row.qty,
      qtyAfter: row.qtyAfter,
      oversold: row.oversold === true,
      ...(row.sourceKind
        ? { source: { kind: row.sourceKind, ...(row.sourceId ? { id: row.sourceId } : {}), ...(row.sourceNumber ? { number: row.sourceNumber } : {}) } }
        : {}),
      ...(row.actorName ? { actorName: row.actorName } : {}),
      ...(row.reason ? { reason: row.reason } : {}),
      ...(viewer.canViewCost && known ? { unitCost: row.unitCost, value: Math.round(row.qty * (row.unitCost as number) * 100) / 100 } : {}),
    };
  });

  const last = page[page.length - 1];
  return {
    items,
    ...(rows.length > query.limit && last ? { nextCursor: encodeCursor(last.createdAt, last._id) } : {}),
  };
}

/** "Shirt / M" for the movements screen's header when it is about one item. */
export async function movementItemLabel(productId: string, variantId?: string): Promise<string | undefined> {
  if (!isValidId(productId)) return undefined;
  const product = (await readStockProducts(db, { ids: [productId] })).get(idOf(productId));
  if (!product) return undefined;
  const variant = variantId ? product.variants.find((entry) => entry._id === idOf(variantId)) : undefined;
  return variant ? `${product.name} / ${variant.name}` : product.name;
}
