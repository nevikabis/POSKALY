import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { listGoodsReceipts, receiveGoods } from "@/lib/purchasing/goods-receipts";
import { purchasingActorOf, purchasingViewerOf, requestKeyOf } from "@/lib/purchasing/purchasing-actor";
import { GoodsReceiptListQuerySchema, ReceiveGoodsSchema } from "@/lib/purchasing/purchasing-schemas";

/** GET /api/purchases/receipts — goods receipts at the caller's branches, newest first. */
export const GET = withApi(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:receipts:list", preset: "lenient" } },
  async ({ request, session }) =>
    successResponse(await listGoodsReceipts(validateQuery(request, GoodsReceiptListQuerySchema), purchasingViewerOf(session.user))),
);

/**
 * POST /api/purchases/receipts — goods arrive, against an order or without
 * one; their stock comes in with the receipt. A retry with the same
 * Idempotency-Key changes nothing.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "purchasing.receive",
    rateLimit: { action: "purchases:receipts:create", preset: "moderate" },
    idempotency: { routeId: "purchases.receipts.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, ReceiveGoodsSchema);
    const receipt = await receiveGoods(
      { ...input, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      purchasingActorOf(request, session),
    );
    return createdResponse({ receipt });
  },
);
