import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf } from "@/lib/accounting/accounting-actor";
import { FixedAssetVoidSchema } from "@/lib/accounting/books-tools-schemas";
import { voidFixedAsset } from "@/lib/accounting/fixed-assets";

/** POST /api/accounting/fixed-assets/{id}/void — entered by mistake: every journal it posted is reversed on its own date. */
export const POST = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:fixed-assets:void", preset: "moderate" } },
  async ({ request, params, session }) => {
    const body = await validateBody(request, FixedAssetVoidSchema);
    return successResponse({ asset: await voidFixedAsset(params.id, body, accountingActorOf(request, session)) });
  },
);
