"use client";

import * as z from "zod";
import { useMemo, useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { useTranslations } from "next-intl";
import { zodResolver } from "@hookform/resolvers/zod";
import { MediaUploader, type UploadedMedia } from "@/components/ui/media-uploader";
import { Badge } from "@/components/ui/badge";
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
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, SettingsCard } from "@/components/common/form-layout";
import { ToggleRow } from "@/components/common/toggle-row";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { BrandRow } from "@/lib/catalog/brands";
import { slugify } from "@/lib/catalog/slug";

const LIST_PATH = "/products/brands";
const DESCRIPTION_MAX_CHARS = 500;

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

function buildBrandSchema(tSafe: Translate) {
  return z.object({
    name: z
      .string()
      .trim()
      .min(1, tSafe("catalog.brands.form.nameRequired", "Brand name is required"))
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
    logo: z.string(),
    website: z.string().trim().max(300),
    order: z.number().int().min(0),
    isActive: z.boolean(),
  });
}

type BrandFormData = z.infer<ReturnType<typeof buildBrandSchema>>;
const FORM_FIELDS = ["name", "slug", "description", "logo", "website", "order", "isActive"] as const;

/** What POST /api/brands takes and PUT takes a part of. */
interface BrandPayload {
  name: string;
  slug: string | null;
  description: string | null;
  logo: string | null;
  website: string | null;
  order: number;
  isActive: boolean;
}

function toPayload(data: BrandFormData): BrandPayload {
  return {
    name: data.name.trim(),
    slug: data.slug.trim() || null,
    description: data.description.trim() || null,
    logo: data.logo || null,
    website: data.website.trim() || null,
    order: data.order,
    isActive: data.isActive,
  };
}

interface BrandFormProps {
  /** The brand being edited; absent on the create page. */
  brand?: BrandRow;
}

export function BrandForm({ brand }: BrandFormProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const brandId = brand?._id;

  const [isSaving, setIsSaving] = useState(false);
  // A new brand's slug follows its name until the slug is typed into.
  const [slugEdited, setSlugEdited] = useState(Boolean(brand?.slug));

  const initialValues = useMemo<BrandFormData>(
    () => ({
      name: brand?.name ?? "",
      slug: brand?.slug ?? "",
      description: brand?.description ?? "",
      logo: brand?.logo ?? "",
      website: brand?.website ?? "",
      order: brand?.order ?? 0,
      isActive: brand?.isActive ?? true,
    }),
    [brand],
  );

  const schema = useMemo(() => buildBrandSchema(tSafe), [tSafe]);
  const form = useForm<BrandFormData>({
    resolver: zodResolver(schema),
    defaultValues: initialValues,
  });

  const watchedName = useWatch({ control: form.control, name: "name" }) || "";
  const watchedActive = useWatch({ control: form.control, name: "isActive" }) ?? true;

  const applyFieldErrors = (error: unknown) => {
    if (!(error instanceof ApiClientError) || !error.errors) return;
    for (const [field, messages] of Object.entries(error.errors)) {
      const message = Array.isArray(messages) ? messages[0] : undefined;
      if (message && (FORM_FIELDS as readonly string[]).includes(field)) {
        form.setError(field as (typeof FORM_FIELDS)[number], { type: "server", message });
      }
    }
  };

  const onSubmit = async (data: BrandFormData) => {
    setIsSaving(true);
    const payload = toPayload(data);
    try {
      if (brandId) {
        // Only what changed: the API leaves every field it is not sent alone.
        const before = toPayload(initialValues);
        const changes: Record<string, unknown> = {};
        for (const key of Object.keys(payload) as (keyof BrandPayload)[]) {
          if (payload[key] !== before[key]) changes[key] = payload[key];
        }
        if (Object.keys(changes).length > 0) {
          // Pinned to the version this page read: someone else's save meanwhile answers 412.
          const version = brand?.updatedAt ? new Date(brand.updatedAt).getTime() : undefined;
          await apiClient.put(`/api/brands/${brandId}`, version === undefined ? changes : { ...changes, version });
        }
        toast.success(tSafe("catalog.brands.form.updated", "Brand updated successfully"));
      } else {
        await apiClient.post("/api/brands", payload);
        toast.success(tSafe("catalog.brands.form.created", "Brand created successfully"));
      }
      // Saving stays "in progress" until the list replaces this page.
      router.push(LIST_PATH);
    } catch (error) {
      applyFieldErrors(error);
      toast.error(describeApiError(error, tSafe("catalog.brands.form.saveFailed", "The brand could not be saved")));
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
            (brandId
              ? tSafe("catalog.brands.form.editTitle", "Edit brand")
              : tSafe("catalog.brands.addBrand", "Add brand"))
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
                      "catalog.brands.form.activeHelp",
                      "Offered when filing products. Switched off, products that carry it keep it.",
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

                {brand ? (
                  <div className="flex items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
                    <div className="space-y-0.5">
                      <p className="text-sm font-medium">{t("common.products")}</p>
                      <p className="text-xs text-muted-foreground">
                        {tSafe("catalog.brands.form.productCountHelp", "Products that carry this brand.")}
                      </p>
                    </div>
                    <span className="text-sm font-semibold">{brand.productCount}</span>
                  </div>
                ) : null}
              </CardContent>
            </Card>
            </>
          }
          actionBar={
            <FormActionBar
              mode={brandId ? "edit" : "create"}
              dirty={form.formState.isDirty}
              saving={isSaving}
              canSave={watchedName.trim() !== ""}
              reason={tSafe("catalog.form.nameToContinue", "Add a name to continue")}
              note={tSafe("admin.settings.saveBar.unsaved", "Unsaved changes")}
              saveLabel={t("common.save")}
              cancelLabel={brandId ? tSafe("admin.settings.saveBar.discard", "Discard") : t("common.cancel")}
              onCancel={brandId ? () => form.reset(initialValues) : () => router.push(LIST_PATH)}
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
                          placeholder={tSafe("catalog.brands.form.namePlaceholder", "Acme")}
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
                          placeholder={slugify(watchedName) || "acme"}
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
                          placeholder={tSafe("catalog.brands.form.descriptionPlaceholder", "Describe this brand...")}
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

                <FormField
                  control={form.control}
                  name="website"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>{tSafe("catalog.brands.form.website", "Website")}</FormLabel>
                      <FormControl>
                        <Input inputMode="url" placeholder="https://brand.com" {...field} />
                      </FormControl>
                      <FormDescription>
                        {tSafe("catalog.brands.form.websiteHelp", "Optional link to the brand's official website.")}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>

            <Card className="gap-2">
              <CardHeader>
                <CardTitle>{tSafe("catalog.brands.form.logo", "Logo")}</CardTitle>
              </CardHeader>
              <CardContent>
                <FormField
                  control={form.control}
                  name="logo"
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
                                    _id: "existing-logo",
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
                            const logo = items.find((item) => item.type === "image");
                            field.onChange(logo?.url || "");
                          }}
                        />
                      </FormControl>
                      <FormDescription>
                        {tSafe(
                          "catalog.brands.form.logoHelp",
                          "Shown beside the brand in the brand list. A square image works best.",
                        )}
                      </FormDescription>
                      <FormMessage />
                    </FormItem>
                  )}
                />
              </CardContent>
            </Card>
        </FormLayout>
      </form>
    </Form>
  );
}
