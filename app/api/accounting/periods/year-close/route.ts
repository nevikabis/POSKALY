import { withApi } from "@/lib/api/handler";
import { createdResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, assertWholeBusiness } from "@/lib/accounting/accounting-actor";
import { CloseFiscalYearSchema } from "@/lib/accounting/accounting-schemas";
import { closeFiscalYearChecked } from "@/lib/accounting/year-close";

/**
 * POST /api/accounting/periods/year-close — lock every still-open calendar
 * month in a completed financial year, oldest first. The first month whose
 * books check refuses stops the run; the response names it. No journal is
 * written: retained earnings are derived by the balance sheet.
 */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.close_period",
    rateLimit: { action: "accounting:periods:year-close", preset: "strict" },
    idempotency: { routeId: "accounting.periods.year-close" },
    demo: "block-mutations",
  },
  async ({ request, session }) => {
    const { fiscalYearStart } = await validateBody(request, CloseFiscalYearSchema);
    const actor = accountingActorOf(request, session);
    assertWholeBusiness(actor, "close a financial year");
    return createdResponse(await closeFiscalYearChecked(fiscalYearStart, { userId: actor.userId, name: actor.name, audit: actor.audit }));
  },
);
