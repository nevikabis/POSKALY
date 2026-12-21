import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { assertPromotionsOn } from "@/lib/marketing/promotion-switch";
import { promotionProductChoices } from "@/lib/marketing/promotions/promotion-choices";

const QuerySchema = z.object({
  search: z.string().trim().max(60).optional(),
  /** Comma-separated product ids: an offer's own, to show their names. */
  ids: z.string().max(13_000).optional(),
});

/**
 * GET /api/marketing/promotions/products?search= | ?ids= — the products the
 * offer form picks from, by name, SKU or barcode (`marketing.promotions`; 409
 * `PROMOTIONS_OFF` while the switch is off). Never a gift card or a combo,
 * which take no offer (docs/CRM_PLAN.md P40).
 */
export const GET = withApi(
  { auth: "user", permission: "marketing.promotions", rateLimit: { action: "marketing-promotions:products", preset: "lenient" } },
  async ({ request }) => {
    await assertPromotionsOn();
    const query = validateQuery(request, QuerySchema);
    const ids = query.ids ? query.ids.split(",").map((id) => id.trim()).filter(Boolean) : undefined;
    return successResponse({ items: await promotionProductChoices({ search: query.search, ids }) });
  },
);
