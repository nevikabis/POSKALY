import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { AgingQuerySchema } from "@/lib/accounting/money-schemas";
import { payablesAging, payablesAsOfDay } from "@/lib/payables/statements";

/**
 * GET /api/accounting/payables/aging[?location=][&asOf=YYYY-MM-DD] — open bills by days past due per supplier, and unpaid
 * expenses; the viewer's branches. `asOf` (Money review gap 4): as the documents stood at the end of a past day.
 */
export const GET = withApi(
  { auth: "user", permission: ["accounting.view", "purchasing.pay"], rateLimit: { action: "accounting:aging", preset: "lenient" } },
  async ({ request, session }) => {
    const { location, asOf } = validateQuery(request, AgingQuerySchema);
    const asOfDay = await payablesAsOfDay(asOf);
    return successResponse({ aging: await payablesAging(accountingViewerOf(session.user), { locationId: location ?? null, asOfDay }) });
  },
);
