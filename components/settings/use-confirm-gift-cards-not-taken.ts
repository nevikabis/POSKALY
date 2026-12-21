"use client";

import { useTranslations } from "next-intl";
import type { Settings } from "@/components/settings/types";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { formatCurrency } from "@/lib/intl/money";
import { effectiveGiftCardSettings } from "@/lib/settings/sections/gift-cards";
import { isTenderEnabled } from "@/lib/settings/sections/tenders";

/** The till takes gift cards: Settings → Gift cards has them on and accepts them, and Settings → Payments offers Gift card. */
export function takesGiftCards(settings: Pick<Settings, "giftCards" | "tenders"> | null | undefined): boolean {
  if (!settings) return false;
  return effectiveGiftCardSettings(settings.giftCards).acceptRedemption && isTenderEnabled(settings.tenders, "gift_card");
}

/**
 * Asks before a save stops the till taking gift cards (R4): "Accept gift
 * cards as payment" switched off in Settings → Gift cards, or Gift card
 * switched off in Settings → Payments. Cards customers paid for may still
 * hold money; the question says how many and how much, which stays owed.
 * Saving stays allowed.
 *
 * Resolves true when the save still takes cards, no card holds money, or the
 * user agrees.
 */
export function useConfirmGiftCardsNotTaken() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();

  return async (saved: Settings | null | undefined, next: Settings): Promise<boolean> => {
    if (!takesGiftCards(saved) || takesGiftCards(next)) return true;
    const outstanding = await apiClient
      .get<{ currency: string; cards: number; amount: number }>("/api/gift-cards/outstanding")
      .catch(() => null);
    if (outstanding && outstanding.cards === 0) return true;
    return confirm({
      type: "warning",
      title: tSafe("admin.settings.giftCards.stopTakingTitle", "Stop taking gift cards?"),
      description: outstanding
        ? tSafe(
            "admin.settings.giftCards.stopTakingDescription",
            "Cards customers can still spend: {cards}, holding {amount} in all. After this save the POS no longer takes them as payment, but that money is still owed.",
            { cards: outstanding.cards, amount: formatCurrency(outstanding.amount, outstanding.currency) },
          )
        : tSafe(
            "admin.settings.giftCards.stopTakingUnknown",
            "After this save the POS no longer takes gift cards as payment. What the cards customers hold is still owed.",
          ),
      confirmText: tSafe("admin.settings.giftCards.stopTakingConfirm", "Stop taking cards"),
      cancelText: tSafe("admin.settings.giftCards.stopTakingKeep", "Keep taking them"),
    });
  };
}

type Outstanding = { currency: string; cards: number; amount: number };

/**
 * Asks before a save switches gift cards off altogether (Settings → Gift
 * cards → Gift cards, 2026-10-27): nobody can then spend a card, though the
 * money stays owed and the cards get their days back when it is on again.
 * The question says how many cards hold money and how much. Resolves true
 * when no card holds money or the user agrees.
 */
export function useConfirmGiftCardsOff() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();

  return async (): Promise<boolean> => {
    const outstanding = await apiClient.get<Outstanding>("/api/gift-cards/outstanding").catch(() => null);
    if (outstanding && outstanding.cards === 0) return true;
    return confirm({
      type: "warning",
      title: tSafe("admin.settings.giftCards.switchOffTitle", "Switch gift cards off?"),
      description: outstanding
        ? tSafe(
            "admin.settings.giftCards.switchOffDescription",
            "Cards holding money: {cards}, {amount} in all. While gift cards are off nobody can spend them, but that money is still owed. When you switch them on again, each card gets back the days it was off.",
            { cards: outstanding.cards, amount: formatCurrency(outstanding.amount, outstanding.currency) },
          )
        : tSafe(
            "admin.settings.giftCards.switchOffUnknown",
            "While gift cards are off nobody can spend the cards customers hold, but that money is still owed. When you switch them on again, each card gets back the days it was off.",
          ),
      confirmText: tSafe("admin.settings.giftCards.switchOffConfirm", "Switch off"),
      cancelText: tSafe("admin.settings.giftCards.switchOffKeep", "Keep them on"),
    });
  };
}
