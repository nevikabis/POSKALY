import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { inventoryActorOf } from "@/lib/inventory/inventory-actor";
import { ReceiveTransferSchema } from "@/lib/inventory/inventory-schemas";
import { receiveTransfer } from "@/lib/inventory/transfers";

/**
 * POST /api/inventory/transfers/{id}/receive — units arrive at the
 * destination: accepted ones are added to its stock, rejected ones are
 * written off as an adjustment. A retry with the same Idempotency-Key
 * changes nothing the second time; the header is required, since a receipt
 * sent twice under no key would land its units twice.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "inventory.transfer",
    rateLimit: { action: "inventory:transfers:receive", preset: "moderate" },
    idempotency: { routeId: "inventory.transfers.receive", required: true },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, ReceiveTransferSchema);
    const key = request.headers.get("idempotency-key")?.trim();
    return successResponse({
      transfer: await receiveTransfer(params.id, input, inventoryActorOf(request, session), key),
    });
  },
);
