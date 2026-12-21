import * as z from "zod";
import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { audit, createAuditContext } from "@/lib/audit";
import { GIFT_CARD_NOTE_MAX } from "@/lib/gift-cards/gift-card-rules";
import { giftCardDetail, updateGiftCardNote } from "@/lib/gift-cards/gift-cards";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

type Params = { id: string };

/** GET /api/gift-cards/:id — a card and the first page of its history (`gift_cards.manage`); never its code. */
export const GET = withApi<Params>({ auth: "user", permission: "gift_cards.manage" }, async ({ params }) => {
  await assertGiftCardsOn();
  return successResponse(await giftCardDetail(params.id));
});

const NoteSchema = z.object({ note: z.string().trim().max(GIFT_CARD_NOTE_MAX) });

/**
 * PATCH /api/gift-cards/:id — the card's note (R12, G13: `gift_cards.manage`);
 * empty clears it. Nothing else of a card is edited here: its money moves only
 * through sales, returns and the actions with their own keys. Audited with
 * the note before and after.
 */
export const PATCH = withApi<Params>(
  { auth: "user", permission: "gift_cards.manage", rateLimit: { action: "gift-cards:note", preset: "moderate" } },
  async ({ request, session, params }) => {
    await assertGiftCardsOn();
    const { note } = await validateBody(request, NoteSchema);
    const result = await updateGiftCardNote({ giftCardId: params.id, note });
    if (result.before !== result.after) {
      await audit(createAuditContext(request, session), {
        action: "UPDATE",
        resource: "giftCard",
        resourceId: params.id,
        resourceName: result.number,
        changes: {
          before: { note: result.before },
          after: { note: result.after },
          summary: result.after ? `Changed the note of gift card ${result.number}` : `Cleared the note of gift card ${result.number}`,
        },
      });
    }
    return successResponse({ number: result.number, note: result.after });
  },
);
