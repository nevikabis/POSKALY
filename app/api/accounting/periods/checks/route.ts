import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf, assertWholeBusiness } from "@/lib/accounting/accounting-actor";
import { PeriodChecksQuerySchema } from "@/lib/accounting/accounting-schemas";
import { closeChecks } from "@/lib/accounting/periods";

/**
 * GET /api/accounting/periods/checks?month=YYYY-MM — what would leave the
 * month short if it were closed now (postings waiting, documents without
 * their journal, a trial balance that does not balance), for the close's
 * confirmation. Reads every branch's documents, so it is the closer's.
 */
export const GET = withApi(
  { auth: "user", permission: "accounting.close_period", rateLimit: { action: "accounting:periods:checks", preset: "strict" } },
  async ({ request, session }) => {
    const { month } = validateQuery(request, PeriodChecksQuerySchema);
    assertWholeBusiness(accountingViewerOf(session.user), "check a month before closing it");
    return successResponse({ checks: await closeChecks(month) });
  },
);
