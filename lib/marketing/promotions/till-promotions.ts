import "server-only";

import { resolveTimeZone } from "@/lib/dates/business-time";
import { promotionsSwitchedOn } from "@/lib/marketing/promotion-switch";
import type { POSPromotionsCatalog } from "@/lib/pos/offline-catalog";
import { getSettingsLean } from "@/lib/settings/settings-store";
import { livePromotions, promotionItemFacts } from "./promotions";

/**
 * The till's offer catalogue (docs/CRM_PLAN.md P39): what it keeps with its
 * offline snapshot to work the offers out itself (`applyPromotions`), on the
 * same rows `priceSaleLines` reads for the sale, with the business's time zone
 * the days and hours are read in. Null while promotions are switched off: the
 * till then works no offer out, as the server works none.
 */
export async function tillPromotions(locationId: string, settings?: { marketing?: unknown; general?: { timezone?: unknown } | null }): Promise<POSPromotionsCatalog | null> {
  const read = settings ?? (await getSettingsLean());
  if (!(await promotionsSwitchedOn(read))) return null;
  const promotions = await livePromotions({ locationId, at: new Date() });
  return { promotions, items: await promotionItemFacts(promotions), timeZone: resolveTimeZone(read.general?.timezone) };
}
