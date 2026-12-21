import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { giftCardReport } from "@/lib/gift-cards/gift-card-reports";
import { queryInstants, reportClock } from "@/lib/reports/report-context";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

/**
 * GET /api/gift-cards/reports?from=&to= — cards issued, reloaded, spent,
 * given back, voided and lapsed in the period, by branch, and what the cards
 * held at its end; one block per currency in `currencies` (R8, R9), the
 * business currency's at the top level. A day (`2026-10-01`) is the business
 * timezone's, as in the reports hub; R1 places the report there.
 */
export const GET = withApi({ auth: "user", permission: ["gift_cards.manage", "reports.sales"] }, async ({ request }) => {
  await assertGiftCardsOn();
  const searchParams = request.nextUrl.searchParams;
  const clock = await reportClock();
  const { from, to } = queryInstants({ from: searchParams.get("from"), to: searchParams.get("to") }, clock.timezone);
  return successResponse(await giftCardReport({ from, to, now: clock.now }));
});
