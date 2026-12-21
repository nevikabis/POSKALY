import { withApi } from "@/lib/api/handler";
import { claimReceiptResponse } from "@/lib/hr/claim-receipt-response";
import { openMyClaimReceipt } from "@/lib/hr/expense-claims";
import { assertHrFeature, assertHrOn } from "@/lib/hr/hr-switch";

/** GET /api/my-work/claims/:id/receipt — the receipt of one of their own claims, from private storage. */
export const GET = withApi<{ id: string }>(
  { auth: "user", rateLimit: { action: "my-work:claims:receipt", preset: "moderate" } },
  async ({ session, params }) => {
    await assertHrOn();
    await assertHrFeature("claims");
    return claimReceiptResponse(await openMyClaimReceipt(session.user.id, params.id));
  },
);
