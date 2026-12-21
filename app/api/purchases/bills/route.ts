import { withApi } from "@/lib/api/handler";
import { listFileQuery } from "@/lib/exports/list-document";
import { listFileAnswer } from "@/lib/exports/list-file";
import { supplierBillListDocument } from "@/lib/purchasing/purchase-list-documents";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { purchasingActorOf, purchasingViewerOf, requestKeyOf } from "@/lib/purchasing/purchasing-actor";
import { CreateSupplierBillSchema, SupplierBillListQuerySchema } from "@/lib/purchasing/purchasing-schemas";
import { createSupplierBill, listSupplierBills } from "@/lib/purchasing/supplier-bills";

/**
 * GET /api/purchases/bills — supplier bills at the caller's branches; open and
 * overdue ones by due date. With `format=csv|pdf` (and `locale`), the file of
 * the filtered list, every row up to the export limit.
 */
export const GET = withApi(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:bills:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, SupplierBillListQuerySchema.extend(listFileQuery));
    const viewer = purchasingViewerOf(session.user);
    if (query.format === "json") return successResponse(await listSupplierBills(query, viewer));
    return listFileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope: viewer.scope,
      locationId: query.location,
      date: query.date,
      rows: async (limit) => (await listSupplierBills({ ...query, page: 1, limit }, viewer)).items,
      build: supplierBillListDocument,
    });
  },
);

/**
 * POST /api/purchases/bills — a supplier's bill: goods from receipts (never
 * more than arrived) and charges. A retry with the same Idempotency-Key gets
 * the first bill back; the same supplier invoice number twice is a 409.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "purchasing.bill",
    rateLimit: { action: "purchases:bills:create", preset: "moderate" },
    idempotency: { routeId: "purchases.bills.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CreateSupplierBillSchema);
    const bill = await createSupplierBill(
      { ...input, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      purchasingActorOf(request, session),
    );
    return createdResponse({ bill });
  },
);
