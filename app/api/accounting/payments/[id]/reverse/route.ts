import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { ReverseSchema } from "@/lib/accounting/money-schemas";
import { purchasingActorOf } from "@/lib/purchasing/purchasing-actor";
import { reverseSupplierPayment } from "@/lib/purchasing/supplier-payments";

/**
 * POST /api/accounting/payments/{id}/reverse — undoes a supplier payment (a
 * bounced cheque): its bills owe again, the supplier's payable goes back up,
 * and the books get its mirror. Once.
 */
export const POST = withApi<{ id: string }>(
  {
    auth: "user",
    permission: "accounting.reverse",
    rateLimit: { action: "accounting:payments:reverse", preset: "moderate" },
    idempotency: { routeId: "accounting.payments.reverse", required: true },
  },
  async ({ request, params, session }) => {
    const body = await validateBody(request, ReverseSchema);
    return successResponse({ payment: await reverseSupplierPayment(params.id, body, purchasingActorOf(request, session)) });
  },
);
