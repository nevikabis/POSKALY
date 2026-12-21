"use client";

import { useTranslations } from "next-intl";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient } from "@/lib/api/client";
import { normalizeCurrencyCode } from "@/lib/intl/currency-codes";
import { resolveCurrency } from "@/lib/intl/currencies";
import { formatCurrency } from "@/lib/intl/money";

type Holding = { currency: string; cards: number; amount: number };

/**
 * Asks before a save moves `general.defaultCurrency`. Nothing is converted:
 * every price already entered reads in the new currency as it stands, so
 * one stray pick relabels the whole catalogue. The books lock the currency
 * once they hold a journal (assertBooksSettingsChange), so this is the last
 * moment it can be undone cheaply.
 *
 * Gift cards keep the currency they were issued in, and the POS only takes a
 * card in the business's currency (R8). So when live cards in the old
 * currency still hold money, the question says how many and how much: after
 * the change they can no longer be spent, and that money is still owed.
 *
 * Resolves true when the save does not move it, or the user agrees.
 */
export function useConfirmCurrencyChange() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();

  return async (saved: string | undefined, next: string | undefined): Promise<boolean> => {
    const current = normalizeCurrencyCode(saved) || "";
    const target = normalizeCurrencyCode(next) || "";
    if (!current || !target || current === target) return true;
    const outstanding = await apiClient
      .get<{ currencies?: Holding[] }>("/api/gift-cards/outstanding")
      .catch(() => null);
    const stranded = outstanding?.currencies?.find((row) => row.currency === current && row.cards > 0);
    if (stranded) {
      const { code } = resolveCurrency(current);
      return confirm({
        type: "warning",
        title: tSafe("admin.settings.general.currencyChangeTitle", "Change the currency to {next}?", { next: target }),
        description: tSafe(
          "admin.settings.general.currencyChangeGiftCards",
          "Live gift cards: {cards}, holding {amount}. A card keeps the currency it was issued in, so after this change the POS no longer takes them as payment, and that money is still owed. Every other amount will read in {next} instead of {current}; nothing is converted.",
          { cards: stranded.cards, amount: formatCurrency(stranded.amount, code), current, next: target },
        ),
        confirmText: tSafe("admin.settings.general.currencyChangeGiftCardsConfirm", "Change to {next} anyway", { next: target }),
        cancelText: tSafe("admin.settings.general.currencyChangeKeep", "Keep {current}", { current }),
      });
    }
    return confirm({
      type: "warning",
      title: tSafe("admin.settings.general.currencyChangeTitle", "Change the currency to {next}?", { next: target }),
      description: tSafe("admin.settings.general.currencyChangeDescription",
        "Every amount will read in {next} instead of {current}. Nothing is converted: a product priced {current} 500 will read {next} 500. Once the first sale is posted, the currency can no longer change.",
        { current, next: target },
      ),
      confirmText: tSafe("admin.settings.general.currencyChangeConfirm", "Change to {next}", { next: target }),
      cancelText: tSafe("admin.settings.general.currencyChangeKeep", "Keep {current}", { current }),
    });
  };
}
