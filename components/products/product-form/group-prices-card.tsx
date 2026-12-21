"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { MAX_GROUP_PRICES } from "@/lib/customers/group-pricing";
import type { ProductFormCustomerGroup } from "@/lib/products/form-options-types";
import { cn } from "@/lib/utils";
import { generateId, type ProductVariant } from "@/components/products/variants-manager/helpers";
import { NONE, type ProductFormData } from "@/components/products/product-form/schema";

type GroupPriceRow = ProductFormData["groupPrices"][number];

/**
 * A customer group's own price for the product (its price list,
 * lib/customers/group-pricing.ts): what a Wholesale customer pays at every
 * branch, at the POS and on invoices. A row names a variant, or every variant
 * (the product itself without variants); a variant's own row wins. A group
 * without a row pays the branch's price less the group's own discount. Only
 * saved variants can be named, as with branch prices.
 */
export function GroupPricesCard({
  form,
  groups,
  variants,
  currencySymbol,
}: {
  form: UseFormReturn<ProductFormData>;
  groups: ProductFormCustomerGroup[];
  variants: ProductVariant[];
  currencySymbol: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const watched = useWatch({ control: form.control, name: "groupPrices" });
  const rows = useMemo(() => watched ?? [], [watched]);
  const catalogPrice = useWatch({ control: form.control, name: "price" }) ?? 0;
  const set = (next: GroupPriceRow[]) => form.setValue("groupPrices", next, { shouldDirty: true });
  const savedVariants = variants.filter((variant) => variant.storedId);
  const hasVariants = variants.length > 0;
  const discountOf = useMemo(() => new Map(groups.map((group) => [group._id, group.discountPercent])), [groups]);

  // A group and variant named twice: the server refuses it, so it is flagged here first.
  const duplicates = useMemo(() => {
    const seen = new Set<string>();
    const twice = new Set<number>();
    rows.forEach((row, index) => {
      const key = `${row.groupId}:${row.variantId}`;
      if (seen.has(key)) twice.add(index);
      seen.add(key);
    });
    return twice;
  }, [rows]);

  const update = (index: number, patch: Partial<GroupPriceRow>) => set(rows.map((row, at) => (at === index ? { ...row, ...patch } : row)));
  const add = () => {
    const used = new Set(rows.filter((row) => row.variantId === NONE).map((row) => row.groupId));
    const group = groups.find((entry) => !used.has(entry._id)) ?? groups[0];
    if (!group) return;
    const base = hasVariants ? Math.min(...variants.map((variant) => variant.price)) : catalogPrice;
    set([...rows, { key: generateId(), groupId: group._id, variantId: NONE, price: Number.isFinite(base) ? base : 0 }]);
  };

  return (
    <Card className="gap-2" data-testid="product-group-prices">
      <CardHeader>
        <CardTitle>{tSafe("catalog.productForm.groupPrices.title", "Customer group prices")}</CardTitle>
        <CardDescription>
          {tSafe(
            "catalog.productForm.groupPrices.hint",
            "What a customer in the group pays, at every branch, at the POS and on invoices. A group without a row pays the shelf price less its own discount.",
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {rows.length > 0 ? (
          <div className="space-y-2">
            {rows.map((row, index) => {
              const discount = discountOf.get(row.groupId) ?? 0;
              return (
                <div key={row.key} className="space-y-1">
                  <div
                    className={cn(
                      "grid grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1fr)_auto]",
                      !hasVariants && "sm:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)_auto]",
                    )}
                  >
                    <div className="col-span-2 space-y-1 sm:col-span-1">
                      {index === 0 ? <Label className="text-xs text-muted-foreground">{tSafe("catalog.productForm.groupPrices.group", "Customer group")}</Label> : null}
                      <Select value={row.groupId} onValueChange={(value) => update(index, { groupId: value })}>
                        <SelectTrigger className="w-full text-start" aria-label={tSafe("catalog.productForm.groupPrices.group", "Customer group")}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent position="popper" sideOffset={4}>
                          {groups.map((group) => (
                            <SelectItem key={group._id} value={group._id}>
                              {group.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    {hasVariants ? (
                      <div className="col-span-2 space-y-1 sm:col-span-1">
                        {index === 0 ? <Label className="text-xs text-muted-foreground">{tSafe("catalog.productForm.branchPrices.variant", "Variant")}</Label> : null}
                        <Select value={row.variantId} onValueChange={(value) => update(index, { variantId: value })}>
                          <SelectTrigger className="w-full text-start" aria-label={tSafe("catalog.productForm.branchPrices.variant", "Variant")}>
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent position="popper" sideOffset={4}>
                            <SelectItem value={NONE}>{tSafe("catalog.productForm.branchPrices.everyVariant", "Every variant")}</SelectItem>
                            {savedVariants.map((variant) => (
                              <SelectItem key={variant.storedId} value={variant.storedId!}>
                                {variant.name}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ) : null}
                    <div className="space-y-1">
                      {index === 0 ? <Label className="text-xs text-muted-foreground">{tSafe("catalog.productForm.branchPrices.price", "Price")}</Label> : null}
                      <CurrencyNumberInput
                        currencySymbol={currencySymbol}
                        step="0.01"
                        min={0}
                        whenEmpty={0}
                        placeholder="0.00"
                        aria-label={tSafe("catalog.productForm.branchPrices.price", "Price")}
                        value={row.price}
                        onValueChange={(value) => update(index, { price: value ?? 0 })}
                      />
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="col-span-2 justify-self-end sm:col-span-1"
                      aria-label={tSafe("catalog.productForm.groupPrices.remove", "Remove this group price")}
                      onClick={() => set(rows.filter((_, at) => at !== index))}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  {duplicates.has(index) ? (
                    <p className="text-xs text-destructive">{tSafe("catalog.productForm.groupPrices.duplicate", "This group already has a price for this variant.")}</p>
                  ) : discount > 0 ? (
                    <p className="text-xs text-muted-foreground">
                      {tSafe("catalog.productForm.groupPrices.overridesDiscount", "Used instead of the group's {percent}% discount.", { percent: discount })}
                    </p>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
        {hasVariants && variants.length > savedVariants.length ? (
          <p className="text-xs text-muted-foreground">
            {tSafe("catalog.productForm.groupPrices.newVariants", "New variants can take their own group price once the product is saved.")}
          </p>
        ) : null}
        <Button type="button" variant="outline" size="sm" onClick={add} disabled={rows.length >= MAX_GROUP_PRICES}>
          <Plus className="h-4 w-4" />
          {tSafe("catalog.productForm.groupPrices.add", "Add a group price")}
        </Button>
      </CardContent>
    </Card>
  );
}
