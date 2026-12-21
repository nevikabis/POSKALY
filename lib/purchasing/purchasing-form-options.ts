import "server-only";

import { and, asc, inArray, sql } from "drizzle-orm";
import { idOf } from "@/lib/inventory/stock-db";
import { db } from "@/lib/pg/client";
import { locations } from "@/lib/pg/schema";
import type { PurchasingViewer } from "@/lib/purchasing/purchasing-actor";
import { businessContext, purchasingSettings } from "@/lib/purchasing/purchasing-context";
import { loadTaxTables } from "@/lib/tax/tax-data";
import type { ResolvedTaxGroup } from "@/lib/tax/tax-groups";
import type { TaxRoundingMode } from "@/lib/tax/tax-constants";
import { businessDay } from "@/lib/dates/business-time";

/**
 * What the purchase forms need around their lines: the branches this viewer
 * may buy for (and which of them hold stock), the tax groups the forms price
 * a preview with (the very objects the server prices with), the currency and
 * rounding. One request per form.
 */

export interface PurchasingFormOptions {
  currency: string;
  rounding: TaxRoundingMode;
  branches: Array<{ id: string; name: string; holdsStock: boolean; isDefault: boolean }>;
  taxGroups: ResolvedTaxGroup[];
  /** The business's today, "YYYY-MM-DD" (a date field's default and its last day). */
  today: string;
}

export async function purchasingFormOptions(viewer: PurchasingViewer): Promise<PurchasingFormOptions> {
  const ids = viewer.scope.locationIds;
  const [settings, tables, branches, { timezone }] = await Promise.all([
    purchasingSettings(),
    loadTaxTables(),
    ids !== null && ids.length === 0
      ? Promise.resolve([])
      : db
          .select({ _id: locations._id, name: locations.name, stocksInventory: locations.stocksInventory, isDefault: locations.isDefault })
          .from(locations)
          .where(and(sql`${locations.isActive}`, ids === null ? undefined : inArray(locations._id, ids.map(idOf))))
          // The default first, then by name: Mongo's `.sort({ isDefault: -1, name: 1 })`, its binary order.
          .orderBy(sql`${locations.isDefault} desc`, sql`${locations.name} collate "C"`, asc(locations._id)),
    businessContext(),
  ]);
  return {
    currency: settings.currency,
    rounding: settings.rounding,
    branches: branches.map((branch) => ({
      id: String(branch._id),
      name: branch.name,
      holdsStock: branch.stocksInventory !== false,
      isDefault: branch.isDefault === true,
    })),
    taxGroups: [...tables.groups.values()].sort((a, b) => a.name.localeCompare(b.name)),
    today: businessDay(new Date(), timezone),
  };
}
