"use client";

import { useTranslations } from "next-intl";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * Asks before a save flips `general.pricesIncludeTax`. From the next sale
 * every till reads every catalogue price the other way, so one stray click
 * changes what customers pay. Settings → General and Settings → Tax both show
 * the switch, and both ask through this.
 *
 * Resolves true when the save does not flip it, or the user agrees.
 */
export function useConfirmPricesIncludeTax() {
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();

  return async (saved: boolean, next: boolean): Promise<boolean> => {
    if (saved === next) return true;
    return confirm({
      type: "warning",
      title: tSafe("admin.settings.general.pricesChangeTitle", "Change how prices are read?"),
      description: next
        ? tSafe("admin.settings.general.pricesChangeOn",
            "From the next sale, every till takes the price on a product as what the customer pays, with the tax inside it. A product priced 115 with 15% tax charges 115. Sales already made stay as they were charged.",
          )
        : tSafe("admin.settings.general.pricesChangeOff",
            "From the next sale, every till adds the tax on top of the price on a product. A product priced 115 with 15% tax charges 132.25. Sales already made stay as they were charged.",
          ),
      confirmText: tSafe("admin.settings.general.pricesChangeConfirm", "Change it"),
      cancelText: tSafe("admin.settings.general.pricesChangeKeep", "Keep as it is"),
    });
  };
}
