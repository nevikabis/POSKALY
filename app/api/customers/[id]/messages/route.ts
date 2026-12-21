import { withApi } from "@/lib/api/handler";
import { NotFoundError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { dayStart, businessDay, resolveTimeZone } from "@/lib/dates/business-time";
import { isValidId } from "@/lib/ids";
import { customerMessageHistory, customerMessageSummary } from "@/lib/marketing/customer-messages";
import { getSettingsLean } from "@/lib/settings/settings-store";

type Params = { id: string };

/**
 * GET /api/customers/:id/messages?before= — the customer's Messages tab
 * (docs/CRM_PLAN.md §4.5): the figures (how many, this month's, the last
 * offer, their consent on each channel) and the history newest first
 * (`before` = the last row id of the page shown). `customers.view`, as the
 * page itself; reading only.
 */
export const GET = withApi<Params>({ auth: "user", permission: "customers.view" }, async ({ request, params }) => {
  if (!isValidId(params.id)) throw new NotFoundError("Customer");
  const settings = await getSettingsLean();
  const timezone = resolveTimeZone(settings.general?.timezone);
  const monthStart = dayStart(`${businessDay(new Date(), timezone).slice(0, 7)}-01`, timezone);
  const before = request.nextUrl.searchParams.get("before");
  const [summary, history] = await Promise.all([
    before ? null : customerMessageSummary(params.id, monthStart),
    customerMessageHistory(params.id, { before }),
  ]);
  if (!before && !summary) throw new NotFoundError("Customer");
  return successResponse({ ...(summary ? { summary } : {}), history });
});
