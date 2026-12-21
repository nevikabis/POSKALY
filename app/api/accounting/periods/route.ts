import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf, assertWholeBusiness } from "@/lib/accounting/accounting-actor";
import { ClosePeriodSchema } from "@/lib/accounting/accounting-schemas";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { closableMonths, closeFiscalPeriodChecked, latestClosedPeriod, listFiscalPeriods, periodsFor } from "@/lib/accounting/periods";

/**
 * GET /api/accounting/periods — the closes (and reopens), the latest close,
 * and the months that can be closed now. A close's snapshot is the whole
 * business's: a viewer limited to some branches gets the dates, not the figures.
 */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:periods:list", preset: "lenient" } },
  async ({ session }) => {
    const viewer = accountingViewerOf(session.user);
    const [periods, latest, { timezone }] = await Promise.all([listFiscalPeriods(), latestClosedPeriod(), accountingContext()]);
    return successResponse({
      periods: periodsFor(periods, viewer.scope),
      closedThrough: latest?.label ?? null,
      closable: closableMonths(new Date(), timezone, latest?.label ?? null),
      timezone,
    });
  },
);

/**
 * POST /api/accounting/periods — close a finished business month (and
 * everything before it since the last close), keeping a snapshot. Journals
 * dated into it afterwards land in the open period, labelled. It closes
 * every branch's books, so a branch-limited account cannot. The checks of
 * GET /api/accounting/periods/checks run first: with any, 409
 * `CLOSE_CHECKS` (`details.checks`) unless `closeAnyway` with a note.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.close_period",
    rateLimit: { action: "accounting:periods:close", preset: "moderate" },
    idempotency: { routeId: "accounting.periods.close" },
    // A demo's books must stay open for the next visitor.
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const { month, note, closeAnyway } = await validateBody(request, ClosePeriodSchema);
    const actor = accountingActorOf(request, session);
    assertWholeBusiness(actor, "close a period");
    const period = await closeFiscalPeriodChecked(month, { userId: actor.userId, name: actor.name, audit: actor.audit }, { note, closeAnyway });
    return createdResponse({ period });
  },
);
