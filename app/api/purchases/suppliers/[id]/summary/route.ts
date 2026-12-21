import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { supplierPurchaseSummary } from "@/lib/purchasing/supplier-ledger";
import { canSeeSupplierBalance, withoutBalance } from "@/lib/suppliers/suppliers";

/**
 * GET /api/purchases/suppliers/{id}/summary — the supplier page's Purchases tab.
 * The business-wide payable only with `suppliers.view_balance`; the counts and
 * open bills stay, within the viewer's branches.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "purchasing.view", rateLimit: { action: "purchases:suppliers:summary", preset: "lenient" } },
  async ({ params, session, permissions }) => {
    const summary = await supplierPurchaseSummary(params.id, purchasingViewerOf(session.user));
    return successResponse({ summary: canSeeSupplierBalance(permissions) ? summary : withoutBalance(summary) });
  },
);
