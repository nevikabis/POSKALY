import { and, asc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { deliveryVehicles, saleLines, sales, weighSlips } from "@/lib/pg/schema";
import { withTransaction, type Executor, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { isValidId, newId } from "@/lib/ids";
import { nextDocumentNumber } from "@/lib/numbering";
import { weightAdjustment, type WeightAdjustment } from "./weigh-slip-rules";

/**
 * BT Lane H Hardware (D-776; 08-hardware.md "Actual weight billing ও weigh slip"): the printed weighment of a weighed sale
 * line. Built on D-768: the line keeps its gross, tare and net (its `qty`), and is charged on the net. The slip copies the
 * reading, adds the weight the customer was quoted and what the actual weight changed in the price, the truck that was
 * weighed (a delivery vehicle, optional), and counts its prints. One per sale line (`WS-…`, taken inside its transaction;
 * a second issue answers the first). A slip of a voided sale reads as void. Any shop's: it only reads the sale.
 */

export const WEIGH_SLIP_PREFIX = "WS-";
const KIND = "weighSlip";

export interface WeighSlipView extends WeightAdjustment {
  id: string;
  number: string;
  saleId: string;
  saleNumber: string;
  saleLineId: string;
  customerName: string | null;
  productId: string | null;
  itemName: string;
  unitSymbol: string;
  grossQty: number;
  tareQty: number;
  unitPrice: number;
  vehicleId: string | null;
  vehicleNumber: string | null;
  deliveryId: string | null;
  note: string | null;
  status: "active" | "void";
  printCount: number;
  lastPrintedAt: string | null;
  issuedAt: string;
}

export interface IssueWeighSlipInput {
  saleId: string;
  saleLineId: string;
  quotedQty?: number | null;
  vehicleId?: string | null;
  deliveryId?: string | null;
  note?: string | null;
}

type Viewer = { userId: string; scope: LocationScope };

async function slipViews(where: ReturnType<typeof eq>, executor: Executor): Promise<WeighSlipView[]> {
  const rows = await executor
    .select({ slip: weighSlips, saleNumber: sales.number, customerName: sales.customerName, saleStatus: sales.status, locationId: sales.locationId })
    .from(weighSlips)
    .innerJoin(sales, eq(sales._id, weighSlips.saleId))
    .where(where)
    .orderBy(asc(weighSlips.createdAt));
  return rows.map(({ slip, saleNumber, customerName, saleStatus }) => ({
    ...weightAdjustment({ quotedQty: slip.quotedQty, netQty: Number(slip.netQty), unitPrice: Number(slip.unitPrice), actualAmount: Number(slip.actualAmount) }),
    id: String(slip._id),
    number: slip.number,
    saleId: String(slip.saleId),
    saleNumber,
    saleLineId: String(slip.saleLineId),
    customerName: customerName ?? null,
    productId: slip.productId ? String(slip.productId) : null,
    itemName: slip.itemName,
    unitSymbol: slip.unitSymbol,
    grossQty: Number(slip.grossQty),
    tareQty: Number(slip.tareQty),
    unitPrice: Number(slip.unitPrice),
    vehicleId: slip.vehicleId ? String(slip.vehicleId) : null,
    vehicleNumber: slip.vehicleNumber ?? null,
    deliveryId: slip.deliveryId ? String(slip.deliveryId) : null,
    note: slip.note ?? null,
    status: slip.status === "void" || saleStatus === "voided" ? "void" : "active",
    printCount: slip.printCount,
    lastPrintedAt: slip.lastPrintedAt ? slip.lastPrintedAt.toISOString() : null,
    issuedAt: slip.createdAt.toISOString(),
  }));
}

async function saleAt(saleId: string, scope: LocationScope, executor: Executor) {
  if (!isValidId(saleId)) throw new NotFoundError("Sale not found");
  const [sale] = await executor.select({ id: sales._id, status: sales.status, locationId: sales.locationId }).from(sales).where(eq(sales._id, saleId.toLowerCase())).limit(1);
  if (!sale || !canAccessLocation(scope, String(sale.locationId))) throw new NotFoundError("Sale not found");
  return { id: String(sale.id), status: String(sale.status) };
}

/** A sale's weigh slips. */
export async function listWeighSlips(saleId: string, viewer: Viewer): Promise<WeighSlipView[]> {
  const sale = await saleAt(saleId, viewer.scope, db);
  return slipViews(eq(weighSlips.saleId, sale.id), db);
}

export interface WeighedLineView {
  saleLineId: string;
  itemName: string;
  unitSymbol: string;
  grossQty: number;
  tareQty: number;
  netQty: number;
  unitPrice: number;
  amount: number;
  slip: WeighSlipView | null;
}

export interface WeighedSaleView {
  sale: { id: string; number: string; customerName: string | null; soldAt: string; status: string };
  lines: WeighedLineView[];
}

/** A sale (by id or by its number) and its weighed lines, each with its slip once issued (the Weigh slips page). */
export async function weighedLinesOf(query: { saleId?: string | null; saleNumber?: string | null }, viewer: Viewer): Promise<WeighedSaleView> {
  const number = query.saleNumber?.trim();
  const where = query.saleId && isValidId(query.saleId) ? eq(sales._id, query.saleId.toLowerCase()) : number ? eq(sales.number, number.toUpperCase()) : null;
  if (!where) throw new ValidationError({ saleNumber: ["Enter the sale's number"] });
  const [sale] = await db.select({ id: sales._id, number: sales.number, customerName: sales.customerName, soldAt: sales.soldAt, status: sales.status, locationId: sales.locationId }).from(sales).where(where).limit(1);
  if (!sale || !canAccessLocation(viewer.scope, String(sale.locationId))) throw new NotFoundError("Sale not found");
  const [lines, slips] = await Promise.all([
    db
      .select({ id: saleLines._id, name: saleLines.name, unitSymbol: saleLines.unitSymbol, qty: saleLines.qty, grossQty: saleLines.grossQty, tareQty: saleLines.tareQty, unitPrice: saleLines.unitPrice, amount: saleLines.amount, position: saleLines.position })
      .from(saleLines)
      .where(and(eq(saleLines.saleId, String(sale.id)), isNotNull(saleLines.grossQty)))
      .orderBy(asc(saleLines.position)),
    slipViews(eq(weighSlips.saleId, String(sale.id)), db),
  ]);
  const slipOf = new Map(slips.map((slip) => [slip.saleLineId, slip]));
  return {
    sale: { id: String(sale.id), number: sale.number, customerName: sale.customerName ?? null, soldAt: sale.soldAt.toISOString(), status: String(sale.status) },
    lines: lines.map((line) => ({
      saleLineId: String(line.id),
      itemName: line.name,
      unitSymbol: line.unitSymbol,
      grossQty: Number(line.grossQty),
      tareQty: Number(line.tareQty ?? 0),
      netQty: Number(line.qty),
      unitPrice: Number(line.unitPrice),
      amount: Number(line.amount),
      slip: slipOf.get(String(line.id)) ?? null,
    })),
  };
}

export async function readWeighSlip(slipId: string, viewer: Viewer, executor: Executor = db): Promise<WeighSlipView> {
  if (!isValidId(slipId)) throw new NotFoundError("Weigh slip not found");
  const [row] = await executor.select({ saleId: weighSlips.saleId }).from(weighSlips).where(eq(weighSlips._id, slipId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Weigh slip not found");
  await saleAt(String(row.saleId), viewer.scope, executor);
  return (await slipViews(eq(weighSlips._id, slipId.toLowerCase()), executor))[0]!;
}

/** Issue the slip of a weighed line once (a second issue answers the first, its quote and vehicle left as they were). */
export async function issueWeighSlip(input: IssueWeighSlipInput, viewer: Viewer): Promise<WeighSlipView> {
  const quoted = input.quotedQty === undefined || input.quotedQty === null ? null : Number(input.quotedQty);
  if (quoted !== null && (!Number.isFinite(quoted) || quoted <= 0)) throw new ValidationError({ quotedQty: ["The quoted weight is more than nothing"] });
  return withTransaction("weighSlips.issue", async (tx: Tx) => {
    const sale = await saleAt(input.saleId, viewer.scope, tx);
    if (sale.status === "voided") throw new ConflictError("The sale is voided");
    if (!isValidId(input.saleLineId)) throw new NotFoundError("Sale line not found");
    const [line] = await tx
      .select({
        id: saleLines._id,
        productId: saleLines.productId,
        name: saleLines.name,
        unitSymbol: saleLines.unitSymbol,
        qty: saleLines.qty,
        grossQty: saleLines.grossQty,
        tareQty: saleLines.tareQty,
        unitPrice: saleLines.unitPrice,
        amount: saleLines.amount,
      })
      .from(saleLines)
      .where(and(eq(saleLines._id, input.saleLineId.toLowerCase()), eq(saleLines.saleId, sale.id)))
      .limit(1);
    if (!line) throw new NotFoundError("Sale line not found");
    if (line.grossQty === null || line.grossQty === undefined) throw new ValidationError({ saleLineId: ["The line was not weighed: no gross and tare"] });
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`weigh-slip:${String(line.id)}`}))`);
    const [existing] = await tx.select({ id: weighSlips._id }).from(weighSlips).where(eq(weighSlips.saleLineId, String(line.id))).limit(1);
    if (existing) return (await slipViews(eq(weighSlips._id, String(existing.id)), tx))[0]!;

    let vehicleId: string | null = null;
    let vehicleNumber: string | null = null;
    if (input.vehicleId) {
      if (!isValidId(input.vehicleId)) throw new NotFoundError("Vehicle not found");
      const [vehicle] = await tx.select({ id: deliveryVehicles._id, registration: deliveryVehicles.registration }).from(deliveryVehicles).where(eq(deliveryVehicles._id, input.vehicleId.toLowerCase())).limit(1);
      if (!vehicle) throw new NotFoundError("Vehicle not found");
      vehicleId = String(vehicle.id);
      vehicleNumber = vehicle.registration;
    }
    const adjustment = weightAdjustment({ quotedQty: quoted, netQty: Number(line.qty), unitPrice: Number(line.unitPrice), actualAmount: Number(line.amount) });
    const id = newId();
    await tx.insert(weighSlips).values({
      _id: id,
      number: await nextDocumentNumber({ kind: KIND, prefix: WEIGH_SLIP_PREFIX, seedFrom: { column: weighSlips.number }, tx }),
      saleId: sale.id,
      saleLineId: String(line.id),
      productId: line.productId ? String(line.productId) : null,
      itemName: line.name,
      unitSymbol: line.unitSymbol.slice(0, 40),
      quotedQty: adjustment.quotedQty,
      grossQty: Number(line.grossQty),
      tareQty: Number(line.tareQty ?? 0),
      netQty: Number(line.qty),
      unitPrice: Number(line.unitPrice),
      quotedAmount: adjustment.quotedAmount,
      actualAmount: adjustment.actualAmount,
      vehicleId,
      vehicleNumber,
      deliveryId: input.deliveryId && isValidId(input.deliveryId) ? input.deliveryId.toLowerCase() : null,
      note: input.note?.trim().slice(0, 500) || null,
      issuedBy: viewer.userId,
    });
    return (await slipViews(eq(weighSlips._id, id), tx))[0]!;
  });
}

/** Count a print (the web prints the slip's rows; a reprint is numbered). */
export async function markWeighSlipPrinted(slipId: string, viewer: Viewer): Promise<WeighSlipView> {
  const slip = await readWeighSlip(slipId, viewer);
  if (slip.status === "void") throw new ConflictError("The slip's sale is voided");
  await db.update(weighSlips).set({ printCount: sql`${weighSlips.printCount} + 1`, lastPrintedAt: new Date(), updatedAt: new Date() }).where(eq(weighSlips._id, slip.id));
  return readWeighSlip(slip.id, viewer);
}
