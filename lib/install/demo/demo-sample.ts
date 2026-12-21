import "server-only";

import { eq, inArray } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { locations, units as unitsTable } from "@/lib/pg/schema";
import { insertDemoMasterData } from "@/lib/install/demo/demo-master";
import { demoShop, type DemoShop } from "@/lib/install/demo/demo-shop";
import type { SampleDataContext } from "@/lib/install/sample-data";

/**
 * The install wizard's "sample data": the demo's catalogue, suppliers and
 * customers, written into the business the buyer just created — so the till
 * has something to sell on the first sign-in.
 *
 * What the demo seed has and the sample leaves out, on purpose:
 * - NO PEOPLE AND NO SIGN-INS: the owner the wizard made is the only account.
 * - NO TRADING: no stock, sales, purchases or journals — nothing invented
 *   lands in the buyer's reports or books. Stock comes in by a goods receipt
 *   or the opening stock import, as for any product.
 * - NO SETTINGS AND NO TAX: how the business trades (its tax rates, tenders,
 *   loyalty) is the buyer's to set; the sample's products and categories
 *   name no tax group, so they follow whatever the buyer sets up.
 * - NO BRANCHES OF ITS OWN: customers are recorded at the wizard's default
 *   branch; products use the units the wizard already made.
 * - NO CUSTOMER PHONE NUMBERS: the business may switch text messages on, and
 *   a sample customer must never be a number someone could text.
 *
 * Fixed ids, like the demo; written only into tables still empty
 * (demo-master.ts), so running it twice or on a used business adds nothing.
 */
export function sampleCatalogue(shop: DemoShop = demoShop()): DemoShop {
  return {
    ...shop,
    taxRates: [],
    taxGroups: [],
    categories: shop.categories.map((category) => ({ ...category, taxGroupId: null })),
  };
}

export async function installDemoSample(ctx: SampleDataContext): Promise<number> {
  const shop = sampleCatalogue();
  const db = getDb();
  const units = await db
    .select({ _id: unitsTable._id, name: unitsTable.name })
    .from(unitsTable)
    .where(inArray(unitsTable.name, shop.units.map((unit) => unit.name)));
  const [branch] = await db.select({ _id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
  const result = await insertDemoMasterData(shop, {
    parts: ["catalogue", "parties"],
    at: new Date(),
    createdBy: ctx.ownerId,
    existingUnitIds: Object.fromEntries(units.map((unit) => [unit.name, unit._id])),
    fallbackLocationId: branch?._id ?? null,
    // A live business may switch text messages on: its sample customers carry no number at all.
    customerPhones: false,
  });
  return result.created;
}
