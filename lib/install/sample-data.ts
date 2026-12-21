import "server-only";

import { eq } from "drizzle-orm";
import { DEFAULT_UNITS } from "@/lib/catalog/unit-rules";
import { getDb } from "@/lib/pg/client";
import { locations, registers, units } from "@/lib/pg/schema";
import { ensureSystemAccounts } from "@/lib/accounting/accounts";
import { ensureExpenseCategories } from "@/lib/expenses/expense-category-seed";
import { installDemoSample } from "@/lib/install/demo/demo-sample";
import { installHotelSample } from "@/lib/install/hotel-sample";
import { RESTAURANT_SAMPLE_TYPES, restaurantSampleInstaller } from "@/lib/install/restaurant-sample"; // rst-t5
import { getBusinessType } from "@/lib/business-type";
import { ensureEmployeesForAllUsers } from "@/lib/hr/employee-core";

/**
 * What a fresh business starts with, and what the wizard's "sample data"
 * tick adds on top.
 *
 * `installDefaults` runs for every install: one branch with one register and
 * the default units, because nothing can be sold without them (M2's screens
 * rename and extend them), and the system accounts every journal names
 * (G1, lib/accounting/system-accounts.ts), and an HR file for the owner, who was made
 * before the branch (HRM P2, lib/hr/employee-core.ts). `installSampleData` runs the installers later
 * sessions register here — sample products (M1), customers and suppliers
 * (M3) — and reports how many records they created, so the wizard can say
 * when nothing ships yet.
 */

export interface SampleDataContext {
  ownerId: string;
  businessName: string;
  /** The type the wizard chose (the request's settings read may predate it). */
  businessType?: string;
  /** The wizard's currency, for a sample's prices. */
  currency?: string;
}

export type SampleDataInstaller = (ctx: SampleDataContext) => Promise<number>;

/**
 * Append-only. Each installer is idempotent and returns the records it created.
 * X1: the demo's catalogue, suppliers and customers (lib/install/demo/demo-sample.ts).
 */
export const SAMPLE_DATA_INSTALLERS: SampleDataInstaller[] = [installDemoSample];

export async function installDefaults(): Promise<{ created: number }> {
  const db = getDb();
  let created = 0;

  const [existing] = await db.select({ _id: locations._id }).from(locations).where(eq(locations.isDefault, true)).limit(1);
  let branchId = existing?._id;
  if (!branchId) {
    // No default yet, so this one is it: nothing else to clear (the one-default rule, lib/locations).
    const [main] = await db
      .insert(locations)
      .values({
        name: "Main Branch",
        code: "MAIN",
        isDefault: true,
        isActive: true,
        sellsAtCounter: true,
        stocksInventory: true,
        acceptsReturns: true,
      })
      .returning({ _id: locations._id });
    branchId = main!._id;
    created += 1;
  }

  const [till] = await db.select({ _id: registers._id }).from(registers).where(eq(registers.locationId, branchId)).limit(1);
  if (!till) {
    await db.insert(registers).values({ locationId: branchId, name: "Counter 1", code: "R1", isActive: true });
    created += 1;
  }

  for (const unit of DEFAULT_UNITS) {
    // A unit of that name already there is kept as it is (the name is unique).
    const inserted = await db
      .insert(units)
      .values({ ...unit, isActive: true })
      .onConflictDoNothing({ target: units.name })
      .returning({ _id: units._id });
    created += inserted.length;
  }

  created += (await ensureSystemAccounts()).created;
  // G2: the first expense categories (expense accounts under operating expenses).
  created += (await ensureExpenseCategories()).created;
  // HRM P2: every login has an HR file; the owner's needs the branch above.
  created += await ensureEmployeesForAllUsers();

  return { created };
}

/**
 * Hotel T5 (B5, M12): types whose sample is their own, in the preset's categories, so those categories are written with
 * the sample too (the retail demo's catalogue brings its own categories instead).
 */
const OWN_SAMPLE: Readonly<Record<string, SampleDataInstaller>> = {
  hotel: installHotelSample,
  // --- rst-t5 --- a restaurant's sample is a food menu in its preset's categories.
  ...Object.fromEntries(RESTAURANT_SAMPLE_TYPES.map((type) => [type, restaurantSampleInstaller(type)])),
};

/** Whether the preset's categories are written for this type when the wizard's sample data is ticked. */
export function presetCategoriesWithSample(businessType: string): boolean {
  return businessType in OWN_SAMPLE;
}

export async function installSampleData(ctx: SampleDataContext): Promise<{ created: number }> {
  const own = OWN_SAMPLE[ctx.businessType ?? (await getBusinessType())];
  if (own) return { created: await own(ctx) };
  let created = 0;
  for (const installer of SAMPLE_DATA_INSTALLERS) {
    created += await installer(ctx);
  }
  return { created };
}
