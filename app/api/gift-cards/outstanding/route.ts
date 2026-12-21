import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { outstandingGiftCards } from "@/lib/gift-cards/gift-card-reports";

/**
 * GET /api/gift-cards/outstanding — how many cards a customer could still
 * spend, and what they hold, now, per currency (R4, R8). Settings → Gift
 * cards and Settings → Payments read it before a save stops the till taking
 * cards, Settings → General before a save moves the currency away from the
 * one live cards hold, to say what stays owed. Counts and totals only: no
 * card, no code.
 */
export const GET = withApi(
  { auth: "user", permission: ["settings.gift_cards", "settings.tenders", "settings.general", "gift_cards.manage"] },
  async () => {
    return successResponse(await outstandingGiftCards());
  },
);
