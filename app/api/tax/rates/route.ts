import { assertMayChangeBusinessSettings } from "@/lib/access/scope";
import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { createAuditContext } from "@/lib/audit";
import { createTaxRate, listTaxRates } from "@/lib/tax/tax-admin";
import { TaxRateInputSchema } from "@/lib/tax/tax-admin-schema";

/** GET /api/tax/rates — Settings → Tax: every rate and how many groups charge it. */
export const GET = withApi(
  { auth: "user", permission: "settings.tax", rateLimit: { action: "tax:rates:list", preset: "lenient" } },
  async () => successResponse({ rates: await listTaxRates() }),
);

/** POST /api/tax/rates — a new rate (percent, up to four decimals). */
export const POST = withApi(
  {
    auth: "user",
    permission: "settings.tax",
    rateLimit: { action: "tax:rates:create", preset: "moderate" },
    // Demo: a settings screen's write; every visitor shares this business's setup.
    demo: "block-mutations",
    idempotency: { routeId: "tax.rates.create" },
  },
  async ({ request, session }) => {
    assertMayChangeBusinessSettings(session.user);
    const input = await validateBody(request, TaxRateInputSchema);
    return createdResponse({ rate: await createTaxRate(input, createAuditContext(request, session)) });
  },
);
