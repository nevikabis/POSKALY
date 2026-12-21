import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { AuthorizationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateQuery } from "@/lib/api/validate";
import { hasPermission } from "@/lib/access/permissions";
import { listGiftCards, listGiftCardSummaries } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

const ListSchema = z.object({
  status: z.enum(["all", "active", "redeemed", "void", "expired", "blocked"]).optional(),
  search: z.string().trim().max(60).optional(),
  customerId: z.string().regex(/^[0-9a-f]{24}$/i).optional(),
  page: z.coerce.number().int().min(1).max(10_000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

/**
 * GET /api/gift-cards?status=&search=&customerId=&page= — the back office's
 * list (`gift_cards.manage`): number, last four, balance, status, buyer;
 * never a code. A customer's Gift cards tab reads its own cards with
 * `customers.view` alone, so without `gift_cards.manage` a `customerId` is
 * required, and each row is only the card's number, last four, status,
 * balance and expiry (R12, G12: `GiftCardSummaryRow`). Search by card number
 * or the last four characters of a code.
 */
export const GET = withApi({ auth: "user", permission: ["gift_cards.manage", "customers.view"] }, async ({ request, session }) => {
  await assertGiftCardsOn();
  const query = validateQuery(request, ListSchema);
  if (hasPermission(session.user.permissions, "gift_cards.manage")) return successResponse(await listGiftCards(query));
  if (!query.customerId) throw new AuthorizationError();
  return successResponse(await listGiftCardSummaries({ ...query, customerId: query.customerId }));
});
