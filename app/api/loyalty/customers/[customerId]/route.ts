import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { findCustomerForSale } from "@/lib/customers/customers";
import { loyaltyHistory, loyaltySummary } from "@/lib/loyalty/loyalty";

type Params = { customerId: string };

/**
 * GET /api/loyalty/customers/:customerId?before= — the customer's points:
 * balance, what it is worth, tier and the next one, and the history newest
 * first (`before` = the last row id of the page shown, for the next page).
 * The customer page's Loyalty tab: `customers.view`, as the page itself
 * (G12, 2026-10-19: `loyalty.manage` is the loyalty reports' key now).
 */
export const GET = withApi<Params>(
  { auth: "user", permission: "customers.view" },
  async ({ request, params }) => {
    if (!(await findCustomerForSale(params.customerId))) throw new NotFoundError("Customer");
    const before = request.nextUrl.searchParams.get("before");
    const [summary, history] = await Promise.all([
      loyaltySummary(params.customerId),
      loyaltyHistory(params.customerId, { before, limit: 50 }),
    ]);
    return successResponse({ summary, history });
  },
);
