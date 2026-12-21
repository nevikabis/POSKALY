import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { getSupplierBill } from "@/lib/purchasing/supplier-bills";

/** GET /api/purchases/bills/{id} — the bill with its payments and credits. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:bills:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ bill: await getSupplierBill(params.id, purchasingViewerOf(session.user)) }),
);
