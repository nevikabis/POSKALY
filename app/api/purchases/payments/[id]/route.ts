import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { getSupplierPayment } from "@/lib/purchasing/supplier-payments";

/** GET /api/purchases/payments/{id} — the payment and its allocations. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:payments:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ payment: await getSupplierPayment(params.id, purchasingViewerOf(session.user)) }),
);
