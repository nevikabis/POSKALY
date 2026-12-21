import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { RecordSupplierRefundSchema } from "@/lib/purchasing/purchasing-schemas";
import { refundSupplierAdvance } from "@/lib/purchasing/supplier-payments";

/** POST /api/purchases/payments/{id}/refund — money the supplier paid back of what a payment left unallocated (an advance). */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "purchasing.pay",
    rateLimit: { action: "purchases:payments:refund", preset: "moderate" },
    idempotency: { routeId: "purchases.payments.refund", required: true },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, RecordSupplierRefundSchema);
    const payment = await refundSupplierAdvance(params.id, input, purchasingActorOf(request, session), request.headers.get("idempotency-key") ?? undefined);
    return successResponse({ payment });
  },
);
