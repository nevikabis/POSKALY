import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { formatGiftCardCode, GIFT_CARD_SECRET_REASON } from "@/lib/gift-cards/gift-card-rules";
import { readGiftCardSettings, revealGiftCardCode } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const RevealSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(GIFT_CARD_SECRET_REASON.min, `Say why, in at least ${GIFT_CARD_SECRET_REASON.min} characters`)
    .max(GIFT_CARD_SECRET_REASON.max),
});

/**
 * POST /api/gift-cards/:id/reveal — a card's code, for a manager giving it to
 * its holder again (a lost receipt). Whoever has the code can spend the card,
 * so it is its own key, `gift_cards.reveal` (R3: Administrator by default),
 * not `gift_cards.manage`; a typed reason, strictly rate-limited, and
 * audited — the audit row names the card and the reason, never the code.
 * The answer is not cached (a POST).
 */
export const POST = withApi<Params>(
  { auth: "user", permission: "gift_cards.reveal", rateLimit: { action: "gift-cards:reveal", preset: "strict" }, demo: "block-mutations" },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const { reason } = await validateBody(request, RevealSchema);
    const { number, code } = await revealGiftCardCode(params.id);
    const { giftCards } = await readGiftCardSettings();
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "giftCard",
      resourceId: params.id,
      resourceName: number,
      changes: { summary: `Showed the code of gift card ${number}: ${reason}` },
      metadata: { reason },
    });
    return successResponse({ number, code: formatGiftCardCode(code, giftCards.codeFormat) });
  },
);
