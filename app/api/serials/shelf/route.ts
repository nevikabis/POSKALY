import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { inventoryViewerOf } from "@/lib/inventory/inventory-actor";
import { shelfSerials } from "@/lib/inventory/serial-lists";

const recordId = z.string().regex(/^[0-9a-f]{24}$/i, "Not a valid id");

const ShelfQuerySchema = z.object({
  productId: recordId,
  variantId: recordId.optional(),
  locationId: recordId,
  receiptLineId: recordId.optional(),
  countId: recordId.optional(),
  transferId: recordId.optional(),
});

/**
 * GET /api/serials/shelf?productId=&locationId= — CRM 2 P35 (X2-B): the
 * units of an item on a branch's shelf, to choose which ones a transfer
 * sends, an adjustment writes off or a supplier return gives back
 * (`receiptLineId`: the ones that receipt line brought), or which ones a
 * count has not found yet (`countId`), or which units on their way on a
 * transfer arrive (`transferId`, `locationId` its destination).
 */
export const GET = withApi(
  {
    auth: "user",
    permission: ["inventory.view", "inventory.adjust", "inventory.approve", "inventory.transfer", "inventory.count", "purchasing.return"],
    rateLimit: { action: "inventory:serials:shelf", preset: "lenient" },
  },
  async ({ request, session }) => {
    const query = validateQuery(request, ShelfQuerySchema);
    return successResponse({ items: await shelfSerials(query, inventoryViewerOf(session.user)) });
  },
);
