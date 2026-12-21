import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { withOfflineSerials } from "@/lib/inventory/serials";
import { successResponse } from "@/lib/api/response";
import { tillPromotions } from "@/lib/marketing/promotions/till-promotions";
import { listPOSProducts } from "@/lib/pos/list-products";
import { MAX_POS_PRODUCT_PAGE_SIZE } from "@/lib/pos/page-size";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadTillRegister } from "@/lib/pos/register-session";

/**
 * GET /api/pos/offline-catalog?registerId=&cursor= — one page of the
 * register's full sellable catalogue at its branch, for the snapshot the
 * terminal keeps in IndexedDB (lib/pos/offline-db.ts). The query is
 * `listPOSProducts` unchanged, so the snapshot holds exactly what the grid
 * would show. Sold-out products come too: a scan of one must say "out of
 * stock", not "no such product". `lenient` per cashier: one pull is one
 * request per 500 products. The first page also carries the automatic offers
 * (`promotions`, CRM 2 P39) while they are switched on.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:offline-catalog", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const { searchParams } = new URL(request.url);
    const registerId = searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    const { locationId } = await loadTillRegister(registerId, actor.operator);
    const cursor = searchParams.get("cursor") || undefined;
    const page = await listPOSProducts({ locationId, paged: true, cursor, limit: MAX_POS_PRODUCT_PAGE_SIZE, stockStatus: "all", includeCategories: !cursor });
    // CRM 2 P36: an item with serial numbers carries the units on this branch's shelf, so a scan finds it offline.
    const withSerials = await withOfflineSerials(page, locationId);
    // CRM 2 P39: the offers come with the first page (lib/marketing/promotions/till-promotions.ts); none while switched off.
    const promotions = cursor ? null : await tillPromotions(locationId);
    return successResponse(promotions ? { ...withSerials, promotions } : withSerials);
  },
);
