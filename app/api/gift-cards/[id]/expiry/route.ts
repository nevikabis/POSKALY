import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { GIFT_CARD_EXTEND_REASON } from "@/lib/gift-cards/gift-card-rules";
import { extendGiftCardExpiry } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const ExtendSchema = z.object({
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a day"),
  reason: z
    .string()
    .trim()
    .min(GIFT_CARD_EXTEND_REASON.min, `Say why, in at least ${GIFT_CARD_EXTEND_REASON.min} characters`)
    .max(GIFT_CARD_EXTEND_REASON.max),
});

/**
 * POST /api/gift-cards/:id/expiry — give a card more time (R12, G13:
 * `gift_cards.manage`, with a reason): it lasts to the end of `day`, never
 * earlier than now nor than the date it has. Not money: no ledger row, but an
 * audit row with the date before and after and the reason. An
 * Idempotency-Key, so a retried click moves it once.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "gift_cards.manage",
    rateLimit: { action: "gift-cards:expiry", preset: "moderate" },
    idempotency: { routeId: "gift-cards.expiry", required: true },
  },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const { day, reason } = await validateBody(request, ExtendSchema);
    const result = await extendGiftCardExpiry({ giftCardId: params.id, day, reason });
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "giftCard",
      resourceId: result.card.id,
      resourceName: result.card.number,
      changes: {
        before: { expiresAt: result.before },
        after: { expiresAt: result.after },
        summary: `Extended gift card ${result.card.number} to ${day}: ${reason}`,
      },
      metadata: { reason },
    });
    return successResponse(result);
  },
);
