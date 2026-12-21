import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { voidGiftCard } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const VoidSchema = z.object({ reason: z.string().trim().min(1, "Say why").max(500) });

/**
 * POST /api/gift-cards/:id/void — void a card nothing has been spent from,
 * or a blocked card spent or not (R2) (`gift_cards.void`), with the reason;
 * its remaining balance comes off. Money, so an Idempotency-Key: a retry
 * voids once. A card sold on a sale that is being taken back is voided by
 * that void or return, not here.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "gift_cards.void",
    rateLimit: { action: "gift-cards:void", preset: "moderate" },
    idempotency: { routeId: "gift-cards.void", required: true },
  },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const { reason } = await validateBody(request, VoidSchema);
    const key = idempotencyKeyOf(request);
    if (!key) throw new ValidationError("An Idempotency-Key header is required");
    const result = await voidGiftCard({
      giftCardId: params.id,
      reason,
      actor: { id: session.user.id, name: session.user.name || session.user.email },
      idempotencyKey: `${session.user.id}:${key}`,
    });
    await audit(createAuditContext(request, session), {
      action: "STATUS_CHANGE",
      resource: "giftCard",
      resourceId: result.card.id,
      resourceName: result.card.number,
      changes: {
        before: { status: result.wasBlocked ? "blocked" : "active" },
        after: { status: "void" },
        summary: `Voided ${result.wasBlocked ? "blocked " : ""}gift card ${result.card.number} (${result.transaction.amount} ${result.card.currency}${
          result.transaction.amount <= 0 ? ", nothing left on it" : result.storeCredit ? ", moved to the buyer's store credit" : ", kept as income: no customer on the card"
        }): ${reason}`,
      },
      metadata: { amount: result.transaction.amount, toStoreCredit: Boolean(result.storeCredit), wasBlocked: result.wasBlocked },
    });
    return successResponse(result);
  },
);
