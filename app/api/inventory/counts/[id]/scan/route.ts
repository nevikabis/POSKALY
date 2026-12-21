import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { scanCountItem, scanCountSerial } from "@/lib/inventory/counts";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { CountScanSchema, CountSerialScanSchema } from "@/lib/inventory/inventory-schemas";

/**
 * POST /api/inventory/counts/{id}/scan — one scanned unit (or `quantity`); the item joins the sheet if it is not on it.
 * CRM 2 P35: `{ serial }` scans one unit of an item with serial numbers by its number.
 */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.count", rateLimit: { action: "inventory:counts:scan", preset: "lenient" } },
  async ({ request, params, session }) => {
    const actor = inventoryActorOf(request, session);
    const sent = (await request
      .clone()
      .json()
      .catch(() => null)) as { serial?: unknown } | null;
    if (sent && typeof sent === "object" && "serial" in sent) {
      const { serial } = await validateBody(request, CountSerialScanSchema);
      return successResponse({ count: await scanCountSerial(params.id, serial, actor) });
    }
    const input = await validateBody(request, CountScanSchema);
    return successResponse({ count: await scanCountItem(params.id, input, actor) });
  },
);
