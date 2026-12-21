import "server-only";

import { getViewer } from "@/lib/access/viewer";
import { NotFoundError } from "@/lib/api/errors";
import { isValidId } from "@/lib/ids";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { getWarrantyClaim, listWarrantyClaims, type WarrantyClaimListRow, type WarrantyClaimView } from "./warranty-claims";

/**
 * BT port wave 4: what the warranty claim pages read (posmic apps/web/lib/inventory/stock-ops-page-data.ts, the
 * warranty part). Posmic reads its native routes; here the page calls the service with the signed-in person's viewer.
 */

export type WarrantyClaim = WarrantyClaimView;
export type WarrantyClaimRow = WarrantyClaimListRow;

async function viewer() {
  const session = await getViewer();
  if (!session) throw new NotFoundError("Session");
  return inventoryViewerOf(session.user as never);
}

/** Inventory → Warranty claims: the newest 200 at the person's branches. */
export async function warrantyListPageData(): Promise<WarrantyClaimRow[]> {
  return (await listWarrantyClaims({ page: 1, limit: 200, status: "all" } as never, await viewer())).items;
}

/** One claim, or null (no record id, or not found). */
export async function warrantyClaimPageData(id: string): Promise<WarrantyClaim | null> {
  if (!isValidId(id)) return null;
  try {
    return await getWarrantyClaim(id, await viewer());
  } catch (error) {
    if (error instanceof NotFoundError) return null;
    throw error;
  }
}
