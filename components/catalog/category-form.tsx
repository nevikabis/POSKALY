"use client";

import * as z from "zod";
import { useMemo, useState } from "react";
import { Check } from "@/components/icons/i/check";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Search } from "@/components/icons/i/search";
import { useForm, useWatch } from "react-hook-form";
import { useLocale, useTranslations } from "next-intl";
import { zodResolver } from "@hookform/resolvers/zod";
import { MediaUploader, type UploadedMedia } from "@/components/ui/media-uploader";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Form,
  FormControl,
  FormDescription,
  FormField,
  FormItem,
  FormLabel,
  FormMessage,
} from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { CategoryIconPicker } from "@/components/catalog/category-icon-picker";
import { CategoryVariantsEditor } from "@/components/catalog/category-variants-editor";
import { getParentOptions, MAX_CATEGORY_DEPTH } from "@/components/catalog/category-parent-options";
import { fromStoredOptions, toStoredOptions, type ProductOption } from "@/components/catalog/option-helpers";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { formatTaxGroupLabel } from "@/components/catalog/tax-group-label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { CategoryRow } from "@/lib/catalog/categories";
import { slugify } from "@/lib/catalog/slug";
import { earnRateCategories, inheritedCategoryEarnPercent } from "@/lib/loyalty/earn-rates";
import type { ProductFormLoyalty, ProductFormTaxGroup } from "@/lib/products/form-options-types";
import { cn } from "@/lib/utils";

const LIST_PATH = "/products/categories";
/** The parent picker's "no parent" value. */
const NONE = "none";
/** The tax group select's "inherit" value (sent as null). */
const INHERIT = "inherit";
const DESCRIPTION_MAX_CHARS = 500;

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

function buildCategorySchema(tSafe: Translate) {
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, tSafe("catalog.categories.form.nameRequired", "Category name is required"))
      .max(100),
    slug: z.string().trim().max(120),
    description: z
      .string()
      .max(
        DESCRIPTION_MAX_CHARS,
        tSafe("catalog.form.descriptionTooLong", "Description cannot exceed {max} characters", {
          max: DESCRIPTION_MAX_CHARS,
        }),
      ),
    image: z.string(),
    /** A built-in icon's key; empty for none. */
    icon: z.string(),
    parentId: z.string(),
    taxGroupId: z.string(),
    /** Empty takes the parent's, then all products' (lib/loyalty/earn-rates.ts). */
    loyaltyEarnPercent: z.number().min(0).max(100).optional(),
    order: z.number().int().min(0),
    isActive: z.boolean(),
  });
}

type CategoryFormData = z.infer<ReturnType<typeof buildCategorySchema>>;
const FORM_FIELDS = ["name", "slug", "description", "image", "icon", "parentId", "taxGroupId", "loyaltyEarnPercent", "order", "isActive"] as const;

/** What POST /api/categories takes and PUT takes a part of. */
interface CategoryPayload {
  name: string;
  slug: string | null;
  description: string | null;
  image: string | null;
  icon: string | null;
  parentId: string | null;
  taxGroupId: string | null;
  /** Only for a user who may set the loyalty rates (settings.loyalty); null takes the parent's. */
  loyaltyEarnPercent?: number | null;
  order: number;
  isActive: boolean;
}

function toPayload(data: CategoryFormData, canSetLoyalty: boolean): CategoryPayload {
  return {
    ...(canSetLoyalty ? { loyaltyEarnPercent: data.loyaltyEarnPercent ?? null } : {}),
    name: data.name.trim(),
    slug: data.slug.trim() || null,
    description: data.description.trim() || null,
    image: data.image || null,
    icon: data.icon || null,
    parentId: data.parentId === NONE ? null : data.parentId,
    taxGroupId: data.taxGroupId === INHERIT ? null : data.taxGroupId,
    order: data.order,
    isActive: data.isActive,
  };
}

interface CategoryFormProps {
  /** The category being edited; absent on the create page. */
  category?: CategoryRow;
  /** Every category, for the parent picker and the inherited tax group. */
  categories: CategoryRow[];
  /** Active tax groups (GET /api/products/form-options), with their rate. */
  taxGroups: ProductFormTaxGroup[];
  /** Whether an option may be saved as a reusable template (products.create). */
  canSaveOptionTemplates?: boolean;
  /** Settings → Loyalty, for what a category with no % of its own takes. */
  loyalty?: ProductFormLoyalty;
  /** settings.loyalty: may set the category's loyalty %. */
  canSetLoyalty?: boolean;
}

export function CategoryForm({ category, categories, taxGroups, canSaveOptionTemplates = false, loyalty, canSetLoyalty = false }: CategoryFormProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const locale = useLocale();
  const router = useRouter();
  const categoryId = category?._id;

  const [isSaving, setIsSaving] = useState(false);
  // A new category's slug follows its name until the slug is typed into.
  const [slugEdited, setSlugEdited] = useState(Boolean(category?.slug));

  const initialValues = useMemo<CategoryFormData>(
    () => ({
      name: category?.name ?? "",
      slug: category?.slug ?? "",
      description: category?.description ?? "",
      image: category?.image ?? "",
      icon: category?.icon ?? "",
      parentId: category?.parentId ?? NONE,
      taxGroupId: category?.taxGroupId ?? INHERIT,
      loyaltyEarnPercent: category?.loyaltyEarnPercent ?? undefined,
      order: category?.order ?? 0,
      isActive: category?.isActive ?? true,
    }),
    [category],
  );
  const initialOptions = useMemo(() => fromStoredOptions(category?.options), [category]);

  // Variant option template lives outside react-hook-form (same pattern the
  // product form uses for its options).
  const [categoryOptions, setCategoryOptions] = useState<ProductOption[]>(initialOptions);
  // The options sit outside react-hook-form, so the form's own dirty flag cannot see them.
  const initialStoredOptions = useMemo(() => JSON.stringify(toStoredOptions(initialOptions)), [initialOptions]);
  const optionsChanged = JSON.stringify(toStoredOptions(categoryOptions)) !== initialStoredOptions;

  const schema = useMemo(() => buildCategorySchema(tSafe), [tSafe]);
  const form = useForm<CategoryFormData>({
    resolver: zodResolver(schema),
    defaultValues: initialValues,
  });

  const byId = useMemo(() => new Map(categories.map((entry) => [entry._id, entry])), [categories]);
  const parentOptions = useMemo(() => getParentOptions(categories, categoryId), [categories, categoryId]);
  const taxGroupById = useMemo(() => new Map(taxGroups.map((group) => [group._id, group])), [taxGroups]);

  const watchedName = useWatch({ control: form.control, name: "name" }) || "";
  const watchedActive = useWatch({ control: form.control, name: "isActive" }) ?? true;
  const watchedParentId = useWatch({ control: form.control, name: "parentId" }) || NONE;
  const watchedTaxGroupId = useWatch({ control: form.control, name: "taxGroupId" }) || INHERIT;

  // The level this category lands at under the chosen parent.
  const level = watchedParentId !== NONE ? parentOptions.depthOf(watchedParentId) + 1 : 1;

  // What "inherit" resolves to: the nearest ancestor that sets a group, else
  // the business default.
  const inheritedTax = useMemo(() => {
    let cursor: string | null = watchedParentId !== NONE ? watchedParentId : null;
    const seen = new Set<string>();
    while (cursor && !seen.has(cursor)) {
      seen.add(cursor);
      const ancestor = byId.get(cursor);
      if (!ancestor) break;
      if (ancestor.taxGroupId) return { from: ancestor.name, groupId: ancestor.taxGroupId };
      cursor = ancestor.parentId;
    }
    return null;
  }, [byId, watchedParentId]);

  // What an empty loyalty % takes: the nearest ancestor's that sets one, else all products'.
  const watchedLoyaltyPercent = useWatch({ control: form.control, name: "loyaltyEarnPercent" });
  const inheritedLoyalty = useMemo(
    () =>
      inheritedCategoryEarnPercent(watchedParentId !== NONE ? watchedParentId : null, earnRateCategories(categories), loyalty ?? { earnPercent: 0 }),
    [categories, loyalty, watchedParentId],
  );

  const taxGroupName = (groupId: string) => {
    const group = taxGroupById.get(groupId);
    return group
      ? formatTaxGroupLabel(group, locale)
      : tSafe("catalog.categories.taxGroupUnavailable", "Inactive tax group");
  };

  const applyFieldErrors = (error: unknown) => {
    if (!(error instanceof ApiClientError) || !error.errors) return;
    for (const [field, messages] of Object.entries(error.errors)) {
      const message = Array.isArray(messages) ? messages[0] : undefined;
      if (message && (FORM_FIELDS as readonly string[]).includes(field)) {
        form.setError(field as (typeof FORM_FIELDS)[number], { type: "server", message });
      }
    }
  };

  const discardChanges = () => {
    form.reset(initialValues);
    setCategoryOptions(initialOptions);
  };

  const onSubmit = async (data: CategoryFormData) => {
    setIsSaving(true);
    const payload = toPayload(data, canSetLoyalty);
    const options = toStoredOptions(categoryOptions);
    try {
      if (categoryId) {
        // Only what changed: the API leaves every field it is not sent alone.
        const before = toPayload(initialValues, canSetLoyalty);
        const changes: Record<string, unknown> = {};
        for (const key of Object.keys(payload) as (keyof CategoryPayload)[]) {
          if (payload[key] !== before[key]) changes[key] = payload[key];
        }
        if (optionsChanged) {
          changes.options = options;
        }
        if (Object.keys(changes).length > 0) {
          // Pinned to the version this page read: someone else's save meanwhile answers 412.
          const version = category?.updatedAt ? new Date(category.updatedAt).getTime() : undefined;
          await apiClient.put(`/api/categories/${categoryId}`, version === undefined ? changes : { ...changes, version });
        }
        toast.success(tSafe("catalog.categories.form.updated", "Category updated successfully"));
      } else {
        await apiClient.post("/api/categories", { ...payload, options });
        toast.success(tSafe("catalog.categories.form.created", "Category created successfully"));
      }
      // Saving stays "in progress" until the list replaces this page.
      router.push(LIST_PATH);
    } catch (error) {
      applyFieldErrors(error);
      toast.error(describeApiError(error, tSafe("catalog.categories.form.saveFailed", "The category could not be saved")));
      setIsSaving(false);
    }
  };

  return (
    <Form {...form}>
      <form
        onSubmit={form.handleSubmit(onSubmit)}
        onKeyDown={preventEnterSubmit}
        className="w-full space-y-4"
      >
        <AdminFormStickyHeader
          className="!mx-0 -mt-2 border-b-0 px-0 shadow-none md:px-0"
          title={
            watchedName ||
            (categoryId
              ? tSafe("catalog.categories.form.editTitle", "Edit category")
              : t("admin.categoriesDataTable.actions.addCategory"))
          }
          status={
            <Badge variant={watchedActive ? "success" : "neutral"} dot className="shrink-0">
              {watchedActive ? tSafe("catalog.status.active", "Active") : tSafe("catalog.status.inactive", "Inactive")}
            </Badge>
          }
        />

        <FormLayout
          side={
            <>
            <SettingsCard title={tSafe("catalog.form.settings", "Settings")}>
              <FormField
                control={form.control}
                name="isActive"
                render={({ field }) => (
                  <ToggleRow
                    title={tSafe("catalog.status.active", "Active")}
                    description={tSafe(
                      "catalog.categories.form.activeHelp",
                      "Offered when filing products. Switched off, products already filed here keep it.",
                    )}
                    checked={field.value}
                    onCheckedChange={field.onChange}
                  />
                )}
              />
            </SettingsCard>

            <Card className="gap-2">
              <CardHeader>
                <CardTitle>{t("admin.productForm.sections.organization")}</CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <FormField
                  control={form.control}
                  name="parentId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{tSafe("catalog.categories.form.parent", "Parent category")}</FormLabel>
                      <FormControl>
                        <ParentCategoryPicker
                          categories={parentOptions.options}
                          blocked={parentOptions.blocked}
                          depthOf={parentOptions.depthOf}
                          value={field.value || NONE}
                          onChange={field.onChange}
                        />
                      </FormControl>
                      <FormDescription>
                        {tSafe("catalog.categories.form.parentHelp", "Select a parent to create a sub-category.")}{" "}
                        {tSafe("catalog.categories.form.levelHint", "This category sits at level {level} of {max}.", {
                          level,
                          max: MAX_CATEGORY_DEPTH,
                        })}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="taxGroupId"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{tSafe("catalog.categories.form.taxGroup", "Tax group")}</FormLabel>
                      <Select value={field.value || INHERIT} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger className="w-full min-w-0 text-start">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent position="popper" sideOffset={4}>
                          <SelectItem
                            value={INHERIT}
                            description={
                              inheritedTax
                                ? tSafe("catalog.categories.form.taxGroupInheritedFrom", "Now {group}, from {category}", {
                                    group: taxGroupName(inheritedTax.groupId),
                                    category: inheritedTax.from,
                                  })
                                : tSafe("catalog.categories.form.taxGroupInheritedDefault", "Now the business default")
                            }
                          >
                            {tSafe("catalog.categories.form.taxGroupInherit", "Inherit from parent / business default")}
                          </SelectItem>
                          {watchedTaxGroupId !== INHERIT && !taxGroupById.has(watchedTaxGroupId) ? (
                            <SelectItem value={watchedTaxGroupId}>
                              {tSafe("catalog.categories.taxGroupUnavailable", "Inactive tax group")}
                            </SelectItem>
                          ) : null}
                          {taxGroups.map((group) => (
                            <SelectItem key={group._id} value={group._id} description={group.code || undefined}>
                              {formatTaxGroupLabel(group, locale)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <FormDescription>
                        {tSafe(
                          "catalog.categories.form.taxGroupHelp",
                          "For products filed here that set no tax group of their own, and for its subcategories that set none.",
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {loyalty ? (
                  <FormField
                    control={form.control}
                    name="loyaltyEarnPercent"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>{tSafe("catalog.categories.form.loyaltyPercent", "Loyalty points back")}</FormLabel>
                        <div className="flex items-center gap-2">
                          <FormControl>
                            <NumberInput
                              name={field.name}
                              ref={field.ref}
                              value={field.value}
                              onBlur={field.onBlur}
                              onValueChange={field.onChange}
                              min={0}
                              max={100}
                              step="any"
                              placeholder={String(inheritedLoyalty.percent)}
                              disabled={!canSetLoyalty}
                              className="w-28 tabular-nums"
                            />
                          </FormControl>
                          <span className="text-sm text-muted-foreground">%</span>
                        </div>
                        <FormDescription>
                          {typeof watchedLoyaltyPercent === "number"
                            ? tSafe(
                                "catalog.categories.form.loyaltyOwn",
                                "The share of the price its products give back as points, for those that set none of their own, and for its subcategories that set none. Empty takes the parent's.",
                              )
                            : inheritedLoyalty.source.from === "category"
                              ? tSafe("catalog.categories.form.loyaltyInheritedFrom", "Empty: {percent}%, from {category}.", {
                                  percent: inheritedLoyalty.percent,
                                  category: inheritedLoyalty.source.name ?? "",
                                })
                              : tSafe("catalog.categories.form.loyaltyInheritedAll", "Empty: {percent}%, as all products (Settings → Loyalty).", {
                                  percent: inheritedLoyalty.percent,
                                })}
                          {!canSetLoyalty
                            ? ` ${tSafe("catalog.productForm.loyaltyNoRight", "Only someone who may change Settings → Loyalty can set this.")}`
                            : ""}
                        </FormDescription>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                ) : null}

                <FormField
                  control={form.control}
                  name="order"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{tSafe("catalog.form.displayOrder", "Display order")}</FormLabel>
                      <FormControl>
                        <NumberInput
                          min={0}
                          step={1}
                          name={field.name}
                          ref={field.ref}
                          value={field.value}
                          onBlur={field.onBlur}
                          whenEmpty={0}
                          normalize={Math.trunc}
                          onValueChange={field.onChange}
                        />
                      </FormControl>
                      <FormDescription>
                        {tSafe("catalog.form.displayOrderHelp", "Lower numbers appear first.")}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                {category ? (
                  <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium">{t("common.products")}</p>
                      <p className="text-xs text-muted-foreground">
                        {tSafe("catalog.categories.form.productCountHelp", "Products filed directly in this category.")}
                      </p>
                    </div>
                    <span className="text-sm font-semibold">{category.productCount}</span>
                  </div>
                ) : null}
              </CardContent>
            </Card>
            </>
          }
          actionBar={
            <FormActionBar
              mode={categoryId ? "edit" : "create"}
              dirty={form.formState.isDirty || optionsChanged}
              saving={isSaving}
              canSave={watchedName.trim() !== ""}
              reason={tSafe("catalog.form.nameToContinue", "Add a name to continue")}
              note={tSafe("admin.settings.saveBar.unsaved", "Unsaved changes")}
              saveLabel={t("common.save")}
              cancelLabel={categoryId ? tSafe("admin.settings.saveBar.discard", "Discard") : t("common.cancel")}
              onCancel={categoryId ? discardChanges : () => router.push(LIST_PATH)}
            />
          }
        >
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
                      <FormLabel required>{t("common.name")}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder={tSafe("catalog.categories.form.namePlaceholder", "Beverages")}
                          {...field}
                          onChange={(event) => {
                            field.onChange(event);
                            if (!slugEdited) {
                              form.setValue("slug", slugify(event.target.value), { shouldDirty: true });
                            }
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="slug"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{tSafe("catalog.form.slug", "Slug")}</FormLabel>
                      <FormControl>
                        <Input
                          placeholder={slugify(watchedName) || "beverages"}
                          {...field}
                          onChange={(event) => {
                            // Typing takes the slug over; clearing it hands it back to the name.
                            setSlugEdited(event.target.value !== "");
                            field.onChange(event);
                          }}
                          onBlur={() => {
                            if (field.value) field.onChange(slugify(field.value));
                            field.onBlur();
                          }}
                        />
                      </FormControl>
                      <FormDescription>
                        {tSafe(
                          "catalog.form.slugHelp",
                          "A short handle imports and exports match on. Leave it empty to build it from the name.",
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="description"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{t("admin.productForm.fields.description")}</FormLabel>
                      <FormControl>
                        <Textarea
                          placeholder={tSafe("catalog.categories.form.descriptionPlaceholder", "Describe this category...")}
                          rows={4}
                          {...field}
                        />
                      </FormControl>
                      <FormDescription>
                        {tSafe("catalog.form.characterCount", "{count}/{max} characters", {
                          count: field.value?.length || 0,
                          max: DESCRIPTION_MAX_CHARS,
                        })}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            <Card className="gap-2">
              <CardHeader>
                <CardTitle>{t("admin.productForm.sections.media")}</CardTitle>
                <p className="text-sm text-muted-foreground">
                  {tSafe(
                    "catalog.categories.form.pictureHelp",
                    "An image of your own, or one of our icons. The POS shows it beside the category's name.",
                  )}
                </p>
              </CardHeader>
              <CardContent className="space-y-4">
                <FormField
                  control={form.control}
                  name="image"
                  render={({ field }) => (
                    <FormItem>
                      <FormControl>
                        <MediaUploader
                          maxFiles={1}
                          acceptTypes={["image"]}
                          allowMediaLibrary
                          value={
                            field.value
                              ? [
                                  {
                                    _id: "existing",
                                    url: field.value,
                                    type: "image",
                                    mimeType: "image/*",
                                    alt: form.getValues("name") || undefined,
                                    position: 0,
                                  } as UploadedMedia,
                                ]
                              : []
                          }
                          onChange={(items) => {
                            const image = items.find((item) => item.type === "image");
                            field.onChange(image?.url || "");
                            // An image or an icon: an image of its own replaces the icon.
                            if (image?.url) form.setValue("icon", "", { shouldDirty: true });
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <div className="flex items-center gap-3 text-xs font-medium uppercase tracking-wider text-muted-foreground">
                  <span className="h-px flex-1 bg-border" />
                  {tSafe("catalog.categories.form.iconOr", "Or pick one of our icons")}
                  <span className="h-px flex-1 bg-border" />
                </div>

                <FormField
                  control={form.control}
                  name="icon"
                  render={({ field }) => (
                    <FormItem>
                      <FormControl>
                        <CategoryIconPicker
                          value={field.value}
                          onChange={(icon) => {
                            field.onChange(icon);
                            if (icon) form.setValue("image", "", { shouldDirty: true });
                          }}
                        />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            <Card className="gap-2">
              <CardHeader>
                <CardTitle>{t("admin.productForm.sections.variants")}</CardTitle>
                <p className="text-sm text-muted-foreground">
                  {tSafe(
                    "catalog.categories.form.optionsHelp",
                    "Options a product filed in this category starts with, like size or color.",
                  )}
                </p>
              </CardHeader>
              <CardContent>
                <CategoryVariantsEditor
                  options={categoryOptions}
                  onChange={setCategoryOptions}
                  canSaveTemplate={canSaveOptionTemplates}
                />
              </CardContent>
            </Card>
        </FormLayout>
      </form>
    </Form>
  );
}

function ParentCategoryPicker({
  categories,
  blocked,
  depthOf,
  value,
  onChange,
}: {
  categories: CategoryRow[];
  /** Options that would push this branch past the last level. */
  blocked: Set<string>;
  depthOf: (id: string) => number;
  value: string;
  onChange: (id: string) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const rootLabel = tSafe("catalog.categories.form.noParent", "None (root category)");
  const selected = categories.find((category) => category._id === value);
  const selectedLabel = selected ? getCategoryLabel(selected) : rootLabel;

  const normalizedQuery = query.trim().toLowerCase();
  const filteredCategories = normalizedQuery
    ? categories.filter((category) => getCategorySearchText(category).includes(normalizedQuery))
    : categories;

  const handleSelect = (nextValue: string) => {
    onChange(nextValue);
    setQuery("");
    setOpen(false);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn(
            "w-full min-w-0 justify-between overflow-hidden font-normal",
            !selected && "text-muted-foreground",
          )}
        >
          <span className="min-w-0 truncate text-start">{selectedLabel}</span>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[var(--radix-popover-trigger-width)] p-0">
        <div className="flex items-center gap-2 border-b px-3 py-2">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={tSafe("catalog.categories.form.searchParent", "Search categories...")}
            className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
          />
        </div>

        <div className="max-h-72 overflow-y-auto p-1">
          <ParentCategoryOption selected={value === NONE} label={rootLabel} onSelect={() => handleSelect(NONE)} />

          {filteredCategories.length === 0 ? (
            <div className="px-3 py-6 text-center text-sm text-muted-foreground">
              {tSafe("catalog.categories.form.noParentMatches", "No categories found.")}
            </div>
          ) : (
            filteredCategories.map((category) => {
              const isBlocked = blocked.has(category._id);
              const depth = depthOf(category._id);
              return (
                <ParentCategoryOption
                  key={category._id}
                  selected={category._id === value}
                  label={getCategoryLabel(category)}
                  disabled={isBlocked}
                  badge={
                    isBlocked
                      ? tSafe("catalog.categories.form.levelBadge", "level {level}", { level: depth })
                      : undefined
                  }
                  hint={
                    isBlocked
                      ? depth >= MAX_CATEGORY_DEPTH
                        ? tSafe(
                            "catalog.categories.form.parentAtLastLevel",
                            "Already at level {max} — nothing can nest under it.",
                            { max: MAX_CATEGORY_DEPTH },
                          )
                        : tSafe(
                            "catalog.categories.form.parentTooDeep",
                            "This category's subcategories would go past level {max} under it.",
                            { max: MAX_CATEGORY_DEPTH },
                          )
                      : undefined
                  }
                  onSelect={() => handleSelect(category._id)}
                />
              );
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function ParentCategoryOption({
  selected,
  label,
  disabled,
  badge,
  hint,
  onSelect,
}: {
  selected: boolean;
  label: string;
  disabled?: boolean;
  badge?: string;
  hint?: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onSelect}
      title={hint}
      className={cn(
        "flex w-full items-center gap-2 rounded-md px-2 py-2 text-start text-sm",
        disabled ? "cursor-not-allowed opacity-45" : "hover:bg-accent",
        selected && "bg-accent",
      )}
    >
      <Check className={cn("h-4 w-4 shrink-0", selected ? "opacity-100" : "opacity-0")} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {badge ? (
        <span className="shrink-0 rounded-control bg-muted px-1.5 py-0.5 text-micro font-medium uppercase tracking-wide">
          {badge}
        </span>
      ) : null}
    </button>
  );
}

function getCategoryLabel(category: CategoryRow) {
  return category.path?.length ? category.path.join(" / ") : category.name;
}

function getCategorySearchText(category: CategoryRow) {
  return [category.name, ...(category.path || [])].join(" ").toLowerCase();
}
