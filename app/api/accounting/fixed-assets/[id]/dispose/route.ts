import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { FixedAssetDisposeSchema } from "@/lib/accounting/books-tools-schemas";
import { disposeFixedAsset } from "@/lib/accounting/fixed-assets";

/** POST /api/accounting/fixed-assets/{id}/dispose — sold (with what it fetched and where the money went) or scrapped. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:fixed-assets:dispose", preset: "moderate" } },
  async ({ request, params, session }) => {
    const body = await validateBody(request, FixedAssetDisposeSchema);
    return successResponse({ asset: await disposeFixedAsset(params.id, body, accountingActorOf(request, session)) });
  },
);
