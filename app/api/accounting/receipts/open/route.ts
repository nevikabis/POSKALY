import { withApi } from "@/lib/api/handler";
import { AuthorizationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { accountingViewerOf } from "@/lib/accounting/accounting-actor";
import { OpenDuesQuerySchema } from "@/lib/accounting/money-schemas";
import { posActorOf } from "@/lib/pos/pos-actor";
import { openCustomerDues, type ReceiptViewer } from "@/lib/receivables/customer-receipts";

/**
 * GET /api/accounting/receipts/open?customerId=[&till=1] — the customer's
 * credit dues and opening dues the caller may collect, oldest first, their
 * deposit balances (shown only: the till collects those) and their advance
 * not applied yet (the receipt form; with `till=1`, the till's dialog, read
 * as the person working it).
 */
export const GET = withApi(
  { auth: "user", permission: ["sales.receipt", "pos.access"], rateLimit: { action: "accounting:receipts:open", preset: "lenient" } },
  async ({ request, session }) => {
    const { customerId } = validateQuery(request, OpenDuesQuerySchema);
    let viewer: ReceiptViewer = accountingViewerOf(session.user);
    if (new URL(request.url).searchParams.get("till") === "1") {
      const { operator, viewer: pos } = await posActorOf(request, session);
      viewer = { userId: operator.id, name: operator.name, scope: pos.scope, permissions: operator.permissions };
    }
    if (!hasPermission(viewer.permissions, "sales.receipt")) throw new AuthorizationError("You cannot take payments against dues");
    return successResponse(await openCustomerDues(customerId, viewer));
  },
);
