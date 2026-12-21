import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { formatGiftCardCode, GIFT_CARD_SECRET_REASON } from "@/lib/gift-cards/gift-card-rules";
import { giftCardSlip, readGiftCardSettings } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const SlipSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(GIFT_CARD_SECRET_REASON.min, `Say why, in at least ${GIFT_CARD_SECRET_REASON.min} characters`)
    .max(GIFT_CARD_SECRET_REASON.max),
});

/**
 * POST /api/gift-cards/:id/slip — what a printed card slip carries (R12,
 * G13): number, balance, expiry and the code its barcode encodes. The slip
 * holds the code, so it is Show code's key and rules (R3): `gift_cards.reveal`,
 * a typed reason, strictly rate-limited, audited without the code, never cached.
 */
export const POST = withApi<Params>(
  { auth: "user", permission: "gift_cards.reveal", rateLimit: { action: "gift-cards:slip", preset: "strict" }, demo: "block-mutations" },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const { reason } = await validateBody(request, SlipSchema);
    const slip = await giftCardSlip(params.id);
    const { giftCards } = await readGiftCardSettings();
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "giftCard",
      resourceId: params.id,
      resourceName: slip.number,
      changes: { summary: `Printed a slip with the code of gift card ${slip.number}: ${reason}` },
      metadata: { reason },
    });
    return successResponse({ ...slip, code: formatGiftCardCode(slip.code, giftCards.codeFormat), barcode: slip.code });
  },
);
