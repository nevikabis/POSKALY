import { and, asc, eq, inArray, isNull, isNotNull, lte, sql } from "drizzle-orm";
import { ValidationError } from "@/lib/api/errors";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { isValidId, newId } from "@/lib/ids";
import { mayGoNegative, type StockChannel } from "./negative-stock";
import { atItems, idOf, readLocations, readStockProducts, retryOnUnique } from "./stock-db";
import { InsufficientStockError } from "./stock-errors";
import { levelKey } from "./stock-lines";
import { isFiniteNumber, roundQuantity } from "./stock-math";
import type { StockShortage } from "./stock-types";
import { RESERVATION_HOLDER_KINDS, stockLevels, stockReservations } from "@/lib/pg/schema";
import { inStockTransaction, TransactionRetryError, type Tx } from "@/lib/pg/transaction";
import { productTracksStock } from "@/lib/products/stock-policy";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * posify-cloud (reserved seam 3): stock reservations, part of THE stock
 * writer. A reservation holds units of an item at a branch for something
 * that is not a sale yet (a sale draft, a transfer being picked, a manual
 * hold). Its units sit in `stock_levels.reserved`, moved here and only here,
 * in the same transaction as the `stock_reservations` rows; every reader
 * outside the writer sees `available = on_hand − reserved`
 * (`availableOf`, `availableSql`), and the ledger's own outbound guard checks
 * the same figure.
 *
 * - `reserveStock` sets a holder's live reservations to exactly the lines
 *   given (an edited draft calls it again; the same lines twice change
 *   nothing, so it is replay-safe without a key).
 * - `releaseStock` lets go of everything a holder holds (cancelled, or about
 *   to become a sale: `applyStockMovements(..., { releaseReservation })` does
 *   it in the sale's own transaction).
 * - `expireStockReservations` releases the holds whose `expiresAt` passed
 *   (a per-tenant job runs it inside `runTenant`).
 *
 * Levels are locked in id order, like the ledger's, so a reservation and a
 * sale moving the same level queue instead of deadlocking.
 */

export type ReservationHolderKind = (typeof RESERVATION_HOLDER_KINDS)[number];

export interface ReservationHolder {
  holderKind: ReservationHolderKind;
  holderId: string;
}

export interface ReservationLineInput {
  productId: string;
  /** Absent or null for a product without variants. */
  variantId?: string | null;
  locationId: string;
  /** Positive: units to hold. */
  qty: number;
}

export interface ReserveStockOptions extends ReservationHolder {
  /** When the hold lapses on its own (`expireStockReservations`); absent: until released. */
  expiresAt?: Date | null;
  /** Whose oversell rules apply when a line asks for more than is available (D-E8). Default `backoffice`. */
  channel?: StockChannel;
  /** Hold even what is not available (the level's `reserved` may then exceed `on_hand`). */
  allowShort?: boolean;
  /** The caller's unit of work; without one the writer opens its own. */
  tx?: Tx;
}

export interface StockReservationView {
  reservationId: string;
  productId: string;
  variantId: string | null;
  locationId: string;
  qty: number;
  expiresAt: Date | null;
}

export interface ReserveStockResult extends ReservationHolder {
  /** The holder's live reservations after the call, one per item and branch. */
  reservations: StockReservationView[];
  /** Lines for products that hold no stock (a service, Track stock off): nothing to hold. */
  skipped: Array<{ index: number; productId: string; reason: "untracked" }>;
  /** True when the holder already held exactly these lines: nothing was written. */
  unchanged: boolean;
}

export interface ReleaseStockResult extends ReservationHolder {
  /** Reservation rows released. */
  released: number;
}

export interface ExpireReservationsResult {
  expired: number;
  holders: ReservationHolder[];
}

const MAX_RESERVATION_LINES = 500;

/** `on_hand − reserved` of a stock level (posmic stock-availability). */
export function availableOf(level: { onHand?: number | null; reserved?: number | null } | null | undefined): number {
  const onHand = Number(level?.onHand);
  const reserved = Number(level?.reserved);
  const value = (Number.isFinite(onHand) ? onHand : 0) - (Number.isFinite(reserved) ? reserved : 0);
  return Math.round(value * 1e6) / 1e6;
}

/** `on_hand − reserved` of a stock level, for readers that select or filter in SQL. */
export function availableSql(table: typeof stockLevels = stockLevels) {
  return sql<number>`(${table.onHand} - ${table.reserved})`.mapWith(Number);
}

function invalid(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function checkHolder(holder: ReservationHolder): ReservationHolder {
  if (!(RESERVATION_HOLDER_KINDS as readonly string[]).includes(holder.holderKind)) invalid("holderKind", "Unknown reservation holder");
  if (!isValidId(holder.holderId)) invalid("holderId", "Invalid holder id");
  return { holderKind: holder.holderKind, holderId: idOf(holder.holderId) };
}

interface PreparedReservation {
  index: number;
  productId: string;
  variantId: string | null;
  locationId: string;
  qty: number;
}

function prepareLines(lines: readonly ReservationLineInput[]): PreparedReservation[] {
  if (!Array.isArray(lines)) invalid("lines", "Lines are a list");
  if (lines.length > MAX_RESERVATION_LINES) invalid("lines", `At most ${MAX_RESERVATION_LINES} lines`);
  return lines.map((line, index) => {
    if (!isValidId(line.productId)) invalid(`lines.${index}.productId`, "Invalid product");
    if (line.variantId && !isValidId(line.variantId)) invalid(`lines.${index}.variantId`, "Invalid variant");
    if (!isValidId(line.locationId)) invalid(`lines.${index}.locationId`, "Invalid branch");
    const qty = isFiniteNumber(line.qty) ? roundQuantity(line.qty) : Number.NaN;
    if (!(qty > 0)) invalid(`lines.${index}.qty`, "A reserved quantity is more than 0");
    return { index, productId: idOf(line.productId), variantId: line.variantId ? idOf(line.variantId) : null, locationId: idOf(line.locationId), qty };
  });
}

interface LiveRow {
  _id: string;
  productId: string;
  variantId: string | null;
  locationId: string;
  qty: number;
  expiresAt: Date | null;
}

async function liveRowsOf(holder: ReservationHolder, tx: Tx): Promise<LiveRow[]> {
  return tx
    .select({
      _id: stockReservations._id,
      productId: stockReservations.productId,
      variantId: stockReservations.variantId,
      locationId: stockReservations.locationId,
      qty: stockReservations.qty,
      expiresAt: stockReservations.expiresAt,
    })
    .from(stockReservations)
    .where(and(eq(stockReservations.holderKind, holder.holderKind), eq(stockReservations.holderId, holder.holderId), isNull(stockReservations.releasedAt)))
    .orderBy(asc(stockReservations._id))
    .for("update");
}

interface HeldLevel {
  _id?: string;
  onHand: number;
  readReserved: number;
  reserved: number;
}

async function lockLevels(keys: readonly string[], tx: Tx): Promise<Map<string, HeldLevel>> {
  const out = new Map<string, HeldLevel>();
  if (keys.length === 0) return out;
  const rows = await tx
    .select({
      _id: stockLevels._id,
      productId: stockLevels.productId,
      variantId: stockLevels.variantId,
      locationId: stockLevels.locationId,
      onHand: stockLevels.onHand,
      reserved: stockLevels.reserved,
    })
    .from(stockLevels)
    .where(atItems(stockLevels, keys))
    .orderBy(stockLevels._id)
    .for("update");
  for (const row of rows) out.set(levelKey(row), { _id: row._id, onHand: row.onHand, readReserved: row.reserved, reserved: row.reserved });
  return out;
}

/**
 * Moves `reserved` on every level whose figure changed: existing ones in one
 * statement pinned to the figure read, new ones (a hold at a branch that never
 * stocked the item, `allowShort`) inserted at on hand 0.
 */
async function writeReserved(levels: ReadonlyMap<string, HeldLevel>, tx: Tx, now: Date): Promise<void> {
  const changed = [...levels].filter(([, level]) => level.reserved !== level.readReserved || !level._id);
  const existing = changed.filter(([, level]) => level._id);
  const created = changed.filter(([, level]) => !level._id && level.reserved > 0);
  if (existing.length > 0) {
    const values = sql.join(
      existing.map(([, level]) => sql`(${level._id}::varchar, ${level.readReserved}::numeric, ${Math.max(0, level.reserved)}::numeric)`),
      sql`, `,
    );
    const written = await tx.execute<{ id: string }>(sql`
      update ${stockLevels} as l
      set reserved = v.reserved, updated_at = ${now.toISOString()}::timestamptz
      from (values ${values}) as v(id, read_reserved, reserved)
      where l.id = v.id and l.reserved = v.read_reserved
      returning l.id`);
    if (written.rows.length !== existing.length) throw new TransactionRetryError("A stock level's reservations changed between the read and the write");
  }
  if (created.length > 0) {
    try {
      await tx.insert(stockLevels).values(
        created.map(([key, level]) => {
          const [productId, variantId, locationId] = key.split("|") as [string, string, string];
          return { _id: newId(), productId, variantId: variantId || null, locationId, onHand: 0, reserved: level.reserved, createdAt: now, updatedAt: now };
        }),
      );
    } catch (error) {
      retryOnUnique(error, "The stock ledger lost a race and is trying again");
    }
  }
}

function viewOf(row: LiveRow): StockReservationView {
  return { reservationId: row._id, productId: row.productId, variantId: row.variantId, locationId: row.locationId, qty: row.qty, expiresAt: row.expiresAt };
}

async function reserveInTransaction(
  holder: ReservationHolder,
  prepared: readonly PreparedReservation[],
  options: ReserveStockOptions,
  tx: Tx,
): Promise<ReserveStockResult> {
  const expiresAt = options.expiresAt ?? null;
  if (expiresAt && !(expiresAt instanceof Date && Number.isFinite(expiresAt.getTime()))) invalid("expiresAt", "Invalid expiry");

  // What the lines point at: an untracked product holds nothing, a malformed line is refused.
  const products = await readStockProducts(tx, { ids: prepared.map((line) => line.productId) });
  const locations = await readLocations(tx, prepared.map((line) => line.locationId));
  const wanted = new Map<string, number>();
  const skipped: ReserveStockResult["skipped"] = [];
  const firstIndex = new Map<string, number>();
  for (const line of prepared) {
    const product = products.get(line.productId);
    if (!product) invalid(`lines.${line.index}`, "Unknown product");
    if (product.variants.length > 0 && !line.variantId) invalid(`lines.${line.index}`, "Name the variant: this product has variants");
    if (line.variantId && !product.variants.some((variant) => variant._id === line.variantId)) invalid(`lines.${line.index}`, "Unknown variant");
    if (!productTracksStock(product)) {
      skipped.push({ index: line.index, productId: line.productId, reason: "untracked" });
      continue;
    }
    const location = locations.get(line.locationId);
    if (!location) invalid(`lines.${line.index}`, "Unknown branch");
    if (location.stocksInventory === false) invalid(`lines.${line.index}`, "This branch does not hold stock");
    const decimals = product.unit?.decimals ?? 0;
    if (!isValidQuantity(line.qty, decimals)) {
      invalid(`lines.${line.index}`, decimals === 0 ? "This product is counted in whole units" : `This unit allows up to ${decimals} decimals`);
    }
    const key = levelKey(line);
    wanted.set(key, roundQuantity((wanted.get(key) ?? 0) + line.qty));
    if (!firstIndex.has(key)) firstIndex.set(key, line.index);
  }

  const live = await liveRowsOf(holder, tx);
  const held = new Map<string, LiveRow>();
  const duplicates: LiveRow[] = [];
  for (const row of live) {
    const key = levelKey(row);
    if (held.has(key)) duplicates.push(row);
    else held.set(key, row);
  }
  const sameExpiry = (row: LiveRow) => (row.expiresAt?.getTime() ?? null) === (expiresAt?.getTime() ?? null);
  if (
    duplicates.length === 0 &&
    held.size === wanted.size &&
    [...wanted].every(([key, qty]) => held.get(key)?.qty === qty && sameExpiry(held.get(key)!))
  ) {
    return { ...holder, reservations: live.map(viewOf), skipped, unchanged: true };
  }

  // The delta each level moves by: what is wanted less what the holder held there.
  const heldQty = new Map<string, number>();
  for (const row of live) heldQty.set(levelKey(row), roundQuantity((heldQty.get(levelKey(row)) ?? 0) + row.qty));
  const keys = [...new Set([...wanted.keys(), ...heldQty.keys()])].sort();
  const levels = await lockLevels(keys, tx);

  const raw = await getSettingsLean();
  const inventory = normalizeInventorySettings(raw.inventory);
  const pos = normalizePosSettings(raw.pos);
  const channel = options.channel ?? "backoffice";
  const shortages: StockShortage[] = [];
  for (const key of keys) {
    const before = heldQty.get(key) ?? 0;
    const after = wanted.get(key) ?? 0;
    if (before === after) continue;
    const level = levels.get(key) ?? { onHand: 0, readReserved: 0, reserved: 0 };
    const [productId, variantId, locationId] = key.split("|") as [string, string, string];
    if (after > before) {
      const product = products.get(productId)!;
      const may =
        options.allowShort === true ||
        mayGoNegative({ channel, productAllowsNegative: product.allowNegative === true, pos, inventory });
      // What the branch could promise this holder: on hand less everyone else's holds.
      const free = roundQuantity(level.onHand - (level.reserved - before));
      if (!may && free < after) {
        shortages.push({ index: firstIndex.get(key) ?? 0, productId, variantId: variantId || null, locationId, requested: after, available: Math.max(0, free) });
        continue;
      }
    }
    level.reserved = roundQuantity(Math.max(0, level.reserved - before + after));
    levels.set(key, level);
  }
  if (shortages.length > 0) throw new InsufficientStockError(shortages.sort((a, b) => a.index - b.index));

  const now = new Date();
  await writeReserved(levels, tx, now);

  // The rows: one live row per item and branch; changed ones in place, gone ones released, new ones inserted.
  const releasedIds = duplicates.map((row) => row._id);
  const kept: LiveRow[] = [];
  for (const [key, row] of held) {
    const qty = wanted.get(key);
    if (qty === undefined) {
      releasedIds.push(row._id);
      continue;
    }
    if (row.qty !== qty || !sameExpiry(row)) {
      await tx.update(stockReservations).set({ qty, expiresAt, updatedAt: now }).where(eq(stockReservations._id, row._id));
    }
    kept.push({ ...row, qty, expiresAt });
  }
  if (releasedIds.length > 0) {
    await tx.update(stockReservations).set({ releasedAt: now, updatedAt: now }).where(inArray(stockReservations._id, releasedIds));
  }
  const inserted: LiveRow[] = [];
  for (const [key, qty] of wanted) {
    if (held.has(key)) continue;
    const [productId, variantId, locationId] = key.split("|") as [string, string, string];
    inserted.push({ _id: newId(), productId, variantId: variantId || null, locationId, qty, expiresAt });
  }
  if (inserted.length > 0) {
    await tx.insert(stockReservations).values(inserted.map((row) => ({ ...row, ...holder, createdAt: now, updatedAt: now })));
  }
  const reservations = [...kept, ...inserted].sort((a, b) => (a._id < b._id ? -1 : 1)).map(viewOf);
  return { ...holder, reservations, skipped, unchanged: false };
}

/**
 * Sets the holder's live reservations to exactly `lines` (lines naming the
 * same item and branch add up). Throws `InsufficientStockError` (409) when a
 * line asks for more than the branch has available beside everyone else's
 * holds, unless `allowShort` or the channel's negative-stock policy allows it.
 * `lines: []` is the same as `releaseStock`.
 */
export async function reserveStock(lines: readonly ReservationLineInput[], options: ReserveStockOptions): Promise<ReserveStockResult> {
  const holder = checkHolder(options);
  const prepared = prepareLines(lines);
  if (options.tx) return reserveInTransaction(holder, prepared, options, options.tx);
  return inStockTransaction("stock.reserve", (tx) => reserveInTransaction(holder, prepared, options, tx));
}

/** Releases rows (all live, all of one level set): `reserved` moves down by their units. */
async function releaseRows(rows: readonly LiveRow[], tx: Tx, now: Date): Promise<void> {
  if (rows.length === 0) return;
  const byLevel = new Map<string, number>();
  for (const row of rows) byLevel.set(levelKey(row), roundQuantity((byLevel.get(levelKey(row)) ?? 0) + row.qty));
  const levels = await lockLevels([...byLevel.keys()].sort(), tx);
  for (const [key, qty] of byLevel) {
    const level = levels.get(key);
    if (level) level.reserved = roundQuantity(Math.max(0, level.reserved - qty));
  }
  await writeReserved(new Map([...levels].filter(([, level]) => level._id)), tx, now);
  await tx
    .update(stockReservations)
    .set({ releasedAt: now, updatedAt: now })
    .where(inArray(stockReservations._id, rows.map((row) => row._id)));
}

/** Lets go of every live reservation of the holder, in the caller's transaction (`tx`) or its own. */
export async function releaseStock(options: ReservationHolder & { tx?: Tx }): Promise<ReleaseStockResult> {
  const holder = checkHolder(options);
  const work = async (tx: Tx): Promise<ReleaseStockResult> => {
    const rows = await liveRowsOf(holder, tx);
    await releaseRows(rows, tx, new Date());
    return { ...holder, released: rows.length };
  };
  if (options.tx) return work(options.tx);
  return inStockTransaction("stock.release", work);
}

/**
 * Releases the current tenant's reservations whose `expiresAt` is at or before
 * `now`, at most `limit` rows per call (the job calls it until it returns 0).
 */
export async function expireStockReservations(options: { now?: Date; limit?: number; tx?: Tx } = {}): Promise<ExpireReservationsResult> {
  const now = options.now ?? new Date();
  const limit = Math.max(1, Math.min(5000, Math.trunc(options.limit ?? 1000)));
  const work = async (tx: Tx): Promise<ExpireReservationsResult> => {
    const rows = await tx
      .select({
        _id: stockReservations._id,
        productId: stockReservations.productId,
        variantId: stockReservations.variantId,
        locationId: stockReservations.locationId,
        qty: stockReservations.qty,
        expiresAt: stockReservations.expiresAt,
        holderKind: stockReservations.holderKind,
        holderId: stockReservations.holderId,
      })
      .from(stockReservations)
      .where(and(isNull(stockReservations.releasedAt), isNotNull(stockReservations.expiresAt), lte(stockReservations.expiresAt, now)))
      .orderBy(asc(stockReservations._id))
      .limit(limit)
      .for("update", { skipLocked: true });
    await releaseRows(rows, tx, now);
    const holders = new Map<string, ReservationHolder>();
    for (const row of rows) holders.set(`${row.holderKind}:${row.holderId}`, { holderKind: row.holderKind, holderId: row.holderId });
    return { expired: rows.length, holders: [...holders.values()] };
  };
  if (options.tx) return work(options.tx);
  return inStockTransaction("stock.reservations.expire", work);
}

/** A holder's live reservations, for a screen or a check. */
export async function reservationsOf(holder: ReservationHolder, executor: Pick<Tx, "select">): Promise<StockReservationView[]> {
  const checked = checkHolder(holder);
  const rows = await executor
    .select({
      _id: stockReservations._id,
      productId: stockReservations.productId,
      variantId: stockReservations.variantId,
      locationId: stockReservations.locationId,
      qty: stockReservations.qty,
      expiresAt: stockReservations.expiresAt,
    })
    .from(stockReservations)
    .where(and(eq(stockReservations.holderKind, checked.holderKind), eq(stockReservations.holderId, checked.holderId), isNull(stockReservations.releasedAt)))
    .orderBy(asc(stockReservations._id));
  return rows.map(viewOf);
}

/** For the ledger: release a holder's reservations inside the movement's own transaction. */
export async function releaseHolderInTransaction(holder: ReservationHolder, tx: Tx): Promise<number> {
  return (await releaseStock({ ...checkHolder(holder), tx })).released;
}
