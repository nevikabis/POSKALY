import "server-only";

import { and, eq, sql } from "drizzle-orm";
import { ConflictError } from "@/lib/api/errors";
import { saleDraftLines } from "@/lib/pg/schema";
import type { Tx } from "@/lib/pg/transaction";
import { priceTabLines, type PricedLine } from "./tab-lines";
import type { TabView } from "./tab-store";

/**
 * A customer put on a tab (or taken off) changes what their items cost (Posmic RST12B, RG-06, D-350): a customer
 * group's price (lib/customers/group-pricing.ts) applies to them. The items not yet sent are priced again for the tab's
 * new customer the way a change to an item prices it (`priceTabLines`: the product's price at the branch, the group's
 * price where it applies, its options' changes), in the same transaction as the customer change. An item the kitchen
 * has keeps the price it was taken at.
 */

export interface RepricedLine {
  lineId: string;
  priced: PricedLine;
}

/** The tab's items not yet sent, priced for `customerId` (nothing is written). */
export async function openLinesPricedFor(tab: Pick<TabView, "lines" | "locationId">, customerId: string | null): Promise<RepricedLine[]> {
  const open = tab.lines.filter((line) => line.status === "open");
  if (open.length === 0) return [];
  const priced = await priceTabLines(
    open.map((line) => ({
      productId: line.productId,
      variantId: line.variantId,
      qty: line.qty,
      modifiers: line.modifiers.map((choice) => ({ optionId: choice.optionId })),
      note: line.note,
    })),
    { locationId: tab.locationId, customerId },
  );
  return open.map((line, index) => ({ lineId: line.id, priced: priced[index]! }));
}

/** Writes the prices in the caller's transaction (the tab already claimed at the version they were read at); the line keeps its other extensions. */
export async function writeRepricedLines(tx: Tx, tabId: string, lines: readonly RepricedLine[], now: Date): Promise<void> {
  for (const { lineId, priced } of lines) {
    const [changed] = await tx
      .update(saleDraftLines)
      .set({
        unitPrice: priced.unitPrice,
        modifiers: priced.modifiers as unknown as Array<Record<string, unknown>>,
        extensions: sql`${saleDraftLines.extensions} || ${JSON.stringify(priced.extensions)}::jsonb`,
        updatedAt: now,
      })
      .where(and(eq(saleDraftLines._id, lineId), eq(saleDraftLines.draftId, tabId), eq(saleDraftLines.status, "open")))
      .returning({ id: saleDraftLines._id });
    if (!changed) throw new ConflictError("This tab changed meanwhile: load it again");
  }
}
