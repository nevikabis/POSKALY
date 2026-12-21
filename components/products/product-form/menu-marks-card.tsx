"use client";

import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { useTranslations } from "next-intl";
import type { UseFormReturn } from "react-hook-form";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { ProductFormData } from "@/components/products/product-form/schema";
import { ALLERGENS, DIETARY_FLAGS } from "@/lib/restaurant/menu-availability";

/** A key toggled in or out of a list, the list kept in the catalogue's order. */
function toggled(list: readonly string[], key: string, on: boolean, order: readonly string[]): string[] {
  const set = new Set(list);
  if (on) set.add(key);
  else set.delete(key);
  return order.filter((each) => set.has(each));
}

/**
 * posify-cloud (CG-07, D-460): a product's allergens (the EU's fourteen), a short note beside them and its dietary
 * flags, at a business with the restaurant module. The till's tiles and lines, the kiosk and the kitchen's tickets
 * show them.
 */
export function MenuMarksCard({ form }: { form: UseFormReturn<ProductFormData> }) {
  const t = useTranslations("restaurant.menu");
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <Card className="gap-2" data-menu-marks-card="">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <TriangleAlert className="size-4" aria-hidden />
          {t("cardTitle")}
        </CardTitle>
        <CardDescription>{t("cardDescription")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <FormField
          control={form.control}
          name="dietary"
          render={({ field }) => (
            <FormItem className="space-y-2">
              <FormLabel>{t("dietaryLabel")}</FormLabel>
              <div className="grid grid-cols-2 gap-2">
                {DIETARY_FLAGS.map((key) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={field.value.includes(key)} onCheckedChange={(on) => field.onChange(toggled(field.value, key, on === true, DIETARY_FLAGS))} data-dietary-option={key} />
                    {t(`dietary.${key}`)}
                  </label>
                ))}
              </div>
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="allergens"
          render={({ field }) => (
            <FormItem className="space-y-2">
              <FormLabel>{t("allergensLabel")}</FormLabel>
              <div className="grid grid-cols-2 gap-2">
                {ALLERGENS.map((key) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <Checkbox checked={field.value.includes(key)} onCheckedChange={(on) => field.onChange(toggled(field.value, key, on === true, ALLERGENS))} data-allergen-option={key} />
                    {t(`allergens.${key}`)}
                  </label>
                ))}
              </div>
            </FormItem>
          )}
        />
        <FormField
          control={form.control}
          name="allergenNote"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("noteLabel")}</FormLabel>
              <FormControl>
                <Input {...field} maxLength={200} placeholder={t("notePlaceholder")} />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />
        {/* CG3 W4-T7 (G5.10, OPS-T9): standing kitchen instructions for the dish, on every ticket apart from line notes. */}
        <FormField
          control={form.control}
          name="prepInstructions"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{tSafe("cg3Till.prep.label", "Prep instructions")}</FormLabel>
              <FormControl>
                <Textarea {...field} rows={3} maxLength={200} data-prep-instructions="" />
              </FormControl>
              <div className="flex items-start justify-between gap-3 text-small text-ink-3">
                <p>{tSafe("cg3Till.prep.help", "Printed on every kitchen ticket for this dish, for example 'Plate on a warm dish'.")}</p>
                <span className="shrink-0 tabular-nums" aria-live="polite">{(field.value ?? "").length}/200</span>
              </div>
              <FormMessage />
            </FormItem>
          )}
        />
      </CardContent>
    </Card>
  );
}
