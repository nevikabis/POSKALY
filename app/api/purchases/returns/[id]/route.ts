import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getPurchaseReturn } from "@/lib/purchasing/purchase-returns";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";

/** GET /api/purchases/returns/{id} — the debit note with its unbilled and billed parts. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:returns:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ return: await getPurchaseReturn(params.id, purchasingViewerOf(session.user)) }),
);
