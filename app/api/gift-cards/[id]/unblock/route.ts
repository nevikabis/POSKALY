import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { GIFT_CARD_BLOCK_REASON_MAX } from "@/lib/gift-cards/gift-card-rules";
import { unblockGiftCard } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const UnblockSchema = z.object({ reason: z.string().trim().min(1, "Say why").max(GIFT_CARD_BLOCK_REASON_MAX) });

/**
 * POST /api/gift-cards/:id/unblock — let a blocked card be spent again
 * (`gift_cards.block`, R2), with the reason: active, or spent at a zero
 * balance. An Idempotency-Key; audited with the reason.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "gift_cards.block",
    rateLimit: { action: "gift-cards:block", preset: "moderate" },
    idempotency: { routeId: "gift-cards.unblock", required: true },
  },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const { reason } = await validateBody(request, UnblockSchema);
    const result = await unblockGiftCard({
      giftCardId: params.id,
      reason,
      actor: { id: session.user.id, name: session.user.name || session.user.email },
    });
    await audit(createAuditContext(request, session), {
      action: "STATUS_CHANGE",
      resource: "giftCard",
      resourceId: result.card.id,
      resourceName: result.card.number,
      changes: {
        before: { status: "blocked" },
        after: { status: result.card.status },
        summary: `Unblocked gift card ${result.card.number}: ${reason}`,
      },
      metadata: { reason },
    });
    return successResponse(result);
  },
);
