import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { getGoodsReceipt } from "@/lib/purchasing/goods-receipts";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";

/** GET /api/purchases/receipts/{id} — the receipt with what is billed and returned of each line. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:receipts:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ receipt: await getGoodsReceipt(params.id, purchasingViewerOf(session.user)) }),
);
