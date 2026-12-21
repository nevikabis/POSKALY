import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { resendGiftCardEmail } from "@/lib/gift-cards/gift-card-delivery";
import { GIFT_CARD_SECRET_REASON } from "@/lib/gift-cards/gift-card-rules";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

const ResendSchema = z.object({
  /** Another address (saved on the card); absent or empty: the card's own. */
  email: z.string().trim().max(320).nullable().optional(),
  /** A new random PIN, in the email. A typed one is not taken (see `resendGiftCardEmail`). */
  newPin: z.boolean().optional(),
  reason: z
    .string()
    .trim()
    .min(GIFT_CARD_SECRET_REASON.min, `Say why, in at least ${GIFT_CARD_SECRET_REASON.min} characters`)
    .max(GIFT_CARD_SECRET_REASON.max),
});

/**
 * POST /api/gift-cards/:id/resend — email a card's code to its holder again
 * (R10): to the card's address or a new one, which is saved. The email sends
 * the code, so it is `gift_cards.reveal` (R3) with a typed reason, strictly
 * rate-limited, and audited — the audit row names the card, the address and
 * the reason, never the code or a PIN. It never carries the card's PIN (only
 * a hash is kept) unless `newPin` sets a new one in the same action. An
 * Idempotency-Key: a retry sends one email and sets one PIN. The answer says
 * what became of the email, never what it said.
 */
export const POST = withApi<Params>(
  {
    auth: "user",
    permission: "gift_cards.reveal",
    rateLimit: { action: "gift-cards:resend", preset: "strict" },
    idempotency: { routeId: "gift-cards.resend", required: true },
    demo: "block-mutations",
  },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const input = await validateBody(request, ResendSchema);
    const key = idempotencyKeyOf(request);
    if (!key) throw new ValidationError("An Idempotency-Key header is required");
    const result = await resendGiftCardEmail({
      giftCardId: params.id,
      email: input.email,
      newPin: input.newPin,
      actorId: session.user.id,
      idempotencyKey: key,
    });
    await audit(createAuditContext(request, session), {
      action: "UPDATE",
      resource: "giftCard",
      resourceId: params.id,
      resourceName: result.number,
      changes: {
        ...(result.emailChanged ? { before: { recipientEmail: result.previousEmail }, after: { recipientEmail: result.to } } : {}),
        summary: `Emailed the code of gift card ${result.number} again to ${result.to}${result.pinChanged ? ", with a new PIN" : ""} (${result.delivery.status}): ${input.reason}`,
      },
      metadata: { reason: input.reason, to: result.to, emailChanged: result.emailChanged, pinChanged: result.pinChanged, delivery: result.delivery.status },
    });
    return successResponse(result);
  },
);
