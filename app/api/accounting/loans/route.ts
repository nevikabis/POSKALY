import { withApi } from "@/lib/api/handler";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody, validateQuery } from "@/lib/api/validate";
import { accountingActorOf, accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { requestKeyOf } from "@/lib/accounting/money-docs";
import { LoanListQuerySchema, LoanSchema } from "@/lib/accounting/owner-loans-schemas";
import { createLoan, listLoans } from "@/lib/accounting/owner-loans";

/** GET /api/accounting/loans — the loans the business received (Money review gap 16), each with its repayments and what is left. */
export const GET = withApi(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:loans:list", preset: "lenient" } },
  async ({ request, session }) => {
    const query = validateQuery(request, LoanListQuerySchema);
    return successResponse(await listLoans(query, accountingViewerOf(session.user)));
  },
);

/** POST /api/accounting/loans — a loan received into a cash or bank account; the same Idempotency-Key records it once. */
export const POST = withApi(
  {
    auth: "user",
    permission: "accounting.journal",
    rateLimit: { action: "accounting:loans:create", preset: "moderate" },
    idempotency: { routeId: "accounting.loans.create", required: true },
  },
  async ({ request, session }) => {
    const body = await validateBody(request, LoanSchema);
    const loan = await createLoan({ ...body, requestKey: requestKeyOf(session.user.id, request.headers.get("idempotency-key")) }, accountingActorOf(request, session));
    return createdResponse({ loan });
  },
);
