import { reportClock } from "@/lib/reports/report-context";
import type { CateringActor } from "../catering-actor";
import { CATERING_LOGISTICS_KEYS, isId, requireCatering } from "../logistics/logistics-access";
import { cateringReportSummary, type CateringReportSummary } from "./catering-report-data";

/**
 * BT Catering lane C4 (D-808): the catering reports page's strip (`catering.reports`), read on the shop's business day and in
 * its time zone, for the member's branches or the one asked. The reports themselves run on the report path.
 */
export async function cateringReportsSummary(query: { locationId?: string | null }, actor: CateringActor): Promise<CateringReportSummary> {
  requireCatering(actor, [CATERING_LOGISTICS_KEYS.reports]);
  const clock = await reportClock();
  const locationId = isId(query.locationId) ? query.locationId.toLowerCase() : null;
  return cateringReportSummary({ locationId, timezone: clock.timezone, today: clock.today }, actor);
}
