import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { getFundTransfer } from "@/lib/banking/fund-transfers";

/** GET /api/accounting/transfers/{id} — one transfer (404 outside the viewer's branches). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: ["accounting.transfers", "accounting.view"], rateLimit: { action: "accounting:transfers:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ transfer: await getFundTransfer(params.id, accountingViewerOf(session.user)) }),
);
