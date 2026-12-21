import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { AgingQuerySchema } from "@/lib/accounting/money-schemas";
import { assertAsOfNotFuture, receivablesAging } from "@/lib/receivables/statements";
import { STATEMENT_PERMISSIONS } from "@/lib/accounting/statements/statement-permissions";

/**
 * GET /api/accounting/receivables/aging[?location=&asOf=] — customers' open dues by days past
 * their due day, with their advances; the viewer's branches. `asOf` (Money review C2 item 1):
 * a past business day, rebuilt from the documents' dated history; never a day after today.
 */
export const GET = withApi(
  { auth: "user", permission: [...STATEMENT_PERMISSIONS.receivablesAging], rateLimit: { action: "accounting:aging", preset: "lenient" } },
  async ({ request, session }) => {
    const { location, asOf } = validateQuery(request, AgingQuerySchema);
    await assertAsOfNotFuture(asOf);
    return successResponse({ aging: await receivablesAging(accountingViewerOf(session.user), { locationId: location ?? null, asOfDay: asOf ?? null }) });
  },
);
