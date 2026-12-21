import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { TrialBalanceQuerySchema } from "@/lib/accounting/accounting-schemas";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { trialBalanceDocument } from "@/lib/accounting/ledger-documents";
import { fileAnswer } from "@/lib/accounting/statements/statement-request";
import { trialBalance } from "@/lib/accounting/trial-balance";
import { businessDay } from "@/lib/dates/business-time";
import { accountingContext } from "@/lib/accounting/accounting-context";

/**
 * GET /api/accounting/trial-balance?asOf=&from=&location=&byLocation=1&format=json|csv|pdf&locale=
 * — every account's totals in the caller's branches; with `format`, the file
 * of what the screen shows.
 */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:trial-balance", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, TrialBalanceQuerySchema);
    const { scope } = accountingViewerOf(session.user);
    const tb = await trialBalance(scope, {
      asOf: query.asOf ?? null,
      from: query.from ?? null,
      locationId: query.location ?? null,
      byLocation: query.byLocation,
    });
    if (query.format === "json") return successResponse(tb);
    const asOf = query.asOf ?? businessDay(new Date(), (await accountingContext()).timezone);
    const branchNames = query.byLocation
      ? Object.fromEntries((await visibleBranches(scope)).map((branch) => [branch._id, branch.name]))
      : {};
    return fileAnswer({
      format: query.format,
      locale: query.locale,
      cookies: request.cookies,
      scope,
      locationId: query.location ?? null,
      build: (ctx) =>
        trialBalanceDocument(
          { trialBalance: tb, asOf, from: query.from ?? null, locationId: query.location ?? null, byLocation: query.byLocation, scoped: scope.locationIds !== null, branchNames },
          ctx,
        ),
    });
  },
);
