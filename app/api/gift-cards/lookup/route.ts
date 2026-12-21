import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { AuthorizationError, RateLimitError } from "@/lib/api/errors";
import { hasPermission } from "@/lib/access/permissions";
import { successResponse } from "@/lib/api/response";
import { rateLimitMessage } from "@/lib/api/rate-limit-message";
import { validateBody } from "@/lib/api/validate";
import { GiftCardLookupLimitedError, giftCardBalance } from "@/lib/gift-cards/gift-cards";
import { posActorOf } from "@/lib/pos/pos-actor";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

const LookupSchema = z.object({ code: z.string().trim().min(1, "Enter the gift card's code").max(60) });

/**
 * POST /api/gift-cards/lookup — what a code holds: the till's balance check
 * and the redeem dialog's first step, and the back office's search by code.
 * A POST so the code never sits in a URL or an access log; the answer never
 * repeats it. Counted per person (the switched-in cashier at a till):
 * `GIFT_CARD_LOOKUP_LIMITS`, every lookup and, tighter, every miss. Whoever
 * looks up without `gift_cards.manage` gets the till view (R12, G12): not the
 * card's recipient, note, buyer or staff names.
 */
export const POST = withApi(
  { auth: "user", permission: ["gift_cards.sell", "gift_cards.redeem", "gift_cards.manage"], demo: "allow" },
  async ({ request, session }) => {
    await assertGiftCardsOn();
    const { code } = await validateBody(request, LookupSchema);
    const { operator } = await posActorOf(request, session);
    // A colleague switched in at the till looks up with their own rights, as the sale checks them.
    if (!hasPermission(operator.permissions, ["gift_cards.sell", "gift_cards.redeem", "gift_cards.manage"])) throw new AuthorizationError();
    try {
      const full = hasPermission(operator.permissions, "gift_cards.manage");
      return successResponse(await giftCardBalance(code, { id: operator.id, name: operator.name }, { full }));
    } catch (error) {
      if (error instanceof GiftCardLookupLimitedError) {
        throw new RateLimitError(await rateLimitMessage(request, error.retryAfter), error.retryAfter);
      }
      throw error;
    }
  },
);
