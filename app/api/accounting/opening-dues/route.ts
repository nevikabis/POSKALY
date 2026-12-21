import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { businessDay } from "@/lib/dates/business-time";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { accountingContext } from "@/lib/accounting/accounting-context";
import { visibleBranches } from "@/lib/accounting/accounting-options";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { OpeningDueListQuerySchema, OpeningDueSchema } from "@/lib/accounting/money-schemas";
import { createOpeningDue, listOpeningDues } from "@/lib/accounting/opening-dues";
import { AuthorizationError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";

/** Who reads which party's opening dues: a customer's by those who take their payments, a supplier's by those who pay or buy. */
const READERS = {
  customer: ["accounting.view", "accounting.journal", "sales.receipt"],
  supplier: ["accounting.view", "accounting.journal", "purchasing.pay", "purchasing.view"],
} as const;

/**
 * GET /api/accounting/opening-dues?partyType=customer|supplier&partyId=[&open=1] — a
 * customer's or supplier's opening dues at the caller's branches, newest first (`open`:
 * only what is still owed; the supplier payment screens allocate to those), with the
 * branches and the business day the "Add opening due" dialog offers.
 */
export const GET = withApi(
  {
    auth: "user",
    permission: ["accounting.view", "accounting.journal", "sales.receipt", "purchasing.pay", "purchasing.view"],
    rateLimit: { action: "accounting:opening-dues:list", preset: "lenient" },
  },
  async ({ request, session, permissions }) => {
    const query = validateQuery(request, OpeningDueListQuerySchema);
    if (!hasPermission(permissions, [...READERS[query.partyType]])) throw new AuthorizationError();
    const viewer = accountingViewerOf(session.user);
    const [list, branches, ctx] = await Promise.all([listOpeningDues(query, viewer), visibleBranches(viewer.scope), accountingContext()]);
    return successResponse({ ...list, branches, today: businessDay(new Date(), ctx.timezone) });
  },
);

/** POST /api/accounting/opening-dues — what a customer owed, or a supplier was owed, when the books started here. */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:opening-dues:create", preset: "moderate" },
    idempotency: { routeId: "accounting.opening-dues.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, OpeningDueSchema);
    const openingDue = await createOpeningDue(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ openingDue });
  },
);
