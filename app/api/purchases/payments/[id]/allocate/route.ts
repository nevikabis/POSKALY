import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { AllocateSupplierPaymentSchema } from "@/lib/purchasing/purchasing-schemas";
import { allocateSupplierPayment } from "@/lib/purchasing/supplier-payments";

/** POST /api/purchases/payments/{id}/allocate — allocates what a payment left unallocated (an advance) to open bills. */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "purchasing.pay",
    rateLimit: { action: "purchases:payments:allocate", preset: "moderate" },
    idempotency: { routeId: "purchases.payments.allocate", required: true },
  },
  async ({ request, params, session }) => {
    const input = await validateBody(request, AllocateSupplierPaymentSchema);
    const payment = await allocateSupplierPayment(params.id, input, purchasingActorOf(request, session), request.headers.get("idempotency-key") ?? undefined);
    return successResponse({ payment });
  },
);
