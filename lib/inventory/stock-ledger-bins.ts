import "server-only";

import { assertLocationAccess } from "@/lib/access/scope";
import { audit } from "@/lib/audit";
import { normalizeBin } from "@/lib/inventory/bins";
import type { InventoryActor } from "@/lib/inventory/inventory-actor";
import { checkedLevelTarget, upsertLevelField } from "@/lib/inventory/stock-ledger-reorder";

/**
 * Where an item sits at a branch (lib/inventory/bins.ts). Like the reorder
 * point (stock-ledger-reorder.ts) it is a write to a stock level that is not
 * a movement, so it lives beside the ledger, whose single-writer test allows
 * `stock_levels` writes only in `lib/inventory/stock-ledger*.ts`; it never
 * touches `on_hand` or `avg_cost`. A level that does not exist yet is created
 * empty (0 on hand), which the ledger's drift check treats as consistent.
 */
export async function setStockLevelBin(
  input: { productId: string; variantId?: string | null; locationId: string; bin: string | null },
  actor: InventoryActor,
): Promise<{ productId: string; variantId: string | null; locationId: string; bin: string | null }> {
  assertLocationAccess(actor.scope, input.locationId);
  const { product, location, variantId } = await checkedLevelTarget(input);

  const bin = normalizeBin(input.bin);
  await upsertLevelField({ productId: product._id, variantId, locationId: location._id }, { bin });
  await audit(actor.audit, {
    action: "UPDATE",
    resource: "inventory",
    resourceId: input.productId,
    resourceName: product.name,
    changes: { summary: `Bin at ${location.name}: ${bin ?? "none"}`, after: { bin, variantId, locationId: input.locationId } },
  });
  return { productId: input.productId, variantId, locationId: input.locationId, bin };
}
