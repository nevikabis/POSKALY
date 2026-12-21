import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateOptionalBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { ShipTransferSchema } from "@/lib/inventory/inventory-schemas";
import { shipTransfer } from "@/lib/inventory/transfers";

/**
 * POST /api/inventory/transfers/{id}/ship — the units leave the source branch.
 * 409 with the shortages when the source does not hold enough.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:ship", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.ship" },
  },
  async ({ request, params, session }) => {
    // CRM 2 P35: the serial numbers of the units that leave; a transfer of items without them sends no body.
    const { serials } = await validateOptionalBody(request, ShipTransferSchema);
    return successResponse({ transfer: await shipTransfer(params.id, inventoryActorOf(request, session), serials) });
  },
);
