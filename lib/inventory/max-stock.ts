import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, maxStockLevels, overstockAlerts, products, productVariants, stockLevels } from "@/lib/pg/schema";
import { withTransaction, type Tx } from "@/lib/pg/transaction";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId, newId } from "@/lib/ids";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { AppliedStockLine } from "./stock-types";

/**
 * BT Lane H Hardware (D-776; 00-shared-foundations.md "Maximum stock ও overstock alert"): the most of an item a branch should
 * hold, beside the reorder level (the least). A shared feature (Settings → Inventory "Maximum stock"; hardware starts with
 * it on).
 *
 * The owner sets a maximum per item (and variant) per branch from the product page; clearing one removes the setting (it is
 * configuration, not a record). After a receipt or a transfer in commits, a level that ended above its maximum raises an
 * overstock alert, once per item, branch and business day (`overstock_alerts`, the Overstock page's alerts),
 * called from the stock ledger's aftermath and, like every alert there, never failing the movement. The overstock list
 * reads every level above its maximum now, with the excess.
 */

export const MAX_STOCK_OFF_MESSAGE = "Maximum stock is switched off in Settings → Inventory";
const ALERTING_KINDS = new Set(["purchase_receipt", "transfer_in"]);

export async function maxStockOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).maxStock === true;
}

export interface MaxStockLevelView {
  locationId: string;
  locationName: string;
  variantId: string | null;
  maxQty: number | null;
  onHand: number;
  reorderLevel: number | null;
  /** On hand above the maximum (0 when within it or none set). */
  excess: number;
}

const variantIs = (column: typeof maxStockLevels.variantId | typeof stockLevels.variantId, variantId: string | null) => (variantId ? eq(column, variantId) : isNull(column));
const round6 = (value: number) => Math.round(value * 1_000_000) / 1_000_000;

/** An item's maximum at each branch the viewer works at, with its on-hand and reorder level there. */
export async function readMaxStock(productId: string, viewer: { scope: LocationScope }, variantId: string | null = null): Promise<MaxStockLevelView[]> {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const id = productId.toLowerCase();
  const variant = variantId && isValidId(variantId) ? variantId.toLowerCase() : null;
  const [product] = await db.select({ id: products._id }).from(products).where(eq(products._id, id)).limit(1);
  if (!product) throw new NotFoundError("Product not found");
  const branches = await db.select({ id: locations._id, name: locations.name }).from(locations).orderBy(asc(locations.name));
  const [maxRows, levelRows] = await Promise.all([
    db.select().from(maxStockLevels).where(and(eq(maxStockLevels.productId, id), variantIs(maxStockLevels.variantId, variant))),
    db.select({ locationId: stockLevels.locationId, onHand: stockLevels.onHand, reorderLevel: stockLevels.reorderLevel }).from(stockLevels).where(and(eq(stockLevels.productId, id), variantIs(stockLevels.variantId, variant))),
  ]);
  const maxAt = new Map(maxRows.map((row) => [String(row.locationId), Number(row.maxQty)]));
  const levelAt = new Map(levelRows.map((row) => [String(row.locationId), row]));
  return branches
    .filter((branch) => canAccessLocation(viewer.scope, String(branch.id)))
    .map((branch) => {
      const level = levelAt.get(String(branch.id));
      const maxQty = maxAt.get(String(branch.id)) ?? null;
      const onHand = Number(level?.onHand ?? 0);
      return {
        locationId: String(branch.id),
        locationName: branch.name,
        variantId: variant,
        maxQty,
        onHand,
        reorderLevel: level?.reorderLevel === null || level?.reorderLevel === undefined ? null : Number(level.reorderLevel),
        excess: maxQty !== null && onHand > maxQty ? round6(onHand - maxQty) : 0,
      };
    });
}

/** Save an item's maxima, branch by branch (`maxQty` null clears that branch's). */
export async function saveMaxStock(
  productId: string,
  input: { variantId?: string | null; levels: ReadonlyArray<{ locationId: string; maxQty: number | null }> },
  viewer: { scope: LocationScope },
): Promise<MaxStockLevelView[]> {
  if (!(await maxStockOn())) throw new ValidationError(MAX_STOCK_OFF_MESSAGE);
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const id = productId.toLowerCase();
  const variant = input.variantId && isValidId(input.variantId) ? input.variantId.toLowerCase() : null;
  const errors: Record<string, string[]> = {};
  for (const [index, level] of input.levels.entries()) {
    if (!isValidId(level.locationId)) (errors[`levels.${index}.locationId`] ??= []).push("Branch not found");
    else if (!canAccessLocation(viewer.scope, level.locationId)) (errors[`levels.${index}.locationId`] ??= []).push("You do not work at this branch");
    if (level.maxQty !== null && !(Number(level.maxQty) > 0)) (errors[`levels.${index}.maxQty`] ??= []).push("The maximum is more than nothing, or empty");
  }
  if (new Set(input.levels.map((level) => level.locationId.toLowerCase())).size !== input.levels.length) errors.levels = ["Each branch once"];
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
  await withTransaction("maxStock.save", async (tx: Tx) => {
    const [product] = await tx.select({ id: products._id }).from(products).where(eq(products._id, id)).limit(1);
    if (!product) throw new NotFoundError("Product not found");
    if (variant) {
      const [found] = await tx.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, variant), eq(productVariants.productId, id))).limit(1);
      if (!found) throw new NotFoundError("Variant not found");
    }
    for (const level of input.levels) {
      const locationId = level.locationId.toLowerCase();
      if (level.maxQty === null) {
        await tx.delete(maxStockLevels).where(and(eq(maxStockLevels.productId, id), variantIs(maxStockLevels.variantId, variant), eq(maxStockLevels.locationId, locationId)));
        continue;
      }
      await tx
        .insert(maxStockLevels)
        .values({ _id: newId(), productId: id, variantId: variant, locationId, maxQty: round6(Number(level.maxQty)) })
        .onConflictDoUpdate({
          target: [maxStockLevels.productId, maxStockLevels.variantId, maxStockLevels.locationId],
          set: { maxQty: round6(Number(level.maxQty)), updatedAt: new Date() },
        });
    }
  });
  return readMaxStock(id, viewer, variant);
}

export interface OverstockRow {
  productId: string;
  productName: string;
  variantId: string | null;
  variantName: string | null;
  locationId: string;
  locationName: string;
  onHand: number;
  maxQty: number;
  excess: number;
}

/** Every level above its maximum now, the largest excess first. */
export async function overstockList(query: { locationId?: string | null; limit?: number | null }, viewer: { scope: LocationScope }): Promise<OverstockRow[]> {
  const where: Array<SQL | undefined> = [sql`${stockLevels.onHand} > ${maxStockLevels.maxQty}`];
  if (query.locationId) {
    if (!isValidId(query.locationId) || !canAccessLocation(viewer.scope, query.locationId)) return [];
    where.push(eq(maxStockLevels.locationId, query.locationId.toLowerCase()));
  } else if (viewer.scope.locationIds !== null) {
    if (viewer.scope.locationIds.length === 0) return [];
    where.push(inArray(maxStockLevels.locationId, [...viewer.scope.locationIds]));
  }
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit ?? 200)), 1), 1000);
  const rows = await db
    .select({
      productId: maxStockLevels.productId,
      productName: products.name,
      variantId: maxStockLevels.variantId,
      variantName: productVariants.name,
      locationId: maxStockLevels.locationId,
      locationName: locations.name,
      onHand: stockLevels.onHand,
      maxQty: maxStockLevels.maxQty,
    })
    .from(maxStockLevels)
    .innerJoin(
      stockLevels,
      and(
        eq(stockLevels.productId, maxStockLevels.productId),
        eq(stockLevels.locationId, maxStockLevels.locationId),
        sql`${stockLevels.variantId} is not distinct from ${maxStockLevels.variantId}`,
      ),
    )
    .innerJoin(products, eq(products._id, maxStockLevels.productId))
    .leftJoin(productVariants, eq(productVariants._id, maxStockLevels.variantId))
    .innerJoin(locations, eq(locations._id, maxStockLevels.locationId))
    .where(and(...where))
    .orderBy(desc(sql`${stockLevels.onHand} - ${maxStockLevels.maxQty}`))
    .limit(limit);
  return rows.map((row) => ({
    productId: String(row.productId),
    productName: row.productName,
    variantId: row.variantId ? String(row.variantId) : null,
    variantName: row.variantName ?? null,
    locationId: String(row.locationId),
    locationName: row.locationName,
    onHand: Number(row.onHand),
    maxQty: Number(row.maxQty),
    excess: round6(Number(row.onHand) - Number(row.maxQty)),
  }));
}

export interface OverstockAlertView {
  id: string;
  productId: string;
  productName: string;
  variantId: string | null;
  locationId: string;
  locationName: string;
  day: string;
  onHand: number;
  maxQty: number;
  movementKind: string;
  status: "open" | "seen";
}

export async function listOverstockAlerts(query: { status?: "open" | "seen" | "any" | null; limit?: number | null }, viewer: { scope: LocationScope }): Promise<OverstockAlertView[]> {
  const where: Array<SQL | undefined> = [];
  const status = query.status ?? "open";
  if (status !== "any") where.push(eq(overstockAlerts.status, status));
  if (viewer.scope.locationIds !== null) {
    if (viewer.scope.locationIds.length === 0) return [];
    where.push(inArray(overstockAlerts.locationId, [...viewer.scope.locationIds]));
  }
  const limit = Math.min(Math.max(Math.trunc(Number(query.limit ?? 100)), 1), 500);
  const rows = await db
    .select({ alert: overstockAlerts, productName: products.name, locationName: locations.name })
    .from(overstockAlerts)
    .innerJoin(products, eq(products._id, overstockAlerts.productId))
    .innerJoin(locations, eq(locations._id, overstockAlerts.locationId))
    .where(and(...where))
    .orderBy(desc(overstockAlerts.createdAt))
    .limit(limit);
  return rows.map(({ alert, productName, locationName }) => ({
    id: String(alert._id),
    productId: String(alert.productId),
    productName,
    variantId: alert.variantId ? String(alert.variantId) : null,
    locationId: String(alert.locationId),
    locationName,
    day: alert.day,
    onHand: Number(alert.onHand),
    maxQty: Number(alert.maxQty),
    movementKind: alert.movementKind,
    status: alert.status,
  }));
}

export async function markOverstockAlertSeen(alertId: string, viewer: { userId: string; scope: LocationScope }): Promise<OverstockAlertView[]> {
  if (!isValidId(alertId)) throw new NotFoundError("Alert not found");
  const [alert] = await db.select({ id: overstockAlerts._id, locationId: overstockAlerts.locationId }).from(overstockAlerts).where(eq(overstockAlerts._id, alertId.toLowerCase())).limit(1);
  if (!alert || !canAccessLocation(viewer.scope, String(alert.locationId))) throw new NotFoundError("Alert not found");
  await db.update(overstockAlerts).set({ status: "seen", seenAt: new Date(), seenBy: viewer.userId, updatedAt: new Date() }).where(eq(overstockAlerts._id, String(alert.id)));
  return listOverstockAlerts({ status: "open" }, viewer);
}

/**
 * After a stock movement commits (the ledger's aftermath): each receipt or transfer-in line that left its level above the
 * item's maximum raises the day's alert. Best-effort: returns how many were raised, and never throws.
 */
export async function overstockAfter(lines: readonly AppliedStockLine[]): Promise<number> {
  try {
    const inbound = lines.filter((line) => line.qty > 0 && ALERTING_KINDS.has(line.kind));
    if (inbound.length === 0) return 0;
    const maxRows = await db
      .select()
      .from(maxStockLevels)
      .where(and(inArray(maxStockLevels.productId, [...new Set(inbound.map((line) => line.productId))]), inArray(maxStockLevels.locationId, [...new Set(inbound.map((line) => line.locationId))])));
    if (maxRows.length === 0) return 0;
    if (!(await maxStockOn())) return 0;
    const maxOf = new Map(maxRows.map((row) => [`${row.productId}|${row.variantId ?? ""}|${row.locationId}`, Number(row.maxQty)]));
    const settings = await getSettingsLean();
    const day = businessDay(new Date(), resolveTimeZone(settings.general?.timezone));
    let raised = 0;
    for (const line of inbound) {
      const maxQty = maxOf.get(`${line.productId}|${line.variantId ?? ""}|${line.locationId}`);
      if (maxQty === undefined || !(line.qtyAfter > maxQty)) continue;
      const inserted = await db
        .insert(overstockAlerts)
        .values({ _id: newId(), productId: line.productId, variantId: line.variantId, locationId: line.locationId, day, onHand: line.qtyAfter, maxQty, movementKind: line.kind, movementId: line.movementId })
        .onConflictDoNothing({ target: [overstockAlerts.productId, overstockAlerts.variantId, overstockAlerts.locationId, overstockAlerts.day] })
        .returning({ id: overstockAlerts._id });
      if (inserted.length > 0) raised += 1;
    }
    return raised;
  } catch (error) {
    console.error("Failed to raise the overstock alert of a stock movement:", error);
    return 0;
  }
}
