import { and, asc, eq, ilike, inArray, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { MAX_SUPPLIER_ITEM_BREAKS, products, productVariants, supplierItems, suppliers, type SupplierBreakJson } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { listResult, type ListResult } from "@/lib/api/list-query";
import { likeContains } from "@/lib/api/validate";
import { audit, type AuditContext } from "@/lib/audit";
import { isValidId } from "@/lib/ids";

/**
 * CG3 W2-T4 (G6.1, G6.8): the supplier catalogue: what a supplier sells us. Each item names a product (or one variant),
 * the supplier's SKU, their pack ("Box of 12"), the unit cost in their currency with price breaks, the least they sell
 * (MOQ), the lead time in days (the supplier's own `lead_days` when the item has none) and whether they are the preferred
 * supplier for the product (one at most per product and variant). Read with `suppliers.view` (costs only with
 * `products.view_cost`), written with `suppliers.edit`. The purchase order line picker and the reorder suggestions read
 * `purchaseLineHints` and `preferredSupplierItemOf`.
 *
 * An item is removed by turning it off (`is_active` false): what was bought from them stays readable. A removed item is
 * never preferred.
 */

export interface SupplierItemActor {
  audit: AuditContext;
  /** The staff member writing; null for the owner without a staff row. */
  userId: string | null;
}

export interface SupplierItemView {
  id: string;
  supplierId: string;
  productId: string;
  productName: string;
  sku: string | null;
  variantId: string | null;
  variantName: string | null;
  supplierSku: string | null;
  packQty: number;
  packLabel: string | null;
  /** Null without `products.view_cost`. */
  cost: number | null;
  /** The supplier's currency for this item; null: the business's own. */
  currency: string | null;
  /** Price breaks, ascending by `minQty`; empty without `products.view_cost`. */
  breaks: SupplierBreakJson[];
  minOrderQty: number | null;
  /** The item's own lead time; null: the supplier's default. */
  leadDays: number | null;
  /** What applies: the item's own, else the supplier's default; null when neither is set. */
  effectiveLeadDays: number | null;
  leadIsDefault: boolean;
  isPreferred: boolean;
  lastBoughtAt: string | null;
}

export interface SupplierItemInput {
  productId: string;
  variantId?: string | null;
  supplierSku?: string | null;
  packQty?: number | null;
  packLabel?: string | null;
  cost?: number | null;
  currency?: string | null;
  breaks?: Array<{ minQty: number; cost: number }>;
  minOrderQty?: number | null;
  leadDays?: number | null;
  isPreferred?: boolean;
}

function problem(field: string, message: string): never {
  throw new ValidationError({ [field]: [message] });
}

function idOf(value: unknown): string | null {
  if (value === null || value === undefined || value === "") return null;
  const id = String(value).trim().toLowerCase();
  return isValidId(id) ? id : "invalid";
}

const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));
const iso = (value: Date | string | null | undefined): string | null => (value ? new Date(value).toISOString() : null);

/**
 * The unit cost for a quantity: the highest price break the quantity reaches, else the item's base cost. `qty` is in the
 * item's own units (a line of 2 boxes of 12 is 24).
 */
export function supplierCostFor(item: { cost: number; breaks: ReadonlyArray<{ minQty: number; cost: number }> }, qty: number): number {
  let best: { minQty: number; cost: number } | null = null;
  for (const entry of item.breaks) {
    if (qty + 1e-9 >= entry.minQty && (!best || entry.minQty > best.minQty)) best = entry;
  }
  return best ? best.cost : item.cost;
}

type Row = {
  item: typeof supplierItems.$inferSelect;
  productName: string;
  sku: string | null;
  variantName: string | null;
  supplierLeadDays: number | null;
};

function viewOf(row: Row, canViewCost: boolean): SupplierItemView {
  const own = row.item.leadDays ?? null;
  return {
    id: row.item._id,
    supplierId: row.item.supplierId,
    productId: row.item.productId,
    productName: row.productName,
    sku: row.sku,
    variantId: row.item.variantId ?? null,
    variantName: row.variantName,
    supplierSku: row.item.supplierSku ?? null,
    packQty: Number(row.item.packQty),
    packLabel: row.item.packLabel ?? null,
    cost: canViewCost ? Number(row.item.cost) : null,
    currency: row.item.currency ?? null,
    breaks: canViewCost ? (row.item.breaks ?? []) : [],
    minOrderQty: num(row.item.minOrderQty),
    leadDays: own,
    effectiveLeadDays: own ?? row.supplierLeadDays,
    leadIsDefault: own === null && row.supplierLeadDays !== null,
    isPreferred: row.item.isPreferred,
    lastBoughtAt: iso(row.item.lastBoughtAt),
  };
}

const selection = {
  item: supplierItems,
  productName: products.name,
  sku: products.sku,
  variantName: productVariants.name,
  supplierLeadDays: suppliers.leadDays,
};

function baseQuery(executor: Executor) {
  return executor
    .select(selection)
    .from(supplierItems)
    .innerJoin(products, eq(products._id, supplierItems.productId))
    .innerJoin(suppliers, eq(suppliers._id, supplierItems.supplierId))
    .leftJoin(productVariants, eq(productVariants._id, supplierItems.variantId));
}

// ---------------------------------------------------------------------------------------------- reads

/** A supplier's catalogue (the active items), by product name. */
export async function listSupplierItems(
  supplierId: string,
  query: { search?: string; preferredOnly?: boolean; page: number; limit: number; canViewCost: boolean },
): Promise<ListResult<SupplierItemView>> {
  const id = idOf(supplierId);
  if (!id || id === "invalid") throw new NotFoundError("Supplier");
  const conditions: Array<SQL | undefined> = [eq(supplierItems.supplierId, id), eq(supplierItems.isActive, true)];
  if (query.preferredOnly) conditions.push(eq(supplierItems.isPreferred, true));
  if (query.search?.trim()) {
    const like = likeContains(query.search.trim());
    conditions.push(or(ilike(products.name, like), ilike(products.sku, like), ilike(supplierItems.supplierSku, like)));
  }
  const where = and(...conditions);
  const [rows, [total]] = await Promise.all([
    baseQuery(db).where(where).orderBy(asc(products.name), asc(supplierItems._id)).limit(query.limit).offset((query.page - 1) * query.limit),
    db
      .select({ n: sql<number>`count(*)::int` })
      .from(supplierItems)
      .innerJoin(products, eq(products._id, supplierItems.productId))
      .where(where),
  ]);
  if (rows.length === 0 && query.page === 1) {
    const [supplier] = await db.select({ id: suppliers._id }).from(suppliers).where(eq(suppliers._id, id)).limit(1);
    if (!supplier) throw new NotFoundError("Supplier");
  }
  return listResult(rows.map((row) => viewOf(row, query.canViewCost)), query.page, query.limit, Number(total?.n ?? 0));
}

async function readItem(id: string, canViewCost: boolean, executor: Executor = db): Promise<SupplierItemView> {
  const [row] = await baseQuery(executor).where(eq(supplierItems._id, id)).limit(1);
  if (!row) throw new NotFoundError("Supplier item");
  return viewOf(row, canViewCost);
}

/** The product's preferred supplier item (the PO picker's default supplier, the reorder suggestions' lead time); null: none. */
export async function preferredSupplierItemOf(productId: string, variantId: string | null, executor: Executor = db): Promise<SupplierItemView | null> {
  const id = idOf(productId);
  if (!id || id === "invalid") return null;
  const variant = idOf(variantId);
  const [row] = await baseQuery(executor)
    .where(and(eq(supplierItems.productId, id), eq(supplierItems.isPreferred, true), eq(supplierItems.isActive, true), variant && variant !== "invalid" ? eq(supplierItems.variantId, variant) : undefined))
    .orderBy(asc(supplierItems._id))
    .limit(1);
  return row ? viewOf(row, true) : null;
}

export interface PurchaseLineHint {
  productId: string;
  variantId: string | null;
  /** In this supplier's catalogue; false: the picker lists it under "Not in the supplier's catalogue". */
  inCatalogue: boolean;
  supplierSku: string | null;
  packQty: number | null;
  packLabel: string | null;
  /** The unit cost for the quantity (price breaks applied), in the supplier's currency; null when not in the catalogue or without `products.view_cost`. */
  unitCost: number | null;
  currency: string | null;
  minOrderQty: number | null;
  /** The quantity is under the supplier's minimum: the form warns, and asks once on save. */
  belowMinimum: boolean;
  /** The pack hint: whole packs the quantity makes ("= 2 boxes"), or null when it is not a whole number of packs or the pack is one unit. */
  packs: number | null;
  effectiveLeadDays: number | null;
  isPreferred: boolean;
}

/**
 * What the PO line picker shows and fills for lines on a supplier's purchase order: their SKU, pack, the cost for the line's
 * quantity (a price break when one fits), the minimum and lead time. A line outside the catalogue answers `inCatalogue`
 * false and nothing else.
 */
export async function purchaseLineHints(
  supplierId: string,
  lines: ReadonlyArray<{ productId: string; variantId?: string | null; qty?: number | null }>,
  options: { canViewCost: boolean },
): Promise<PurchaseLineHint[]> {
  const id = idOf(supplierId);
  if (!id || id === "invalid") throw new NotFoundError("Supplier");
  if (lines.length > 500) problem("lines", "At most 500 lines at once");
  const productIds = [...new Set(lines.map((line) => idOf(line.productId)).filter((value): value is string => Boolean(value) && value !== "invalid"))];
  const rows = productIds.length
    ? await baseQuery(db).where(and(eq(supplierItems.supplierId, id), eq(supplierItems.isActive, true), inArray(supplierItems.productId, productIds)))
    : [];
  return lines.map((line) => {
    const productId = idOf(line.productId) ?? "";
    const variantId = idOf(line.variantId);
    // A variant's own item first, else the product's.
    const row = rows.find((entry) => entry.item.productId === productId && (entry.item.variantId ?? null) === (variantId && variantId !== "invalid" ? variantId : null)) ?? rows.find((entry) => entry.item.productId === productId && entry.item.variantId === null);
    if (!row) {
      return { productId, variantId: variantId && variantId !== "invalid" ? variantId : null, inCatalogue: false, supplierSku: null, packQty: null, packLabel: null, unitCost: null, currency: null, minOrderQty: null, belowMinimum: false, packs: null, effectiveLeadDays: null, isPreferred: false };
    }
    const view = viewOf(row, options.canViewCost);
    const qty = line.qty === undefined || line.qty === null ? null : Number(line.qty);
    const packs = qty !== null && view.packQty > 1 && Math.abs(qty / view.packQty - Math.round(qty / view.packQty)) < 1e-9 ? Math.round(qty / view.packQty) : null;
    return {
      productId,
      variantId: view.variantId,
      inCatalogue: true,
      supplierSku: view.supplierSku,
      packQty: view.packQty,
      packLabel: view.packLabel,
      unitCost: options.canViewCost ? supplierCostFor({ cost: Number(row.item.cost), breaks: row.item.breaks ?? [] }, qty ?? 1) : null,
      currency: view.currency,
      minOrderQty: view.minOrderQty,
      belowMinimum: qty !== null && view.minOrderQty !== null && qty + 1e-9 < view.minOrderQty,
      packs,
      effectiveLeadDays: view.effectiveLeadDays,
      isPreferred: view.isPreferred,
    };
  });
}

// ---------------------------------------------------------------------------------------------- writes

interface CheckedItem {
  productId: string;
  variantId: string | null;
  supplierSku: string | null;
  packQty: number;
  packLabel: string | null;
  cost: number;
  currency: string | null;
  breaks: SupplierBreakJson[];
  minOrderQty: number | null;
  leadDays: number | null;
  isPreferred: boolean;
}

async function checkedItem(executor: Executor, input: SupplierItemInput): Promise<CheckedItem> {
  const productId = idOf(input?.productId);
  if (!productId || productId === "invalid") problem("productId", "Choose a product");
  const [product] = await executor.select({ id: products._id, name: products.name, kind: products.kind }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product) problem("productId", "Choose a product");
  if (product.kind === "gift_card" || product.kind === "combo") problem("productId", `${product.name} is not bought from a supplier`);
  const variantId = idOf(input.variantId);
  if (variantId === "invalid") problem("variantId", `Not a variant of ${product.name}`);
  if (variantId) {
    const [variant] = await executor.select({ id: productVariants._id }).from(productVariants).where(and(eq(productVariants._id, variantId), eq(productVariants.productId, productId))).limit(1);
    if (!variant) problem("variantId", `Not a variant of ${product.name}`);
  }
  const supplierSku = typeof input.supplierSku === "string" && input.supplierSku.trim() ? input.supplierSku.trim() : null;
  if (supplierSku && supplierSku.length > 80) problem("supplierSku", "A supplier SKU takes at most 80 characters");
  const packQty = input.packQty === null || input.packQty === undefined ? 1 : Number(input.packQty);
  if (!(Number.isFinite(packQty) && packQty > 0 && packQty < 1e9)) problem("packQty", "A pack holds more than 0 units");
  const packLabel = typeof input.packLabel === "string" && input.packLabel.trim() ? input.packLabel.trim() : null;
  if (packLabel && packLabel.length > 40) problem("packLabel", "A pack's name takes at most 40 characters");
  const cost = input.cost === null || input.cost === undefined ? 0 : Number(input.cost);
  if (!(Number.isFinite(cost) && cost >= 0 && cost < 1e15)) problem("cost", "Enter a cost of 0 or more");
  const currency = input.currency ? String(input.currency).trim().toUpperCase() : null;
  if (currency !== null && !/^[A-Z]{3}$/.test(currency)) problem("currency", "Choose a currency");
  const rawBreaks = input.breaks ?? [];
  if (!Array.isArray(rawBreaks) || rawBreaks.length > MAX_SUPPLIER_ITEM_BREAKS) problem("breaks", `An item holds at most ${MAX_SUPPLIER_ITEM_BREAKS} price breaks`);
  const seen = new Set<number>();
  const breaks = rawBreaks
    .map((entry, index) => {
      const minQty = Number(entry?.minQty);
      const breakCost = Number(entry?.cost);
      if (!(Number.isFinite(minQty) && minQty > 0 && minQty < 1e12)) problem(`breaks.${index}.minQty`, "A break starts above 0");
      if (!(Number.isFinite(breakCost) && breakCost >= 0 && breakCost < 1e15)) problem(`breaks.${index}.cost`, "Enter a cost of 0 or more");
      if (seen.has(minQty)) problem(`breaks.${index}.minQty`, "Two breaks start at the same quantity");
      seen.add(minQty);
      return { minQty, cost: breakCost };
    })
    .sort((a, b) => a.minQty - b.minQty);
  const minOrderQty = input.minOrderQty === null || input.minOrderQty === undefined ? null : Number(input.minOrderQty);
  if (minOrderQty !== null && !(Number.isFinite(minOrderQty) && minOrderQty > 0 && minOrderQty < 1e12)) problem("minOrderQty", "A minimum is more than 0, or empty");
  const leadDays = input.leadDays === null || input.leadDays === undefined ? null : Number(input.leadDays);
  if (leadDays !== null && !(Number.isInteger(leadDays) && leadDays >= 0 && leadDays <= 3650)) problem("leadDays", "Lead time is 0 to 3650 days, or empty");
  return { productId, variantId: variantId ?? null, supplierSku, packQty, packLabel, cost, currency, breaks, minOrderQty, leadDays, isPreferred: input.isPreferred === true };
}

async function assertSupplier(executor: Executor, supplierId: string): Promise<{ name: string }> {
  const [supplier] = await executor.select({ name: suppliers.name, isActive: suppliers.isActive }).from(suppliers).where(eq(suppliers._id, supplierId)).limit(1);
  if (!supplier) throw new NotFoundError("Supplier");
  if (!supplier.isActive) throw new ConflictError("An archived supplier's catalogue is not changed", { supplierItemRefusal: "supplier_archived" });
  return supplier;
}

/** Makes this item the preferred one for its product (and variant): the others lose it. Returns the supplier they lost it from. */
async function takePreferred(tx: Executor, itemId: string, item: { productId: string; variantId: string | null }): Promise<string | null> {
  const others = await tx
    .select({ id: supplierItems._id, supplierName: suppliers.name })
    .from(supplierItems)
    .innerJoin(suppliers, eq(suppliers._id, supplierItems.supplierId))
    .where(and(eq(supplierItems.productId, item.productId), item.variantId ? eq(supplierItems.variantId, item.variantId) : sql`${supplierItems.variantId} is null`, eq(supplierItems.isPreferred, true), ne(supplierItems._id, itemId)));
  if (others.length) await tx.update(supplierItems).set({ isPreferred: false }).where(inArray(supplierItems._id, others.map((other) => other.id)));
  return others[0]?.supplierName ?? null;
}

/** Adds a product to a supplier's catalogue. 409 `already_listed` when it is there. */
export async function addSupplierItem(supplierId: string, input: SupplierItemInput, actor: SupplierItemActor, options: { canViewCost: boolean }): Promise<SupplierItemView & { replacedPreferred: string | null }> {
  const sid = idOf(supplierId);
  if (!sid || sid === "invalid") throw new NotFoundError("Supplier");
  const { id, replaced } = await withTransaction("supplier-items.add", async (tx) => {
    const supplier = await assertSupplier(tx, sid);
    const item = await checkedItem(tx, input);
    const clash = await tx
      .select({ id: supplierItems._id })
      .from(supplierItems)
      .where(and(eq(supplierItems.supplierId, sid), eq(supplierItems.productId, item.productId), item.variantId ? eq(supplierItems.variantId, item.variantId) : sql`${supplierItems.variantId} is null`, eq(supplierItems.isActive, true)))
      .limit(1);
    if (clash.length) throw new ConflictError("This product is already in the supplier's catalogue", { supplierItemRefusal: "already_listed", supplierItemId: clash[0]!.id });
    const [row] = await tx
      .insert(supplierItems)
      .values({ ...item, supplierId: sid, isPreferred: false, createdBy: actor.userId, updatedBy: actor.userId })
      .returning({ id: supplierItems._id });
    const replacedName = item.isPreferred ? await takePreferred(tx, row!.id, item) : null;
    if (item.isPreferred) await tx.update(supplierItems).set({ isPreferred: true }).where(eq(supplierItems._id, row!.id));
    await audit(
      actor.audit,
      { action: "CREATE", resource: "supplierItem", resourceId: row!.id, resourceName: supplier.name, changes: { summary: `Product added to ${supplier.name}'s catalogue`, after: { productId: item.productId, variantId: item.variantId, supplierSku: item.supplierSku } } },
      { tx },
    );
    return { id: row!.id, replaced: replacedName };
  });
  return { ...(await readItem(id, options.canViewCost)), replacedPreferred: replaced };
}

/** Saves an item whole (not its product or variant). */
export async function updateSupplierItem(itemId: string, input: Omit<SupplierItemInput, "productId" | "variantId">, actor: SupplierItemActor, options: { canViewCost: boolean }): Promise<SupplierItemView & { replacedPreferred: string | null }> {
  const id = idOf(itemId);
  if (!id || id === "invalid") throw new NotFoundError("Supplier item");
  const replaced = await withTransaction("supplier-items.update", async (tx) => {
    const [row] = await tx.select().from(supplierItems).where(eq(supplierItems._id, id)).limit(1).for("update");
    if (!row || !row.isActive) throw new NotFoundError("Supplier item");
    const supplier = await assertSupplier(tx, row.supplierId);
    const item = await checkedItem(tx, { ...input, productId: row.productId, variantId: row.variantId });
    const takes = item.isPreferred && !row.isPreferred;
    const replacedName = takes ? await takePreferred(tx, id, item) : null;
    await tx
      .update(supplierItems)
      .set({ supplierSku: item.supplierSku, packQty: item.packQty, packLabel: item.packLabel, cost: item.cost, currency: item.currency, breaks: item.breaks, minOrderQty: item.minOrderQty, leadDays: item.leadDays, isPreferred: item.isPreferred, updatedBy: actor.userId })
      .where(eq(supplierItems._id, id));
    await audit(
      actor.audit,
      {
        action: "UPDATE",
        resource: "supplierItem",
        resourceId: id,
        resourceName: supplier.name,
        changes: {
          summary: `${supplier.name}'s catalogue entry saved`,
          before: { supplierSku: row.supplierSku, packQty: Number(row.packQty), cost: Number(row.cost), minOrderQty: num(row.minOrderQty), leadDays: row.leadDays, isPreferred: row.isPreferred },
          after: { supplierSku: item.supplierSku, packQty: item.packQty, cost: item.cost, minOrderQty: item.minOrderQty, leadDays: item.leadDays, isPreferred: item.isPreferred },
        },
      },
      { tx },
    );
    return replacedName;
  });
  return { ...(await readItem(id, options.canViewCost)), replacedPreferred: replaced };
}

/** Takes the supplier's preferred mark for the product (moving it names the supplier that held it) or gives it up. */
export async function setSupplierItemPreferred(itemId: string, input: { preferred: boolean }, actor: SupplierItemActor, options: { canViewCost: boolean }): Promise<SupplierItemView & { replacedPreferred: string | null }> {
  const id = idOf(itemId);
  if (!id || id === "invalid") throw new NotFoundError("Supplier item");
  const replaced = await withTransaction("supplier-items.preferred", async (tx) => {
    const [row] = await tx.select().from(supplierItems).where(eq(supplierItems._id, id)).limit(1).for("update");
    if (!row || !row.isActive) throw new NotFoundError("Supplier item");
    const supplier = await assertSupplier(tx, row.supplierId);
    if (row.isPreferred === input.preferred) return null;
    const replacedName = input.preferred ? await takePreferred(tx, id, { productId: row.productId, variantId: row.variantId ?? null }) : null;
    await tx.update(supplierItems).set({ isPreferred: input.preferred, updatedBy: actor.userId }).where(eq(supplierItems._id, id));
    await audit(
      actor.audit,
      { action: "UPDATE", resource: "supplierItem", resourceId: id, resourceName: supplier.name, changes: { summary: `${supplier.name} ${input.preferred ? "made" : "no longer"} the preferred supplier`, after: { isPreferred: input.preferred } } },
      { tx },
    );
    return replacedName;
  });
  return { ...(await readItem(id, options.canViewCost)), replacedPreferred: replaced };
}

/** Takes an item out of the catalogue (kept, not offered; never preferred). */
export async function removeSupplierItem(itemId: string, actor: SupplierItemActor): Promise<{ removed: true }> {
  const id = idOf(itemId);
  if (!id || id === "invalid") throw new NotFoundError("Supplier item");
  await withTransaction("supplier-items.remove", async (tx) => {
    const [row] = await tx.select().from(supplierItems).where(eq(supplierItems._id, id)).limit(1).for("update");
    if (!row) throw new NotFoundError("Supplier item");
    if (!row.isActive) return;
    const supplier = await assertSupplier(tx, row.supplierId);
    await tx.update(supplierItems).set({ isActive: false, isPreferred: false, updatedBy: actor.userId }).where(eq(supplierItems._id, id));
    await audit(
      actor.audit,
      { action: "DELETE", resource: "supplierItem", resourceId: id, resourceName: supplier.name, changes: { summary: `Product taken out of ${supplier.name}'s catalogue`, before: { productId: row.productId, variantId: row.variantId } } },
      { tx },
    );
  });
  return { removed: true };
}
