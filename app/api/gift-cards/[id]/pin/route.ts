import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { GIFT_CARD_SECRET_REASON } from "@/lib/gift-cards/gift-card-rules";
import { resetGiftCardPin } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const PinSchema = z.object({
  pin: z.string().trim().regex(/^\d{4,8}$/, "A PIN is 4 to 8 digits").optional(),
  reason: z
    .string()
    .trim()
    .min(GIFT_CARD_SECRET_REASON.min, `Say why, in at least ${GIFT_CARD_SECRET_REASON.min} characters`)
    .max(GIFT_CARD_SECRET_REASON.max),
});

/**
 * POST /api/gift-cards/:id/pin — give a card a new PIN (typed, or four random
 * digits), shown once in the answer. With the code, a PIN is the card, so
 * `gift_cards.reveal` (R3), not `gift_cards.manage`, and a typed reason.
 * Audited with the reason, without the PIN.
 */
export const POST = withApi<Params>(
  { auth: "user", permission: "gift_cards.reveal", rateLimit: { action: "gift-cards:pin", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const input = await validateBody(request, PinSchema);
    const result = await resetGiftCardPin({ giftCardId: params.id, pin: input.pin });
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "giftCard",
      resourceId: params.id,
      resourceName: result.number,
      changes: { summary: `Gave gift card ${result.number} a new PIN: ${input.reason}` },
      metadata: { reason: input.reason },
    });
    return successResponse(result);
  },
);
