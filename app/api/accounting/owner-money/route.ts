import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { OwnerMoneyListQuerySchema, OwnerMoneySchema } from "@/lib/accounting/owner-loans-schemas";
import { createOwnerMoney, listOwnerMoney } from "@/lib/accounting/owner-loans";

/** GET /api/accounting/owner-money — the owner's money put in and taken out (Money review gap 16), newest first, with the period's totals. */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:owner-money:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, OwnerMoneyListQuerySchema);
    return successResponse(await listOwnerMoney(query, accountingViewerOf(session.user)));
  },
);

/** POST /api/accounting/owner-money — the owner put money in or took it out; the same Idempotency-Key records it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:owner-money:create", preset: "moderate" },
    idempotency: { routeId: "accounting.owner-money.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, OwnerMoneySchema);
    const entry = await createOwnerMoney(
      { ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) },
      accountingActorOf(request, session),
    );
    return createdResponse({ entry });
  },
);
