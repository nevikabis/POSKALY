import { withApi } from "@/lib/api/handler";
import { NotFoundError, ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { findCustomerForSale } from "@/lib/customers/customers";
import { loyaltySummary } from "@/lib/loyalty/loyalty";
import { readStoreCreditExpiryDays } from "@/lib/store-credit/till";

/**
 * GET /api/loyalty/till?customerId= — what the till's points dialog needs:
 * the customer's points, their tier, and the rules a redemption follows
 * (value per point, minimum, maximum share). The dialog works out points →
 * amount with the same functions the server checks with
 * (lib/loyalty/loyalty-rules.ts). Online only: offline the kind is refused.
 *
 * The back-office invoice's points panel reads it too (G17), so it opens for
 * either way of making a sale: `pos.access` (the till) or `sales.create`
 * (Sales → New sale), the same two that may put a `loyalty` tender on one.
 */
export const GET = withApi(
  { auth: "user", permission: ["pos.access", "sales.create"], rateLimit: { action: "loyalty:till", preset: "lenient" } },
  async ({ request }) => {
    const customerId = request.nextUrl.searchParams.get("customerId") ?? "";
    if (!customerId) throw new ValidationError("Choose the customer");
    if (!(await findCustomerForSale(customerId))) throw new NotFoundError("Customer");
    const [summary, storeCreditExpiryDays] = await Promise.all([loyaltySummary(customerId), readStoreCreditExpiryDays()]);
    return successResponse({
      // The return dialog's hint: credit refunded at the till lapses after this many days (0 = never; Settings → Payments).
      storeCreditExpiryDays,
      enabled: summary.enabled,
      balance: summary.balance,
      value: summary.value,
      currency: summary.currency,
      tier: summary.tier?.name ?? null,
      rules: summary.rules,
    });
  },
);
