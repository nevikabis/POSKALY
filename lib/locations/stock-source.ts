import "server-only";
import { isValidId } from "@/lib/ids";

import { eq } from "drizzle-orm";
import { getDb } from "@/lib/pg/client";
import { locations } from "@/lib/pg/schema";
import type { Executor } from "@/lib/pg/transaction";

/**
 * Kiosk mode: the branch whose shelves a sale at `locationId` takes from.
 * A branch that holds stock sells its own; one that holds none sells from
 * the branch it names (`locations.stock_from_location_id`, set in Settings →
 * Branches). With no source named it is itself, and the stock ledger turns
 * a tracked item away there as before ("This branch does not hold stock").
 *
 * The sale, its return and its void stay the kiosk's (its takings, its
 * till, its reports); only the stock moves at the source. The till reads
 * the source's figures through the same answer (lib/pos/list-products.ts).
 *
 * `tx` reads inside the caller's transaction.
 */
export async function stockLocationOf(locationId: string, tx?: Executor | null): Promise<string> {
  if (!isValidId(locationId)) return locationId;
  const executor = tx ?? getDb();
  const [branch] = await executor
    .select({ stocksInventory: locations.stocksInventory, stockFromLocationId: locations.stockFromLocationId })
    .from(locations)
    .where(eq(locations._id, locationId))
    .limit(1);
  if (branch && branch.stocksInventory === false && branch.stockFromLocationId) return branch.stockFromLocationId;
  return locationId;
}
