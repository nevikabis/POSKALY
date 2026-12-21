import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { cashBankOverview } from "@/lib/banking/cash-bank";

/** GET /api/accounting/cash-bank — the money accounts with their balances (the viewer's branches) and what each branch's cash is. */
export const GET = withApi(
  { auth: "user", permission: ["accounting.view", "accounting.transfers"], rateLimit: { action: "accounting:cash-bank", preset: "lenient" } },
  async ({ session }) => successResponse({ overview: await cashBankOverview(accountingViewerOf(session.user)) }),
);
