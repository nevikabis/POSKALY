import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { purchasingActorOf, requestKeyOf } from "@/lib/purchasing/purchasing-actor";
import { SupplierPaymentRunSchema } from "@/lib/purchasing/purchasing-schemas";
import { runSupplierPayments } from "@/lib/purchasing/supplier-payment-run";

/**
 * POST /api/purchases/payments/run — Money review gap 3: several suppliers
 * paid at once from Payables, one ordinary payment each, oldest bill first.
 * A short cash account refuses the whole run (409 CASH_SHORT) before anyone
 * is paid; otherwise the answer lists, per supplier, the payment made or why
 * not. A retry with the same Idempotency-Key pays nobody twice.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "purchasing.pay",
    rateLimit: { action: "purchases:payments:run", preset: "moderate" },
    idempotency: { routeId: "purchases.payments.run", required: true },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, SupplierPaymentRunSchema);
    const run = await runSupplierPayments(
      { ...input, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      purchasingActorOf(request, session),
    );
    return successResponse({ run });
  },
);
