import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { markTransferReady } from "@/lib/inventory/transfers";

/** POST /api/inventory/transfers/{id}/ready — a draft becomes ready to ship. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.transfer", rateLimit: { action: "inventory:transfers:ready", preset: "moderate" } },
  async ({ request, params, session }) =>
    successResponse({ transfer: await markTransferReady(params.id, inventoryActorOf(request, session)) }),
);
