import { devicesOn, imeiSlotsOf } from "../electronics/device-profiles";
import { writeUnitGrade } from "../electronics/device-units";
import { deviceEntryProblem } from "../inventory/imei";
import { normalizeSerial } from "../inventory/serial-rules";
import { liveSerial, unambiguousSerial } from "../inventory/serials";
import { and, eq, inArray, or } from "drizzle-orm";
import { products, productVariants, stockSerialEvents, stockSerials, tradeIns, type TradeInSerialBefore } from "@/lib/pg/schema";
import type { Executor, Tx } from "@/lib/pg/transaction";
import { ConflictError, ValidationError } from "@/lib/api/errors";
import { newId } from "@/lib/ids";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { InsufficientStockError } from "@/lib/inventory/stock-errors";
import { stockLocationOf } from "@/lib/locations/stock-source";
import type { SaleRecord } from "@/lib/sales/sale-record";
import type { SaleTender } from "@/lib/sales/sale-types";
import { parseTradeIn, tradeInUnitCost, type TradeInItem } from "./trade-in-rules";

/**
 * posify-cloud (CG-44, D-497): what a `trade_in` tender does inside the sale's
 * transaction (lib/trade-ins/trade-in-tender.ts registers the kind), and what
 * the void undoes inside its own.
 *
 * Taken: the item goes into stock at the sale's stock branch, as a `trade_in`
 * movement at the tender's value a unit (the single stock writer, keyed
 * `trade-in:<sale>:<tender position>`, so a replay moves nothing twice); a
 * serial-numbered unit is received under its number (one this business sold
 * before comes back in stock, its sale kept in `serial_before` for a void); a
 * `trade_ins` row records it. The tender's debit is inventory (postings.ts), so
 * the sale's journal books the item in at its value, as the movement does.
 *
 * Voided: the units leave again (`trade-in-void:<sale>:<position>`), at the
 * cost they came in at (under FIFO from the trade-in's own layer first); the
 * serial goes back to where it was; the row is
 * reversed. When the units have left stock since (sold on), the void is
 * refused: the trade-in cannot be undone, the sale is taken back as a return.
 */

const keyOf = (saleId: string, position: number) => `trade-in:${saleId}:${position}`;
const voidKeyOf = (saleId: string, position: number) => `trade-in-void:${saleId}:${position}`;

/** The catalogue item a trade-in names, checked: a stocked product (active), its variant when it has any. */
export async function tradeInProduct(
  executor: Executor,
  item: Pick<TradeInItem, "productId" | "variantId" | "serial" | "serial2" | "grade">,
): Promise<{ name: string; sku: string | null; variantName: string | null; trackSerials: boolean; unitDecimals: number | null }> {
  const [product] = await executor
    .select({ name: products.name, sku: products.sku, kind: products.kind, status: products.status, trackStock: products.trackStock, trackSerials: products.trackSerials })
    .from(products)
    .where(eq(products._id, item.productId))
    .limit(1);
  if (!product) throw new ValidationError("The item traded in is not in the catalogue");
  if (product.kind !== "stock" || !product.trackStock) throw new ValidationError("Only an item that keeps stock can be traded in");
  if (product.status !== "active") throw new ValidationError("The item traded in is archived or still a draft");
  const variants = await executor
    .select({ id: productVariants._id, name: productVariants.name, sku: productVariants.sku })
    .from(productVariants)
    .where(eq(productVariants.productId, item.productId));
  let variantName: string | null = null;
  let sku = product.sku;
  if (variants.length > 0) {
    const variant = variants.find((entry) => entry.id === item.variantId);
    if (!variant) throw new ValidationError(item.variantId ? "Unknown variant" : "Choose the variant traded in");
    variantName = variant.name;
    sku = variant.sku ?? sku;
  } else if (item.variantId) {
    throw new ValidationError("This product has no variants");
  }
  if (product.trackSerials && !item.serial) throw new ValidationError("Scan the serial number of the item traded in");
  if (!product.trackSerials && (item.serial || item.serial2 || item.grade)) throw new ValidationError("This item does not keep serial numbers");
  if (product.trackSerials && item.serial) {
    const slots = (await devicesOn()) ? (await imeiSlotsOf(executor, [item.productId])).get(item.productId) ?? 0 : 0;
    const serial = normalizeSerial(item.serial);
    const serial2 = item.serial2 ? normalizeSerial(item.serial2) : null;
    const problem = deviceEntryProblem({ serial, serial2 }, slots);
    if (problem) throw new ValidationError(problem);
    if (serial2 === serial) throw new ValidationError("Choose two different IMEIs");
    if (serial2 && slots !== 2) throw new ValidationError("This item does not keep a second IMEI");
  }
  return { name: product.name, sku, variantName, trackSerials: product.trackSerials, unitDecimals: null };
}

/** The tender's item, as the till sent it; a refusal reads as the cashier's message. */
export function tradeInOf(tender: Pick<SaleTender, "meta">): TradeInItem {
  try {
    return parseTradeIn(tender.meta);
  } catch (error) {
    throw new ValidationError(error instanceof Error ? error.message : "Choose the item traded in");
  }
}

/**
 * The serial unit a trade-in brings in: a new number is received; a unit this
 * business sold comes back in stock (its sale remembered for a void); one
 * returned to a supplier or written off is received again; one in stock, on its
 * way or held faulty is refused.
 */
async function takeSerial(
  tx: Tx,
  input: { productId: string; variantId: string | null; locationId: string; serial: string; serial2?: string | null; unitCost: number; saleId: string; at: Date; userId: string | null },
): Promise<{ serialId: string; before: TradeInSerialBefore | null }> {
  const serial = normalizeSerial(input.serial);
  const serial2 = input.serial2 ? normalizeSerial(input.serial2) : null;
  const names = serial2 ? [serial, serial2] : [serial];
  const rows = await tx
    .select({
      id: stockSerials._id, productId: stockSerials.productId, serial: stockSerials.serial, serial2: stockSerials.serial2,
      status: stockSerials.status, unambiguous: unambiguousSerial().mapWith(Boolean), soldAt: stockSerials.soldAt, warrantyUntil: stockSerials.warrantyUntil, locationId: stockSerials.locationId,
    })
    .from(stockSerials)
    .where(and(or(eq(stockSerials.productId, input.productId), liveSerial()), or(inArray(stockSerials.serial, names), inArray(stockSerials.serial2, names))))
    .for("update");
  const live = rows.filter((row) => row.status !== "returned_to_supplier" && row.status !== "written_off");
  const existing = live[0] ?? rows.find((row) => row.productId === input.productId && row.serial === serial);
  if (live.length && (live.length !== 1 || existing?.status !== "sold" || existing.productId !== input.productId || !existing.unambiguous)) {
    throw new ConflictError("A live unit in this business already has this serial number");
  }
  if (existing?.status === "sold") {
    if (existing.serial !== serial && existing.serial2 !== serial) throw new ValidationError("Scan the primary IMEI first");
    if (serial2 && existing.serial2 && ![existing.serial, existing.serial2].includes(serial2)) throw new ValidationError("The second IMEI differs from the one recorded for this unit");
    await tx
      .update(stockSerials)
      .set({ status: "in_stock", serial2: existing.serial2 ?? serial2, locationId: input.locationId, variantId: input.variantId, unitCost: input.unitCost, soldAt: null, warrantyUntil: null, flaggedAt: null })
      .where(and(eq(stockSerials._id, existing.id), eq(stockSerials.status, "sold")));
    await tx.insert(stockSerialEvents).values({
      _id: newId(),
      serialId: existing.id,
      kind: "in_stock",
      refType: "trade_in",
      refId: input.saleId,
      toLocationId: input.locationId,
      byUserId: input.userId,
      note: "Traded in",
      at: input.at,
    });
    return {
      serialId: existing.id,
      before: { status: "sold", soldAt: existing.soldAt?.toISOString() ?? null, warrantyUntil: existing.warrantyUntil ?? null, locationId: existing.locationId ?? null },
    };
  }
  // BT port wave 4: Posify's receiveSerials answers no ids, so the unit is written here: one returned to a supplier or
  // written off comes back in stock on its own row; a new number gets a row.
  let serialId: string;
  if (existing) {
    serialId = existing.id;
    await tx
      .update(stockSerials)
      .set({ status: "in_stock", serial2: serial2 ?? existing.serial2, locationId: input.locationId, variantId: input.variantId, unitCost: input.unitCost, soldAt: null, warrantyUntil: null, flaggedAt: null })
      .where(eq(stockSerials._id, existing.id));
  } else {
    serialId = newId();
    await tx.insert(stockSerials).values({ _id: serialId, productId: input.productId, variantId: input.variantId, serial, serial2, locationId: input.locationId, status: "in_stock", unitCost: input.unitCost });
  }
  await tx.insert(stockSerialEvents).values({ _id: newId(), serialId, kind: "in_stock", refType: "trade_in", refId: input.saleId, toLocationId: input.locationId, byUserId: input.userId, note: "Traded in", at: input.at });
  return {
    serialId,
    before: existing ? { status: existing.status, soldAt: existing.soldAt?.toISOString() ?? null, warrantyUntil: existing.warrantyUntil ?? null, locationId: existing.locationId ?? null } : null,
  };
}

/** The tender's settle: the item into stock and its row, in the sale's transaction. Replay-safe by the row and the ledger key. */
export async function takeTradeIn(
  tender: SaleTender,
  context: { sale: SaleRecord; index: number; tx: Tx; operator: { id: string; name: string }; now: Date },
): Promise<Record<string, unknown>> {
  const { sale, index, tx } = context;
  const [already] = await tx.select({ id: tradeIns._id, movementKey: tradeIns.movementKey }).from(tradeIns).where(and(eq(tradeIns.saleId, sale._id), eq(tradeIns.tenderPosition, index))).limit(1);
  if (already) return { tradeInId: already.id, movementKey: already.movementKey };
  const item = tradeInOf(tender);
  const product = await tradeInProduct(tx, item);
  const locationId = await stockLocationOf(String(sale.locationId), tx);
  const unitCost = tradeInUnitCost(tender.amount, item.qty);
  const key = keyOf(String(sale._id), index);
  const operator = { userId: context.operator.id, name: context.operator.name };
  const ledger = await applyStockMovements(
    [
      {
        productId: item.productId,
        variantId: item.variantId,
        locationId,
        qty: item.qty,
        kind: "trade_in",
        unitCost,
        ref: `t${index}`,
        source: { kind: "sale", id: String(sale._id), number: sale.number },
        reason: `Trade-in (${item.condition.replace("_", " ")})`,
        at: context.now,
      },
    ],
    { key, actor: operator, tx },
  );
  if (ledger.skipped.length > 0) throw new ValidationError("Only an item that keeps stock can be traded in");
  const serial = item.serial
    ? await takeSerial(tx, { productId: item.productId, variantId: item.variantId, locationId, serial: item.serial, serial2: item.serial2, unitCost, saleId: String(sale._id), at: context.now, userId: context.operator.id })
    : null;
  if (serial) {
    // Keep the spelling the cashier entered alongside the canonical identifiers.
    const [unit] = await tx.select({ primary: stockSerials.serial }).from(stockSerials).where(eq(stockSerials._id, serial.serialId)).limit(1);
    const swapped = unit?.primary !== normalizeSerial(item.serial);
    await tx.update(stockSerials).set({
      serialDisplay: swapped ? item.serial2 ?? undefined : item.serial ?? undefined,
      serial2Display: swapped ? item.serial ?? undefined : item.serial2 ?? undefined,
    }).where(eq(stockSerials._id, serial.serialId));
  }
  if (serial && item.grade) await writeUnitGrade(tx, serial.serialId, { grade: item.grade, batteryHealth: item.batteryHealth }, context.operator.id);
  const tradeInId = newId();
  await tx.insert(tradeIns).values({
    _id: tradeInId,
    saleId: String(sale._id),
    saleNumber: sale.number,
    tenderPosition: index,
    locationId,
    customerId: sale.customerId ?? null,
    productId: item.productId,
    variantId: item.variantId,
    productName: product.name.slice(0, 200),
    variantName: product.variantName?.slice(0, 200) ?? null,
    sku: product.sku?.slice(0, 80) ?? null,
    qty: item.qty,
    value: tender.amount,
    unitCost,
    serialId: serial?.serialId ?? null,
    serial: item.serial,
    serialBefore: serial?.before ?? null,
    condition: item.condition,
    conditionNote: item.note,
    status: "in_stock",
    movementKey: key,
    takenByUserId: context.operator.id,
    takenByName: context.operator.name.slice(0, 120),
    takenAt: context.now,
  });
  return { tradeInId, movementKey: key, productId: item.productId, unitCost };
}

/** The tender's reverse: the item out again, its serial back where it was, its row reversed, in the void's transaction. */
export async function reverseTradeIn(context: { sale: SaleRecord; index: number; tx: Tx; operator: { id: string; name: string }; now: Date }): Promise<string | null> {
  const { sale, index, tx } = context;
  const [row] = await tx
    .select()
    .from(tradeIns)
    .where(and(eq(tradeIns.saleId, sale._id), eq(tradeIns.tenderPosition, index)))
    .for("update")
    .limit(1);
  if (!row || row.status === "reversed") return null;
  try {
    await applyStockMovements(
      [
        {
          productId: row.productId,
          variantId: row.variantId,
          locationId: row.locationId,
          qty: -row.qty,
          kind: "trade_in",
          unitCost: row.unitCost,
          ref: `t${index}`,
          source: { kind: "sale", id: String(sale._id), number: sale.number },
          reason: "Trade-in: sale voided",
          at: context.now,
        },
      ],
      { key: voidKeyOf(String(sale._id), index), actor: { userId: context.operator.id, name: context.operator.name }, tx },
    );
  } catch (error) {
    if (error instanceof InsufficientStockError) {
      throw new ConflictError(`${row.productName} traded in on ${sale.number} has left stock or is held: the sale cannot be voided; take it back as a return`);
    }
    throw error;
  }
  if (row.serialId) {
    const before = row.serialBefore;
    const back = before?.status === "sold" && before.soldAt ? "sold" : "written_off";
    const moved = await tx
      .update(stockSerials)
      .set(
        back === "sold"
          ? { status: "sold", soldAt: new Date(before!.soldAt!), warrantyUntil: before!.warrantyUntil, locationId: before!.locationId }
          : { status: "written_off", warrantyUntil: null },
      )
      .where(and(eq(stockSerials._id, row.serialId), eq(stockSerials.status, "in_stock"), eq(stockSerials.locationId, row.locationId)))
      .returning({ id: stockSerials._id });
    if (moved.length !== 1) throw new ConflictError(`Serial ${row.serial} traded in on ${sale.number} has left stock: the sale cannot be voided; take it back as a return`);
    await tx.insert(stockSerialEvents).values({
      _id: newId(),
      serialId: row.serialId,
      kind: back,
      refType: "trade_in",
      refId: String(sale._id),
      fromLocationId: row.locationId,
      byUserId: context.operator.id,
      note: "Trade-in voided: back with the customer",
      at: context.now,
    });
  }
  await tx.update(tradeIns).set({ status: "reversed", reversedAt: context.now, updatedAt: context.now }).where(eq(tradeIns._id, row._id));
  return row.productId;
}

/** The products a sale's trade-ins moved, for the caches after the commit. */
export function tradeInProductsOf(sale: Pick<SaleRecord, "tenders">): string[] {
  const ids = new Set<string>();
  for (const tender of sale.tenders) {
    if (tender.method !== "trade_in") continue;
    try {
      ids.add(parseTradeIn(tender.meta).productId);
    } catch {
      // A malformed one never got this far.
    }
  }
  return [...ids];
}
