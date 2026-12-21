import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { GIFT_CARD_BLOCK_REASON_MAX } from "@/lib/gift-cards/gift-card-rules";
import { blockGiftCard } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const BlockSchema = z.object({ reason: z.string().trim().min(1, "Say why").max(GIFT_CARD_BLOCK_REASON_MAX) });

/**
 * POST /api/gift-cards/:id/block — stop a lost or stolen card, spent or not
 * (`gift_cards.block`, R2), with the reason. No money moves: nothing spends
 * or reloads it from now on, money a return or a void owes it still goes
 * back on it, and a manager unblocks it or voids it by hand. An
 * Idempotency-Key, so a retried click blocks once; audited with the reason.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "gift_cards.block",
    rateLimit: { action: "gift-cards:block", preset: "moderate" },
    idempotency: { routeId: "gift-cards.block", required: true },
  },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const { reason } = await validateBody(request, BlockSchema);
    const result = await blockGiftCard({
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
        before: { status: result.before },
        after: { status: "blocked" },
        summary: `Blocked gift card ${result.card.number} (${result.card.balance} ${result.card.currency} on it): ${reason}`,
      },
      metadata: { reason, balance: result.card.balance },
    });
    return successResponse(result);
  },
);
