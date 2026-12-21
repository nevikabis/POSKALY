import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { deleteTaxGroup, updateTaxGroup } from "@/lib/tax/tax-admin";
import { UpdateTaxGroupSchema } from "@/lib/tax/tax-admin-schema";

/** PUT /api/tax/groups/{id} — only the fields sent; new documents charge the new rates. */
export const PUT = withApi<{ id: string }>(
  // Demo: a settings screen's write; every visitor shares this business's setup.
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:groups:update", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, params, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const input = await validatePartialBody(request, UpdateTaxGroupSchema);
    return successResponse({ group: await updateTaxGroup(params.id, input, createAuditContext(request, session)) });
  },
);

/**
 * DELETE /api/tax/groups/{id} — refused (409) while it is the default, or a
 * product, category or branch uses it.
 */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:groups:delete", preset: "strict" } },
  async ({ request, params, session }) => {
    assertMayChangeBusinessSettings(session.user);
    await deleteTaxGroup(params.id, createAuditContext(request, session));
    return successResponse({ deleted: true });
  },
);
