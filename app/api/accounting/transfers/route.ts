import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { FundTransferListQuerySchema, FundTransferSchema } from "@/lib/accounting/money-schemas";
import { createFundTransfer, listFundTransfers } from "@/lib/banking/fund-transfers";

/** GET /api/accounting/transfers — money moved between the business's accounts, newest first. */
export const GET = withApi(
  { auth: "user", permission: ["accounting.transfers", "accounting.view"], rateLimit: { action: "accounting:transfers:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, FundTransferListQuerySchema);
    return successResponse(await listFundTransfers({ ...query, accountId: query.account }, accountingViewerOf(session.user)));
  },
);

/** POST /api/accounting/transfers — money moved from one cash or bank account to another; the same Idempotency-Key moves it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.transfers",
    rateLimit: { action: "accounting:transfers:create", preset: "moderate" },
    idempotency: { routeId: "accounting.transfers.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, FundTransferSchema);
    const transfer = await createFundTransfer(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ transfer });
  },
);
