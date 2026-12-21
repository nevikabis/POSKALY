import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { giftCardHistory } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const HistorySchema = z.object({
  cursor: z.string().trim().max(80).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

/**
 * GET /api/gift-cards/:id/history?cursor=&limit= — a card's history, a page
 * at a time, newest first (R12, G13: `gift_cards.manage`); the card's page
 * reads the first page with the card and this for the older ones.
 */
export const GET = withApi<Params>({ auth: "user", permission: "gift_cards.manage" }, async ({ request, params }) => {
  await assertGiftCardsOn();
  const query = validateQuery(request, HistorySchema);
  return successResponse(await giftCardHistory(params.id, query));
});
