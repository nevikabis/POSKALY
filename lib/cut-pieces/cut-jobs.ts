import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { cutJobs, saleLines, sales, stockPieces, type CutJobStatus } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation } from "@/lib/access/scope";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId, newId } from "@/lib/ids";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { nextDocumentNumber } from "@/lib/numbering";
import { fromMicro, planCut, toMicro, type CutPlan } from "./cut-rules";
import { assertBranch, assertCutPiecesOn, itemFactsOf, nextPieceCode, readPieces, type PieceActor, type StockPieceView } from "./stock-pieces";

/**
 * BT Lane H Hardware (D-776): a cut job takes one piece in stock and leaves its cuts and the remnant as new pieces.
 *
 *   the piece          becomes `cut` (kept, with its length then: the job reads it);
 *   each cut           a new piece (`source` `cut`), in stock, or sold when the job is for a sale (`saleId`: the sale's
 *                      line of the item; the sale already moved the metres);
 *   the remnant        a new piece (`source` `remnant`) the shop finds by length, when it is at least the shortest kept;
 *   saw loss, wastage  leave stock through the single stock writer (`adjustment`, key `cut:<job>`, reason "Saw loss and
 *                      wastage"); the cuts' metres never move here.
 *
 * Numbered `CUT-…` inside its transaction; a retry with the same `requestKey` answers the first job. Reversed
 * (`reverseCut`) only while every piece it made is still in stock and nothing of it was sold: its pieces are voided, the
 * piece is back in stock at its length, and the saw loss and wastage come back (key `cut:<job>:reverse`). A sold cut is
 * reversed by its sale's return instead, which brings the length back as a piece (`returnPieces`).
 */

export const CUT_PREFIX = "CUT-";
const CUT_KIND = "cutJob";
export const CUT_LOSS_REASON = "Saw loss and wastage";

export interface CutJobView {
  id: string;
  number: string;
  status: CutJobStatus;
  pieceId: string;
  productId: string;
  variantId: string | null;
  locationId: string;
  startLength: number;
  cuts: number[];
  cutTotal: number;
  sawLoss: number;
  wastage: number;
  remnant: number;
  remnantPieceId: string | null;
  cuttingFee: number;
  saleId: string | null;
  note: string | null;
  /** The pieces it made (the cuts, then the remnant). */
  pieces: StockPieceView[];
  createdAt: string;
  reversedAt: string | null;
  reverseReason: string | null;
}

export interface CutPieceInput {
  pieceId: string;
  cuts: readonly number[];
  kerf?: number | null;
  wastage?: number | null;
  minRemnant?: number | null;
  cuttingFee?: number | null;
  saleId?: string | null;
  note?: string | null;
  requestKey?: string | null;
}

async function jobViewOf(id: string, executor: Executor): Promise<CutJobView> {
  const [row] = await executor.select().from(cutJobs).where(eq(cutJobs._id, id)).limit(1);
  if (!row) throw new NotFoundError("Cut not found");
  const made = await executor.select({ id: stockPieces._id }).from(stockPieces).where(eq(stockPieces.cutJobId, id));
  const pieces = await readPieces(made.map((piece) => String(piece.id)), executor);
  return {
    id: String(row._id),
    number: row.number,
    status: row.status,
    pieceId: String(row.pieceId),
    productId: String(row.productId),
    variantId: row.variantId ? String(row.variantId) : null,
    locationId: String(row.locationId),
    startLength: Number(row.startLength),
    cuts: (row.cuts ?? []).map(Number),
    cutTotal: Number(row.cutTotal),
    sawLoss: Number(row.sawLoss),
    wastage: Number(row.wastage),
    remnant: Number(row.remnant),
    remnantPieceId: row.remnantPieceId ? String(row.remnantPieceId) : null,
    cuttingFee: Number(row.cuttingFee),
    saleId: row.saleId ? String(row.saleId) : null,
    note: row.note ?? null,
    pieces: pieces.sort((a, b) => (a.source === b.source ? a.code.localeCompare(b.code) : a.source === "cut" ? -1 : 1)),
    createdAt: row.createdAt.toISOString(),
    reversedAt: row.reversedAt ? row.reversedAt.toISOString() : null,
    reverseReason: row.reverseReason ?? null,
  };
}

export async function readCutJob(jobId: string, actor: PieceActor, executor: Executor = db): Promise<CutJobView> {
  await assertCutPiecesOn();
  if (!isValidId(jobId)) throw new NotFoundError("Cut not found");
  const view = await jobViewOf(jobId.toLowerCase(), executor);
  if (!canAccessLocation(actor.scope, view.locationId)) throw new NotFoundError("Cut not found");
  return view;
}

/** The cuts made, latest first (an item's, a piece's or a sale's). */
export async function listCutJobs(query: { productId?: string | null; pieceId?: string | null; saleId?: string | null; limit?: number | null }, actor: PieceActor): Promise<CutJobView[]> {
  await assertCutPiecesOn();
  const where = [];
  for (const [value, column] of [[query.productId, cutJobs.productId], [query.pieceId, cutJobs.pieceId], [query.saleId, cutJobs.saleId]] as const) {
    if (!value) continue;
    if (!isValidId(value)) return [];
    where.push(eq(column, value.toLowerCase()));
  }
  if (actor.scope.locationIds !== null) {
    if (actor.scope.locationIds.length === 0) return [];
    where.push(inArray(cutJobs.locationId, [...actor.scope.locationIds]));
  }
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit ?? 50)), 1), 200);
  const rows = await db.select({ id: cutJobs._id }).from(cutJobs).where(and(...where)).orderBy(desc(cutJobs.createdAt)).limit(limit);
  const views: CutJobView[] = [];
  for (const row of rows) views.push(await jobViewOf(String(row.id), db));
  return views;
}

/** The plan for a piece, without cutting (the dialog's preview). */
export async function previewCut(input: CutPieceInput, actor: PieceActor): Promise<CutPlan> {
  await assertCutPiecesOn();
  if (!isValidId(input.pieceId)) throw new NotFoundError("Piece not found");
  const [piece] = await db.select().from(stockPieces).where(eq(stockPieces._id, input.pieceId.toLowerCase())).limit(1);
  if (!piece || !canAccessLocation(actor.scope, String(piece.locationId))) throw new NotFoundError("Piece not found");
  const item = await itemFactsOf(String(piece.productId), piece.variantId ? String(piece.variantId) : null);
  const result = planCut({ startLength: Number(piece.length), cuts: input.cuts, kerf: input.kerf ?? 0, wastage: input.wastage ?? 0, ...(input.minRemnant !== undefined && input.minRemnant !== null ? { minRemnant: input.minRemnant } : {}), decimals: item.decimals });
  if (!result.ok) throw new ValidationError(result.errors);
  return result.plan;
}

/** Cut a piece in stock; see the module comment. */
export async function cutPiece(input: CutPieceInput, actor: PieceActor): Promise<CutJobView> {
  await assertCutPiecesOn();
  if (!isValidId(input.pieceId)) throw new NotFoundError("Piece not found");
  const requestKey = input.requestKey?.trim().slice(0, 100) || null;
  if (requestKey) {
    const [done] = await db.select({ id: cutJobs._id }).from(cutJobs).where(eq(cutJobs.requestKey, requestKey)).limit(1);
    if (done) return jobViewOf(String(done.id), db);
  }
  const fee = Math.round(Math.max(0, Number(input.cuttingFee ?? 0)) * 100) / 100;
  if (!Number.isFinite(fee)) throw new ValidationError({ cuttingFee: ["The cutting fee is a number, 0 or more"] });

  let afterCommit: (() => Promise<void>) | null = null;
  const jobId = await withTransaction("cutPieces.cut", async (tx: Tx) => {
    const [piece] = await tx.select().from(stockPieces).where(eq(stockPieces._id, input.pieceId.toLowerCase())).for("update").limit(1);
    if (!piece || !canAccessLocation(actor.scope, String(piece.locationId))) throw new NotFoundError("Piece not found");
    assertBranch(actor, String(piece.locationId));
    if (piece.status !== "in_stock") throw new ConflictError(`Piece ${piece.code} is not in stock`);
    const item = await itemFactsOf(String(piece.productId), piece.variantId ? String(piece.variantId) : null, tx);
    const result = planCut({ startLength: Number(piece.length), cuts: input.cuts, kerf: input.kerf ?? 0, wastage: input.wastage ?? 0, ...(input.minRemnant !== undefined && input.minRemnant !== null ? { minRemnant: input.minRemnant } : {}), decimals: item.decimals });
    if (!result.ok) throw new ValidationError(result.errors);
    const plan = result.plan;

    // A cut for a sale: the sale's line of this item, which already moved the metres.
    let saleId: string | null = null;
    let saleLineId: string | null = null;
    if (input.saleId) {
      if (!isValidId(input.saleId)) throw new NotFoundError("Sale not found");
      const [sale] = await tx.select({ id: sales._id, status: sales.status, locationId: sales.locationId }).from(sales).where(eq(sales._id, input.saleId.toLowerCase())).limit(1);
      if (!sale || !canAccessLocation(actor.scope, String(sale.locationId))) throw new NotFoundError("Sale not found");
      if (sale.status === "voided") throw new ConflictError("The sale is voided");
      const [line] = await tx
        .select({ id: saleLines._id, qty: saleLines.qty })
        .from(saleLines)
        .where(and(eq(saleLines.saleId, String(sale.id)), eq(saleLines.productId, item.productId)))
        .limit(1);
      if (!line) throw new ValidationError({ saleId: ["The sale has no line of this item"] });
      const alreadySold = await tx.select({ length: stockPieces.length }).from(stockPieces).where(and(eq(stockPieces.saleLineId, String(line.id)), eq(stockPieces.status, "sold")));
      const room = toMicro(Number(line.qty)) - alreadySold.reduce((sum, row) => sum + toMicro(Number(row.length)), 0);
      if (toMicro(plan.cutTotal) > room) throw new ValidationError({ cuts: [`The sale's line has ${fromMicro(Math.max(room, 0))} left to cut`] });
      saleId = String(sale.id);
      saleLineId = String(line.id);
    }

    const id = newId();
    const number = await nextDocumentNumber({ kind: CUT_KIND, prefix: CUT_PREFIX, seedFrom: { column: cutJobs.number }, tx });
    const loss = toMicro(plan.sawLoss) + toMicro(plan.wastage);
    const stockKey = loss > 0 ? `cut:${id}` : null;
    await tx.insert(cutJobs).values({
      _id: id,
      number,
      status: "done",
      pieceId: String(piece._id),
      productId: item.productId,
      variantId: item.variantId,
      locationId: String(piece.locationId),
      startLength: plan.startLength,
      cuts: plan.cuts,
      cutTotal: plan.cutTotal,
      sawLoss: plan.sawLoss,
      wastage: plan.wastage,
      remnant: plan.remnant,
      cuttingFee: fee,
      saleId,
      note: input.note?.trim().slice(0, 500) || null,
      stockKey,
      requestKey,
      createdBy: actor.userId,
    });
    const now = new Date();
    for (const cut of plan.cuts) {
      await tx.insert(stockPieces).values({
        _id: newId(),
        code: await nextPieceCode(tx),
        productId: item.productId,
        variantId: item.variantId,
        locationId: String(piece.locationId),
        length: cut,
        status: saleId ? "sold" : "in_stock",
        source: "cut",
        parentPieceId: String(piece._id),
        cutJobId: id,
        saleId,
        saleLineId,
        soldAt: saleId ? now : null,
        bin: piece.bin,
        createdBy: actor.userId,
      });
    }
    let remnantPieceId: string | null = null;
    if (plan.keepsRemnant) {
      remnantPieceId = newId();
      await tx.insert(stockPieces).values({
        _id: remnantPieceId,
        code: await nextPieceCode(tx),
        productId: item.productId,
        variantId: item.variantId,
        locationId: String(piece.locationId),
        length: plan.remnant,
        status: "in_stock",
        source: "remnant",
        parentPieceId: String(piece._id),
        cutJobId: id,
        bin: piece.bin,
        createdBy: actor.userId,
      });
      await tx.update(cutJobs).set({ remnantPieceId }).where(eq(cutJobs._id, id));
    }
    await tx.update(stockPieces).set({ status: "cut", updatedAt: now }).where(eq(stockPieces._id, String(piece._id)));

    if (stockKey) {
      const ledger = await applyStockMovements(
        [
          {
            productId: item.productId,
            variantId: item.variantId,
            locationId: String(piece.locationId),
            qty: -fromMicro(loss),
            kind: "adjustment",
            ref: "loss",
            reason: CUT_LOSS_REASON,
            source: { kind: "manual", id, number },
            allowOversell: true,
          },
        ],
        { key: stockKey, actor: { userId: actor.userId, ...(actor.name ? { name: actor.name } : {}) }, tx },
      );
      afterCommit = ledger.afterCommit;
    }
    return id;
  });
  if (afterCommit) await (afterCommit as () => Promise<void>)();
  return jobViewOf(jobId, db);
}

/** Undo a cut nothing of which was sold or cut again; see the module comment. */
export async function reverseCut(jobId: string, reason: string | null, actor: PieceActor): Promise<CutJobView> {
  await assertCutPiecesOn();
  if (!isValidId(jobId)) throw new NotFoundError("Cut not found");
  let afterCommit: (() => Promise<void>) | null = null;
  await withTransaction("cutPieces.reverse", async (tx: Tx) => {
    const [job] = await tx.select().from(cutJobs).where(eq(cutJobs._id, jobId.toLowerCase())).for("update").limit(1);
    if (!job || !canAccessLocation(actor.scope, String(job.locationId))) throw new NotFoundError("Cut not found");
    assertBranch(actor, String(job.locationId));
    if (job.status === "reversed") return;
    const made = await tx.select({ id: stockPieces._id, status: stockPieces.status, code: stockPieces.code }).from(stockPieces).where(eq(stockPieces.cutJobId, String(job._id))).for("update");
    const busy = made.find((piece) => piece.status !== "in_stock");
    if (busy) throw new ConflictError(`Piece ${busy.code} is no longer in stock: return or bring it back first`);
    const now = new Date();
    if (made.length > 0) {
      await tx.update(stockPieces).set({ status: "void", updatedAt: now }).where(inArray(stockPieces._id, made.map((piece) => String(piece.id))));
    }
    await tx.update(stockPieces).set({ status: "in_stock", updatedAt: now }).where(and(eq(stockPieces._id, String(job.pieceId)), eq(stockPieces.status, "cut")));
    await tx
      .update(cutJobs)
      .set({ status: "reversed", reversedAt: now, reversedBy: actor.userId, reverseReason: reason?.trim().slice(0, 500) || null, updatedAt: now })
      .where(eq(cutJobs._id, String(job._id)));
    const loss = toMicro(Number(job.sawLoss)) + toMicro(Number(job.wastage));
    if (loss > 0) {
      const ledger = await applyStockMovements(
        [
          {
            productId: String(job.productId),
            variantId: job.variantId ? String(job.variantId) : null,
            locationId: String(job.locationId),
            qty: fromMicro(loss),
            kind: "adjustment",
            ref: "loss",
            reason: `${CUT_LOSS_REASON} reversed`,
            source: { kind: "manual", id: String(job._id), number: job.number },
          },
        ],
        { key: `cut:${String(job._id)}:reverse`, actor: { userId: actor.userId, ...(actor.name ? { name: actor.name } : {}) }, tx },
      );
      afterCommit = ledger.afterCommit;
    }
  });
  if (afterCommit) await (afterCommit as () => Promise<void>)();
  return jobViewOf(jobId.toLowerCase(), db);
}
