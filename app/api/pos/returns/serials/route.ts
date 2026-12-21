import { ValidationError } from "@/lib/api/errors";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { soldSerialsOf } from "@/lib/inventory/serial-lists";
import { posActorOf } from "@/lib/pos/pos-actor";
import { loadAccessibleSale } from "@/lib/sales/sale-access";

/**
 * GET /api/pos/returns/serials?saleId= — CRM 2 P35 (X2-B): the units with
 * serial numbers a counter sale sold and still holds, by its line, so the
 * return dialog names the ones coming back.
 */
export const GET = withApi(
  { auth: "user", permission: "pos.access", rateLimit: { action: "pos:returns:serials", preset: "lenient" } },
  async ({ request, session }) => {
    const actor = await posActorOf(request, session);
    const saleId = new URL(request.url).searchParams.get("saleId")?.trim();
    if (!saleId) throw new ValidationError("Choose a sale");
    const sale = await loadAccessibleSale(saleId, actor.viewer.scope);
    return successResponse({ lines: await soldSerialsOf(String(sale._id)) });
  },
);
