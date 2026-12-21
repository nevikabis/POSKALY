import "server-only";

import { inArray, sql } from "drizzle-orm";
import { normalizeSkuForLookup } from "@/lib/catalog/barcodes";
import { slugify } from "@/lib/catalog/slug";
import { getDb } from "@/lib/pg/client";
import { categories, products } from "@/lib/pg/schema";
import { createProduct } from "@/lib/products/product-service";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { hotelItemPrice } from "@/lib/install/hotel-sample";
import type { SampleDataContext } from "@/lib/install/sample-data";

/**
 * rst-t5: a restaurant's "sample data" is a food menu, not the retail demo's catalogue (Household, Apparel, Phones).
 * As the hotel's (hotel-sample.ts): the preset's categories (lib/business-type/catalogue.ts: Starters, Mains, Grills,
 * Desserts, Drinks for a restaurant; the café's and quick service's own) are written by `setBusinessType` whatever the
 * sample tick says; this adds a few dishes in them, sold without a stock count, priced in the wizard's currency. A
 * product whose SKU is already there is left as it is.
 */

/** SKU, name, price in US dollars, category. */
type MenuRow = readonly [sku: string, name: string, usd: number, category: string];

const RESTAURANT_MENU: readonly MenuRow[] = [
  ["MENU-S01", "Vegetable Spring Rolls", 4, "Starters"],
  ["MENU-S02", "Chicken Soup", 4.5, "Starters"],
  ["MENU-M01", "Chicken Biryani", 9, "Mains"],
  ["MENU-M02", "Beef Curry with Rice", 10, "Mains"],
  ["MENU-M03", "Vegetable Pasta", 8, "Mains"],
  ["MENU-G01", "Grilled Chicken", 11, "Grills"],
  ["MENU-G02", "Beef Kebab Platter", 12, "Grills"],
  ["MENU-D01", "Chocolate Brownie", 4, "Desserts"],
  ["MENU-D02", "Rice Pudding", 3.5, "Desserts"],
  ["MENU-B01", "Fresh Lime Soda", 2.5, "Drinks"],
  ["MENU-B02", "Mineral Water", 1.5, "Drinks"],
  ["MENU-B03", "Mango Lassi", 3, "Drinks"],
];

const CAFE_MENU: readonly MenuRow[] = [
  ["MENU-C01", "Espresso", 2.5, "Coffee"],
  ["MENU-C02", "Cappuccino", 3.5, "Coffee"],
  ["MENU-C03", "Café Latte", 3.5, "Coffee"],
  ["MENU-C04", "Iced Coffee", 4, "Cold drinks"],
  ["MENU-C05", "Fresh Orange Juice", 3.5, "Cold drinks"],
  ["MENU-C06", "Butter Croissant", 2.5, "Bakery"],
  ["MENU-C07", "Blueberry Muffin", 3, "Bakery"],
  ["MENU-C08", "Chicken Club Sandwich", 6.5, "Sandwiches"],
  ["MENU-C09", "Cheesecake Slice", 4.5, "Desserts"],
];

const QUICK_SERVICE_MENU: readonly MenuRow[] = [
  ["MENU-Q01", "Classic Beef Burger", 6, "Burgers"],
  ["MENU-Q02", "Crispy Chicken Burger", 5.5, "Burgers"],
  ["MENU-Q03", "French Fries", 2.5, "Sides"],
  ["MENU-Q04", "Chicken Nuggets (6)", 4, "Sides"],
  ["MENU-Q05", "Soft Drink", 1.5, "Drinks"],
  ["MENU-Q06", "Mineral Water", 1, "Drinks"],
  ["MENU-Q07", "Ice Cream Cone", 2, "Desserts"],
];

const MENUS: Readonly<Record<string, readonly MenuRow[]>> = {
  restaurant: RESTAURANT_MENU,
  cafe: CAFE_MENU,
  quick_service: QUICK_SERVICE_MENU,
};

/** The restaurant types whose sample is a food menu. */
export const RESTAURANT_SAMPLE_TYPES = Object.keys(MENUS);

/** Share of the price that is cost (a kitchen's usual third). */
const COST_SHARE = 0.33;

async function categoryIds(names: readonly string[]): Promise<Map<string, string>> {
  const db = getDb();
  const out = new Map<string, string>();
  for (const name of names) {
    const [there] = await db.select({ _id: categories._id }).from(categories).where(sql`lower(btrim(${categories.name})) = ${name.toLowerCase()}`).limit(1);
    if (there) {
      out.set(name, there._id);
      continue;
    }
    const [made] = await db.insert(categories).values({ name, slug: slugify(name), isActive: true }).onConflictDoNothing().returning({ _id: categories._id });
    if (made) out.set(name, made._id);
  }
  return out;
}

export function restaurantSampleInstaller(businessType: string) {
  return async function installRestaurantSample(ctx: SampleDataContext): Promise<number> {
    const menu = MENUS[businessType] ?? RESTAURANT_MENU;
    const db = getDb();
    const currency = (ctx.currency || (await getSettingsLean()).general?.defaultCurrency || "USD").toUpperCase();
    const wanted = menu.map(([sku]) => normalizeSkuForLookup(sku));
    const taken = new Set((await db.select({ sku: products.skuNormalized }).from(products).where(inArray(products.skuNormalized, wanted))).map((row) => row.sku));
    const categoryOf = await categoryIds([...new Set(menu.map((row) => row[3]))]);
    const audit = { userId: ctx.ownerId, userRole: "owner" };
    let created = 0;
    for (const [sku, name, usd, categoryName] of menu) {
      if (taken.has(normalizeSkuForLookup(sku))) continue;
      const price = hotelItemPrice(usd, currency);
      await createProduct(
        {
          name,
          sku,
          kind: "stock",
          status: "active",
          price,
          cost: Math.round(price * COST_SHARE * 100) / 100,
          trackStock: false,
          categoryId: categoryOf.get(categoryName),
        } as Parameters<typeof createProduct>[0],
        { audit, canViewCost: true, canSetLoyalty: false },
      );
      created += 1;
    }
    return created;
  };
}
