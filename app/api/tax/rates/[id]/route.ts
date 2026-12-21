import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validatePartialBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { deleteTaxRate, updateTaxRate } from "@/lib/tax/tax-admin";
import { UpdateTaxRateSchema } from "@/lib/tax/tax-admin-schema";

/**
 * PUT /api/tax/rates/{id} — a changed percentage applies to new sales and
 * purchases only: every document snapshots the rate it was charged.
 */
export const PUT = withApi<{ id: string }>(
  // Demo: a settings screen's write; every visitor shares this business's setup.
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:rates:update", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, params, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const input = await validatePartialBody(request, UpdateTaxRateSchema);
    return successResponse({ rate: await updateTaxRate(params.id, input, createAuditContext(request, session)) });
  },
);

/** DELETE /api/tax/rates/{id} — refused (409) while a group charges it. */
export const DELETE = withApi<{ id: string }>(
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:rates:delete", preset: "strict" } },
  async ({ request, params, session }) => {
    assertMayChangeBusinessSettings(session.user);
    await deleteTaxRate(params.id, createAuditContext(request, session));
    return successResponse({ deleted: true });
  },
);
