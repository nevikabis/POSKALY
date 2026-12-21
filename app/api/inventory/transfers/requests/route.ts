import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { TransferRequestSchema, createTransferRequest } from "@/lib/inventory/transfer-requests";

/**
 * POST /api/inventory/transfers/requests — ask another branch for stock (G3):
 * a transfer in `requested`, to a branch the caller works at, that the source
 * approves or declines. A retry with the same Idempotency-Key gets the first
 * request back.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:request", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.request" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, TransferRequestSchema);
    const key = request.headers.get("idempotency-key")?.trim();
    const transfer = await createTransferRequest(
      { ...input, ...(key ? { requestKey: `${session.user.id}:${key}`.slice(0, 200) } : {}) },
      inventoryActorOf(request, session),
    );
    return createdResponse({ transfer });
  },
);
