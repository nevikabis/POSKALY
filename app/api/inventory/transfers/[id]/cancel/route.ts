import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { TransferActionSchema } from "@/lib/inventory/inventory-schemas";
import { cancelTransfer } from "@/lib/inventory/transfers";

/**
 * POST /api/inventory/transfers/{id}/cancel — before shipping nothing has
 * moved; in transit the units return to the source, and nothing may have been
 * received yet.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:cancel", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.cancel" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, TransferActionSchema);
    return successResponse({ transfer: await cancelTransfer(params.id, inventoryActorOf(request, session), note) });
  },
);
