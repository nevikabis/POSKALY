import "server-only";

import { eq, inArray, sql } from "drizzle-orm";
import { normalizeSkuForLookup } from "@/lib/catalog/barcodes";
import { slugify } from "@/lib/catalog/slug";
import { prepareProductOpening } from "@/lib/inventory/product-opening-stock";
import { getDb } from "@/lib/pg/client";
import { categories, locations, products } from "@/lib/pg/schema";
import { createProduct } from "@/lib/products/product-service";
import { getSettingsLean } from "@/lib/settings/settings-store";
import type { SampleDataContext } from "@/lib/install/sample-data";

/**
 * Hotel T5 (B5, M12): a hotel's "sample data" is a hotel's, not the retail demo's catalogue. The preset's categories
 * (Minibar, Room supplies, Meals, Drinks, Laundry, Transfers and tours; lib/business-type/presets/hotel.ts) are written by
 * `setBusinessType` for a hotel whatever the sample tick says; this adds a few things a hotel sells, in them.
 *
 * Names, SKUs and prices from posmic POS-104's sample hotel (tooling/seed/sample-hotel/setup-data.ts, prices.ts at
 * f57aeb9da): the same SKUs, so an owner who later imports that list gets no second product. Not the whole sample-hotel
 * command (rooms, guests, a week of stays): products only.
 *
 * The minibar's items count their stock (a room type's minibar takes only those, lib/hotel/housekeeping/minibar.ts) and
 * start with opening stock at the default branch, through the ledger like a product screen's opening stock (its journal
 * included). The rest are sold without a stock count. A product whose SKU is already there is left as it is.
 */

/** SKU, name, price in US dollars, kind, category, opening stock (minibar only). */
type SampleRow = readonly [sku: string, name: string, usd: number, kind: "stock" | "service", category: string, opening?: number];

const HOTEL_SAMPLE_PRODUCTS: readonly SampleRow[] = [
  ["SMP-M01", "Minibar: Still Water 50 cl", 1.5, "stock", "Minibar", 24],
  ["SMP-M02", "Minibar: Cola Can", 2, "stock", "Minibar", 24],
  ["SMP-M05", "Minibar: Potato Crisps", 2.5, "stock", "Minibar", 24],
  ["SMP-M04", "Minibar: Chocolate Bar", 2.5, "stock", "Minibar", 24],
  ["SMP-R01", "Breakfast Buffet", 9, "service", "Meals"],
  ["SMP-R02", "Club Sandwich", 7.5, "service", "Meals"],
  ["SMP-B03", "Pot of Tea", 2.5, "service", "Drinks"],
  ["SMP-B07", "Mineral Water 1 L", 1.5, "service", "Drinks"],
  ["SMP-L01", "Laundry: Shirt", 2.5, "service", "Laundry"],
  ["SMP-L05", "Laundry: Bag up to 5 kg", 11, "service", "Laundry"],
  ["SMP-T01", "Airport pickup", 20, "service", "Transfers and tours"],
];

/** Share of the price that is cost (posmic's list: about a third). */
const COST_SHARE = 0.35;

/** Posmic POS-104 prices.ts: a hotel of the same class charges what is usual in its country, in a price list's steps. */
const ITEM_SCALES: Readonly<Record<string, { item: number; step: number }>> = {
  USD: { item: 1, step: 0.5 },
  EUR: { item: 0.95, step: 0.5 },
  GBP: { item: 0.85, step: 0.5 },
  ETB: { item: 48, step: 10 },
  BDT: { item: 60, step: 10 },
  INR: { item: 45, step: 10 },
  KES: { item: 95, step: 10 },
  NGN: { item: 800, step: 100 },
  AED: { item: 4.5, step: 1 },
  SAR: { item: 4.2, step: 1 },
};

export function hotelItemPrice(usd: number, currency: string): number {
  const scale = ITEM_SCALES[currency] ?? ITEM_SCALES.USD!;
  let decimals = 2;
  try {
    decimals = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch {
    decimals = 2;
  }
  const step = decimals === 0 ? Math.max(1, scale.step) : scale.step;
  // Whole steps in thousandths, so no binary fraction gets in.
  return (Math.max(1, Math.round((usd * scale.item) / step)) * Math.round(step * 1000)) / 1000;
}

async function categoryIds(names: readonly string[]): Promise<Map<string, string>> {
  const db = getDb();
  const out = new Map<string, string>();
  for (const name of names) {
    const [there] = await db.select({ _id: categories._id }).from(categories).where(sql`lower(btrim(${categories.name})) = ${name.toLowerCase()}`).limit(1);
    if (there) {
      out.set(name, there._id);
      continue;
    }
    const [made] = await db
      .insert(categories)
      .values({ name, slug: slugify(name), isActive: true })
      .onConflictDoNothing()
      .returning({ _id: categories._id });
    if (made) out.set(name, made._id);
  }
  return out;
}

export async function installHotelSample(ctx: SampleDataContext): Promise<number> {
  const db = getDb();
  const currency = (ctx.currency || (await getSettingsLean()).general?.defaultCurrency || "USD").toUpperCase();
  const [branch] = await db.select({ _id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
  const wanted = HOTEL_SAMPLE_PRODUCTS.map(([sku]) => normalizeSkuForLookup(sku));
  const taken = new Set(
    (await db.select({ sku: products.skuNormalized }).from(products).where(inArray(products.skuNormalized, wanted))).map((row) => row.sku),
  );
  const categoryOf = await categoryIds([...new Set(HOTEL_SAMPLE_PRODUCTS.map((row) => row[4]))]);
  const audit = { userId: ctx.ownerId, userRole: "owner" };
  const actor = {
    userId: ctx.ownerId,
    name: "",
    scope: { locationIds: null, registerIds: null },
    permissions: ["inventory.adjust", "inventory.approve", "products.view_cost"],
    canViewCost: true,
    audit,
  };

  let created = 0;
  for (const [sku, name, usd, kind, categoryName, opening] of HOTEL_SAMPLE_PRODUCTS) {
    if (taken.has(normalizeSkuForLookup(sku))) continue;
    const price = hotelItemPrice(usd, currency);
    const counted = kind === "stock" && opening !== undefined && Boolean(branch);
    const run = counted
      ? await prepareProductOpening({ lines: [{ locationId: branch!._id, qty: opening! }] }, actor, { field: "openingStock", requestKey: `install-hotel-sample:${sku}` })
      : null;
    await createProduct(
      {
        name,
        sku,
        kind,
        status: "active",
        price,
        cost: Math.round(price * COST_SHARE * 100) / 100,
        trackStock: counted,
        categoryId: categoryOf.get(categoryName),
      } as Parameters<typeof createProduct>[0],
      { audit, canViewCost: true, canSetLoyalty: false, ...(run ? { alongside: run } : {}) },
    );
    if (run) await run.afterCommit();
    created += 1;
  }
  return created;
}
