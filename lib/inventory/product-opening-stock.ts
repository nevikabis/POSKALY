import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { accountingContextOf } from "@/lib/accounting/accounting-context";
import { getClosedThrough } from "@/lib/accounting/journal";
import { postOpeningStockSafely } from "@/lib/accounting/post-events";
import { AuthorizationError, NotFoundError, ValidationError } from "@/lib/api/errors";
import { canAccessLocation, type LocationScope } from "@/lib/access/scope";
import { hasPermission } from "@/lib/access/permissions";
import { audit } from "@/lib/audit";
import { isValidQuantity } from "@/lib/catalog/unit-rules";
import { businessDay, dayStart, isDay } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { canApproveStock, type InventoryActor, type InventoryViewer } from "@/lib/inventory/inventory-actor";
import { HAS_HISTORY, hasHistory, itemAt, levelsFor, openingWritten } from "@/lib/inventory/opening-stock";
import type {
  ProductOpeningContext,
  ProductOpeningLineInput,
  ProductOpeningSlot,
  ProductOpeningStockInput,
  ProductOpeningSummary,
} from "@/lib/inventory/product-opening-input";
import { applyStockMovements } from "@/lib/inventory/stock-ledger";
import { batchDatesProblem, batchNumberOf, settleBatchDates } from "@/lib/inventory/batch-number";
import { activeStockLocationRows, idOf, inScope, readStockProducts, type StockProductRow } from "@/lib/inventory/stock-db";
import { isKnownCost, roundCost, roundQuantity } from "@/lib/inventory/stock-math";
import type { StockLedgerResult, StockLineInput } from "@/lib/inventory/stock-types";
import { db } from "@/lib/pg/client";
import { locations, stockLevels } from "@/lib/pg/schema";
import { inStockTransaction, type Tx } from "@/lib/pg/transaction";
import { resolveItemCost } from "@/lib/products/item-cost";
import { productTracksStock } from "@/lib/products/stock-policy";
import { normalizeInventorySettings } from "@/lib/settings/sections/inventory";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * Opening stock typed on the product screen (lib/inventory/product-opening-input.ts):
 * the CSV import's rules for one product. `opening` movements through the
 * ledger, under an `opening:<key>:` key so the CSV's journal posts it
 * (Dr inventory / Cr opening balance equity, per branch), refused at a branch
 * where the item already has stock history, and dated "as of" a business day
 * that is neither in the future nor in a closed period.
 *
 * Who may: `inventory.adjust`, and with "another person approves" on, only
 * someone who may approve (no one approves opening stock).
 */

type ProductRow = StockProductRow;

/** The branches that hold stock and are on, in the viewer's scope, in the order they were made (Mongo's natural order). */
async function scopedStockBranches(scope: LocationScope) {
  return db
    .select({ _id: locations._id })
    .from(locations)
    .where(and(sql`${locations.isActive}`, sql`${locations.stocksInventory}`, inScope(scope, locations._id)))
    .orderBy(asc(locations.createdAt), asc(locations._id));
}

/** May this person give opening stock at all? Read from the session, never the body. */
export function mayGiveOpeningStock(viewer: Pick<InventoryViewer, "permissions">, separateApprover: boolean): boolean {
  if (!hasPermission(viewer.permissions, "inventory.adjust")) return false;
  return !separateApprover || canApproveStock(viewer);
}

async function assertMayGiveOpeningStock(actor: InventoryActor): Promise<void> {
  if (!hasPermission(actor.permissions, "inventory.adjust")) {
    throw new AuthorizationError("Opening stock needs the permission to adjust stock");
  }
  const { separateApprover } = normalizeInventorySettings((await getSettingsLean()).inventory);
  if (!mayGiveOpeningStock(actor, separateApprover)) {
    throw new AuthorizationError("Opening stock is given by someone who can approve stock changes: Settings → Inventory asks for another person to approve");
  }
}

/** The branches and dates the product screen offers, or null when this viewer may not give opening stock. */
export async function productOpeningContext(viewer: InventoryViewer): Promise<ProductOpeningContext | null> {
  const settings = await getSettingsLean();
  if (!mayGiveOpeningStock(viewer, normalizeInventorySettings(settings.inventory).separateApprover)) return null;
  const { timezone } = accountingContextOf(settings);
  const [branches, closedThrough] = await Promise.all([activeStockLocationRows(inScope(viewer.scope, locations._id)), getClosedThrough()]);
  if (branches.length === 0) return null;
  return {
    branches: branches.map((branch) => ({ _id: branch._id, name: branch.name, isDefault: branch.isDefault === true })),
    today: businessDay(new Date(), timezone),
    closedThrough: closedThrough ? businessDay(closedThrough, timezone) : null,
  };
}

/** Each item of the product at each of the viewer's stock-holding branches, open while it has no stock history there. */
export async function productOpeningSlots(
  product: { _id: unknown; variants?: ReadonlyArray<{ _id: unknown }> },
  scope: LocationScope,
): Promise<ProductOpeningSlot[]> {
  const branches = await scopedStockBranches(scope);
  if (branches.length === 0) return [];
  const levels = await db
    .select({
      productId: stockLevels.productId,
      variantId: stockLevels.variantId,
      locationId: stockLevels.locationId,
      onHand: stockLevels.onHand,
      lastMovementAt: stockLevels.lastMovementAt,
    })
    .from(stockLevels)
    .where(and(eq(stockLevels.productId, idOf(product._id)), inArray(stockLevels.locationId, branches.map((branch) => branch._id))));
  const moved = new Set(levels.filter(hasHistory).map((level) => itemAt(level)));
  const variants = product.variants?.length ? product.variants.map((variant) => String(variant._id)) : [null];
  return branches.flatMap((branch) =>
    variants.map((variantId) => {
      const locationId = branch._id;
      return { locationId, variantId, open: !moved.has(itemAt({ productId: idOf(product._id), variantId, locationId })) };
    }),
  );
}

/**
 * The instant an "as of" day stands for: now for today, the start of an
 * earlier business day otherwise. Never in the future, never in a closed period.
 */
export async function openingInstant(asOf: string | undefined, timezone: string, field: string, now = new Date()): Promise<Date> {
  const today = businessDay(now, timezone);
  const day = asOf ?? today;
  if (!isDay(day)) throw new ValidationError({ [field]: ["Choose a date"] });
  if (day > today) throw new ValidationError({ [field]: ["A date in the future cannot be used"] });
  const at = day === today ? now : dayStart(day, timezone);
  const closedThrough = await getClosedThrough({ fresh: true });
  if (closedThrough && at.getTime() <= closedThrough.getTime()) {
    throw new ValidationError({ [field]: [`The books are closed through ${businessDay(closedThrough, timezone)}: choose a later date`] });
  }
  return at;
}

interface CheckedLine {
  ledger: StockLineInput;
  qty: number;
  unitCost?: number;
}

/**
 * Checks every line against the product as the transaction reads it. Errors
 * are keyed `<field>.lines.<index>` so the screen puts each under its row.
 */
async function checkLines(
  product: ProductRow,
  lines: readonly ProductOpeningLineInput[],
  actor: InventoryActor,
  field: string,
  tx: Tx,
): Promise<CheckedLine[]> {
  if (!productTracksStock(product)) {
    throw new ValidationError({ [field]: ["This product does not hold stock: turn Track quantity on to give it opening stock"] });
  }
  const variants = product.variants;
  const locationIds = [...new Set(lines.map((line) => line.locationId).filter((id) => isValidId(id)).map(idOf))];
  const branches = locationIds.length
    ? await tx
        .select({ _id: locations._id, name: locations.name })
        .from(locations)
        .where(and(inArray(locations._id, locationIds), sql`${locations.isActive}`, sql`${locations.stocksInventory}`))
    : [];
  const branchById = new Map(branches.map((location) => [location._id, location]));
  const places = product.unit?.decimals ?? 0;

  const errors: Record<string, string[]> = {};
  const seen = new Map<string, number>();
  const checked: CheckedLine[] = [];
  lines.forEach((line, index) => {
    const fail = (message: string) => {
      errors[`${field}.lines.${index}`] = [message];
    };
    let variant: (typeof variants)[number] | undefined;
    if (variants.length > 0) {
      variant =
        line.variantId != null
          ? variants.find((entry) => entry._id === idOf(line.variantId))
          : line.variantIndex !== undefined
            ? variants[line.variantIndex]
            : undefined;
      if (!variant) return fail("Choose one of this product's variants");
    } else if (line.variantId != null || line.variantIndex !== undefined) {
      return fail("This product has no variants");
    }
    const branch = branchById.get(idOf(line.locationId));
    if (!branch) return fail("Choose a branch that holds stock");
    if (!canAccessLocation(actor.scope, line.locationId)) return fail("You do not work at this branch");
    if (!isValidQuantity(line.qty, places)) {
      return fail(places === 0 ? "This product is counted in whole units" : `This unit allows up to ${places} decimals`);
    }
    // A cost only someone who may see costs typed; otherwise the item's own.
    const typed = actor.canViewCost && isKnownCost(line.unitCost) ? roundCost(line.unitCost) : undefined;
    const unitCost = typed ?? resolveItemCost({ product, variant });
    // A made day alone gives the expiry through the product's shelf life.
    const dates = settleBatchDates(line, product.shelfLifeDays);
    const batch = batchNumberOf(line.batch, dates.expiry);
    if (product.trackBatches === true && !batch) return fail("This item is kept by batch: add its batch number or expiry date");
    const datesProblem = product.trackBatches === true ? batchDatesProblem(dates) : null;
    if (datesProblem) return fail(datesProblem);
    const key = `${variant?._id ?? ""}|${line.locationId}|${product.trackBatches === true ? batch : ""}`;
    if (seen.has(key)) return fail(`The same item and branch are on line ${(seen.get(key) ?? 0) + 1} already`);
    seen.set(key, index);
    const qty = roundQuantity(line.qty);
    checked.push({
      qty,
      ...(unitCost !== undefined ? { unitCost } : {}),
      ledger: {
        productId: product._id,
        variantId: variant ? variant._id : null,
        locationId: idOf(line.locationId),
        qty,
        kind: "opening",
        ...(unitCost !== undefined ? { unitCost } : {}),
        ref: `p${index}`,
        ...(product.trackBatches === true ? { batches: [{ number: batch, expiry: dates.expiry, manufactured: dates.manufactured, qty }] } : {}),
      },
    });
  });
  if (Object.keys(errors).length > 0) throw new ValidationError(errors);
  return checked;
}

export interface ProductOpeningRun {
  /** The transaction runner `write` needs: the ledger's, which rides out contention (lib/pg/transaction.ts). */
  transaction: typeof inStockTransaction;
  /** Writes the opening stock inside the caller's transaction (the product's own, on a create). */
  write: (tx: Tx, productId: string) => Promise<void>;
  /** Alerts, the journal and the audit entry, once the transaction committed. */
  afterCommit: () => Promise<ProductOpeningSummary | null>;
}

/**
 * Prepares a product's opening stock: the permission and the date are checked
 * now, the lines inside the transaction `write` runs in. `requestKey` makes a
 * retry of the same request a replay; without one each call is its own.
 */
export async function prepareProductOpening(
  input: ProductOpeningStockInput,
  actor: InventoryActor,
  options: { field: string; requestKey?: string },
): Promise<ProductOpeningRun> {
  await assertMayGiveOpeningStock(actor);
  const { timezone } = accountingContextOf(await getSettingsLean());
  const at = await openingInstant(input.asOf, timezone, `${options.field}.asOf`);
  // Fixed for every attempt of the transaction: a retried attempt writes under the same key.
  const nonce = options.requestKey ?? randomUUID();
  let outcome: { key: string; productId: string; name: string; result: StockLedgerResult; checked: CheckedLine[] } | null = null;

  return {
    transaction: inStockTransaction,
    async write(tx, productId) {
      const key = createHash("sha256").update(`${productId}:${actor.userId}:${nonce}`).digest("hex").slice(0, 32);
      const product = isValidId(productId) ? (await readStockProducts(tx, { ids: [productId] })).get(idOf(productId)) : undefined;
      if (!product) throw new NotFoundError("Product");
      const checked = await checkLines(product, input.lines, actor, options.field, tx);
      // A retry of a request that already wrote: the ledger answers it, the history is its own.
      const replaying = await openingWritten(key, tx);
      if (!replaying) {
        const levels = await levelsFor(
          checked.map((line) => ({ productId: line.ledger.productId, variantId: line.ledger.variantId, locationId: line.ledger.locationId })),
          tx,
        );
        const errors: Record<string, string[]> = {};
        checked.forEach((line) => {
          const level = levels.get(itemAt(line.ledger));
          if (level && hasHistory(level)) errors[`${options.field}.lines.${Number(line.ledger.ref!.slice(1))}`] = [HAS_HISTORY];
        });
        if (Object.keys(errors).length > 0) throw new ValidationError(errors);
      }
      const result = await applyStockMovements(
        checked.map((line) => line.ledger),
        {
          key: `opening:${key}:0`,
          actor: { userId: actor.userId, name: actor.name },
          source: { kind: "opening_import", id: productId, number: product.name.slice(0, 60) },
          reason: "Opening stock",
          at,
          tx,
        },
      );
      outcome = { key, productId, name: product.name, result, checked };
    },

    async afterCommit() {
      if (!outcome) return null;
      const { key, productId, name, result, checked } = outcome;
      await result.afterCommit();
      const units = roundQuantity(checked.reduce((sum, line) => sum + line.qty, 0));
      const value = Math.round(checked.reduce((sum, line) => sum + (line.unitCost !== undefined ? line.qty * line.unitCost : 0), 0) * 100) / 100;
      const unknownCost = checked.filter((line) => line.unitCost === undefined).length;
      if (!result.replayed) {
        // accounting: opening_stock
        await postOpeningStockSafely(key);
        await audit(actor.audit, {
          action: "CREATE",
          resource: "inventory",
          resourceId: productId,
          resourceName: name,
          changes: {
            summary: `Opening stock for ${name}: ${checked.length} ${checked.length === 1 ? "line" : "lines"}, ${units} units, as of ${businessDay(at, timezone)}`,
            after: { lines: checked.length, units, value, asOf: businessDay(at, timezone) },
          },
        });
      }
      return {
        rows: checked.length,
        units,
        ...(actor.canViewCost ? { value } : {}),
        unknownCost,
        replayed: result.replayed,
      };
    },
  };
}

/** Opening stock for a product that already exists (its edit page), in its own transaction. */
export async function openProductStock(
  productId: string,
  input: ProductOpeningStockInput,
  actor: InventoryActor,
  options: { requestKey?: string } = {},
): Promise<ProductOpeningSummary> {
  if (!isValidId(productId)) throw new NotFoundError("Product");
  const run = await prepareProductOpening(input, actor, { field: "openingStock", requestKey: options.requestKey });
  await run.transaction("inventory.opening.product", (tx) => run.write(tx, productId));
  return (await run.afterCommit())!;
}
