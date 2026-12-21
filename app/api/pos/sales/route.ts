import { ApiError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { afterResponse } from "@/lib/after-response";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { giftCardSecretsForSaleAnswer } from "@/lib/gift-cards/gift-cards";
import { findRegister } from "@/lib/locations/registers";
import { notifySyncNeedsReview } from "@/lib/notifications/instant-events";
import { operatorMayWork } from "@/lib/pos/operator";
import { posActorOf } from "@/lib/pos/pos-actor";
import { createSale } from "@/lib/sales/create-sale";
import { saleDetail, searchSalesForTill } from "@/lib/sales/sale-read";
import { PosSaleBodySchema } from "@/lib/sales/sale-schemas";

/**
 * POST /api/pos/sales — ring up a sale at the register (lib/sales/create-sale.ts).
 *
 * `lenient` per cashier: a full offline outbox replays back to back, and a
 * refusal still keeps the sale (the drain reads 429 as "try later"). The
 * sale's own `clientRequestId` is its idempotency key: a retry, or a replay,
 * answers with the first sale and `replayed: true`.
 */
export const POST = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:sales", preset: "lenient" }, requestScope: true },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const body = await validateBody(request, PosSaleBodySchema);
    let result: Awaited<ReturnType<typeof createSale>>;
    try {
      result = await createSale({ ...body, channel: "pos" }, actor);
    } catch (error) {
      // N1: an offline sale the server refuses on its merits lands on the
      // till's review list (lib/pos/offline-sync.ts `classifySyncResponse`:
      // any 4xx but 401 and 429); the people who can sort it out are told.
      const status = error instanceof ApiError ? error.statusCode : 500;
      if (!body.kioskOrderId && body.localReceiptNumber && body.clientRequestId && status >= 400 && status < 500 && status !== 401 && status !== 429) {
        const reason = error instanceof Error ? error.message : String(error);
        afterResponse(async () => {
          const register = await findRegister({ locationIds: null, registerIds: null }, String(body.registerId));
          // Only a till this cashier works: the register comes from the body, and
          // a refusal for standing at another branch's till is not that branch's
          // review (Q1: anyone could raise one there with a made-up receipt).
          if (!register || !operatorMayWork(actor.operator, { locationId: register.locationId, registerId: String(body.registerId) })) return;
          await notifySyncNeedsReview({
            clientRequestId: body.clientRequestId!,
            locationId: register.locationId,
            registerName: register.name,
            receiptNumber: body.localReceiptNumber,
            reason,
          });
        });
      }
      throw error;
    }
    const detail = await saleDetail(result.sale);
    // L1: the codes (and PINs) of gift cards this sale minted, for the receipt to print — again on a
    // replay to the cashier who rang it (its first answer was lost), else the cards a manager must show again.
    const giftCards = await giftCardSecretsForSaleAnswer(result.sale, { replayed: result.replayed, operatorId: actor.operator.id });
    if (result.replayed) return successResponse({ ...detail, replayed: true, ...giftCards });
    return createdResponse({ ...detail, replayed: false, ...giftCards });
  },
);

/**
 * GET /api/pos/sales?search=&due=1&registerId= — the register's own sales,
 * for collecting a balance, a return, or a receipt sent again.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:sales:search", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const { searchParams } = new URL(request.url);
    return successResponse(
      await searchSalesForTill({
        scope: actor.viewer.scope,
        search: searchParams.get("search") || undefined,
        registerId: searchParams.get("registerId") || undefined,
        locationId: searchParams.get("locationId") || undefined,
        dueOnly: searchParams.get("due") === "1",
      }),
    );
  },
);
