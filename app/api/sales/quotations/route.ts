import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import {
  createQuotation,
  CreateQuotationSchema,
  listQuotations,
  QuotationListQuerySchema,
  quotationActorOf,
  quotationRequestKey,
  quotationViewerOf,
} from "@/lib/sales/quotations/quotations";

/**
 * GET /api/sales/quotations — quotations at the caller's branches, newest
 * first: a status tab (Expired read from the last day), search, branch, the
 * Date filter on the issue day. 404 while quotations are switched off.
 */
export const GET = withApi(
  { auth: "user", permission: "quotations.view", rateLimit: { action: "sales:quotations:list", preset: "lenient" } },
  async ({ request, session }) => successResponse(await listQuotations(validateQuery(request, QuotationListQuerySchema), quotationViewerOf(session.user))),
);

/**
 * POST /api/sales/quotations — a new quotation, as a draft or sent at once,
 * priced on the server as a sale would be. A retry with the same
 * Idempotency-Key gets the first one back.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "quotations.create",
    rateLimit: { action: "sales:quotations:create", preset: "moderate" },
    idempotency: { routeId: "sales.quotations.create" },
  },
  async ({ request, session }) => {
    const input = await validateBody(request, CreateQuotationSchema);
    const quotation = await createQuotation(
      { ...input, requestKey: quotationRequestKey(session.user.id, request.headers.get("idempotency-key")) },
      quotationActorOf(request, session),
    );
    return createdResponse({ quotation });
  },
);
