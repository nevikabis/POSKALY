import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { TransferAnswerSchema, withdrawTransferRequest } from "@/lib/inventory/transfer-requests";

/** POST /api/inventory/transfers/{id}/withdraw — the branch that asked no longer needs a requested transfer (G3). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:withdraw", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.withdraw" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, TransferAnswerSchema);
    return successResponse({ transfer: await withdrawTransferRequest(params.id, inventoryActorOf(request, session), note) });
  },
);
