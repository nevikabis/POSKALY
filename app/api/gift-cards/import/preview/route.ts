import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { validateBody } from "@/lib/api/validate";
import { previewGiftCardImport } from "@/lib/gift-cards/gift-card-issue-service";
import { GiftCardImportPreviewSchema } from "@/lib/gift-cards/gift-card-issue-schemas";
import { assertGiftCardsOn } from "@/lib/gift-cards/gift-card-switch";

/**
 * POST /api/gift-cards/import/preview — step 1 of an import (R6,
 * `gift_cards.import`): every row of the file checked — its amount, expiry,
 * customer and code, against the file and the cards already issued. Writes
 * nothing. The answer names rows by number, never a code.
 */
export const POST = withApi(
  { auth: "user", permission: "gift_cards.import", rateLimit: { action: "gift-cards:import:preview", preset: "moderate" }, demo: "allow" },
  async ({ request }) => {
    await assertGiftCardsOn();
    const { rows } = await validateBody(request, GiftCardImportPreviewSchema);
    return successResponse(await previewGiftCardImport(rows));
  },
);
