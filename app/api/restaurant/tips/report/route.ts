import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { restaurantTipsReportContract as REPORT } from "@/lib/restaurant/contracts";
import { gateOf, readerOf } from "@/lib/restaurant/restaurant-route";
import { tipsReport } from "@/lib/restaurant/tips";

/** GET /api/restaurant/tips/report?from=&to=&locationId= — rst-t3 (RST15): tips earned and paid by staff in the window, owed now. */
export const GET = withApi(gateOf(REPORT), async ({ request, session }) => {
  const query = validateQuery(request, REPORT.query);
  const { operator } = await readerOf(request, session);
  return successResponse(await tipsReport({ operator }, { from: query.from ? new Date(query.from) : null, to: query.to ? new Date(query.to) : null, locationId: query.locationId ?? null }));
});
