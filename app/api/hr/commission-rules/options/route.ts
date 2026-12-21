import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { commissionRuleOptions, searchRuleProducts } from "@/lib/hr/commission-rule-store";
import { assertHrOn } from "@/lib/hr/hr-switch";
import { hasFeature } from "@/lib/business-type";

/**
 * GET /api/hr/commission-rules/options — what a rule can point at (roles,
 * logins, categories, brands), or with `?product=` up to 20 products matching
 * the text. Read with `hr.run_payroll`: only those writing rules need it.
 */
export const GET = withApi({ auth: "user", permission: "hr.run_payroll" }, async ({ request }) => {
  await assertHrOn();
  const product = request.nextUrl.searchParams.get("product");
  if (product !== null) return successResponse({ products: await searchRuleProducts(product) });
  // BT port wave 5: the kind `service` is offered to a shop with appointments.
  return successResponse({ ...(await commissionRuleOptions()), serviceKind: await hasFeature("services") });
});
