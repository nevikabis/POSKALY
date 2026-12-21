import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, products, productVariants, rfidGateEvents, rfidTags, stockLevels, type RfidGateOutcome, type RfidTagStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { AuthorizationError, ConflictError, NotFoundError, ValidationError } from "../api/errors";
import { isValidId, newId } from "../ids";
import type { InventoryActor, InventoryViewer } from "../inventory/inventory-actor";
import { addCountItems, getStockCount, setCountedQuantities } from "../inventory/counts";
import { normalizeInventorySettings } from "../settings/sections/inventory";
import { getSettingsLean } from "../settings/settings-store";

/**
 * BT T3 Fashion (D-767; 00-shared-foundations.md "RFID bulk count ও exit alert"): RFID, a shared feature (Settings →
 * Inventory "RFID"; a fashion shop starts with it on).
 *
 * - A tag is one piece's: its EPC (hex, upper case, 8 to 64 digits) registered to an item (a product, or one of its
 *   variants) at a branch, in stock until the till deactivates it at the sale (sold) or someone voids it (cut off, lost).
 *   An EPC is the business's once; a sold or void tag may be registered again (a tag reused).
 * - A read is what a handheld or a portal saw at a branch: every EPC once (a tag read many times counts once), mapped to
 *   its item. Beside the branch's stock on hand: the tags of the branch in stock read and not read (missing), tags of
 *   another branch or sold or void read here, and EPCs never registered. A read may go into an open stock count: each
 *   item with tags at the branch counted at the tags read.
 * - The exit gate: each EPC read at the door is an event; a tag still in stock leaving is an alert, a sold one is fine.
 *
 * Reads answer always; a write while the switch is off is refused ("switched off in Settings → Inventory"). The stock
 * itself is never moved here: the count, the sale and the transfer move it, as always.
 */

export const RFID_OFF_MESSAGE = "RFID is switched off in Settings → Inventory";
export const MAX_EPCS = 5000;

export async function rfidOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).rfid;
}

async function assertRfidOn(): Promise<void> {
  if (!(await rfidOn())) throw new ValidationError(RFID_OFF_MESSAGE);
}

/** An EPC as it is kept: hex digits only (spaces, dashes and colons dropped), upper case, 8 to 64 of them; else null. */
export function normalizeEpc(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const epc = raw.replace(/[\s:-]/g, "").toUpperCase();
  return /^[0-9A-F]{8,64}$/.test(epc) ? epc : null;
}

/** EPCs as read: each once, in the order first read; the ones that are no EPC apart. */
export function uniqueEpcs(raw: readonly unknown[]): { epcs: string[]; invalid: string[]; duplicates: number } {
  const seen = new Set<string>();
  const invalid: string[] = [];
  let duplicates = 0;
  for (const value of raw) {
    const epc = normalizeEpc(value);
    if (!epc) {
      if (typeof value === "string" && value.trim()) invalid.push(value.trim().slice(0, 80));
      continue;
    }
    if (seen.has(epc)) duplicates += 1;
    else seen.add(epc);
  }
  return { epcs: [...seen], invalid, duplicates };
}

function checkSize(raw: readonly unknown[]) {
  if (raw.length > MAX_EPCS) throw new ValidationError({ epcs: [`At most ${MAX_EPCS} reads at once`] });
}

async function stockBranch(locationId: string, viewer: Pick<InventoryViewer, "scope">) {
  if (!isValidId(locationId)) throw new NotFoundError("Branch not found");
  const id = locationId.toLowerCase();
  const [place] = await db.select({ id: locations._id, name: locations.name, isActive: locations.isActive, stocksInventory: locations.stocksInventory }).from(locations).where(eq(locations._id, id)).limit(1);
  if (!place || place.isActive === false || place.stocksInventory === false) throw new NotFoundError("Branch not found");
  if (!(viewer.scope.locationIds === null || viewer.scope.locationIds.includes(id))) throw new AuthorizationError("You can only work with a branch you work at");
  return place;
}

type ItemName = { productId: string; variantId: string | null; name: string; sku: string | null };

async function itemNames(items: ReadonlyArray<{ productId: string; variantId: string | null }>): Promise<Map<string, ItemName>> {
  const productIds = [...new Set(items.map((item) => item.productId))];
  const variantIds = [...new Set(items.map((item) => item.variantId).filter((id): id is string => Boolean(id)))];
  const [productRows, variantRows] = await Promise.all([
    productIds.length ? db.select({ id: products._id, name: products.name, sku: products.sku }).from(products).where(inArray(products._id, productIds)) : [],
    variantIds.length ? db.select({ id: productVariants._id, name: productVariants.name, sku: productVariants.sku }).from(productVariants).where(inArray(productVariants._id, variantIds)) : [],
  ]);
  const productById = new Map(productRows.map((row) => [String(row.id), row]));
  const variantById = new Map(variantRows.map((row) => [String(row.id), row]));
  return new Map(
    items.map((item) => {
      const product = productById.get(item.productId);
      const variant = item.variantId ? variantById.get(item.variantId) : undefined;
      return [
        keyOf(item),
        { productId: item.productId, variantId: item.variantId, name: [product?.name ?? "", variant?.name].filter(Boolean).join(" · "), sku: variant?.sku ?? product?.sku ?? null },
      ];
    }),
  );
}

const keyOf = (item: { productId: string; variantId: string | null }) => `${item.productId}|${item.variantId ?? ""}`;

export interface RegisterTagsInput {
  locationId: string;
  productId: string;
  variantId?: string | null;
  epcs: string[];
}

/**
 * Registers tags on pieces of one item at a branch (encoding at receiving). Refused whole: an item that is not a stock
 * product (or a variant not its own, or none for a product with variants), an EPC that is no EPC, or one in stock on
 * another piece (409, its EPCs named). One already this item's in stock here is skipped; a sold or void one is reused.
 */
export async function registerTags(input: RegisterTagsInput, actor: InventoryActor): Promise<{ registered: number; skipped: number; reused: number }> {
  await assertRfidOn();
  checkSize(input.epcs);
  const place = await stockBranch(input.locationId, actor);
  if (!isValidId(input.productId)) throw new ValidationError({ productId: ["Unknown product"] });
  const productId = input.productId.toLowerCase();
  const variantId = input.variantId ? input.variantId.toLowerCase() : null;
  const [product] = await db.select({ id: products._id, kind: products.kind, status: products.status }).from(products).where(eq(products._id, productId)).limit(1);
  if (!product || product.status === "archived" || product.kind !== "stock") throw new ValidationError({ productId: ["Only an item kept in stock is tagged"] });
  const variants = await db.select({ id: productVariants._id }).from(productVariants).where(eq(productVariants.productId, productId));
  if (variants.length > 0 && !variants.some((variant) => String(variant.id) === variantId)) throw new ValidationError({ variantId: ["Choose the size and colour the tags are on"] });
  if (variants.length === 0 && variantId) throw new ValidationError({ variantId: ["This product has no variants"] });

  const { epcs, invalid } = uniqueEpcs(input.epcs);
  if (invalid.length) throw new ValidationError({ epcs: [`Not an EPC: ${invalid.slice(0, 5).join(", ")}`] });
  if (epcs.length === 0) throw new ValidationError({ epcs: ["Read or type at least one tag"] });

  return withTransaction("rfid.register", async (tx) => {
    const existing = await tx.select().from(rfidTags).where(inArray(rfidTags.epc, epcs));
    const byEpc = new Map(existing.map((tag) => [tag.epc, tag]));
    const taken = existing.filter((tag) => tag.status === "in_stock" && (tag.productId !== productId || (tag.variantId ?? null) !== variantId || tag.locationId !== place.id));
    if (taken.length) throw new ConflictError(`In stock on another piece: ${taken.slice(0, 5).map((tag) => tag.epc).join(", ")}${taken.length > 5 ? ` and ${taken.length - 5} more` : ""}`);
    const now = new Date();
    let registered = 0;
    let skipped = 0;
    let reused = 0;
    const fresh = [];
    for (const epc of epcs) {
      const tag = byEpc.get(epc);
      if (!tag) {
        fresh.push({ _id: newId(), epc, productId, variantId, locationId: place.id, status: "in_stock" as RfidTagStatus, createdAt: now, updatedAt: now });
        registered += 1;
      } else if (tag.status === "in_stock") {
        skipped += 1;
      } else {
        await tx.update(rfidTags).set({ productId, variantId, locationId: place.id, status: "in_stock", saleId: null, soldAt: null, updatedAt: now }).where(eq(rfidTags._id, tag._id));
        reused += 1;
      }
    }
    if (fresh.length) await tx.insert(rfidTags).values(fresh);
    return { registered, skipped, reused };
  });
}

export interface TagRow {
  epc: string;
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  locationId: string;
  status: RfidTagStatus;
  soldAt: string | null;
  lastSeenAt: string | null;
}

/** A branch's tags (or an item's), newest first, at most 500; and how many each item has in stock there. */
export async function listTags(
  query: { locationId?: string | null; productId?: string | null; status?: RfidTagStatus | null; limit?: number | null },
  viewer: Pick<InventoryViewer, "scope">,
): Promise<{ items: TagRow[]; inStockByItem: Array<{ productId: string; variantId: string | null; name: string; tags: number }> }> {
  const locationId = query.locationId ? (await stockBranch(query.locationId, viewer)).id : null;
  const scope = viewer.scope.locationIds;
  const where = and(
    locationId ? eq(rfidTags.locationId, locationId) : scope === null ? undefined : scope.length ? inArray(rfidTags.locationId, [...scope]) : sql`false`,
    query.productId && isValidId(query.productId) ? eq(rfidTags.productId, query.productId.toLowerCase()) : undefined,
    query.status ? eq(rfidTags.status, query.status) : undefined,
  );
  const limit = Math.min(Math.max(query.limit ?? 200, 1), 500);
  const [rows, counts] = await Promise.all([
    db.select().from(rfidTags).where(where).orderBy(desc(rfidTags.updatedAt), desc(rfidTags._id)).limit(limit),
    db
      .select({ productId: rfidTags.productId, variantId: rfidTags.variantId, tags: sql<number>`count(*)::int` })
      .from(rfidTags)
      .where(and(where, eq(rfidTags.status, "in_stock")))
      .groupBy(rfidTags.productId, rfidTags.variantId),
  ]);
  const names = await itemNames([...rows, ...counts].map((row) => ({ productId: String(row.productId), variantId: row.variantId ? String(row.variantId) : null })));
  return {
    items: rows.map((tag) => {
      const name = names.get(keyOf({ productId: tag.productId, variantId: tag.variantId ?? null }));
      return {
        epc: tag.epc,
        productId: tag.productId,
        variantId: tag.variantId ?? null,
        name: name?.name ?? "",
        sku: name?.sku ?? null,
        locationId: tag.locationId,
        status: tag.status,
        soldAt: tag.soldAt ? tag.soldAt.toISOString() : null,
        lastSeenAt: tag.lastSeenAt ? tag.lastSeenAt.toISOString() : null,
      };
    }),
    inStockByItem: counts
      .map((row) => ({ productId: String(row.productId), variantId: row.variantId ? String(row.variantId) : null, name: names.get(keyOf({ productId: String(row.productId), variantId: row.variantId ? String(row.variantId) : null }))?.name ?? "", tags: Number(row.tags) }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  };
}

export interface ReadLine {
  productId: string;
  variantId: string | null;
  name: string;
  sku: string | null;
  /** The branch's stock on hand of the item. */
  onHand: number;
  /** Its tags registered in stock at the branch. */
  tagged: number;
  /** Of those, read. */
  read: number;
  /** Tagged and not read (the first 50). */
  missing: string[];
}

export interface ReadResult {
  location: { id: string; name: string };
  /** EPCs once each. */
  reads: number;
  duplicates: number;
  lines: ReadLine[];
  /** Read here but registered at another branch, sold or void. */
  elsewhere: Array<{ epc: string; name: string; status: RfidTagStatus; locationId: string }>;
  /** Never registered (the first 200), and how many in all. */
  unknown: string[];
  unknownCount: number;
  invalid: string[];
}

/**
 * A bulk read at a branch, set against what the branch has: each item with a tag in stock here or read here. Every tag
 * read is "seen" now. Nothing moves; `applyReadToCount` puts the figures in an open count.
 */
export async function readAtBranch(input: { locationId: string; epcs: string[] }, viewer: InventoryViewer): Promise<ReadResult> {
  checkSize(input.epcs);
  const place = await stockBranch(input.locationId, viewer);
  const { epcs, invalid, duplicates } = uniqueEpcs(input.epcs);
  const [read, here] = await Promise.all([
    epcs.length ? db.select().from(rfidTags).where(inArray(rfidTags.epc, epcs)) : [],
    db.select().from(rfidTags).where(and(eq(rfidTags.locationId, place.id), eq(rfidTags.status, "in_stock"))),
  ]);
  const readSet = new Set(read.map((tag) => tag.epc));
  if (read.length && (await rfidOn())) {
    await db.update(rfidTags).set({ lastSeenAt: new Date() }).where(inArray(rfidTags.epc, read.map((tag) => tag.epc)));
  }
  const lines = new Map<string, { productId: string; variantId: string | null; tagged: number; read: number; missing: string[] }>();
  const lineOf = (tag: { productId: string; variantId: string | null }) => {
    const key = keyOf(tag);
    let line = lines.get(key);
    if (!line) lines.set(key, (line = { productId: tag.productId, variantId: tag.variantId, tagged: 0, read: 0, missing: [] }));
    return line;
  };
  for (const tag of here) {
    const line = lineOf({ productId: tag.productId, variantId: tag.variantId ?? null });
    line.tagged += 1;
    if (readSet.has(tag.epc)) line.read += 1;
    else if (line.missing.length < 50) line.missing.push(tag.epc);
  }
  const elsewhereTags = read.filter((tag) => !(tag.locationId === place.id && tag.status === "in_stock"));
  const known = new Set(read.map((tag) => tag.epc));
  const unknown = epcs.filter((epc) => !known.has(epc));
  const productIds = [...new Set([...lines.values()].map((line) => line.productId))];
  const levels = productIds.length
    ? await db
        .select({ productId: stockLevels.productId, variantId: stockLevels.variantId, onHand: stockLevels.onHand })
        .from(stockLevels)
        .where(and(eq(stockLevels.locationId, place.id), inArray(stockLevels.productId, productIds)))
    : [];
  const onHand = new Map(levels.map((level) => [keyOf({ productId: String(level.productId), variantId: level.variantId ? String(level.variantId) : null }), Number(level.onHand) || 0]));
  const names = await itemNames([...[...lines.values()], ...elsewhereTags.map((tag) => ({ productId: tag.productId, variantId: tag.variantId ?? null }))]);
  return {
    location: { id: place.id, name: place.name },
    reads: epcs.length,
    duplicates,
    lines: [...lines.values()]
      .map((line) => ({ ...line, ...names.get(keyOf(line))!, onHand: onHand.get(keyOf(line)) ?? 0 }))
      .map(({ productId, variantId, name, sku, onHand: stock, tagged, read: seen, missing }) => ({ productId, variantId, name, sku, onHand: stock, tagged, read: seen, missing }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    elsewhere: elsewhereTags.map((tag) => ({ epc: tag.epc, name: names.get(keyOf({ productId: tag.productId, variantId: tag.variantId ?? null }))?.name ?? "", status: tag.status, locationId: tag.locationId })),
    unknown: unknown.slice(0, 200),
    unknownCount: unknown.length,
    invalid,
  };
}

/**
 * A read put into an open stock count of its branch: each item with tags in stock there is counted at the tags read
 * (added to the count first when it is not on it). The count is then finished and approved as any.
 */
export async function applyReadToCount(countId: string, input: { epcs: string[] }, actor: InventoryActor): Promise<{ taken: number; result: ReadResult }> {
  await assertRfidOn();
  const count = await getStockCount(countId, actor);
  const result = await readAtBranch({ locationId: count.location.id, epcs: input.epcs }, actor);
  const items = result.lines.filter((line) => line.tagged > 0);
  if (items.length === 0) throw new ValidationError({ epcs: ["No tagged item of this branch was read"] });
  await addCountItems(countId, items.map((line) => ({ productId: line.productId, variantId: line.variantId })), actor);
  await setCountedQuantities(countId, items.map((line) => ({ productId: line.productId, variantId: line.variantId, counted: line.read })), actor);
  return { taken: items.length, result };
}

export interface GateResult {
  alerts: Array<{ epc: string; name: string }>;
  events: Array<{ epc: string; outcome: RfidGateOutcome }>;
}

/** What the exit gate read at a branch: one event per EPC; a tag still in stock (not sold) is an alert. */
export async function gateRead(input: { locationId: string; epcs: string[] }, actor: InventoryActor): Promise<GateResult> {
  await assertRfidOn();
  checkSize(input.epcs);
  const place = await stockBranch(input.locationId, actor);
  const { epcs } = uniqueEpcs(input.epcs);
  if (epcs.length === 0) return { alerts: [], events: [] };
  const tags = await db.select().from(rfidTags).where(inArray(rfidTags.epc, epcs));
  const byEpc = new Map(tags.map((tag) => [tag.epc, tag]));
  const now = new Date();
  const events = epcs.map((epc) => {
    const tag = byEpc.get(epc);
    const outcome: RfidGateOutcome = !tag ? "unknown" : tag.status === "sold" ? "sold" : tag.status === "void" ? "void" : "alert";
    return { _id: newId(), locationId: place.id, epc, tagId: tag?._id ?? null, productId: tag?.productId ?? null, variantId: tag?.variantId ?? null, outcome, readAt: now, createdAt: now, updatedAt: now };
  });
  await db.insert(rfidGateEvents).values(events);
  if (tags.length) await db.update(rfidTags).set({ lastSeenAt: now }).where(inArray(rfidTags.epc, tags.map((tag) => tag.epc)));
  const alerting = events.filter((event) => event.outcome === "alert");
  const names = await itemNames(alerting.map((event) => ({ productId: event.productId!, variantId: event.variantId })));
  return {
    alerts: alerting.map((event) => ({ epc: event.epc, name: names.get(keyOf({ productId: event.productId!, variantId: event.variantId }))?.name ?? "" })),
    events: events.map((event) => ({ epc: event.epc, outcome: event.outcome })),
  };
}

/** The gate's latest events at the viewer's branches (or one), alerts only unless asked; at most 200. */
export async function listGateEvents(
  query: { locationId?: string | null; outcome?: RfidGateOutcome | "all" | null; limit?: number | null },
  viewer: Pick<InventoryViewer, "scope">,
): Promise<{ items: Array<{ epc: string; outcome: RfidGateOutcome; name: string; locationId: string; readAt: string }> }> {
  const locationId = query.locationId ? (await stockBranch(query.locationId, viewer)).id : null;
  const scope = viewer.scope.locationIds;
  const outcome = query.outcome ?? "alert";
  const rows = await db
    .select()
    .from(rfidGateEvents)
    .where(
      and(
        locationId ? eq(rfidGateEvents.locationId, locationId) : scope === null ? undefined : scope.length ? inArray(rfidGateEvents.locationId, [...scope]) : sql`false`,
        outcome === "all" ? undefined : eq(rfidGateEvents.outcome, outcome),
      ),
    )
    .orderBy(desc(rfidGateEvents.readAt), desc(rfidGateEvents._id))
    .limit(Math.min(Math.max(query.limit ?? 100, 1), 200));
  const names = await itemNames(rows.filter((row) => row.productId).map((row) => ({ productId: row.productId!, variantId: row.variantId ?? null })));
  return {
    items: rows.map((row) => ({
      epc: row.epc,
      outcome: row.outcome,
      name: row.productId ? (names.get(keyOf({ productId: row.productId, variantId: row.variantId ?? null }))?.name ?? "") : "",
      locationId: row.locationId,
      readAt: row.readAt.toISOString(),
    })),
  };
}

/** Deactivates tags at the till: each in stock becomes sold (with its sale when given); others are left and named. */
export async function markTagsSold(input: { epcs: string[]; saleId?: string | null }): Promise<{ sold: number; notInStock: string[] }> {
  await assertRfidOn();
  checkSize(input.epcs);
  const { epcs } = uniqueEpcs(input.epcs);
  if (epcs.length === 0) return { sold: 0, notInStock: [] };
  const now = new Date();
  const sold = await db
    .update(rfidTags)
    .set({ status: "sold", saleId: input.saleId && isValidId(input.saleId) ? input.saleId.toLowerCase() : null, soldAt: now, updatedAt: now })
    .where(and(inArray(rfidTags.epc, epcs), eq(rfidTags.status, "in_stock")))
    .returning({ epc: rfidTags.epc });
  const done = new Set(sold.map((row) => row.epc));
  return { sold: sold.length, notInStock: epcs.filter((epc) => !done.has(epc)) };
}

/** Voids tags (cut off, lost, damaged): they stop counting and alerting; they may be registered again. */
export async function voidTags(input: { epcs: string[] }, actor: InventoryActor): Promise<{ voided: number }> {
  await assertRfidOn();
  checkSize(input.epcs);
  const { epcs } = uniqueEpcs(input.epcs);
  if (epcs.length === 0) return { voided: 0 };
  const scope = actor.scope.locationIds;
  const done = await db
    .update(rfidTags)
    .set({ status: "void", updatedAt: new Date() })
    .where(and(inArray(rfidTags.epc, epcs), sql`${rfidTags.status} <> 'void'`, scope === null ? undefined : scope.length ? inArray(rfidTags.locationId, [...scope]) : sql`false`))
    .returning({ epc: rfidTags.epc });
  return { voided: done.length };
}

export interface TagLookup {
  /** Tags in stock at the branch: the pieces to sell, one each. */
  pieces: Array<{ epc: string; productId: string; variantId: string | null }>;
  /** Tags of another branch. */
  elsewhere: string[];
  /** Sold or void already. */
  notInStock: string[];
  unknown: string[];
}

/**
 * The till's read at checkout (a keyboard-wedge pad types each EPC and Enter): which pieces the tags are, so the till adds
 * each to the sale; a tag of another branch, sold, void or never registered is named apart. Nothing moves: the till
 * deactivates the tags it sold once the sale is made (`markTagsSold` with the sale).
 */
export async function lookupTags(input: { locationId: string; epcs: string[] }, viewer: Pick<InventoryViewer, "scope">): Promise<TagLookup> {
  checkSize(input.epcs);
  const place = await stockBranch(input.locationId, viewer);
  const { epcs } = uniqueEpcs(input.epcs);
  const tags = epcs.length ? await db.select().from(rfidTags).where(inArray(rfidTags.epc, epcs)) : [];
  const byEpc = new Map(tags.map((tag) => [tag.epc, tag]));
  const result: TagLookup = { pieces: [], elsewhere: [], notInStock: [], unknown: [] };
  for (const epc of epcs) {
    const tag = byEpc.get(epc);
    if (!tag) result.unknown.push(epc);
    else if (tag.status !== "in_stock") result.notInStock.push(epc);
    else if (tag.locationId !== place.id) result.elsewhere.push(epc);
    else result.pieces.push({ epc, productId: tag.productId, variantId: tag.variantId ?? null });
  }
  return result;
}
