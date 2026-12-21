import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { TransferAnswerSchema, approveTransferRequest } from "@/lib/inventory/transfer-requests";

/** POST /api/inventory/transfers/{id}/approve — the source will send a requested transfer: it becomes ready to ship (G3). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:approve", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.approve" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, TransferAnswerSchema);
    return successResponse({ transfer: await approveTransferRequest(params.id, inventoryActorOf(request, session), note) });
  },
);
