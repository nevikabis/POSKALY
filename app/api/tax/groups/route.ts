import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createTaxGroup, listTaxGroups } from "@/lib/tax/tax-admin";
import { TaxGroupInputSchema } from "@/lib/tax/tax-admin-schema";

/** GET /api/tax/groups — Settings → Tax: every group with its rates, total rate and usage. */
export const GET = withApi(
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:groups:list", preset: "lenient" } },
  async () => successResponse({ groups: await listTaxGroups() }),
);

/** POST /api/tax/groups — a new group (its tax class): rates in order, each simple or compound. */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.tax",
    rateLimit: { action: "tax:groups:create", preset: "moderate" },
    // Demo: a settings screen's write; every visitor shares this business's setup.
    demo: "block-mutations",
    idempotency: { routeId: "tax.groups.create" },
  },
  async ({ request, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const input = await validateBody(request, TaxGroupInputSchema);
    return createdResponse({ group: await createTaxGroup(input, createAuditContext(request, session)) });
  },
);
