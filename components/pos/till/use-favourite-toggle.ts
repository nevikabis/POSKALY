"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { POSQuickKeysState } from "@/hooks/use-pos-quick-keys";
import type { POSProduct } from "@/lib/pos/pos-types";

/** How long Undo stays on screen after a star changes (COUNTER-2 §4.7). */
const UNDO_MS = 6_000;

/**
 * The star, from the card's toggle, the hold's drop bar and the card menu: it turns the product's favourite on or off and says
 * what it did, with an Undo that turns it back ("Hummus added to favourites · Undo"). One function that stays the same while the
 * quick keys change, so a card (drawn again only when its own figures change) can hold it. Shared by the Counter and Add items.
 */
export function useFavouriteToggle(quickKeys: POSQuickKeysState): (product: POSProduct) => void {
  const t = useTranslations();
  const tp = useTranslations("pos");
  const tSafe = useFallbackTranslator(t);
  const latest = React.useRef(quickKeys);
  React.useEffect(() => {
    latest.current = quickKeys;
  });
  return React.useCallback(
    (product: POSProduct) => {
      const failed = (error: unknown) => toast.error(error instanceof Error ? error.message : tp("quickKeys.failed"));
      const was = latest.current.isFavourite(String(product._id));
      latest.current
        .toggle(product)
        .then(() =>
          toast.info(tSafe(was ? "pos.till2.favouriteRemoved" : "pos.till2.favouriteAdded", was ? "{name} removed from favourites" : "{name} added to favourites", { name: product.name }), {
            duration: UNDO_MS,
            action: { label: tSafe("pos.till2.undo", "Undo"), onClick: () => void latest.current.toggle(product).catch(failed) },
          }),
        )
        .catch(failed);
    },
    [tp, tSafe],
  );
}
