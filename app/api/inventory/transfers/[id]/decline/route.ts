import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { TransferAnswerSchema, declineTransferRequest } from "@/lib/inventory/transfer-requests";

/** POST /api/inventory/transfers/{id}/decline — the source will not send a requested transfer; `note` (the reason) is required (G3). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:decline", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.decline" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, TransferAnswerSchema);
    return successResponse({ transfer: await declineTransferRequest(params.id, inventoryActorOf(request, session), note) });
  },
);
