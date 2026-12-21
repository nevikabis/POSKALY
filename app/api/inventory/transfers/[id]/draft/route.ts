import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { returnTransferToDraft } from "@/lib/inventory/transfers";

/** POST /api/inventory/transfers/{id}/draft — a ready transfer goes back to draft to be edited. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "inventory.transfer", rateLimit: { action: "inventory:transfers:draft", preset: "moderate" } },
  async ({ request, params, session }) =>
    successResponse({ transfer: await returnTransferToDraft(params.id, inventoryActorOf(request, session)) }),
);
