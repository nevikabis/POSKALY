"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useWatch, type UseFormReturn } from "react-hook-form";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { ProductFormSupplier } from "@/lib/products/form-options-types";
import { CategoryPicker } from "@/components/products/product-form/category-picker";
import { NONE, type Brand, type Category, type ProductFormData } from "@/components/products/product-form/schema";
import { useLeavesOutGoodsFields } from "@/components/products/product-form/service-trade";

interface OrganizationCardProps {
  form: UseFormReturn<ProductFormData>;
  categories: Category[];
  brands: Brand[];
  suppliers: ProductFormSupplier[];
  /** Told after the category changes (the form offers the category's option templates). */
  onCategoryChange?: (categoryId: string) => void;
  /** Whether `categories` is an answer (a "ready" empty list means there are none). */
  categoriesState?: "loading" | "unavailable" | "ready";
}

/**
 * Where the product is filed: category (any of the three levels), brand, the
 * supplier it is usually bought from, and free tags. From main-app's
 * organization card without collections and product type.
 */
export function OrganizationCard({ form, categories, brands, suppliers, onCategoryChange, categoriesState = "ready" }: OrganizationCardProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const [tagInput, setTagInput] = useState("");
  const watchedTags = useWatch({ control: form.control, name: "tags" }) || [];
  const goodsFieldsOut = useLeavesOutGoodsFields(useWatch({ control: form.control, name: "kind" }));

  const addTag = () => {
    const next = tagInput.trim();
    if (!next) return;
    const current = form.getValues("tags");
    if (!current.some((tag) => tag.toLowerCase() === next.toLowerCase())) {
      form.setValue("tags", [...current, next], { shouldDirty: true });
    }
    setTagInput("");
  };

  return (
    <Card className="gap-2">
      <CardHeader>
        <CardTitle>{t("admin.productForm.sections.organization")}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <FormField
          control={form.control}
          name="categoryId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("admin.productForm.fields.category")}</FormLabel>
              <FormControl>
                <CategoryPicker
                  categories={categories}
                  value={field.value === NONE ? "" : field.value}
                  onChange={(id) => {
                    field.onChange(id || NONE);
                    onCategoryChange?.(id || NONE);
                  }}
                  labels={{
                    selectCategory:
                      categoriesState === "loading"
                        ? tSafe("catalog.productForm.loadingCategories", "Loading categories…")
                        : tSafe("catalog.productForm.selectCategory", "Uncategorised"),
                    searchCategories: tSafe("catalog.productForm.searchCategories", "Search categories"),
                    clear: t("common.clear"),
                    noCategories:
                      categoriesState === "unavailable"
                        ? tSafe("catalog.productForm.categoriesUnavailable", "Categories could not be loaded.")
                        : t("admin.productForm.noCategories"),
                    noMatches: t("admin.productForm.noCategoryMatches", { query: "{query}" }),
                  }}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* A salon's or a clinic's service has no brand and is bought from no supplier. */}
        {goodsFieldsOut ? null : <>
        <FormField
          control={form.control}
          name="brandId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{t("admin.productForm.fields.brand")}</FormLabel>
              <FormControl>
                <SearchableSelect
                  value={field.value}
                  onValueChange={field.onChange}
                  options={[
                    { value: NONE, label: tSafe("catalog.productForm.noBrand", "No brand") },
                    ...brands.map((brand) => ({ value: brand._id, label: brand.name })),
                  ]}
                  placeholder={tSafe("catalog.productForm.noBrand", "No brand")}
                  searchPlaceholder={tSafe("catalog.productForm.searchBrands", "Search brands")}
                  emptyText={tSafe("catalog.productForm.noBrandMatches", "No brand matches")}
                />
              </FormControl>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField
          control={form.control}
          name="defaultSupplierId"
          render={({ field }) => (
            <FormItem>
              <FormLabel>{tSafe("catalog.productForm.supplier", "Usual supplier")}</FormLabel>
              <FormControl>
                <SearchableSelect
                  value={field.value}
                  onValueChange={field.onChange}
                  options={[
                    { value: NONE, label: tSafe("catalog.productForm.noSupplier", "None") },
                    ...suppliers.map((supplier) => ({ value: supplier._id, label: supplier.name })),
                  ]}
                  placeholder={tSafe("catalog.productForm.noSupplier", "None")}
                  searchPlaceholder={tSafe("catalog.productForm.searchSuppliers", "Search suppliers")}
                  emptyText={tSafe("catalog.productForm.noSupplierMatches", "No supplier matches")}
                />
              </FormControl>
              <p className="text-xs text-muted-foreground">
                {tSafe("catalog.productForm.supplierHelp", "Purchase orders start from this supplier.")}
              </p>
              <FormMessage />
            </FormItem>
          )}
        />
        </>}

        <div className="space-y-2">
          <div className="text-sm font-medium">{t("admin.productForm.fields.tags")}</div>
          <div className="flex gap-2">
            <Input
              value={tagInput}
              onChange={(event) => setTagInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  addTag();
                }
              }}
              placeholder={tSafe("catalog.productForm.tagPlaceholder", "Add a tag")}
              maxLength={50}
            />
            <Button type="button" variant="outline" size="icon" onClick={addTag} aria-label={tSafe("catalog.productForm.addTag", "Add tag")}>
              <Plus className="h-4 w-4" />
            </Button>
          </div>
          {watchedTags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {watchedTags.map((tag) => (
                <Badge key={tag} variant="secondary" className="gap-1">
                  {tag}
                  <button
                    type="button"
                    onClick={() =>
                      form.setValue(
                        "tags",
                        form.getValues("tags").filter((entry) => entry !== tag),
                        { shouldDirty: true },
                      )
                    }
                    aria-label={tSafe("catalog.productForm.removeTag", "Remove {tag}", { tag })}
                  >
                    <X className="h-3 w-3" />
                  </button>
                </Badge>
              ))}
            </div>
          ) : null}
        </div>
      </CardContent>
    </Card>
  );
}
