import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { listPOSProducts, type POSStockStatusFilter } from "@/lib/pos/list-products";
import { POS_PRODUCT_PAGE_SIZE } from "@/lib/pos/page-size";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadTillRegister } from "@/lib/pos/register-session";
import { normalizePosSettings } from "@/lib/settings/sections/pos";
import { getSettingsLean } from "@/lib/settings/settings-store";

/**
 * GET /api/pos/products?registerId=&search=&category=&stockStatus=&offset=&ids= —
 * the register's catalogue at its branch (lib/pos/list-products.ts), one page
 * at a time: the grid asks again with `?offset=` (the last page's
 * `nextOffset`) as it is scrolled to the end, up to Settings → POS "Products
 * shown at the POS" (0: the whole list). `?ids=a,b,c` re-reads a known basket
 * (a held sale resumed); capped so a crafted URL cannot turn it into a bulk export.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:products", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const { searchParams } = new URL(request.url);
    const registerId = searchParams.get("registerId") || "";
    if (!registerId) throw new ValidationError("Choose a register");
    const { locationId } = await loadTillRegister(registerId, actor.operator);
    const stockStatusParam = searchParams.get("stockStatus") || "all";
    const stockStatus: POSStockStatusFilter = stockStatusParam === "in_stock" || stockStatusParam === "out_of_stock" ? stockStatusParam : "all";
    const idsParam = searchParams.get("ids");
    const ids = idsParam ? idsParam.split(",").map((id) => id.trim()).filter(Boolean).slice(0, POS_PRODUCT_PAGE_SIZE) : undefined;
    const offset = Math.max(0, Math.trunc(Number(searchParams.get("offset")) || 0));
    const shown = ids ? 0 : normalizePosSettings((await getSettingsLean()).pos).gridProducts;
    const room = shown > 0 ? shown - offset : Infinity;
    if (room <= 0) return successResponse({ products: [], categories: [] });
    const result = await listPOSProducts({
      locationId,
      ids,
      search: searchParams.get("search") || "",
      categoryId: searchParams.get("category") || "",
      stockStatus,
      limit: Math.min(Number(searchParams.get("limit")) || POS_PRODUCT_PAGE_SIZE, room),
      offset: ids ? undefined : offset,
      // The rail's categories come with the first page only.
      includeCategories: offset > 0 ? false : undefined,
    });
    if (shown > 0 && result.nextOffset !== undefined && result.nextOffset >= shown) delete result.nextOffset;
    return successResponse(result);
  },
);
