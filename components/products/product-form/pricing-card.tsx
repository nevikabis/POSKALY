"use client";

import { useTranslations } from "next-intl";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { HelpCircle } from "@/components/icons/i/help-circle";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Checkbox } from "@/components/ui/checkbox";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useShell } from "@/components/shell/shell-provider";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { ProductFormTaxGroup } from "@/lib/products/form-options-types";
import { NONE, type ProductFormData } from "@/components/products/product-form/schema";

interface PricingCardProps {
  form: UseFormReturn<ProductFormData>;
  currencySymbol: string;
  hasVariants: boolean;
  variantCount: number;
  variantPriceRange: { min: number; max: number } | null;
  taxGroups: ProductFormTaxGroup[];
  /** The group the product would take with no class of its own (its category's, else the business default). */
  inheritedTaxGroup: ProductFormTaxGroup | null;
  /** `general.pricesIncludeTax`: whether the price typed includes the tax. */
  pricesIncludeTax: boolean;
  /** products.view_cost: without it there is no cost, profit or margin at all. */
  canViewCost: boolean;
}

/**
 * Price, compare-at price, cost (with profit and margin), and tax: whether
 * the product is taxed at all, and its tax class (a tax group; empty inherits
 * the category's, then the branch's and the business's default). The tax
 * engine resolves the same chain at the till (lib/tax/tax-resolution.ts).
 */
export function PricingCard({
  form,
  currencySymbol,
  hasVariants,
  variantCount,
  variantPriceRange,
  taxGroups,
  inheritedTaxGroup,
  pricesIncludeTax,
  canViewCost,
}: PricingCardProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const kind = useWatch({ control: form.control, name: "kind" });
  const chargeTax = useWatch({ control: form.control, name: "chargeTax" }) ?? true;
  const price = useWatch({ control: form.control, name: "price" }) ?? 0;
  const cost = useWatch({ control: form.control, name: "cost" });
  const profit = typeof cost === "number" ? price - cost : undefined;
  const margin = typeof profit === "number" && price > 0 ? (profit / price) * 100 : undefined;
  const isGiftCard = kind === "gift_card";
  // A restaurant's menu has no compare-at (was) price; one already set on a product stays visible.
  const comparePrice = useWatch({ control: form.control, name: "comparePrice" });
  const restaurant = useShell().industry === "restaurant";
  const showComparePrice = !isGiftCard && (!restaurant || typeof comparePrice === "number");
  const money = (value: number) => `${currencySymbol}${value.toFixed(2)}`;

  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle>{t("admin.productForm.sections.pricing")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        {hasVariants ? (
          <div className="rounded-lg border border-dashed bg-muted/40 p-4 text-sm">
            <div className="font-medium text-foreground">{t("admin.productForm.variantPricingTitle")}</div>
            <div className="mt-1 text-muted-foreground">
              {variantPriceRange
                ? variantPriceRange.min === variantPriceRange.max
                  ? tSafe("catalog.productForm.variantPriceOne", "{price} across {count} variants", {
                      price: money(variantPriceRange.min),
                      count: variantCount,
                    })
                  : tSafe("catalog.productForm.variantPriceRange", "{min} – {max} across {count} variants", {
                      min: money(variantPriceRange.min),
                      max: money(variantPriceRange.max),
                      count: variantCount,
                    })
                : tSafe("catalog.productForm.variantPriceEmpty", "Set a price for each variant in the Variants section.")}
            </div>
          </div>
        ) : (
          <>
            {/* items-start: Compare-at would otherwise stretch to Price's height (its tax note), spreading the slack between its label and input. */}
            <div className="grid grid-cols-1 items-start gap-4 md:grid-cols-2">
              <FormField
                control={form.control}
                name="price"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel required>
                      {isGiftCard
                        ? tSafe("catalog.productForm.giftCardAmount", "Suggested amount (0 = any amount)")
                        : t("admin.productForm.fields.price")}
                    </FormLabel>
                    <FormControl>
                      <CurrencyNumberInput
                        currencySymbol={currencySymbol}
                        step="0.01"
                        min={0}
                        placeholder="0.00"
                        name={field.name}
                        ref={field.ref}
                        value={field.value}
                        whenEmpty={0}
                        onValueChange={field.onChange}
                      />
                    </FormControl>
                    {!isGiftCard ? (
                      <p className="text-xs text-muted-foreground">
                        {pricesIncludeTax
                          ? tSafe("catalog.productForm.priceIncludesTax", "Prices include tax (Settings → Tax).")
                          : tSafe("catalog.productForm.priceExcludesTax", "Tax is added on top of this price (Settings → Tax).")}
                      </p>
                    ) : null}
                    <FormMessage />
                  </FormItem>
                )}
              />
              {showComparePrice ? (
                <FormField
                  control={form.control}
                  name="comparePrice"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel className="flex items-center gap-2">
                        {t("admin.productForm.fields.compareAtPrice")}
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <button type="button" className="-my-0.5 inline-flex items-center text-muted-foreground hover:text-foreground">
                              <HelpCircle className="h-4 w-4" />
                            </button>
                          </TooltipTrigger>
                          <TooltipContent sideOffset={6}>{t("admin.productForm.compareAtHelp")}</TooltipContent>
                        </Tooltip>
                      </FormLabel>
                      <FormControl>
                        <CurrencyNumberInput
                          currencySymbol={currencySymbol}
                          step="0.01"
                          min={0}
                          placeholder="0.00"
                          name={field.name}
                          ref={field.ref}
                          value={field.value}
                          onValueChange={field.onChange}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              ) : null}
            </div>

            {canViewCost && !isGiftCard ? (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <FormField
                  control={form.control}
                  name="cost"
                  render={({ field }) => (
                    <div className="flex items-center gap-2 rounded-md border px-3 py-1.5">
                      <span className="text-muted-foreground">{t("admin.productForm.fields.cost")}</span>
                      <span className="text-muted-foreground">{currencySymbol}</span>
                      <NumberInput
                        step="0.01"
                        min={0}
                        placeholder="--"
                        value={field.value}
                        onValueChange={field.onChange}
                        aria-label={t("admin.productForm.fields.cost")}
                        className="h-5 w-24 border-0 bg-transparent p-0 text-foreground shadow-none focus-visible:ring-0"
                      />
                    </div>
                  )}
                />
                <div className="rounded-md border px-3 py-1.5">
                  <span className="text-muted-foreground">{t("admin.productForm.fields.profit")}</span>{" "}
                  {typeof profit === "number" ? (
                    <span className={profit >= 0 ? "text-status-success-ink" : "text-status-danger-ink"}>
                      {profit >= 0 ? "+" : "-"}
                      {money(Math.abs(profit))}
                    </span>
                  ) : (
                    <span className="text-muted-foreground">--</span>
                  )}
                </div>
                <div className="rounded-md border px-3 py-1.5">
                  <span className="text-muted-foreground">{t("admin.productForm.fields.margin")}</span>{" "}
                  {typeof margin === "number" ? (
                    <span className={margin >= 0 ? "text-status-success-ink" : "text-status-danger-ink"}>
                      {margin >= 0 ? "+" : "-"}
                      {Math.abs(margin).toFixed(0)}%
                    </span>
                  ) : (
                    <span className="text-muted-foreground">--</span>
                  )}
                </div>
              </div>
            ) : null}
          </>
        )}

        <Separator />

        {isGiftCard ? (
          <p className="text-sm text-muted-foreground">
            {tSafe("catalog.productForm.giftCardNoTax", "A gift card is never taxed when it is sold; tax is charged on what it buys.")}
          </p>
        ) : (
          <div className="space-y-3">
            <FormField
              control={form.control}
              name="chargeTax"
              render={({ field }) => (
                <FormItem className="flex items-center gap-2">
                  <FormControl>
                    <Checkbox checked={field.value} onCheckedChange={(checked) => field.onChange(checked === true)} />
                  </FormControl>
                  <FormLabel className="font-normal">{t("admin.productForm.fields.chargeTaxProduct")}</FormLabel>
                </FormItem>
              )}
            />
            {chargeTax ? (
              <FormField
                control={form.control}
                name="taxGroupId"
                render={({ field }) => (
                  <FormItem className="max-w-sm">
                    <FormLabel>{tSafe("catalog.productForm.taxClass", "Tax class")}</FormLabel>
                    <Select value={field.value} onValueChange={field.onChange}>
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        <SelectItem value={NONE}>
                          {inheritedTaxGroup
                            ? tSafe("catalog.productForm.taxInheritNamed", "Inherit — {name} ({rate}%)", {
                                name: inheritedTaxGroup.name,
                                rate: inheritedTaxGroup.rate,
                              })
                            : tSafe("catalog.productForm.taxInherit", "Inherit from category or branch")}
                        </SelectItem>
                        {taxGroups.map((group) => (
                          <SelectItem key={group._id} value={group._id}>
                            {group.name} ({group.rate}%)
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      {tSafe(
                        "catalog.productForm.taxClassHelp",
                        "Empty takes the category's group, then the branch's, then the business default.",
                      )}
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
            ) : (
              <p className="text-xs text-muted-foreground">
                {tSafe("catalog.productForm.taxFree", "Sold tax-free (0%), whatever its category says.")}
              </p>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
