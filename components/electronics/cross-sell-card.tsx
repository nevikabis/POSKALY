"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { ProductPicker } from "@/components/electronics/models-page";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import type { ProductRef } from "@/lib/electronics/models-view";

export interface CrossSell {
  productId: string;
  productName: string;
  suggestions: ProductRef[];
  suggestedWith: ProductRef[];
}

export const CROSS_SELL_LIMIT = 12;

/**
 * BT T3 Electronics (D-771): the product page's Cross-sell card (Settings → POS "Cross-sell"): the optional items the till
 * suggests when this product is in the sale (a screen guard and a case with a phone), in this order, the ones in stock at the
 * branch, one tap to add. Also the products that suggest this one. Saved whole.
 */
export function CrossSellCard({ initial, canEdit }: { initial: CrossSell; canEdit: boolean }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [picked, setPicked] = useState<ProductRef[]>(initial.suggestions);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (picked.length > CROSS_SELL_LIMIT) return toast.error(tSafe("electronics.crossSell.tooMany", "At most {count} suggestions", { count: CROSS_SELL_LIMIT }));
    setBusy(true);
    try {
      const saved = (await native(api.PUT("/api/v1/cross-sell/{productId}", { params: { path: { productId: initial.productId } }, body: { productIds: picked.map((item) => item.id) } }))) as CrossSell;
      setPicked(saved.suggestions);
      toast.success(tSafe("electronics.crossSell.saved", "Suggestions saved"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.crossSell.failed", "The suggestions were not saved")));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card data-cross-sell-card="">
      <CardHeader>
        <CardTitle>{tSafe("electronics.crossSell.title", "Cross-sell")}</CardTitle>
        <CardDescription>
          {tSafe("electronics.crossSell.description", "What the till suggests when this product is in the sale, in this order. Only the ones in stock at the branch are shown.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {canEdit ? (
          <ProductPicker label={tSafe("electronics.crossSell.suggest", "Suggest with this product")} picked={picked} onChange={setPicked} exclude={[initial.productId]} />
        ) : (
          <p className="text-sm">{picked.map((item) => item.name).join(", ") || tSafe("electronics.crossSell.none", "No suggestions.")}</p>
        )}
        {initial.suggestedWith.length > 0 ? (
          <p className="text-xs text-muted-foreground" data-suggested-with="">
            {tSafe("electronics.crossSell.suggestedWith", "Suggested with: {names}", { names: initial.suggestedWith.map((item) => item.name).join(", ") })}
          </p>
        ) : null}
        {canEdit ? (
          <Button type="button" disabled={busy} onClick={() => void save()} data-save-cross-sell="">
            {tSafe("electronics.crossSell.save", "Save suggestions")}
          </Button>
        ) : null}
      </CardContent>
    </Card>
  );
}
