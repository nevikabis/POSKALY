import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { listWithholdingRates } from "@/lib/tax/tax-admin";

/**
 * GET /api/tax/withholding-rates — G16: the withholding rates (Settings →
 * Tax, kind "withholding"), for the supplier form's default and the supplier
 * payment form's picker; whoever edits suppliers or pays them may read them.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: ["suppliers.edit", "suppliers.create", "purchasing.pay", "settings.tax"],
    rateLimit: { action: "tax:withholding:list", preset: "lenient" },
  },
  async () => successResponse({ rates: await listWithholdingRates() }),
);
