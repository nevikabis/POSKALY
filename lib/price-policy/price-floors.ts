import { and, asc, eq, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, priceFloors, products } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { seatCovers, type ApprovalNeed, type TillSeat } from "@/lib/access/role-limits";
import { hasPermission } from "@/lib/access/permissions";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { audit, type AuditContext } from "@/lib/audit";
import { isValidId, newId } from "@/lib/ids";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { tradeAllowsBelowFloor } from "@/lib/hardware/trade-floor-policy";
import { BELOW_FLOOR_PERMISSION, breachMessage, floorsAt, linesBelowFloor, type FloorBreach, type FloorLine } from "./price-rules";

/**
 * BT A shared (D-774; 00-shared "Price floor ও bulk price change"): a product's minimum sale price, every branch's or one
 * branch's, held while Settings → POS "Price floor" is on (hardware and auto parts start with it on):
 *
 *   the till's sale     `priceFloorNeeds` adds an approval need to create-sale's: a seat without `pos.below_floor` asks a
 *                       colleague who holds it (their PIN, or a remote approval), written on the sale (`approvalNote`) and in
 *                       the Activity log as every till approval is. An offline replay already happened: nothing is asked.
 *   a quotation, an     `assertDocumentFloor` after the server's quote: refused (400) for a member without `pos.below_floor`;
 *   order               allowed for one who holds it, and audited (APPROVAL on the document).
 *   wave 2's screens    `checkPriceFloor` (`POST /api/v1/price-policy/floors/check`) says which lines are under before sending.
 *
 * A floor is changed by voiding the old row and adding the new one; clearing it voids it. Reads always answer; a save while
 * the switch is off is refused.
 */

export const PRICE_FLOOR_OFF_MESSAGE = "The price floor is switched off in Settings → POS";

export async function priceFloorOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizePosSettings((settings as { pos?: unknown }).pos).priceFloor === true;
}

export interface PriceFloorView {
  id: string;
  /** Null: every branch. */
  locationId: string | null;
  locationName: string | null;
  minPrice: number;
  note: string | null;
  setAt: string;
}

export interface ProductFloorsView {
  productId: string;
  productName: string;
  price: number;
  floors: PriceFloorView[];
}

export interface PriceFloorActor {
  userId: string | null;
  audit: AuditContext;
}

async function productOf(productId: string, executor: Executor = db) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [row] = await executor.select({ id: products._id, name: products.name, price: products.price }).from(products).where(eq(products._id, productId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Product not found");
  return { id: String(row.id), name: row.name, price: Number(row.price) };
}

/** A product's active floors, the every-branch one first. */
export async function readFloors(productId: string): Promise<ProductFloorsView> {
  const product = await productOf(productId);
  const rows = await db
    .select({ id: priceFloors._id, locationId: priceFloors.locationId, locationName: locations.name, minPrice: priceFloors.minPrice, note: priceFloors.note, setAt: priceFloors.createdAt })
    .from(priceFloors)
    .leftJoin(locations, eq(locations._id, priceFloors.locationId))
    .where(and(eq(priceFloors.productId, product.id), eq(priceFloors.status, "active")))
    .orderBy(asc(priceFloors.locationId), asc(priceFloors.createdAt));
  const floors = rows
    .map((row) => ({
      id: String(row.id),
      locationId: row.locationId ? String(row.locationId) : null,
      locationName: row.locationName ?? null,
      minPrice: Number(row.minPrice),
      note: row.note ?? null,
      setAt: new Date(row.setAt).toISOString(),
    }))
    .sort((a, b) => (a.locationId === null ? -1 : b.locationId === null ? 1 : 0));
  return { productId: product.id, productName: product.name, price: product.price, floors };
}

export interface PriceFloorInput {
  /** Null: every branch. */
  locationId?: string | null;
  /** Null: clears the floor (its row voided). */
  minPrice: number | null;
  note?: string | null;
}

/** Sets (or clears) a product's floor for every branch or one; the old row voided, the change audited. */
export async function saveFloor(productId: string, input: PriceFloorInput, actor: PriceFloorActor): Promise<ProductFloorsView> {
  if (!(await priceFloorOn())) throw new ValidationError(PRICE_FLOOR_OFF_MESSAGE);
  const product = await productOf(productId);
  const errors: Record<string, string[]> = {};
  let locationId: string | null = null;
  if (input.locationId) {
    if (!isValidId(input.locationId)) (errors.locationId ??= []).push("Unknown branch");
    else {
      const [branch] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, input.locationId.toLowerCase())).limit(1);
      if (!branch) (errors.locationId ??= []).push("Unknown branch");
      else locationId = String(branch.id);
    }
  }
  const minPrice = input.minPrice === null || input.minPrice === undefined ? null : Number(input.minPrice);
  if (minPrice !== null && (!Number.isFinite(minPrice) || minPrice < 0 || minPrice > 1_000_000_000_000)) (errors.minPrice ??= []).push("A price of 0 or more");
  const note = typeof input.note === "string" ? input.note.trim() || null : null;
  if (note && note.length > 200) (errors.note ??= []).push("At most 200 characters");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  await withTransaction("priceFloor.save", async (tx) => {
    const where = and(eq(priceFloors.productId, product.id), eq(priceFloors.status, "active"), locationId ? eq(priceFloors.locationId, locationId) : isNull(priceFloors.locationId));
    const [before] = await tx.select({ minPrice: priceFloors.minPrice }).from(priceFloors).where(where).limit(1).for("update");
    const now = new Date();
    await tx.update(priceFloors).set({ status: "void", voidedBy: actor.userId, updatedAt: now }).where(where);
    if (minPrice !== null) {
      await tx.insert(priceFloors).values({ _id: newId(), productId: product.id, locationId, minPrice: Number(minPrice.toFixed(4)), note, status: "active", setBy: actor.userId, createdAt: now, updatedAt: now });
    }
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "product",
        resourceId: product.id,
        resourceName: product.name,
        changes: {
          before: { minPrice: before ? Number(before.minPrice) : null, locationId },
          after: { minPrice, locationId },
          fields: ["minPrice"],
          summary: minPrice === null ? `Cleared the minimum price of ${product.name}` : `Set the minimum price of ${product.name} to ${minPrice}`,
        },
      },
      { tx },
    );
  });
  return readFloors(product.id);
}

/** Each product's floor at a branch (its branch floor over the every-branch one). */
export async function floorsFor(productIds: readonly string[], locationId: string | null, executor: Executor = db): Promise<Map<string, number>> {
  const ids = [...new Set(productIds.filter((id) => isValidId(id)).map((id) => id.toLowerCase()))];
  if (ids.length === 0) return new Map();
  const rows = await executor
    .select({ productId: priceFloors.productId, locationId: priceFloors.locationId, minPrice: priceFloors.minPrice })
    .from(priceFloors)
    .where(and(inArray(priceFloors.productId, ids), eq(priceFloors.status, "active"), locationId ? or(isNull(priceFloors.locationId), eq(priceFloors.locationId, locationId)) : isNull(priceFloors.locationId)));
  return floorsAt(
    rows.map((row) => ({ productId: String(row.productId), locationId: row.locationId ? String(row.locationId) : null, minPrice: Number(row.minPrice) })),
    locationId,
  );
}

export interface FloorCheckLine {
  productId: string;
  qty: number;
  unitPrice: number;
  lineDiscount?: number;
  name?: string;
}

/** Which lines sell under their floor at a branch; `on` false (and none) while the switch is off. */
export async function checkPriceFloor(input: { locationId?: string | null; lines: readonly FloorCheckLine[] }): Promise<{ on: boolean; breaches: FloorBreach[] }> {
  if (!(await priceFloorOn())) return { on: false, breaches: [] };
  const locationId = input.locationId && isValidId(input.locationId) ? input.locationId.toLowerCase() : null;
  const floors = await floorsFor(input.lines.map((line) => line.productId), locationId);
  if (floors.size === 0) return { on: true, breaches: [] };
  const lines: FloorLine[] = input.lines.map((line, index) => ({
    index,
    productId: line.productId.toLowerCase(),
    name: line.name ?? line.productId,
    qty: Number(line.qty),
    unitPrice: Number(line.unitPrice),
    lineDiscount: Number(line.lineDiscount ?? 0),
  }));
  return { on: true, breaches: linesBelowFloor(lines, floors) };
}

/** A till sale's line as create-sale holds it (`SoldLine`), the parts this check reads. */
export interface SoldLineForFloor {
  cartIndex: number;
  item: { productId: string; name: string };
  price: number;
  qty: number;
  lineDiscount?: { type: "percent" | "amount"; value: number; amount?: number } | null;
  combo?: unknown;
}

/** A sold line's own discount in money (its stored amount, else worked out from its type). */
function discountOf(line: SoldLineForFloor): number {
  const discount = line.lineDiscount;
  if (!discount) return 0;
  if (typeof discount.amount === "number" && Number.isFinite(discount.amount)) return discount.amount;
  return discount.type === "percent" ? (line.price * line.qty * Number(discount.value)) / 100 : Number(discount.value) || 0;
}

/**
 * create-sale's one call (its step 5b): the approval need for lines under their floor, none while the switch is off, for
 * an offline replay (the goods left) or when the seat holds `pos.below_floor`. A combo's parts are priced by the combo.
 */
export async function priceFloorNeeds(seat: TillSeat, sold: readonly SoldLineForFloor[], options: { locationId: string; offlineReplay: boolean; on?: boolean; customerId?: string | null }): Promise<ApprovalNeed[]> {
  if (options.offlineReplay || sold.length === 0) return [];
  // The sale writer passes the switch from the settings it already read (`on`); other callers let it be read here.
  if (!(options.on ?? (await priceFloorOn()))) return [];
  const lines = sold.filter((line) => !line.combo);
  const floors = await floorsFor(lines.map((line) => line.item.productId), options.locationId);
  if (floors.size === 0) return [];
  const breaches = linesBelowFloor(
    lines.map((line) => ({ index: line.cartIndex, productId: line.item.productId, name: line.item.name, qty: line.qty, unitPrice: line.price, lineDiscount: discountOf(line) })),
    floors,
  );
  if (breaches.length === 0 || seatCovers(seat, { permission: BELOW_FLOOR_PERMISSION })) return [];
  // BT HP2 (D-750): a customer whose trade type the shop lets buy below the floor (`trade_floor_policies` `allow`).
  if ((await tradeAllowsBelowFloor(options.customerId)).allowed) return [];
  return [{ action: "price_change", permission: BELOW_FLOOR_PERMISSION, overLimit: false, status: 403, message: breachMessage(breaches) }];
}

/** A quotation's or an order's line and the server's quote of it, the parts this check reads. */
export interface DocumentLineForFloor {
  productId: string;
  qty: number;
  packUnitId?: string | null;
}
export interface QuotedLineForFloor {
  unitPrice: number;
  lineDiscount: { type: "percent" | "amount"; value: number } | null;
  combo: unknown;
}

/**
 * A quotation's or a sales order's one call, after the server's quote: lines under their floor are refused for a member
 * without `pos.below_floor`, and audited (APPROVAL on the document) for one who holds it. A line in a pack or a combo is
 * left to its own price rules. Nothing while the switch is off.
 */
export async function assertDocumentFloor(input: {
  document: "quotation" | "salesOrder";
  locationId: string;
  lines: readonly DocumentLineForFloor[];
  quoted: readonly QuotedLineForFloor[];
  names?: ReadonlyMap<string, string>;
  actor: { permissions: readonly string[]; audit: AuditContext };
  /** BT HP2 (D-750): the document's customer, whose trade type may allow it below the floor. */
  customerId?: string | null;
}): Promise<FloorBreach[]> {
  if (!(await priceFloorOn())) return [];
  const lines: FloorLine[] = [];
  input.lines.forEach((line, index) => {
    const quote = input.quoted[index];
    if (!quote || quote.combo || line.packUnitId) return;
    const gross = Number(quote.unitPrice) * Number(line.qty);
    const discount = !quote.lineDiscount ? 0 : quote.lineDiscount.type === "percent" ? (gross * Number(quote.lineDiscount.value)) / 100 : Number(quote.lineDiscount.value);
    const productId = String(line.productId).toLowerCase();
    lines.push({ index, productId, name: input.names?.get(productId) ?? productId, qty: Number(line.qty), unitPrice: Number(quote.unitPrice), lineDiscount: discount });
  });
  const floors = await floorsFor(lines.map((line) => line.productId), input.locationId);
  let breaches = linesBelowFloor(lines, floors);
  if (breaches.length === 0) return [];
  if (!input.names) {
    const named = await db.select({ id: products._id, name: products.name }).from(products).where(inArray(products._id, breaches.map((each) => each.productId)));
    const byId = new Map(named.map((row) => [String(row.id), row.name]));
    breaches = breaches.map((each) => ({ ...each, name: byId.get(each.productId) ?? each.name }));
  }
  const trade = await tradeAllowsBelowFloor(input.customerId);
  if (!trade.allowed && !hasPermission(input.actor.permissions, BELOW_FLOOR_PERMISSION)) {
    throw new ValidationError({ lines: [`${breachMessage(breaches)}. A manager who may sell below the minimum price can save it.`] });
  }
  await audit(input.actor.audit, {
    action: "APPROVAL",
    resource: input.document,
    changes: { summary: `Priced below the minimum${trade.allowed ? ` (the customer's trade type ${trade.tradeType} allows it)` : ""}: ${breachMessage(breaches)}` },
    metadata: { belowFloor: breaches, ...(trade.allowed ? { tradeType: trade.tradeType } : {}) },
  });
  return breaches;
}
