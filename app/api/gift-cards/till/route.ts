import { withApi } from "@/lib/api/handler";
import { successResponse } from "@/lib/api/response";
import { readGiftCardSettings } from "@/lib/gift-cards/gift-cards";

/**
 * GET /api/gift-cards/till — what the till's gift card dialogs need from
 * Settings → Gift cards: whether cards are sold and reloaded (`enabled`),
 * whether they are taken as payment (`acceptRedemption`, R4), the smallest
 * and largest amount, and whether a card has a PIN. The server checks the
 * same again.
 */
export const GET = withApi({ auth: "user", permission: "pos.access" }, async () => {
  const { giftCards, currency } = await readGiftCardSettings();
  return successResponse({
    enabled: giftCards.enabled,
    acceptRedemption: giftCards.acceptRedemption,
    minValue: giftCards.minValue,
    maxValue: giftCards.maxValue,
    pinRequired: giftCards.pinRequired,
    currency,
  });
});
