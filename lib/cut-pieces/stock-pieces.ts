import { and, asc, desc, eq, gte, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, products, productVariants, stockLevels, stockPieces, units, type StockPieceSource, type StockPieceStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { tenantHasFeature } from "@/lib/port-shims/entitlements";
import { isValidId, newId } from "@/lib/ids";
import { nextDocumentNumber } from "@/lib/numbering";
import { fromMicro, sumLengths, toMicro } from "./cut-rules";

/**
 * BT Lane H Hardware (D-776; 08-hardware.md "Cut-to-size, wastage ও remnant"): the pieces of a length item. The type-only
 * feature `hardware.cut_pieces` (a hardware shop's; the contract gate answers 403 for another type, and core refuses too).
 *
 * The stock ledger keeps the metres; this register says which physical pieces they are in. A piece is registered against
 * metres already on hand (a receipt of 60 m of pipe registered as ten 6 m pieces): the pieces in stock at a branch never
 * add up to more than its on-hand. Registering moves no stock. A piece is found by its code or by the length wanted
 * (`findPieces`: the shortest that is long enough first, so remnants go before full lengths). Sold on a till line
 * (`sellPiecesOnLines`, in the sale's transaction) or by a cut made for a sale; a return brings the length back as a piece of
 * its own (`returnPieces`). Never deleted.
 */

export const CUT_PIECES_FEATURE = "hardware.cut_pieces";
export const CUT_PIECES_OFF_MESSAGE = "Cut to size is a hardware shop's feature";
export const PIECE_PREFIX = "PC-";
const PIECE_KIND = "stockPiece";
export const MAX_PIECES_PER_REGISTER = 200;

export interface PieceActor {
  userId: string;
  name?: string;
  scope: LocationScope;
}

export interface StockPieceView {
  id: string;
  code: string;
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  locationId: string;
  locationName: string;
  length: number;
  unitSymbol: string;
  status: StockPieceStatus;
  source: StockPieceSource;
  parentPieceId: string | null;
  cutJobId: string | null;
  saleId: string | null;
  bin: string | null;
  note: string | null;
  createdAt: string;
}

export async function cutPiecesOn(): Promise<boolean> {
  return tenantHasFeature(CUT_PIECES_FEATURE);
}

export async function assertCutPiecesOn(): Promise<void> {
  if (!(await cutPiecesOn())) throw new ValidationError(CUT_PIECES_OFF_MESSAGE);
}

export function assertBranch(actor: PieceActor, locationId: string): void {
  if (!canAccessLocation(actor.scope, locationId)) throw new AuthorizationError("You do not work at this branch");
}

const pieceColumns = {
  id: stockPieces._id,
  code: stockPieces.code,
  productId: stockPieces.productId,
  productName: products.name,
  variantId: stockPieces.variantId,
  variantName: productVariants.name,
  locationId: stockPieces.locationId,
  locationName: locations.name,
  length: stockPieces.length,
  unitSymbol: units.symbol,
  status: stockPieces.status,
  source: stockPieces.source,
  parentPieceId: stockPieces.parentPieceId,
  cutJobId: stockPieces.cutJobId,
  saleId: stockPieces.saleId,
  bin: stockPieces.bin,
  note: stockPieces.note,
  createdAt: stockPieces.createdAt,
};

type PieceRow = { [K in keyof typeof pieceColumns]: unknown };

export function pieceViewOf(row: PieceRow): StockPieceView {
  return {
    id: String(row.id),
    code: String(row.code),
    productId: String(row.productId),
    productName: String(row.productName ?? ""),
    variantId: row.variantId ? String(row.variantId) : null,
    variantName: row.variantName ? String(row.variantName) : null,
    locationId: String(row.locationId),
    locationName: String(row.locationName ?? ""),
    length: Number(row.length),
    unitSymbol: String(row.unitSymbol ?? ""),
    status: row.status as StockPieceStatus,
    source: row.source as StockPieceSource,
    parentPieceId: row.parentPieceId ? String(row.parentPieceId) : null,
    cutJobId: row.cutJobId ? String(row.cutJobId) : null,
    saleId: row.saleId ? String(row.saleId) : null,
    bin: row.bin ? String(row.bin) : null,
    note: row.note ? String(row.note) : null,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
  };
}

function piecesQuery(executor: Executor, where: SQL | undefined) {
  return executor
    .select(pieceColumns)
    .from(stockPieces)
    .innerJoin(products, eq(products._id, stockPieces.productId))
    .leftJoin(productVariants, eq(productVariants._id, stockPieces.variantId))
    .leftJoin(units, eq(units._id, products.unitId))
    .innerJoin(locations, eq(locations._id, stockPieces.locationId))
    .where(where);
}

export async function readPieces(ids: readonly string[], executor: Executor = db): Promise<StockPieceView[]> {
  if (ids.length === 0) return [];
  const rows = await piecesQuery(executor, inArray(stockPieces._id, [...ids])).orderBy(asc(stockPieces.code));
  return rows.map(pieceViewOf);
}

/** One piece by its id or its code (`PC-000031`). */
export async function readPiece(idOrCode: string, actor: PieceActor, executor: Executor = db): Promise<StockPieceView> {
  await assertCutPiecesOn();
  const key = String(idOrCode ?? "").trim();
  const where = isValidId(key) ? eq(stockPieces._id, key.toLowerCase()) : eq(stockPieces.code, idOrCode.trim().toUpperCase());
  const [row] = await piecesQuery(executor, where).limit(1);
  if (!row || !canAccessLocation(actor.scope, String(row.locationId))) throw new NotFoundError("Piece not found");
  return pieceViewOf(row);
}

export interface FindPiecesQuery {
  productId?: string | null;
  variantId?: string | null;
  locationId?: string | null;
  /** The least length wanted: pieces at least this long, the shortest first. */
  minLength?: number | null;
  status?: StockPieceStatus | "any" | null;
  /** Only remnants (the leftovers of cuts). */
  remnantsOnly?: boolean | null;
  limit?: number | null;
}

/** Pieces to cut from or sell: in stock by default, the shortest long enough first (remnants before full lengths). */
export async function findPieces(query: FindPiecesQuery, actor: PieceActor, executor: Executor = db): Promise<StockPieceView[]> {
  await assertCutPiecesOn();
  const where: Array<SQL | undefined> = [];
  if (query.productId) {
    if (!isValidId(query.productId)) return [];
    where.push(eq(stockPieces.productId, query.productId.toLowerCase()));
  }
  if (query.variantId) where.push(eq(stockPieces.variantId, query.variantId.toLowerCase()));
  if (query.locationId) {
    if (!isValidId(query.locationId) || !canAccessLocation(actor.scope, query.locationId)) return [];
    where.push(eq(stockPieces.locationId, query.locationId.toLowerCase()));
  } else if (actor.scope.locationIds !== null) {
    if (actor.scope.locationIds.length === 0) return [];
    where.push(inArray(stockPieces.locationId, [...actor.scope.locationIds]));
  }
  const status = query.status ?? "in_stock";
  if (status !== "any") where.push(eq(stockPieces.status, status));
  if (query.minLength !== undefined && query.minLength !== null && Number(query.minLength) > 0) where.push(gte(stockPieces.length, fromMicro(toMicro(query.minLength))));
  if (query.remnantsOnly) where.push(eq(stockPieces.source, "remnant"));
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit ?? 100)), 1), 500);
  const rows = await piecesQuery(executor, and(...where))
    .orderBy(asc(stockPieces.length), desc(stockPieces.createdAt))
    .limit(limit);
  return rows.map(pieceViewOf);
}

interface ItemFacts {
  productId: string;
  productName: string;
  variantId: string | null;
  decimals: number;
  trackStock: boolean;
}

export async function itemFactsOf(productId: string, variantId: string | null | undefined, executor: Executor = db): Promise<ItemFacts> {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [row] = await executor
    .select({ id: products._id, name: products.name, kind: products.kind, trackStock: products.trackStock, decimals: units.decimals })
    .from(products)
    .leftJoin(units, eq(units._id, products.unitId))
    .where(eq(products._id, productId.toLowerCase()))
    .limit(1);
  if (!row) throw new NotFoundError("Product not found");
  if (row.kind !== "stock" || row.trackStock === false) throw new ValidationError("Only a stock item that tracks stock is kept in pieces");
  let variant: string | null = null;
  if (variantId) {
    if (!isValidId(variantId)) throw new NotFoundError("Variant not found");
    const [found] = await executor.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, variantId.toLowerCase()), eq(productVariants.productId, String(row.id)))).limit(1);
    if (!found) throw new NotFoundError("Variant not found");
    variant = String(found.id);
  }
  return { productId: String(row.id), productName: row.name, variantId: variant, decimals: Number(row.decimals ?? 0), trackStock: true };
}

const variantIs = (column: typeof stockPieces.variantId | typeof stockLevels.variantId, variantId: string | null) => (variantId ? eq(column, variantId) : isNull(column));

/** The item's on-hand at the branch and the length its pieces in stock hold (millionths). */
export async function pieceRoomOf(item: { productId: string; variantId: string | null }, locationId: string, tx: Executor): Promise<{ onHand: number; inPieces: number }> {
  const [level] = await tx
    .select({ onHand: stockLevels.onHand })
    .from(stockLevels)
    .where(and(eq(stockLevels.productId, item.productId), variantIs(stockLevels.variantId, item.variantId), eq(stockLevels.locationId, locationId)))
    .limit(1);
  const [held] = await tx
    .select({ total: sql<string>`coalesce(sum(${stockPieces.length}), 0)` })
    .from(stockPieces)
    .where(and(eq(stockPieces.productId, item.productId), variantIs(stockPieces.variantId, item.variantId), eq(stockPieces.locationId, locationId), eq(stockPieces.status, "in_stock")));
  return { onHand: toMicro(Number(level?.onHand ?? 0)), inPieces: toMicro(Number(held?.total ?? 0)) };
}

export async function nextPieceCode(tx: Tx): Promise<string> {
  return nextDocumentNumber({ kind: PIECE_KIND, prefix: PIECE_PREFIX, seedFrom: { column: stockPieces.code }, tx });
}

export interface RegisterPiecesInput {
  productId: string;
  variantId?: string | null;
  locationId: string;
  /** Each piece's length, in the item's unit. */
  lengths: readonly number[];
  bin?: string | null;
  note?: string | null;
}

/** Register pieces against the item's metres already on hand at the branch; no stock moves. */
export async function registerPieces(input: RegisterPiecesInput, actor: PieceActor): Promise<StockPieceView[]> {
  await assertCutPiecesOn();
  if (!isValidId(input.locationId)) throw new NotFoundError("Branch not found");
  const locationId = input.locationId.toLowerCase();
  assertBranch(actor, locationId);
  const lengths = (input.lengths ?? []).map(Number);
  if (lengths.length === 0) throw new ValidationError({ lengths: ["Enter at least one piece"] });
  if (lengths.length > MAX_PIECES_PER_REGISTER) throw new ValidationError({ lengths: [`At most ${MAX_PIECES_PER_REGISTER} pieces at once`] });
  return withTransaction("cutPieces.register", async (tx: Tx) => {
    const item = await itemFactsOf(input.productId, input.variantId ?? null, tx);
    const scale = 10 ** item.decimals;
    if (lengths.some((length) => !Number.isFinite(length) || length <= 0)) throw new ValidationError({ lengths: ["Each piece is longer than nothing"] });
    if (lengths.some((length) => Math.abs(length * scale - Math.round(length * scale)) > 1e-6)) throw new ValidationError({ lengths: [`Each length in at most ${item.decimals} decimals`] });
    // Serialise registrations of one item at one branch, so two at once cannot both pass the room check.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`stock-pieces:${item.productId}:${item.variantId ?? ""}:${locationId}`}))`);
    const room = await pieceRoomOf(item, locationId, tx);
    const adding = toMicro(sumLengths(lengths));
    if (room.inPieces + adding > room.onHand) {
      throw new ValidationError({ lengths: [`Only ${fromMicro(Math.max(room.onHand - room.inPieces, 0))} is on hand outside pieces at this branch`] });
    }
    const ids: string[] = [];
    for (const length of lengths) {
      const id = newId();
      ids.push(id);
      await tx.insert(stockPieces).values({
        _id: id,
        code: await nextPieceCode(tx),
        productId: item.productId,
        variantId: item.variantId,
        locationId,
        length: length,
        status: "in_stock",
        source: "registered",
        bin: input.bin?.trim().slice(0, 40) || null,
        note: input.note?.trim().slice(0, 500) || null,
        createdBy: actor.userId,
      });
    }
    return readPieces(ids, tx);
  });
}

/** Scrap a piece in stock (damaged, lost): its length leaves the register; the stock is corrected by an adjustment as usual. */
export async function scrapPiece(pieceId: string, note: string | null, actor: PieceActor): Promise<StockPieceView> {
  await assertCutPiecesOn();
  if (!isValidId(pieceId)) throw new NotFoundError("Piece not found");
  return withTransaction("cutPieces.scrap", async (tx: Tx) => {
    const [piece] = await tx.select({ id: stockPieces._id, status: stockPieces.status, locationId: stockPieces.locationId }).from(stockPieces).where(eq(stockPieces._id, pieceId.toLowerCase())).for("update").limit(1);
    if (!piece || !canAccessLocation(actor.scope, String(piece.locationId))) throw new NotFoundError("Piece not found");
    if (piece.status !== "in_stock") throw new ConflictError("Only a piece in stock is scrapped");
    await tx
      .update(stockPieces)
      .set({ status: "scrapped", note: note?.trim().slice(0, 500) || null, updatedAt: new Date() })
      .where(eq(stockPieces._id, String(piece.id)));
    return (await readPieces([String(piece.id)], tx))[0]!;
  });
}

export interface SalePieceLine {
  saleLineId: string;
  productId: string;
  variantId: string | null;
  qty: number;
  pieceIds: readonly string[];
}

/**
 * In the sale's transaction: the pieces a till line names leave as sold. They are in stock at the branch the sale takes
 * stock from, of the line's item, and their lengths add up to the line's quantity exactly (the stock writer moves that
 * quantity, as for any line).
 */
export async function sellPiecesOnLines(tx: Tx, input: { saleId: string; locationId: string; soldAt: Date; lines: readonly SalePieceLine[] }): Promise<void> {
  const lines = input.lines.filter((line) => line.pieceIds.length > 0);
  if (lines.length === 0) return;
  if (!(await cutPiecesOn())) throw new ValidationError(CUT_PIECES_OFF_MESSAGE);
  const all = lines.flatMap((line) => line.pieceIds.map((id) => String(id).toLowerCase()));
  if (all.some((id) => !isValidId(id))) throw new ValidationError({ pieceIds: ["A piece was not found"] });
  if (new Set(all).size !== all.length) throw new ValidationError({ pieceIds: ["A piece is sold once"] });
  const rows = await tx
    .select({ id: stockPieces._id, productId: stockPieces.productId, variantId: stockPieces.variantId, locationId: stockPieces.locationId, length: stockPieces.length, status: stockPieces.status, code: stockPieces.code })
    .from(stockPieces)
    .where(inArray(stockPieces._id, all))
    .for("update");
  const byId = new Map(rows.map((row) => [String(row.id), row]));
  for (const line of lines) {
    let total = 0;
    for (const raw of line.pieceIds) {
      const piece = byId.get(String(raw).toLowerCase());
      if (!piece) throw new ValidationError({ pieceIds: ["A piece was not found"] });
      if (piece.status !== "in_stock") throw new ConflictError(`Piece ${piece.code} is not in stock`);
      if (String(piece.locationId) !== input.locationId) throw new ValidationError({ pieceIds: [`Piece ${piece.code} is at another branch`] });
      if (String(piece.productId) !== line.productId || String(piece.variantId ?? "") !== String(line.variantId ?? "")) throw new ValidationError({ pieceIds: [`Piece ${piece.code} is another item`] });
      total += toMicro(Number(piece.length));
    }
    if (total !== toMicro(line.qty)) throw new ValidationError({ pieceIds: [`The pieces add up to ${fromMicro(total)}, the line sells ${line.qty}`] });
    await tx
      .update(stockPieces)
      .set({ status: "sold", saleId: input.saleId, saleLineId: line.saleLineId, soldAt: input.soldAt, updatedAt: new Date() })
      .where(inArray(stockPieces._id, line.pieceIds.map((id) => String(id).toLowerCase())));
  }
}

/**
 * In the return's transaction: a returned length of a line sold as pieces comes back as one piece of that length (its
 * parent the line's longest sold piece), in stock where the return restocks. Lines sold without pieces are left alone.
 */
export async function returnPieces(
  tx: Tx,
  input: { saleId: string; returnId: string; locationId: string; lines: ReadonlyArray<{ saleLineId: string; qty: number; restocked?: boolean }> },
  actor: { userId?: string | null },
): Promise<string[]> {
  const lines = input.lines.filter((line) => line.restocked !== false && Number(line.qty) > 0);
  if (lines.length === 0) return [];
  const sold = await tx
    .select({ id: stockPieces._id, saleLineId: stockPieces.saleLineId, productId: stockPieces.productId, variantId: stockPieces.variantId, length: stockPieces.length })
    .from(stockPieces)
    .where(and(eq(stockPieces.saleId, input.saleId), eq(stockPieces.status, "sold"), inArray(stockPieces.saleLineId, lines.map((line) => line.saleLineId))))
    .orderBy(desc(stockPieces.length));
  if (sold.length === 0) return [];
  const made: string[] = [];
  for (const line of lines) {
    const parent = sold.find((piece) => String(piece.saleLineId) === line.saleLineId);
    if (!parent) continue;
    const id = newId();
    await tx.insert(stockPieces).values({
      _id: id,
      code: await nextPieceCode(tx),
      productId: String(parent.productId),
      variantId: parent.variantId ? String(parent.variantId) : null,
      locationId: input.locationId,
      length: fromMicro(toMicro(line.qty)),
      status: "in_stock",
      source: "return",
      parentPieceId: String(parent.id),
      saleId: input.saleId,
      saleLineId: line.saleLineId,
      returnId: input.returnId,
      createdBy: actor.userId ?? null,
    });
    made.push(id);
  }
  return made;
}
