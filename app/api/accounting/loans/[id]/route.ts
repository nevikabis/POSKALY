import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { getLoan } from "@/lib/accounting/owner-loans";

/** GET /api/accounting/loans/{id} — one loan with its repayments (404 outside the viewer's branches). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "accounting.view", rateLimit: { action: "accounting:loans:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ loan: await getLoan(params.id, accountingViewerOf(session.user)) }),
);
