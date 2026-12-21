"use client";

import { useRef } from "react";
import { useTranslations } from "next-intl";
import type { UseFormReturn } from "react-hook-form";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { ProductFormData } from "@/components/products/product-form/schema";
import { PRODUCT_SIZE_MAX, sizeFromName } from "@/lib/pos/product-size";
import { useLeavesOutGoodsFields } from "@/components/products/product-form/service-trade";

/**
 * Name, the pack size the POS shows (filled in from the name), kind (goods, a
 * service, a gift card or a combo — chosen when the product is created and
 * fixed after, as main-app fixed a product's format), the description and
 * internal notes. "Gift card" is offered only while gift
 * cards are switched on (`giftCards`); a gift card product keeps showing it.
 */
export function DetailsCard({
  form,
  kindLocked,
  giftCards = true,
}: {
  form: UseFormReturn<ProductFormData>;
  kindLocked: boolean;
  giftCards?: boolean;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  // The size last filled in from the name: while the field still holds it, the name may change it.
  const autoSizeRef = useRef<string | null>(null);
  const name = form.watch("name");
  // A salon's or a clinic's service has no pack amount ("500 g"): the field is left out and the name fills in none.
  const goodsFieldsOut = useLeavesOutGoodsFields(form.watch("kind"));

  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle>{t("admin.productForm.sections.details")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <FormField
          control={form.control}
          name="name"
          render={({ field }) => (
            <FormItem>
              <FormLabel required>{tSafe("catalog.productForm.name", "Name")}</FormLabel>
              <FormControl>
                <Input
                  placeholder={tSafe("catalog.productForm.namePlaceholder", "e.g. Green Tea 500 g")}
                  maxLength={200}
                  {...field}
                  onChange={(event) => {
                    field.onChange(event);
                    // The size follows the name until someone types a size of their own.
                    const size = form.getValues("size") ?? "";
                    if (!goodsFieldsOut && (size === "" || size === autoSizeRef.current)) {
                      const next = sizeFromName(event.target.value) ?? "";
                      autoSizeRef.current = next;
                      form.setValue("size", next, { shouldDirty: true });
                    }
                  }}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {goodsFieldsOut ? null : <FormField
          control={form.control}
          name="size"
          render={({ field }) => (
            <FormItem className="max-w-sm">
              <FormLabel>
                {tSafe("catalog.productForm.amount", "Amount")}{" "}
                <span className="text-xs font-normal text-muted-foreground">({t("admin.productForm.optional")})</span>
              </FormLabel>
              <FormControl>
                <Input placeholder={sizeFromName(name ?? "") ?? "500 g, 12 fl oz, 6 pcs"} maxLength={PRODUCT_SIZE_MAX} {...field} value={field.value ?? ""} />
              </FormControl>
              <p className="text-xs text-muted-foreground">
                {tSafe(
                  "catalog.productForm.amountHelp",
                  "How much is in one pack, shown on the POS beside the price: 500 g, 12 fl oz, 6 pcs. Filled in from the name; change it if it is wrong. Left empty, the POS reads it from the name. The unit is how the product is sold and counted; this is only what one holds.",
                )}
              </p>
              <FormMessage />
            </FormItem>
          )}
        />}

        <FormField
          control={form.control}
          name="kind"
          render={({ field }) => (
            <FormItem className="max-w-sm">
              <FormLabel>{tSafe("catalog.productForm.kind", "Kind")}</FormLabel>
              <Select value={field.value} onValueChange={field.onChange} disabled={kindLocked}>
                <FormControl>
                  <SelectTrigger className="w-full text-start">
                    <SelectValue />
                  </SelectTrigger>
                </FormControl>
                <SelectContent position="popper" sideOffset={4}>
                  <SelectItem value="stock" description={tSafe("catalog.productForm.kindStockHelp", "Goods on a shelf; stock is counted.")}>
                    {tSafe("catalog.productForm.kindStock", "Goods")}
                  </SelectItem>
                  <SelectItem value="service" description={tSafe("catalog.productForm.kindServiceHelp", "Sold, never stocked: a repair, a fitting, a delivery charge.")}>
                    {tSafe("catalog.productForm.kindService", "Service")}
                  </SelectItem>
                  {giftCards || field.value === "gift_card" ? (
                    <SelectItem value="gift_card" description={tSafe("catalog.productForm.kindGiftCardHelp", "Sold at the POS for an amount chosen there; never taxed.")}>
                      {tSafe("catalog.productForm.kindGiftCard", "Gift card")}
                    </SelectItem>
                  ) : null}
                  <SelectItem
                    value="combo"
                    description={tSafe("catalog.productForm.kindComboHelp", "Several products sold together at one price; each sale takes the items' own stock.")}
                  >
                    {tSafe("catalog.productForm.kindCombo", "Combo")}
                  </SelectItem>
                </SelectContent>
              </Select>
              {kindLocked ? (
                <p className="text-xs text-muted-foreground">
                  {tSafe("catalog.productForm.kindLocked", "Chosen when the product was created. Create a new product to sell it as another kind.")}
                </p>
              ) : null}
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="description"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                {t("admin.productForm.fields.description")}{" "}
                <span className="text-xs font-normal text-muted-foreground">({t("admin.productForm.optional")})</span>
              </FormLabel>
              <FormControl>
                <Textarea rows={4} maxLength={5000} {...field} value={field.value ?? ""} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="notes"
          render={({ field }) => (
            <FormItem>
              <FormLabel>
                {tSafe("catalog.productForm.notes", "Internal notes")}{" "}
                <span className="text-xs font-normal text-muted-foreground">({t("admin.productForm.optional")})</span>
              </FormLabel>
              <FormControl>
                <Textarea rows={2} maxLength={2000} {...field} value={field.value ?? ""} />
              </FormControl>
              <p className="text-xs text-muted-foreground">
                {tSafe("catalog.productForm.notesHelp", "Seen by staff only; never printed on a receipt.")}
              </p>
              <FormMessage />
            </FormItem>
          )}
        />
      </CardContent>
    </Card>
  );
}
