"use client";

import { useTranslations } from "next-intl";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { Star } from "@/components/icons/i/star";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { EarnRate } from "@/lib/loyalty/earn-rates";
import type { ProductFormLoyalty } from "@/lib/products/form-options-types";
import { LOYALTY_BOUNDS, pointsPerUnitFor } from "@/lib/settings/sections/loyalty";
import type { ProductFormData } from "@/components/products/product-form/schema";

interface LoyaltyCardProps {
  form: UseFormReturn<ProductFormData>;
  loyalty: ProductFormLoyalty;
  /** What the product earns with no % of its own: its category's, or all products' (lib/loyalty/earn-rates.ts). */
  inherited: EarnRate;
  /** `settings.loyalty`: who sets the rates sets a product's own %. */
  canSetLoyalty: boolean;
  currencySymbol: string;
}

/** What 100 of the currency earns at `percent`, in whole points. */
const pointsPer100 = (percent: number, valuePerPoint: number) => Math.floor(Number((100 * pointsPerUnitFor(percent, valuePerPoint)).toPrecision(12)));

/**
 * The product's own loyalty %: the share of its price that comes back as
 * points (2026-10-19). Empty takes its category's, then the nearest parent's,
 * then all products' (Settings → Loyalty); 0 earns none. The server resolves
 * the same chain when a sale earns (lib/loyalty/loyalty.ts).
 */
export function LoyaltyCard({ form, loyalty, inherited, canSetLoyalty, currencySymbol }: LoyaltyCardProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const kind = useWatch({ control: form.control, name: "kind" });
  const own = useWatch({ control: form.control, name: "loyaltyEarnPercent" });

  const inheritedText = () => {
    switch (inherited.source.from) {
      case "category":
        return tSafe("catalog.productForm.loyaltyInheritCategory", "Empty: {percent}%, from {category}.", {
          percent: inherited.percent,
          category: inherited.source.name ?? "",
        });
      case "services_off":
        return tSafe("catalog.productForm.loyaltyInheritServicesOff", "Empty: none — services earn no points (Settings → Loyalty).");
      default:
        return tSafe("catalog.productForm.loyaltyInheritAll", "Empty: {percent}%, as all products (Settings → Loyalty).", {
          percent: inherited.percent,
        });
    }
  };
  const percent = typeof own === "number" ? own : inherited.percent;

  return (
    <Card className="gap-2" data-testid="product-loyalty-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Star className="h-4 w-4 text-status-warning" />
          {tSafe("catalog.productForm.loyaltyTitle", "Loyalty points")}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-2">
        {kind === "gift_card" ? (
          <p className="text-sm text-muted-foreground">{tSafe("catalog.productForm.loyaltyGiftCard", "A gift card never earns points.")}</p>
        ) : (
          <>
            <FormField
              control={form.control}
              name="loyaltyEarnPercent"
              render={({ field }) => (
                <FormItem className="max-w-xs">
                  <FormLabel>{tSafe("catalog.productForm.loyaltyPercent", "Points back")}</FormLabel>
                  <div className="flex items-center gap-2">
                    <FormControl>
                      <NumberInput
                        name={field.name}
                        ref={field.ref}
                        value={field.value}
                        onBlur={field.onBlur}
                        onValueChange={field.onChange}
                        min={LOYALTY_BOUNDS.earnPercent.min}
                        max={LOYALTY_BOUNDS.earnPercent.max}
                        step="any"
                        placeholder={String(inherited.percent)}
                        disabled={!canSetLoyalty}
                        className="w-28 tabular-nums"
                      />
                    </FormControl>
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                  <FormMessage />
                </FormItem>
              )}
            />
            <p className="text-xs text-muted-foreground">
              {typeof own === "number"
                ? tSafe("catalog.productForm.loyaltyOwn", "This product's own rate. Empty it to take the category's or all products'.")
                : inheritedText()}
            </p>
            <p className="text-xs text-muted-foreground" data-testid="product-loyalty-example">
              {tSafe("catalog.productForm.loyaltyExample", "{percent}% of the price comes back: {points} points for every {amount} spent (before tax and discounts).", {
                percent,
                points: pointsPer100(percent, loyalty.valuePerPoint),
                amount: `${currencySymbol}100`,
              })}
            </p>
            {!canSetLoyalty ? (
              <p className="text-xs text-muted-foreground">
                {tSafe("catalog.productForm.loyaltyNoRight", "Only someone who may change Settings → Loyalty can set this.")}
              </p>
            ) : null}
          </>
        )}
        {!loyalty.enabled ? (
          <p className="text-xs text-status-warning-ink">
            {tSafe("catalog.productForm.loyaltyOff", "Loyalty points are switched off in Settings → Loyalty: nothing earns until they are on.")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}
