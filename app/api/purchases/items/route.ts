import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { searchPurchasableItems } from "@/lib/purchasing/purchasable-items";
import { purchasingViewerOf } from "@/lib/purchasing/purchasing-actor";
import { PurchasableItemsQuerySchema } from "@/lib/purchasing/purchasing-schemas";

/** GET /api/purchases/items?search=&locationId= — products that hold stock, for the purchase forms' picker. */
export const GET = withApi(
  {
    auth: "user",
    permission: ["purchasing.create", "purchasing.receive"],
    rateLimit: { action: "purchases:items", preset: "lenient" },
  },
  async ({ request, session }) =>
    successResponse({ items: await searchPurchasableItems(validateQuery(request, PurchasableItemsQuerySchema), purchasingViewerOf(session.user)) }),
);
