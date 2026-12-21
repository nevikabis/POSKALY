import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { scopeOf } from "@/lib/access/scope";
import { MAX_TRANSFER_LINES, TransferLineInputSchema, recordId } from "@/lib/inventory/inventory-schemas";
import { createTransferRequest } from "@/lib/inventory/transfer-requests";
import { stockLocationOf } from "@/lib/locations/stock-source";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadTillRegister } from "@/lib/pos/register-session";

const PosTransferRequestSchema = z.object({
  registerId: recordId,
  fromLocationId: recordId,
  items: z.array(TransferLineInputSchema).min(1, "Add at least one item").max(MAX_TRANSFER_LINES),
  note: z.string().trim().max(2000).optional(),
});

/**
 * POST /api/pos/transfer-requests — the till asks another branch for an item
 * it has run out of (G3 of the branch scope audit). The stock goes to the
 * register's branch; the person working the till (a colleague switched in
 * with their PIN included) asks as themselves. Any cashier may ask: asking
 * moves nothing, and the source branch approves or declines.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "pos.access",
    rateLimit: { action: "pos:transfer-requests", preset: "moderate" },
    idempotency: { routeId: "pos.transfer-requests.create" },
  },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, PosTransferRequestSchema);
    const { locationId } = await loadTillRegister(body.registerId, actor.operator);
    const { operator } = actor;
    // Kiosk mode: a till that sells from another branch's shelves asks for stock onto those shelves,
    // on its own behalf: its cashier need not work at that branch for this request.
    const stockAt = await stockLocationOf(locationId);
    const scope = scopeOf({ isOwner: operator.isOwner, locationIds: operator.locationIds, registerIds: operator.registerIds });
    const askingScope = stockAt !== locationId && scope.locationIds !== null ? { ...scope, locationIds: [...scope.locationIds, stockAt] } : scope;
    const key = request.headers.get("idempotency-key")?.trim();
    const transfer = await createTransferRequest(
      {
        fromLocationId: body.fromLocationId,
        toLocationId: stockAt,
        items: body.items,
        ...(body.note ? { note: body.note } : {}),
        ...(key ? { requestKey: `${operator.id}:${key}`.slice(0, 200) } : {}),
      },
      {
        userId: operator.id,
        name: operator.name || operator.email,
        scope: askingScope,
        permissions: operator.permissions,
        canViewCost: hasPermission(operator.permissions, "products.view_cost"),
        audit: actor.audit,
      },
    );
    return createdResponse({ transfer: { id: transfer.id, number: transfer.number, from: transfer.from, to: transfer.to } });
  },
);
