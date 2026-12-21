import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { SupplierSearchQuerySchema } from "@/lib/suppliers/supplier-schemas";
import { canSeeSupplierBalance, searchSuppliers, withoutBalance } from "@/lib/suppliers/suppliers";
import { supplierBalanceViewOf, withPayableWithin } from "@/lib/suppliers/supplier-branch-payable";

/**
 * GET /api/suppliers/search?q= — P1's supplier picker: a name, code, phone or
 * email prefix; the most recently used suppliers when `q` is empty. Active
 * suppliers only. Purchasing staff who may not open the supplier list still
 * pick one for a purchase, so `purchasing.view` opens it too. The payable
 * only with `suppliers.view_balance`.
 */
export const GET = withApi(
  { auth: "user", permission: ["suppliers.view", "purchasing.view"] },
  async ({ request, permissions, session }) => {
    const query = validateQuery(request, SupplierSearchQuerySchema);
    const suppliers = await searchSuppliers(query.q, { limit: query.limit });
    if (!canSeeSupplierBalance(permissions)) return successResponse({ suppliers: suppliers.map(withoutBalance) });
    // G8: someone limited to some branches reads what those branches owe.
    const view = await supplierBalanceViewOf(session.user);
    return successResponse({ suppliers: await withPayableWithin(suppliers, view.locationIds, view.currency) });
  },
);
