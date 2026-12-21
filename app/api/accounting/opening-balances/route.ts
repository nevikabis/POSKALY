import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { OpeningBalanceSchema } from "@/lib/accounting/money-schemas";
import { createOpeningBalance, listOpeningBalances } from "@/lib/banking/opening-balances";

/** GET /api/accounting/opening-balances — every opening balance, newest first (the whole business's). */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:openings:list", preset: "lenient" } },
  async ({ session }) => successResponse({ openings: await listOpeningBalances(accountingViewerOf(session.user)) }),
);

/** POST /api/accounting/opening-balances — an account's balance on the day the books started here, against opening balance equity. */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:openings:create", preset: "moderate" },
    idempotency: { routeId: "accounting.openings.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, OpeningBalanceSchema);
    const opening = await createOpeningBalance(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ opening });
  },
);
