import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { PurchaseReversalSchema } from "@/lib/purchasing/purchasing-schemas";
import { voidSupplierBill } from "@/lib/purchasing/supplier-bills";

/**
 * POST /api/purchases/bills/{id}/void — undoes a bill recorded by mistake,
 * while nothing paid or credited it: it owes nothing, its goods can be billed
 * again, its invoice number is free and the books get its mirror. Once.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "purchases:bills:void", preset: "moderate" },
    idempotency: { routeId: "purchases.bills.void", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, PurchaseReversalSchema);
    return successResponse({ bill: await voidSupplierBill(params.id, body, purchasingActorOf(request, session)) });
  },
);
