import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { returnPurchaseOrderToDraft } from "@/lib/purchasing/purchase-orders";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { PurchaseNoteSchema } from "@/lib/purchasing/purchasing-schemas";

/** POST /api/purchases/orders/{id}/draft — a sent order back to draft, while nothing has arrived. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "purchasing.approve",
    rateLimit: { action: "purchases:orders:status", preset: "moderate" },
    idempotency: { routeId: "purchases.orders.draft" },
  },
  async ({ request, params, session }) => {
    const { note } = await validateBody(request, PurchaseNoteSchema);
    return successResponse({ order: await returnPurchaseOrderToDraft(params.id, purchasingActorOf(request, session), note) });
  },
);
