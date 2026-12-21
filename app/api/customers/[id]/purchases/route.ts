import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { customerDuesReadable } from "@/lib/customers/customer-actor";
import { customerPurchases } from "@/lib/customers/customer-purchases";
import { saleViewerOf } from "@/lib/sales/sale-access";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date");
const QuerySchema = z.object({ from: day.optional(), to: day.optional() });

/**
 * GET /api/customers/{id}/purchases[?from=&to=] — the customer page's
 * Purchases tab (T1): their sales' count and total, returns, first and last
 * purchase and most bought items for a period of business days (none: every
 * date), at the viewer's branches (`sales.view`, as the sales list). "Owes
 * now" only for `customerDuesReadable`. The sales themselves are
 * GET /api/sales?customerId= with the `window` this answers.
 */
export const GET = withApi<{ id: string }>(
  { auth: "user", permission: "sales.view", rateLimit: { action: "customers:purchases", preset: "lenient" } },
  async ({ request, params, session }) => {
    const { from, to } = validateQuery(request, QuerySchema);
    return successResponse(
      await customerPurchases(params.id, { from, to }, { scope: saleViewerOf(session.user).scope, dues: customerDuesReadable(session.user.permissions) }),
    );
  },
);
