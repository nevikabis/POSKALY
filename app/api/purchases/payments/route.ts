import { withApi } from "@/lib/api/handler";
import { listFileQuery } from "@/lib/exports/list-document";
import { listFileAnswer } from "@/lib/exports/list-file";
import { supplierPaymentListDocument } from "@/lib/purchasing/purchase-list-documents";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { purchasingActorOf, purchasingViewerOf, requestKeyOf } from "@/lib/purchasing/purchasing-actor";
import { RecordSupplierPaymentSchema, SupplierPaymentListQuerySchema } from "@/lib/purchasing/purchasing-schemas";
import { listSupplierPayments, recordSupplierPayment } from "@/lib/purchasing/supplier-payments";

/**
 * GET /api/purchases/payments — supplier payments from the caller's branches,
 * newest first. With `format=csv|pdf` (and `locale`), the file of the filtered
 * list, every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:payments:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, SupplierPaymentListQuerySchema.extend(listFileQuery));
    const viewer = purchasingViewerOf(session.user);
    if (query.format === "json") return successResponse(await listSupplierPayments(query, viewer));
    return listFileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location,
      date: query.date,
      rows: async (limit) => (await listSupplierPayments({ ...query, page: 1, limit }, viewer)).items,
      build: supplierPaymentListDocument,
    });
  },
);

/**
 * POST /api/purchases/payments — money paid to a supplier, allocated across
 * their open bills; the rest stays an advance. A retry with the same
 * Idempotency-Key changes nothing.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "purchasing.pay",
    rateLimit: { action: "purchases:payments:create", preset: "moderate" },
    idempotency: { routeId: "purchases.payments.create", required: true },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, RecordSupplierPaymentSchema);
    const payment = await recordSupplierPayment(
      { ...input, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      purchasingActorOf(request, session),
    );
    return createdResponse({ payment });
  },
);
