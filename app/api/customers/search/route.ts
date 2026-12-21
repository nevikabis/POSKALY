import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { searchCustomers } from "@/lib/customers/customer-search";
import { findCustomerForSale, withTier } from "@/lib/customers/customers";
import { CustomerSearchQuerySchema } from "@/lib/customers/customer-schemas";

/**
 * GET /api/customers/search?q= — the till's customer search: a name, phone
 * or email prefix on indexes, an exact number first, archived customers left
 * out. Answers the sale view of each customer (`CustomerSaleView`). Anyone
 * who works the till may attach a customer, so `pos.access` opens it too.
 */
export const GET = withApi(
  { auth: "user", permission: ["customers.view", "pos.access"] },
  async ({ request }) => {
    const query = validateQuery(request, CustomerSearchQuerySchema);
    // BT port wave 5: `?id=` answers that one customer (the till's appointment and lab handoff), with their tier.
    if (query.id) {
      const found = await findCustomerForSale(query.id);
      return successResponse({ customers: found ? [await withTier(found)] : [] });
    }
    const customers = await searchCustomers(query.q, {
      limit: query.limit,
      includeArchived: query.includeArchived === "true",
    });
    return successResponse({ customers });
  },
);
