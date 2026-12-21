import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { FixedAssetCreateSchema, FixedAssetListQuerySchema } from "@/lib/accounting/books-tools-schemas";
import { createFixedAsset, listFixedAssets } from "@/lib/accounting/fixed-assets";
import { requestKeyOf } from "@/lib/accounting/money-docs";

/** GET /api/accounting/fixed-assets — the fixed assets, newest first, with what they cost and what is written off. */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:fixed-assets:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, FixedAssetListQuerySchema);
    return successResponse(await listFixedAssets(query, accountingViewerOf(session.user)));
  },
);

/** POST /api/accounting/fixed-assets — enters a fixed asset; the same Idempotency-Key enters it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:fixed-assets:create", preset: "moderate" },
    idempotency: { routeId: "accounting.fixedAssets.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, FixedAssetCreateSchema);
    const asset = await createFixedAsset(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ asset });
  },
);
