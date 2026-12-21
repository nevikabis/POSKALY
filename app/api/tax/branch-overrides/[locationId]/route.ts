import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { listBranchTaxOverrides, setBranchTaxOverrides } from "@/lib/tax/tax-admin";
import { TaxBranchOverridesSchema } from "@/lib/tax/tax-admin-schema";

/** GET /api/tax/branch-overrides/{locationId} — G14: the groups this branch charges something else for. */
export const GET = withApi<{ locationId: string }>(
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:overrides:list", preset: "lenient" } },
  async ({ params }) => successResponse({ overrides: await listBranchTaxOverrides(params.locationId) }),
);

/**
 * PUT /api/tax/branch-overrides/{locationId} — G14: the branch's whole list
 * of overrides at once; an empty list takes them all away. New sales at the
 * branch charge them; past sales keep what they were charged.
 */
export const PUT = withApi<{ locationId: string }>(
  // Demo: a settings screen's write; every visitor shares this business's setup.
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:overrides:set", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, params, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const input = await validateBody(request, TaxBranchOverridesSchema);
    return successResponse({
      overrides: await setBranchTaxOverrides(params.locationId, input.overrides, createAuditContext(request, session)),
    });
  },
);
