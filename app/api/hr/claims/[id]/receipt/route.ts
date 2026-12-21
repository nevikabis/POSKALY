import { withApi } from "@/lib/api/handler";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { claimReceiptResponse } from "@/lib/hr/claim-receipt-response";
import { openClaimReceipt } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/hr/claims/:id/receipt — the receipt of a claim HR → Claims shows the viewer, from private storage. */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "hr.view", rateLimit: { action: "hr:claims:receipt", preset: "moderate" } },
  async ({ session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    return claimReceiptResponse(await openClaimReceipt(accountingViewerOf(session.user), params.id));
  },
);
