import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { FixedAssetUpdateSchema } from "@/lib/accounting/books-tools-schemas";
import { getFixedAsset, updateFixedAsset } from "@/lib/accounting/fixed-assets";

/** GET /api/accounting/fixed-assets/{id} — one asset, its schedule and its journals. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:fixed-assets:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ asset: await getFixedAsset(params.id, accountingViewerOf(session.user)) }),
);

/** PATCH /api/accounting/fixed-assets/{id} — its name and description (what it cost never changes: void it and enter it again). */
export const PATCH = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.journal", rateLimit: { action: "accounting:fixed-assets:update", preset: "moderate" } },
  async ({ request, params, session }) => {
    const body = await validateBody(request, FixedAssetUpdateSchema);
    return successResponse({ asset: await updateFixedAsset(params.id, body, accountingActorOf(request, session)) });
  },
);
