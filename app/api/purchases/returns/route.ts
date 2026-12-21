import { withApi } from "@/lib/api/handler";
import { listFileQuery } from "@/lib/exports/list-document";
import { listFileAnswer } from "@/lib/exports/list-file";
import { purchaseReturnListDocument } from "@/lib/purchasing/purchase-list-documents";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { createPurchaseReturn, listPurchaseReturns } from "@/lib/purchasing/purchase-returns";
import { purchasingActorOf, purchasingViewerOf, requestKeyOf } from "@/lib/purchasing/purchasing-actor";
import { CreatePurchaseReturnSchema, PurchaseReturnListQuerySchema } from "@/lib/purchasing/purchasing-schemas";

/**
 * GET /api/purchases/returns — purchase returns (debit notes) at the caller's
 * branches, newest first. With `format=csv|pdf` (and `locale`), the file of the
 * filtered list, every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:returns:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, PurchaseReturnListQuerySchema.extend(listFileQuery));
    const viewer = purchasingViewerOf(session.user);
    if (query.format === "json") return successResponse(await listPurchaseReturns(query, viewer));
    return listFileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location,
      date: query.date,
      rows: async (limit) => (await listPurchaseReturns({ ...query, page: 1, limit }, viewer)).items,
      build: purchaseReturnListDocument,
    });
  },
);

/**
 * POST /api/purchases/returns — goods back to the supplier against their
 * receipt; the units leave stock with it. A retry with the same
 * Idempotency-Key changes nothing.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "purchasing.return",
    rateLimit: { action: "purchases:returns:create", preset: "moderate" },
    idempotency: { routeId: "purchases.returns.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CreatePurchaseReturnSchema);
    const purchaseReturn = await createPurchaseReturn(
      { ...input, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      purchasingActorOf(request, session),
    );
    return createdResponse({ return: purchaseReturn });
  },
);
