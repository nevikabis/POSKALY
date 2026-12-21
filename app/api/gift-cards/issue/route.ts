import { withApi } from "@/lib/api/handler";
import { ValidationError } from "@/lib/api/errors";
import { createdResponse, successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { idempotencyKeyOf } from "@/lib/customers/customer-actor";
import { issueGiftCard } from "@/lib/gift-cards/gift-card-issue-service";
import { IssueGiftCardSchema } from "@/lib/gift-cards/gift-card-issue-schemas";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

/**
 * POST /api/gift-cards/issue — a card given with nothing paid for it
 * (`gift_cards.issue`, R6: Administrator by default): a promotion,
 * compensation, another reason. Money, so an Idempotency-Key: a retry issues
 * once (the ledger row is keyed on it). The answer carries the code and PIN
 * once, as a sale's does — so it is not kept for replay (withApi's
 * `idempotency` stores the answer): the issuer's own retry gets them again
 * while the server keeps them, later ones the card's number to show it again.
 * Audited without the code or the PIN.
 */
export const POST = withApi(
  { auth: "user", permission: "gift_cards.issue", rateLimit: { action: "gift-cards:issue", preset: "moderate" }, demo: "block-mutations" },
  async ({ request, session }) => {
    await assertGiftCardsOn();
    const body = await validateBody(request, IssueGiftCardSchema);
    const key = idempotencyKeyOf(request);
    if (!key) throw new ValidationError("An Idempotency-Key header is required");
    const result = await issueGiftCard(body, {
      actor: { id: session.user.id, name: session.user.name || session.user.email },
      idempotencyKey: key,
    });
    if (result.replayed) return successResponse(result);
    await audit(createAuditContext(request, session), {
      action: "CREATE",
      resource: "giftCard",
      resourceId: result.card.id,
      resourceName: result.card.number,
      changes: {
        after: { status: "active", balance: result.card.balance, source: "backoffice" },
        summary: `Issued gift card ${result.card.number} from the back office (${result.card.balance} ${result.card.currency}, ${body.purpose})${
          body.note?.trim() ? `: ${body.note.trim()}` : ""
        }`,
      },
      metadata: { amount: result.card.balance, purpose: body.purpose, customerId: result.card.customerId, emailed: result.emailed },
    });
    return createdResponse(result);
  },
);
