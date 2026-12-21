import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { locations, productPartNumbers, productRelations, products, stockLevels } from "@/lib/pg/schema";
import { withTransaction, type Executor } from "@/lib/pg/transaction";
import { isUniqueViolation, NotFoundError, ValidationError } from "../api/errors";
import { normalizeLookupCode } from "../catalog/barcodes";
import { readCrossSell } from "@/lib/cross-sell/cross-sell";
import { isValidId, newId } from "../ids";
import { availableSql } from "@/lib/inventory/stock-ledger-reservations";
import { normalizePartNumber, PART_NUMBER_KINDS, RELATION_KINDS, RELATION_LIMITS, storedPair, SYMMETRIC_KINDS, type PartNumberKind, type RelationKind } from "./relation-rules";

/**
 * BT A shared (D-774; docs/business-types/00-shared-foundations.md F4): how products stand to one another, any type's.
 *
 * - A product's relations (`readRelations`): what it fits or works with, the old parts it replaced and the part that
 *   replaced it, its alternates (OEM and aftermarket), its cross-sell suggestions (D-771's `cross_sell_links`, read here as
 *   the fourth kind: one truth, written by the cross-sell card) and the numbers it is known by.
 * - Links are added one at a time and voided, never deleted (`addRelation`, `voidRelation`); a supersession that would turn
 *   the chain back on itself is refused, and an old part has one replacement at a time.
 * - The lookup (`lookupPartNumber`): a typed number (an SKU, a barcode, an OEM, aftermarket or old number) → the part it
 *   names, the chain to the part that replaces it now, that part's alternates and what it fits, with the price and the stock
 *   at a branch. Wave 2's auto parts counter and hardware's "same part, another maker" read this.
 *
 * No switch: a relation only links two catalogue records; reads and writes follow `products.view` and `products.edit`.
 */

export interface RelationItem {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  status: string;
  /** At the asked branch (available: on hand less reserved); null when no branch was asked. */
  stockHere: number | null;
}

export interface RelationLink {
  /** The link's own id (to void it). */
  id: string;
  kind: RelationKind;
  note: string | null;
  product: RelationItem;
}

export interface PartNumberView {
  id: string;
  kind: PartNumberKind;
  number: string;
  maker: string | null;
}

export interface ProductRelationsView {
  productId: string;
  productName: string;
  compatible: RelationLink[];
  alternates: RelationLink[];
  /** The old parts this one replaced. */
  supersedes: RelationLink[];
  /** The part that replaced this one; null: it is current. */
  supersededBy: RelationLink | null;
  /** D-771's cross-sell suggestions, in order (written by the cross-sell card). */
  crossSell: RelationItem[];
  partNumbers: PartNumberView[];
}

export interface RelationActor {
  userId?: string | null;
}

const idOf = (value: string, field: string) => {
  if (!isValidId(value)) throw new ValidationError({ [field]: ["Unknown product"] });
  return value.toLowerCase();
};

async function productRow(productId: string, executor: Executor = db) {
  if (!isValidId(productId)) throw new NotFoundError("Product not found");
  const [row] = await executor.select({ id: products._id, name: products.name, status: products.status }).from(products).where(eq(products._id, productId.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Product not found");
  return { id: String(row.id), name: row.name, status: String(row.status) };
}

/** The items of these products, with the stock at a branch when one is asked; in no particular order. */
export async function relationItems(ids: readonly string[], locationId: string | null = null, executor: Executor = db): Promise<Map<string, RelationItem>> {
  const unique = [...new Set(ids)];
  if (unique.length === 0) return new Map();
  const here = locationId
    ? sql<string | null>`(select sum(${availableSql()}) from ${stockLevels} where ${stockLevels.productId} = ${products._id} and ${stockLevels.locationId} = ${locationId})`
    : sql<string | null>`null`;
  const rows = await executor
    .select({ id: products._id, name: products.name, sku: products.sku, price: products.price, status: products.status, stockHere: here })
    .from(products)
    .where(inArray(products._id, unique));
  return new Map(
    rows.map((row) => [
      String(row.id),
      {
        id: String(row.id),
        name: row.name,
        sku: row.sku ?? null,
        price: Number(row.price),
        status: String(row.status),
        stockHere: locationId ? Number(Number(row.stockHere ?? 0).toFixed(6)) : null,
      },
    ]),
  );
}

async function checkedLocation(locationId: string | null | undefined): Promise<string | null> {
  if (!locationId) return null;
  if (!isValidId(locationId)) throw new ValidationError({ locationId: ["Unknown branch"] });
  const [branch] = await db.select({ id: locations._id }).from(locations).where(eq(locations._id, locationId.toLowerCase())).limit(1);
  if (!branch) throw new ValidationError({ locationId: ["Unknown branch"] });
  return String(branch.id);
}

/** A product's relations, every kind, with the stock at a branch when one is asked. */
export async function readRelations(productId: string, options: { locationId?: string | null } = {}): Promise<ProductRelationsView> {
  const product = await productRow(productId);
  const locationId = await checkedLocation(options.locationId);
  const rows = await db
    .select()
    .from(productRelations)
    .where(and(eq(productRelations.status, "active"), or(eq(productRelations.productId, product.id), eq(productRelations.relatedProductId, product.id))))
    .orderBy(asc(productRelations.sortOrder), asc(productRelations.createdAt))
    .limit(RELATION_LIMITS.perProduct * 2);
  const numbers = await db
    .select()
    .from(productPartNumbers)
    .where(and(eq(productPartNumbers.productId, product.id), eq(productPartNumbers.status, "active")))
    .orderBy(asc(productPartNumbers.createdAt));
  const cross = await readCrossSell(product.id);
  const other = (row: (typeof rows)[number]) => (String(row.productId) === product.id ? String(row.relatedProductId) : String(row.productId));
  const items = await relationItems([...rows.map(other), ...cross.suggestions.map((each) => each.id)], locationId);
  const link = (row: (typeof rows)[number]): RelationLink | null => {
    const item = items.get(other(row));
    return item ? { id: String(row._id), kind: row.kind, note: row.note ?? null, product: item } : null;
  };
  const present = (value: RelationLink | null): value is RelationLink => value !== null;
  const replacing = rows.find((row) => row.kind === "supersedes" && String(row.relatedProductId) === product.id);
  return {
    productId: product.id,
    productName: product.name,
    compatible: rows.filter((row) => row.kind === "compatible_with").map(link).filter(present),
    alternates: rows.filter((row) => row.kind === "alternate").map(link).filter(present),
    supersedes: rows.filter((row) => row.kind === "supersedes" && String(row.productId) === product.id).map(link).filter(present),
    supersededBy: replacing ? link(replacing) : null,
    crossSell: cross.suggestions.map((each) => items.get(each.id)).filter((each): each is RelationItem => Boolean(each)),
    partNumbers: numbers.map((row) => ({ id: String(row._id), kind: row.kind, number: row.number, maker: row.maker ?? null })),
  };
}

/** The part's chain forward: itself, the part that replaced it, the one that replaced that… (at most 50 steps). */
export async function forwardChain(productId: string, executor: Executor = db): Promise<string[]> {
  const { rows } = await executor.execute<{ id: string; depth: number }>(sql`
    with recursive fwd(id, depth) as (
      select ${productId}::varchar, 0
      union all
      select r.product_id, fwd.depth + 1
        from ${productRelations} r join fwd on r.related_product_id = fwd.id
       where r.kind = 'supersedes' and r.status = 'active' and fwd.depth < ${RELATION_LIMITS.chain}
    )
    select id, depth from fwd order by depth`);
  const seen = new Set<string>();
  const chain: string[] = [];
  for (const row of rows) {
    const id = String(row.id);
    if (seen.has(id)) break;
    seen.add(id);
    chain.push(id);
  }
  return chain;
}

/** The part that replaces this one now (itself when nothing does). */
export async function currentPartOf(productId: string, executor: Executor = db): Promise<string> {
  const chain = await forwardChain(productId.toLowerCase(), executor);
  return chain[chain.length - 1] ?? productId.toLowerCase();
}

export interface RelationInput {
  kind: RelationKind;
  productId: string;
  relatedProductId: string;
  note?: string | null;
  sortOrder?: number;
}

/**
 * Links two products. `supersedes`: `productId` is the current part, `relatedProductId` the old one it replaces; refused
 * when the old part already has a replacement or the chain would turn back on itself. Again with the same pair: 400.
 */
export async function addRelation(input: RelationInput, actor: RelationActor = {}): Promise<ProductRelationsView> {
  const errors: Record<string, string[]> = {};
  if (!RELATION_KINDS.includes(input.kind)) (errors.kind ??= []).push(`One of ${RELATION_KINDS.join(", ")}`);
  const note = typeof input.note === "string" ? input.note.trim().replace(/\s+/g, " ") || null : null;
  if (note && note.length > RELATION_LIMITS.note) (errors.note ??= []).push(`At most ${RELATION_LIMITS.note} characters`);
  const sortOrder = input.sortOrder ?? 0;
  if (!Number.isInteger(sortOrder) || sortOrder < 0 || sortOrder > 10_000) (errors.sortOrder ??= []).push("A whole number, 0 to 10000");
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const a = idOf(input.productId, "productId");
  const b = idOf(input.relatedProductId, "relatedProductId");
  if (a === b) throw new ValidationError({ relatedProductId: ["A product is not related to itself"] });
  const [own, other] = await Promise.all([productRow(a), productRow(b)]);
  if (other.status === "archived" && input.kind !== "supersedes") throw new ValidationError({ relatedProductId: ["That product is archived"] });
  const pair = storedPair(input.kind, own.id, other.id);
  try {
    await withTransaction("productRelation.add", async (tx) => {
      if (input.kind === "supersedes") {
        // One writer of the chains at a time per business, so two links cannot close a loop between them.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${"product-supersession"}), hashtext(current_setting('app.tenant_id', true)))`);
        const chain = await forwardChain(pair.productId, tx);
        if (chain.includes(pair.relatedProductId)) throw new ValidationError({ relatedProductId: ["That part already replaces this one: the chain would go round in a circle"] });
        const [taken] = await tx
          .select({ id: productRelations._id })
          .from(productRelations)
          .where(and(eq(productRelations.kind, "supersedes"), eq(productRelations.status, "active"), eq(productRelations.relatedProductId, pair.relatedProductId)))
          .limit(1);
        if (taken) throw new ValidationError({ relatedProductId: ["That part already has a replacement: void it first"] });
      }
      const now = new Date();
      await tx.insert(productRelations).values({ _id: newId(), kind: input.kind, ...pair, note, sortOrder, status: "active", createdBy: actor.userId ?? null, createdAt: now, updatedAt: now });
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ relatedProductId: ["These two are linked this way already"] });
    throw error;
  }
  return readRelations(own.id);
}

/** Voids a link (it stays, uncounted). A link already void or of another business: 404. */
export async function voidRelation(id: string, actor: RelationActor = {}): Promise<{ id: string; status: "void" }> {
  if (!isValidId(id)) throw new NotFoundError("Relation not found");
  const [row] = await db
    .update(productRelations)
    .set({ status: "void", voidedBy: actor.userId ?? null, updatedAt: new Date() })
    .where(and(eq(productRelations._id, id.toLowerCase()), eq(productRelations.status, "active")))
    .returning({ id: productRelations._id });
  if (!row) throw new NotFoundError("Relation not found");
  return { id: String(row.id), status: "void" };
}

export interface PartNumberInput {
  number: string;
  kind?: PartNumberKind;
  maker?: string | null;
}

/** Adds a number the product is known by (OEM, aftermarket, old, maker's); the same number twice on it: 400. */
export async function addPartNumber(productId: string, input: PartNumberInput): Promise<ProductRelationsView> {
  const product = await productRow(productId);
  const errors: Record<string, string[]> = {};
  const number = typeof input.number === "string" ? input.number.trim().replace(/\s+/g, " ") : "";
  const normalized = normalizePartNumber(number);
  if (!normalized) (errors.number ??= []).push("Type the number");
  else if (number.length > RELATION_LIMITS.number) (errors.number ??= []).push(`At most ${RELATION_LIMITS.number} characters`);
  const kind = input.kind ?? "oem";
  if (!PART_NUMBER_KINDS.includes(kind)) (errors.kind ??= []).push(`One of ${PART_NUMBER_KINDS.join(", ")}`);
  const maker = typeof input.maker === "string" ? input.maker.trim() || null : null;
  if (maker && maker.length > RELATION_LIMITS.maker) (errors.maker ??= []).push(`At most ${RELATION_LIMITS.maker} characters`);
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const now = new Date();
  try {
    await db.insert(productPartNumbers).values({ _id: newId(), productId: product.id, kind, number, numberNormalized: normalized, maker, status: "active", createdAt: now, updatedAt: now });
  } catch (error) {
    if (isUniqueViolation(error)) throw new ValidationError({ number: ["This product has that number already"] });
    throw error;
  }
  return readRelations(product.id);
}

export async function voidPartNumber(id: string): Promise<{ id: string; status: "void" }> {
  if (!isValidId(id)) throw new NotFoundError("Part number not found");
  const [row] = await db
    .update(productPartNumbers)
    .set({ status: "void", updatedAt: new Date() })
    .where(and(eq(productPartNumbers._id, id.toLowerCase()), eq(productPartNumbers.status, "active")))
    .returning({ id: productPartNumbers._id });
  if (!row) throw new NotFoundError("Part number not found");
  return { id: String(row.id), status: "void" };
}

export interface PartLookupResult {
  /** The product the typed number named, and how. */
  matched: RelationItem & { via: "sku" | "barcode" | "part_number"; partNumber: PartNumberView | null };
  /** From the matched part to the part that replaces it now (just the matched part when it is current). */
  chain: RelationItem[];
  current: RelationItem;
  /** The current part's alternates and the matched part's, the chain left out. */
  alternates: RelationItem[];
  /** What the current part fits or works with. */
  compatible: RelationItem[];
  /** The current part's own numbers. */
  partNumbers: PartNumberView[];
}

export interface PartLookupView {
  number: string;
  normalized: string;
  results: PartLookupResult[];
}

/**
 * "This number → the current part and its alternates": an SKU, a barcode or a part number (OEM, aftermarket, old, maker's),
 * typed as it is written ("04152-YZZA6", "04152yzza6"). One result per part it leads to now, the matched part first.
 */
export async function lookupPartNumber(input: { number: string; locationId?: string | null }): Promise<PartLookupView> {
  const typed = typeof input.number === "string" ? input.number.trim() : "";
  const normalized = normalizePartNumber(typed);
  if (normalized.length < 2) throw new ValidationError({ number: ["Type at least two letters or digits"] });
  const locationId = await checkedLocation(input.locationId);
  const code = normalizeLookupCode(typed);
  const byCode = code
    ? await db
        .select({ id: products._id, sku: products.skuNormalized, barcode: products.barcodeNormalized })
        .from(products)
        .where(or(eq(products.skuNormalized, code), eq(products.barcodeNormalized, code)))
        .limit(20)
    : [];
  const byNumber = await db
    .select()
    .from(productPartNumbers)
    .where(and(eq(productPartNumbers.numberNormalized, normalized), eq(productPartNumbers.status, "active")))
    .limit(20);
  const matches = new Map<string, { via: PartLookupResult["matched"]["via"]; partNumber: PartNumberView | null }>();
  for (const row of byCode) matches.set(String(row.id), { via: row.sku === code ? "sku" : "barcode", partNumber: null });
  for (const row of byNumber) {
    if (!matches.has(String(row.productId))) matches.set(String(row.productId), { via: "part_number", partNumber: { id: String(row._id), kind: row.kind, number: row.number, maker: row.maker ?? null } });
  }
  if (matches.size === 0) return { number: typed, normalized, results: [] };

  const results: PartLookupResult[] = [];
  const seenCurrent = new Set<string>();
  for (const [productId, how] of matches) {
    const chain = await forwardChain(productId);
    const currentId = chain[chain.length - 1] ?? productId;
    if (seenCurrent.has(currentId)) continue;
    seenCurrent.add(currentId);
    const links = await db
      .select({ kind: productRelations.kind, productId: productRelations.productId, relatedProductId: productRelations.relatedProductId })
      .from(productRelations)
      .where(
        and(
          eq(productRelations.status, "active"),
          inArray(productRelations.kind, ["alternate", "compatible_with"]),
          or(inArray(productRelations.productId, [currentId, productId]), inArray(productRelations.relatedProductId, [currentId, productId])),
        ),
      );
    const otherOf = (link: (typeof links)[number], of: string) => (String(link.productId) === of ? String(link.relatedProductId) : String(link.relatedProductId) === of ? String(link.productId) : null);
    const inChain = new Set(chain);
    const alternateIds = [...new Set(links.filter((link) => link.kind === "alternate").flatMap((link) => [otherOf(link, currentId), otherOf(link, productId)]).filter((id): id is string => Boolean(id) && !inChain.has(id!)))];
    const compatibleIds = [...new Set(links.filter((link) => link.kind === "compatible_with").map((link) => otherOf(link, currentId)).filter((id): id is string => Boolean(id)))];
    const items = await relationItems([...chain, ...alternateIds, ...compatibleIds], locationId);
    const numbers = await db
      .select()
      .from(productPartNumbers)
      .where(and(eq(productPartNumbers.productId, currentId), eq(productPartNumbers.status, "active")))
      .orderBy(asc(productPartNumbers.createdAt));
    const matched = items.get(productId);
    const current = items.get(currentId);
    if (!matched || !current) continue;
    const listOf = (ids: readonly string[]) => ids.map((id) => items.get(id)).filter((each): each is RelationItem => Boolean(each) && each!.status !== "archived");
    results.push({
      matched: { ...matched, ...how },
      chain: chain.map((id) => items.get(id)).filter((each): each is RelationItem => Boolean(each)),
      current,
      alternates: listOf(alternateIds),
      compatible: listOf(compatibleIds),
      partNumbers: numbers.map((row) => ({ id: String(row._id), kind: row.kind, number: row.number, maker: row.maker ?? null })),
    });
  }
  return { number: typed, normalized, results };
}

/** Whether a kind reads the same from either side (for the card's wording). */
export function isSymmetricKind(kind: RelationKind): boolean {
  return SYMMETRIC_KINDS.has(kind);
}
