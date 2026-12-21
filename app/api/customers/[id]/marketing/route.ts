import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { readCustomerMarketing } from "@/lib/customers/customer-marketing";

type Params = { id: string };

/**
 * GET /api/customers/:id/marketing — the profile's Marketing card
 * (docs/CRM_PLAN.md §4.2): the SMS and email consent, their last changes,
 * the birthday and the language, and the business's languages to choose from.
 */
export const GET = withApi<Params>({ auth: "user", permission: "customers.view" }, async ({ params }) => {
  const marketing = await readCustomerMarketing(params.id);
  if (!marketing) throw new NotFoundError("Customer");
  return successResponse({ marketing });
});
