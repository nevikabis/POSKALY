import { asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/pg/client";
import { collectionProducts, collections, COLLECTION_STATUSES, products, type CollectionStatus } from "@/lib/pg/schema";
import { withTransaction } from "@/lib/pg/transaction";
import { NotFoundError, ValidationError } from "../api/errors";
import { tenantHasFeature } from "@/lib/port-shims/features";
import { isValidId, newId } from "../ids";
import { addDays, dayStart, resolveTimeZone } from "../dates/business-time";
import { assertPromotionsOn } from "../marketing/promotion-switch";
import { createPromotion } from "../marketing/promotions/promotions";
import { featureRefusal } from "@/lib/port-shims/features";
import { normalizeInventorySettings } from "../settings/sections/inventory";
import { getSettingsLean } from "../settings/settings-store";

/**
 * BT T3 Fashion (D-767): seasons and collections, a shared feature (Settings → Inventory "Collections"; a fashion shop
 * starts with it on). A collection is a season's or a line's styles ("Eid 2026"), with its days, a target in units and in
 * sales, active or archived; a product may be in several. Saved whole (its products replaced, in order). A collection-wide
 * offer is an ordinary promotion of its products, made from it (`sales.promotions`, `marketing.promotions`): a percent off
 * every one, over the collection's days unless others are given; a product added to the collection later is not in an
 * offer already made. The Collection performance report reads sales, stock and targets per collection.
 *
 * Reads always answer; a write while the switch is off is refused ("switched off in Settings → Inventory").
 */

export const COLLECTION_LIMITS = { name: 120, season: 60, note: 500, products: 500 } as const;
export const COLLECTIONS_OFF_MESSAGE = "Collections are switched off in Settings → Inventory";

export interface CollectionView {
  id: string;
  name: string;
  season: string | null;
  startsOn: string | null;
  endsOn: string | null;
  targetUnits: number | null;
  targetSales: number | null;
  note: string | null;
  status: CollectionStatus;
  products: Array<{ id: string; name: string; sku: string | null; status: string }>;
  updatedAt: string;
}

export interface CollectionInput {
  name: string;
  season?: string | null;
  startsOn?: string | null;
  endsOn?: string | null;
  targetUnits?: number | null;
  targetSales?: number | null;
  note?: string | null;
  status?: CollectionStatus;
  productIds?: string[];
}

export async function collectionsOn(): Promise<boolean> {
  const settings = await getSettingsLean();
  return normalizeInventorySettings((settings as { inventory?: unknown }).inventory).collections;
}

async function assertCollectionsOn(): Promise<void> {
  if (!(await collectionsOn())) throw new ValidationError(COLLECTIONS_OFF_MESSAGE);
}

const clean = (value: unknown) => (typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "");
const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The collection as it is kept, or every problem by field. */
export function collectionProblems(input: CollectionInput) {
  const errors: Record<string, string[]> = {};
  const add = (field: string, message: string) => (errors[field] ??= []).push(message);
  const name = clean(input.name);
  if (!name) add("name", "Give the collection a name");
  else if (name.length > COLLECTION_LIMITS.name) add("name", `At most ${COLLECTION_LIMITS.name} characters`);
  const season = clean(input.season) || null;
  if (season && season.length > COLLECTION_LIMITS.season) add("season", `At most ${COLLECTION_LIMITS.season} characters`);
  const startsOn = input.startsOn || null;
  const endsOn = input.endsOn || null;
  if (startsOn && !DAY.test(startsOn)) add("startsOn", "Choose a date");
  if (endsOn && !DAY.test(endsOn)) add("endsOn", "Choose a date");
  if (startsOn && endsOn && DAY.test(startsOn) && DAY.test(endsOn) && startsOn > endsOn) add("endsOn", "It ends on or after the day it starts");
  const target = (value: unknown, field: string) => {
    if (value === null || value === undefined || value === "") return null;
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) return value;
    add(field, "A number, 0 or more");
    return null;
  };
  const status = input.status ?? "active";
  if (!COLLECTION_STATUSES.includes(status)) add("status", "active or archived");
  const note = clean(input.note) || null;
  if (note && note.length > COLLECTION_LIMITS.note) add("note", `At most ${COLLECTION_LIMITS.note} characters`);
  const productIds = [...new Set((input.productIds ?? []).map((id) => id.toLowerCase()))];
  if (productIds.length > COLLECTION_LIMITS.products) add("productIds", `At most ${COLLECTION_LIMITS.products} products`);
  if (productIds.some((id) => !isValidId(id))) add("productIds", "Unknown product");
  return {
    values: { name, season, startsOn, endsOn, targetUnits: target(input.targetUnits, "targetUnits"), targetSales: target(input.targetSales, "targetSales"), note, status },
    productIds,
    errors,
  };
}

type Row = typeof collections.$inferSelect;

async function viewsOf(rows: readonly Row[]): Promise<CollectionView[]> {
  if (rows.length === 0) return [];
  const members = await db
    .select({ collectionId: collectionProducts.collectionId, id: products._id, name: products.name, sku: products.sku, status: products.status })
    .from(collectionProducts)
    .innerJoin(products, eq(products._id, collectionProducts.productId))
    .where(inArray(collectionProducts.collectionId, rows.map((row) => row._id)))
    .orderBy(asc(collectionProducts.position));
  return rows.map((row) => ({
    id: row._id,
    name: row.name,
    season: row.season ?? null,
    startsOn: row.startsOn ?? null,
    endsOn: row.endsOn ?? null,
    targetUnits: row.targetUnits === null ? null : Number(row.targetUnits),
    targetSales: row.targetSales === null ? null : Number(row.targetSales),
    note: row.note ?? null,
    status: row.status,
    products: members.filter((member) => member.collectionId === row._id).map((member) => ({ id: String(member.id), name: member.name, sku: member.sku ?? null, status: member.status })),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

/** Active first, the latest starting first, then by name; at most 500. */
export async function listCollections(query: { status?: CollectionStatus | "all" | null } = {}): Promise<{ items: CollectionView[] }> {
  const status = query.status ?? "active";
  const rows = await db
    .select()
    .from(collections)
    .where(status === "all" ? undefined : eq(collections.status, status))
    .orderBy(asc(collections.status), sql`${collections.startsOn} desc nulls last`, asc(collections.name))
    .limit(500);
  return { items: await viewsOf(rows) };
}

export async function readCollection(id: string): Promise<CollectionView> {
  if (!isValidId(id)) throw new NotFoundError("Collection not found");
  const [row] = await db.select().from(collections).where(eq(collections._id, id.toLowerCase())).limit(1);
  if (!row) throw new NotFoundError("Collection not found");
  return (await viewsOf([row]))[0]!;
}

async function save(id: string | null, input: CollectionInput): Promise<CollectionView> {
  await assertCollectionsOn();
  const { values, productIds, errors } = collectionProblems(input);
  if (productIds.length && !errors.productIds) {
    const known = await db.select({ id: products._id }).from(products).where(inArray(products._id, productIds));
    if (known.length !== productIds.length) (errors.productIds ??= []).push("Unknown product");
  }
  if (Object.keys(errors).length) throw new ValidationError(errors);
  const chosen = await withTransaction("collections.save", async (tx) => {
    const now = new Date();
    const row = { ...values, targetUnits: values.targetUnits === null ? null : String(values.targetUnits), targetSales: values.targetSales === null ? null : String(values.targetSales), updatedAt: now };
    let collectionId = id;
    if (collectionId) {
      const [updated] = await tx.update(collections).set(row as never).where(eq(collections._id, collectionId)).returning({ id: collections._id });
      if (!updated) throw new NotFoundError("Collection not found");
      await tx.delete(collectionProducts).where(eq(collectionProducts.collectionId, collectionId));
    } else {
      collectionId = newId();
      await tx.insert(collections).values({ _id: collectionId, ...row, createdAt: now } as never);
    }
    if (productIds.length) {
      await tx.insert(collectionProducts).values(productIds.map((productId, position) => ({ _id: newId(), collectionId: collectionId!, productId, position })));
    }
    return collectionId;
  });
  return readCollection(chosen);
}

export const createCollection = (input: CollectionInput) => save(null, input);

export function updateCollection(id: string, input: CollectionInput): Promise<CollectionView> {
  if (!isValidId(id)) throw new NotFoundError("Collection not found");
  return save(id.toLowerCase(), input);
}

export interface CollectionOfferInput {
  percentOff: number;
  name?: string | null;
  startsAt?: string | null;
  endsAt?: string | null;
}

/**
 * A collection-wide offer: an ordinary promotion of a percent off each of its products still on sale (not archived), from
 * its first day (or now) to the end of its last (or none), unless the days are given. Needs `sales.promotions` on the plan.
 */
export async function makeCollectionOffer(
  id: string,
  input: CollectionOfferInput,
  actor: { userId: string | null },
  _scope: { locationIds: string[] | null } = { locationIds: null },
): Promise<{ promotionId: string; name: string; products: number }> {
  await assertCollectionsOn();
  if (!(await tenantHasFeature("sales.promotions"))) throw featureRefusal("sales.promotions");
  // D-801: an offer made while Settings → Marketing "Promotions" is off would never apply at the till: refused, saying so.
  const settings = await getSettingsLean();
  await assertPromotionsOn(settings);
  const collection = await readCollection(id);
  const errors: Record<string, string[]> = {};
  if (!(typeof input.percentOff === "number" && input.percentOff > 0 && input.percentOff <= 100)) errors.percentOff = ["More than 0, at most 100"];
  const productIds = collection.products.filter((product) => product.status !== "archived").map((product) => product.id);
  if (productIds.length === 0) errors.collection = ["The collection has no product on sale"];
  if (Object.keys(errors).length) throw new ValidationError(errors);
  // D-801: the collection's days on the business's clock (Dhaka's midnight, not UTC's): from the first day's first
  // instant to the last day's last.
  const timeZone = resolveTimeZone(settings.general?.timezone);
  const startsAt = input.startsAt ?? (collection.startsOn ? dayStart(collection.startsOn, timeZone).toISOString() : null);
  const endsAt = input.endsAt ?? (collection.endsOn ? new Date(dayStart(addDays(collection.endsOn, 1), timeZone).getTime() - 1).toISOString() : null);
  const name = clean(input.name) || `${collection.name} −${input.percentOff}%`;
  const made = await createPromotion(
    {
      name: name.slice(0, 120),
      type: "price",
      rules: { percentOff: input.percentOff },
      targets: { productIds },
      isActive: true,
      startsAt: startsAt ? new Date(startsAt) : null,
      endsAt: endsAt ? new Date(endsAt) : null,
    } as unknown as Parameters<typeof createPromotion>[0],
    actor,
  );
  return { promotionId: made.id, name: made.name, products: productIds.length };
}

/** The collections a set of products is in, by product (the reports'). */
export async function collectionsOfProducts(productIds: readonly string[]): Promise<Map<string, Array<{ id: string; name: string }>>> {
  const byProduct = new Map<string, Array<{ id: string; name: string }>>();
  if (productIds.length === 0) return byProduct;
  const rows = await db
    .select({ productId: collectionProducts.productId, id: collections._id, name: collections.name })
    .from(collectionProducts)
    .innerJoin(collections, eq(collections._id, collectionProducts.collectionId))
    .where(inArray(collectionProducts.productId, [...productIds]));
  for (const row of rows) {
    const list = byProduct.get(String(row.productId)) ?? [];
    list.push({ id: String(row.id), name: row.name });
    byProduct.set(String(row.productId), list);
  }
  return byProduct;
}

