import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, stockLevels } from "@/lib/pg/schema";
import { AuthorizationError, NotFoundError, ValidationError } from "../api/errors";
import { hasPermission } from "../access/permissions";
import { isValidId } from "../ids";
import type { InventoryActor } from "../inventory/inventory-actor";
import { createTransfer } from "../inventory/transfers";
import { loadProducts } from "../products/product-record";
import { productTracksStock } from "../products/stock-policy";
import { purchasableRowsOf, type PurchasableItemRow } from "../purchasing/purchasable-items";
import { sizeMatrixOf, type MatrixOption } from "./size-scale";

/**
 * BT T2 Fashion (D-766): a style as its size grid, for buying it by size ratio (Purchasing → Orders) and sending it out to
 * the branches (Inventory → Distribute by size).
 *
 * A style is an active stock product whose variants make a grid (fashion/size-scale.ts `sizeMatrixOf`): every variant has
 * a size and no two share a cell. Its read carries every active stock-holding branch's on hand and available (on hand −
 * reserved) per variant: figures only, as the till's stock elsewhere (G2), whoever asks. For a purchase it carries the
 * order form's own rows of each variant (unit, cost, tax group, packs; `purchasing.create`).
 *
 * A distribution is a draft (or ready) transfer from one branch to each other branch given pieces, made with the
 * transfers' own service: numbered, audited, shipped and received as any other. Each one carries a request key made of
 * the distribution's and its branch, so the same request again makes only what is missing.
 */

export interface StyleBranchStock {
  locationId: string;
  name: string;
  isDefault: boolean;
  /** By variant id: on hand and available (on hand − reserved). A variant with no row has 0 of both. */
  stock: Record<string, { onHand: number; available: number }>;
}

export interface StyleView {
  productId: string;
  name: string;
  sku: string | null;
  sizeName: string;
  rowName: string;
  options: MatrixOption[];
  variants: Array<{ id: string; name: string; sku: string | null; optionValues: Array<{ optionId: string; value: string }> }>;
  branches: StyleBranchStock[];
  /** For a purchase: the order form's row of each variant, at `locationId`. */
  purchasable?: PurchasableItemRow[];
}

const NOT_A_STYLE = "This product is not sold in sizes: give it a Size option and a size on every variant";

async function loadStyle(productId: string) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [product] = await loadProducts([productId.toLowerCase()]);
  if (!product || product.status === "archived") throw new NotFoundError("Product not found");
  if (!productTracksStock(product)) throw new ValidationError({ productId: ["Only an item kept in stock can be bought or sent by size"] });
  const options: MatrixOption[] = (product.options ?? []).map((option) => ({
    _id: String(option._id),
    name: option.name,
    values: option.values.map((value) => ({ _id: String(value._id), value: value.value })),
  }));
  const variants = (product.variants ?? []).map((variant) => ({
    id: String(variant._id),
    name: variant.name,
    sku: variant.sku ?? null,
    optionValues: (variant.optionValues ?? []).map((entry) => ({ optionId: String(entry.optionId), value: entry.value })),
  }));
  const matrix = sizeMatrixOf(options, variants.map((variant) => ({ ...variant, _id: variant.id })));
  if (!matrix) throw new ValidationError({ productId: [NOT_A_STYLE] });
  return { product, options, variants, matrix };
}

/** Every active stock-holding branch, the default first, with the style's stock there. */
async function branchStock(productId: string, variantIds: readonly string[]): Promise<StyleBranchStock[]> {
  const places = await db
    .select({ id: locations._id, name: locations.name, isDefault: locations.isDefault, isActive: locations.isActive, stocksInventory: locations.stocksInventory })
    .from(locations);
  const open = places.filter((place) => place.isActive !== false && place.stocksInventory !== false);
  const levels = open.length
    ? await db
        .select({ locationId: stockLevels.locationId, variantId: stockLevels.variantId, onHand: stockLevels.onHand, reserved: sql<number>`0`.mapWith(Number) })
        .from(stockLevels)
        .where(and(eq(stockLevels.productId, productId), inArray(stockLevels.locationId, open.map((place) => place.id))))
    : [];
  const known = new Set(variantIds);
  return open
    .sort((a, b) => Number(b.isDefault === true) - Number(a.isDefault === true) || a.name.localeCompare(b.name))
    .map((place) => {
      const stock: StyleBranchStock["stock"] = {};
      for (const level of levels) {
        if (String(level.locationId) !== String(place.id) || !level.variantId || !known.has(String(level.variantId))) continue;
        const onHand = Number(level.onHand) || 0;
        stock[String(level.variantId)] = { onHand, available: onHand - (Number(level.reserved) || 0) };
      }
      return { locationId: String(place.id), name: place.name, isDefault: place.isDefault === true, stock };
    });
}

/** A style's grid and every branch's stock of it; with `forPurchase`, the order form's rows at `locationId`. */
export async function readStyle(
  productId: string,
  options: { locationId?: string | null; forPurchase?: boolean },
  viewer: { scope: { locationIds: readonly string[] | null }; permissions: readonly string[] },
): Promise<StyleView> {
  const { product, options: styleOptions, variants, matrix } = await loadStyle(productId);
  const id = String(product._id);
  const view: StyleView = {
    productId: id,
    name: product.name,
    sku: product.sku ?? null,
    sizeName: matrix.sizeName,
    rowName: matrix.rowName,
    options: styleOptions,
    variants,
    branches: await branchStock(id, variants.map((variant) => variant.id)),
  };
  if (options.forPurchase) {
    if (!hasPermission(viewer.permissions, "purchasing.create")) throw new AuthorizationError("You cannot create purchase orders");
    const locationId = options.locationId && (viewer.scope.locationIds === null || viewer.scope.locationIds.includes(options.locationId)) ? options.locationId : undefined;
    view.purchasable = await purchasableRowsOf(
      variants.map((variant) => ({ productId: id, variantId: variant.id })),
      [product],
      locationId,
    );
  }
  return view;
}

export interface DistributionInput {
  productId: string;
  fromLocationId: string;
  /** Each branch's pieces of the style's variants. */
  branches: ReadonlyArray<{ locationId: string; lines: ReadonlyArray<{ variantId: string; quantity: number }> }>;
  status?: "draft" | "ready_to_ship";
  note?: string;
}

export interface DistributionResult {
  transfers: Array<{ id: string; number: string; toLocationId: string; status: string; pieces: number }>;
}

/**
 * Sends a style out: one transfer from `fromLocationId` to each branch given pieces. Refused whole before any is made:
 * a branch twice or the source itself, a variant not of the style or twice for a branch, a quantity not a whole number
 * above 0, or more of a variant than the source has available. `requestKey` (the caller's idempotency key) makes a retry
 * safe: each branch's transfer is found by its own key.
 */
export async function distributeStyle(input: DistributionInput, actor: InventoryActor, requestKey: string | null): Promise<DistributionResult> {
  const { product, variants } = await loadStyle(input.productId);
  const id = String(product._id);
  const from = input.fromLocationId.toLowerCase();
  const names = new Map(variants.map((variant) => [variant.id, variant.name]));
  const errors: Record<string, string[]> = {};
  const seen = new Set<string>();
  const wanted = new Map<string, number>();
  const given = input.branches.filter((branch) => branch.lines.some((line) => line.quantity > 0));
  if (given.length === 0) errors.branches = ["Give at least one branch some pieces"];
  given.forEach((branch, index) => {
    const to = branch.locationId.toLowerCase();
    if (to === from) (errors[`branches.${index}.locationId`] ??= []).push("A branch cannot send to itself");
    if (seen.has(to)) (errors[`branches.${index}.locationId`] ??= []).push("This branch is listed twice");
    seen.add(to);
    const lines = new Set<string>();
    branch.lines.forEach((line, at) => {
      const variantId = line.variantId.toLowerCase();
      const field = `branches.${index}.lines.${at}`;
      if (!names.has(variantId)) (errors[`${field}.variantId`] ??= []).push("Not a size of this style");
      if (lines.has(variantId)) (errors[`${field}.variantId`] ??= []).push("This size is listed twice for the branch");
      lines.add(variantId);
      if (!Number.isInteger(line.quantity) || line.quantity < 0) (errors[`${field}.quantity`] ??= []).push("Whole pieces, 0 or more");
      else wanted.set(variantId, (wanted.get(variantId) ?? 0) + line.quantity);
    });
  });
  if (Object.keys(errors).length) throw new ValidationError(errors);

  const source = (await branchStock(id, [...names.keys()])).find((branch) => branch.locationId === from);
  if (!source) throw new ValidationError({ fromLocationId: ["Send from an active branch that holds stock"] });
  const short = [...wanted.entries()].filter(([variantId, quantity]) => quantity > (source.stock[variantId]?.available ?? 0));
  if (short.length) {
    throw new ValidationError({
      branches: short.map(([variantId, quantity]) => `${names.get(variantId)}: ${quantity} to send, ${Math.max(0, source.stock[variantId]?.available ?? 0)} available at ${source.name}`),
    });
  }

  const transfers: DistributionResult["transfers"] = [];
  for (const branch of given) {
    const items = branch.lines.filter((line) => line.quantity > 0).map((line) => ({ productId: id, variantId: line.variantId.toLowerCase(), quantity: line.quantity }));
    const made = await createTransfer(
      {
        fromLocationId: from,
        toLocationId: branch.locationId.toLowerCase(),
        items,
        status: input.status ?? "draft",
        reference: `Size distribution: ${product.name}`.slice(0, 120),
        ...(input.note?.trim() ? { note: input.note.trim() } : {}),
        ...(requestKey ? { requestKey: `${requestKey.slice(0, 170)}:${branch.locationId.toLowerCase()}` } : {}),
      },
      actor,
    );
    transfers.push({
      id: made.id,
      number: made.number,
      toLocationId: branch.locationId.toLowerCase(),
      status: made.status,
      pieces: items.reduce((total, item) => total + item.quantity, 0),
    });
  }
  return { transfers };
}
