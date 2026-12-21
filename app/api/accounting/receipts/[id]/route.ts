import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { getCustomerReceipt } from "@/lib/receivables/customer-receipts";

/** GET /api/accounting/receipts/{id} — one receipt (404 outside the viewer's branches). */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: ["sales.receipt", "accounting.view"], rateLimit: { action: "accounting:receipts:get", preset: "lenient" } },
  async ({ params, session }) => successResponse({ receipt: await getCustomerReceipt(params.id, accountingViewerOf(session.user)) }),
);
