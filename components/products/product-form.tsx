"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useShell } from "@/components/shell/shell-provider";
import { newProductKindFor, newServiceBookableFor } from "@/lib/products/clinic-product-defaults";
import dynamic from "next/dynamic";
import { useForm, useWatch } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { useTranslations } from "next-intl";
import { Archive } from "@/components/icons/i/archive";
import { Barcode } from "@/components/icons/i/barcode";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { MediaUploader, type UploadedMedia } from "@/components/ui/media-uploader";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, SettingsCard } from "@/components/common/form-layout";
import { StatusBadge } from "@/components/common/status-badge";
import { ToggleRow } from "@/components/common/toggle-row";
import { BarcodeLabelStudio } from "@/components/barcode/barcode-label-studio";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useCurrency } from "@/providers/currency-provider";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { MAX_PRODUCT_MEDIA } from "@/lib/products/media-limits";
import { NEW_SERVICE_BOOKING, NewServiceBookingFields, ServiceFields, saveNewServiceBooking, type NewServiceBooking } from "./service-fields";
import type { ProductFormOptions, ProductFormTaxGroup } from "@/lib/products/form-options-types";
import type { ProductDetail } from "@/lib/products/product-service";
import type { MedicineDraft, MedicineGeneric } from "@/lib/pharmacy/medicine-view";

// Posmic D-835: a pharmacy's new product takes its medicine in the same save (loaded only there).
const MedicineCard = dynamic(() => import("@/components/pharmacy/medicine-card").then((module) => module.MedicineCard), { ssr: false });
import type { ProductBranchStock } from "@/lib/products/product-branch-stock";
import type { LabelItem } from "@/lib/products/product-labels";
import { VariantsManager } from "@/components/products/variants-manager";
import {
  generateAllCombinations,
  generateId,
  mergeVariants,
  type ProductOption,
  type ProductVariant,
} from "@/components/products/variants-manager/helpers";
import {
  NONE,
  buildProductPayload,
  emptyProductFormValues,
  productFormSchema,
  productToFormValues,
  type ComboFormItem,
  type ProductFormData,
  type ProductFormMediaItem,
} from "@/components/products/product-form/schema";
import { ComboItemsCard, ComboPricingCard, useComboFigures } from "@/components/products/product-form/combo-cards";
import { DetailsCard } from "@/components/products/product-form/details-card";
import { PricingCard } from "@/components/products/product-form/pricing-card";
import { LoyaltyCard } from "@/components/products/product-form/loyalty-card";
import { earnRateCategories, resolveEarnPercent } from "@/lib/loyalty/earn-rates";
import { InventoryCard } from "@/components/products/product-form/inventory-card";
import { ProductBranchStockCard } from "@/components/products/product-form/branch-stock-card";
import { BranchPricesCard, SoldAtCard } from "@/components/products/product-form/branch-catalog-cards";
import { GroupPricesCard } from "@/components/products/product-form/group-prices-card";
import {
  NO_OPENING_ERRORS,
  OpeningStockButtonCard,
  OpeningStockCard,
  emptyOpeningDraft,
  openingErrorsFrom,
  openingPayload,
  type OpeningDraft,
  type OpeningErrors,
} from "@/components/products/product-form/opening-stock-lines";
import type { ProductOpeningContext, ProductOpeningSlot } from "@/lib/inventory/product-opening-input";
import { OrganizationCard } from "@/components/products/product-form/organization-card";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
// rst-t2: a restaurant shop's product card (menu marks, Not for sale) and its recipe.
import { MenuMarksCard } from "@/components/products/product-form/menu-marks-card";
import { RecipeSection } from "@/components/products/product-form/recipe-card";
import { announceProductSaved } from "@/lib/products/product-saved-event";
import { ProductModifierGroupsSection } from "@/components/restaurant/product-modifier-groups-card";
import { unitViewsOf } from "@/lib/recipes/recipe-view";

/** A request key; `crypto.randomUUID` is missing on a plain-http LAN address (not a secure context). */
function newRequestKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}${Math.random().toString(36).slice(2)}`;
}

interface ProductFormProps {
  continueSetup?: boolean;
  /** The product being edited, read by the page; absent for a new one. */
  product?: ProductDetail | null;
  /** The editor's reference data, read by the page. */
  options: ProductFormOptions;
  /** products.view_cost */
  canViewCost: boolean;
  /** products.delete */
  canDelete: boolean;
  /** settings.loyalty: may set the product's own loyalty %. */
  canSetLoyalty?: boolean;
  /** G4: on hand at each branch the viewer works at, read by the page; absent for a new product. */
  branchStock?: { branches: ProductBranchStock[]; scoped: boolean };
  /** Opening stock (lib/inventory/product-opening-input.ts): absent when the viewer may not give it. */
  opening?: ProductOpeningContext | null;
  /** The edit page: which items at which branches have no stock history yet. */
  openingSlots?: ProductOpeningSlot[];
  /** Posmic D-835: a pharmacy's new stock product takes its medicine in the same save. */
  newMedicine?: boolean;
}

/**
 * The product editor: main-app's form (layout, cards, sticky header, the
 * Enter rule — a scanner's Enter never saves) on this product model. Storefront
 * cards are gone (SEO, publishing, shipping, pre-orders, digital files);
 * the ERP's kind, unit, tax class, stock policy, reorder level and supplier
 * are in. Stock on hand is never typed here: only opening stock, the units
 * already on the shelves, through the ledger (opening-stock-lines.tsx).
 */
export function ProductForm({
  product,
  continueSetup = false,
  options,
  canViewCost,
  canDelete,
  canSetLoyalty = false,
  branchStock,
  opening = null,
  openingSlots = [],
  newMedicine = false,
}: ProductFormProps) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const router = useRouter();
  const { confirm } = useConfirmation();
  const { currency } = useCurrency();
  const isEdit = Boolean(product);
  const medicineRef = useRef<{ draft: MedicineDraft; generics: MedicineGeneric[] } | null>(null);
  const onMedicineDraft = useCallback((draft: MedicineDraft, generics: MedicineGeneric[]) => {
    medicineRef.current = { draft, generics };
  }, []);
  const loaded = useMemo(() => (product ? productToFormValues(product) : null), [product]);
  // Clinic port D (posmic CLN-D, D-944): a clinic's new product opens on Kind = Service (its catalogue is consultations,
  // procedures and tests).
  const shell = useShell();
  const industry = shell.industry ?? (shell.features.includes("clinic.records") ? "clinic" : undefined);

  const form = useForm<ProductFormData>({
    resolver: zodResolver(productFormSchema),
    defaultValues: loaded?.values ?? emptyProductFormValues({
      unitId: (
        options.units.find((unit) => unit.decimals === 0 && /^(piece|pcs?)$/i.test(unit.symbol)) ??
        options.units.find((unit) => unit.decimals === 0 && /^piece$/i.test(unit.name)) ??
        options.units.find((unit) => unit.decimals === 0)
      )?._id,
      // rst-t2: a restaurant's new item is a dish, made to order: Track quantity starts off.
      ...(options.restaurantOn ? { trackStock: false } : {}),
      ...(newProductKindFor(industry, undefined) === "service" ? { kind: "service" as const } : {}),
    }),
  });

  const [media, setMedia] = useState<ProductFormMediaItem[]>(loaded?.media ?? []);
  const [productOptions, setProductOptions] = useState<ProductOption[]>(loaded?.options ?? []);
  const [variants, setVariants] = useState<ProductVariant[]>(loaded?.variants ?? []);
  const [comboItems, setComboItems] = useState<ComboFormItem[]>(loaded?.comboItems ?? []);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [labelItems, setLabelItems] = useState<LabelItem[] | null>(null);
  const [openingDraft, setOpeningDraft] = useState<OpeningDraft | null>(() => (opening && !product ? emptyOpeningDraft(opening) : null));
  const [openingErrors, setOpeningErrors] = useState<OpeningErrors>(NO_OPENING_ERRORS);
  // One key per form instance: a double click or a retried request creates one product.
  const [idempotencyKey] = useState(newRequestKey);
  // The version every save is pinned to (the `updatedAt` read): moved on by each of
  // this screen's own saves, so only someone else's save in between answers 412.
  const versionRef = useRef(product ? new Date(product.updatedAt).getTime() : 0);
  // The category whose option templates were applied, so a re-pick does not apply them twice.
  const appliedCategoryRef = useRef<string | null>(loaded?.values.categoryId ?? null);

  const watchedName = useWatch({ control: form.control, name: "name" });
  const watchedStatus = useWatch({ control: form.control, name: "status" });
  const watchedPrice = useWatch({ control: form.control, name: "price" }) ?? 0;
  const watchedSku = useWatch({ control: form.control, name: "sku" });
  const watchedCategoryId = useWatch({ control: form.control, name: "categoryId" });
  const watchedKind = useWatch({ control: form.control, name: "kind" });
  // A new service's Booking (Bookable, Duration), saved with the product where the shop books services.
  const [newBooking, setNewBooking] = useState<NewServiceBooking>(NEW_SERVICE_BOOKING);
  // Clinic port D (posmic CLN-D, D-944): a clinic's new lab test starts not bookable; the person's own choice of Bookable then stands.
  const bookingTouchedRef = useRef(false);
  const changeNewBooking = useCallback(
    (next: NewServiceBooking) => {
      // Only the Bookable switch is the person's choice the category must not undo; a new Duration is not.
      if (next.isBookable !== newBooking.isBookable) bookingTouchedRef.current = true;
      setNewBooking(next);
    },
    [newBooking.isBookable],
  );
  useEffect(() => {
    if (isEdit || bookingTouchedRef.current) return;
    const isBookable = newServiceBookableFor(industry, watchedCategoryId && watchedCategoryId !== NONE ? watchedCategoryId : null, options.categories);
    setNewBooking((current) => (current.isBookable === isBookable ? current : { ...current, isBookable }));
  }, [industry, isEdit, options.categories, watchedCategoryId]);
  const watchedTrackStock = useWatch({ control: form.control, name: "trackStock" });
  const watchedTrackBatches = useWatch({ control: form.control, name: "trackBatches" });
  const watchedShelfLifeDays = useWatch({ control: form.control, name: "shelfLifeDays" });
  const watchedUnitId = useWatch({ control: form.control, name: "unitId" });
  const watchedCost = useWatch({ control: form.control, name: "cost" });
  // docs/COMBO_PLAN.md §4.7: a combo shows its items and its price in place of stock, tax, loyalty and variants.
  const isCombo = watchedKind === "combo";
  const comboFigures = useComboFigures(form, comboItems, currency.code);
  const hasVariants = variants.length > 0;
  // Gaps 4 + 5: where it is sold and a branch's own price, for a business with branches to choose between.
  const branches = options.branches ?? [];
  const multiBranch = branches.length > 1;

  const variantPriceRange = useMemo(() => {
    if (!hasVariants) return null;
    const prices = variants.map((variant) => variant.price).filter((price) => Number.isFinite(price));
    return prices.length ? { min: Math.min(...prices), max: Math.max(...prices) } : null;
  }, [hasVariants, variants]);

  // The group the product takes with no class of its own: its category's (up the tree), else the business default.
  // What the product earns with no loyalty % of its own: its category's (up the tree), else all products'.
  const loyaltyCategories = useMemo(() => earnRateCategories(options.categories), [options.categories]);
  const inheritedLoyalty = useMemo(
    () =>
      resolveEarnPercent(
        { kind: watchedKind, loyaltyEarnPercent: null, categoryId: watchedCategoryId && watchedCategoryId !== NONE ? watchedCategoryId : null },
        loyaltyCategories,
        options.loyalty ?? { earnPercent: 0, earnOnServices: true },
      ),
    [loyaltyCategories, options.loyalty, watchedCategoryId, watchedKind],
  );

  const inheritedTaxGroup = useMemo<ProductFormTaxGroup | null>(() => {
    const byId = new Map(options.categories.map((category) => [category._id, category]));
    let cursor = watchedCategoryId && watchedCategoryId !== NONE ? byId.get(watchedCategoryId) : undefined;
    for (let depth = 0; cursor && depth < 5; depth += 1) {
      if (cursor.taxGroupId) return options.taxGroups.find((group) => group._id === cursor!.taxGroupId) ?? null;
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return options.defaultTaxGroupId ? (options.taxGroups.find((group) => group._id === options.defaultTaxGroupId) ?? null) : null;
  }, [options.categories, options.defaultTaxGroupId, options.taxGroups, watchedCategoryId]);

  const handleCategoryChange = useCallback(
    (categoryId: string) => {
      if (!categoryId || categoryId === NONE || appliedCategoryRef.current === categoryId) return;
      appliedCategoryRef.current = categoryId;
      // A category's option templates fill an empty options list (main-app's auto-apply).
      if (productOptions.length > 0) return;
      const category = options.categories.find((entry) => entry._id === categoryId);
      if (!category?.options?.length) return;
      const next: ProductOption[] = category.options.map((option, index) => ({
        id: generateId(),
        name: option.name,
        position: option.position ?? index,
        values: option.values.map((value, valueIndex) => ({
          id: generateId(),
          value: value.value,
          ...(value.colorCode ? { colorCode: value.colorCode } : {}),
          position: value.position ?? valueIndex,
        })),
      }));
      setProductOptions(next);
      setVariants(mergeVariants(generateAllCombinations(next), variants, watchedPrice));
    },
    [options.categories, productOptions.length, variants, watchedPrice],
  );

  const variantBarcodes = useMemo(
    () => variants.map((variant) => variant.barcode).filter((code): code is string => Boolean(code)),
    [variants],
  );

  // A new stock product may come with what is already on the shelves.
  const offersOpening = !isEdit && opening !== null && openingDraft !== null && watchedKind === "stock" && watchedTrackStock;
  const watchedUnit = options.units.find((unit) => unit._id === watchedUnitId);

  const onSubmit = async (values: ProductFormData) => {
    const openingSent = offersOpening
      ? openingPayload(
          openingDraft,
          (key) => {
            const index = variants.findIndex((variant) => variant.id === key);
            return index >= 0 ? { variantIndex: index } : null;
          },
          hasVariants,
          values.trackBatches,
          values.shelfLifeDays,
          opening?.today,
        )
      : null;
    if (openingSent && "problems" in openingSent) {
      setOpeningErrors({ lines: openingSent.problems });
      toast.error(tSafe("catalog.productForm.opening.fixLines", "Check the opening stock lines"));
      return;
    }
    setOpeningErrors(NO_OPENING_ERRORS);
    if (values.kind === "combo") {
      // The server refuses these too; said here in the business's language, before a round trip.
      if (comboItems.length < 2 && !(comboItems.length === 1 && comboFigures.units >= 2)) {
        toast.error(tSafe("catalog.combo.tooFew", "A combo holds at least 2 units: two items, or 2 or more of one"));
        return;
      }
      if (comboItems.some((item) => !(item.qty > 0))) {
        toast.error(tSafe("catalog.combo.qtyMissing", "Enter how much of each item one combo holds"));
        return;
      }
      if (values.comboPriceMode === "percent_off" && values.comboPercentOff === undefined) {
        form.setError("comboPercentOff", { message: tSafe("catalog.combo.percentMissing", "Enter a percent off above 0 and below 100") });
        return;
      }
      if (comboFigures.priceAboveParts) {
        form.setError("price", { message: tSafe("catalog.combo.priceAbovePartsShort", "More than the items bought separately") });
        return;
      }
    }
    setSaving(true);
    try {
      const payload = buildProductPayload({
        values,
        options: productOptions,
        variants,
        media,
        isEdit,
        canViewCost,
        canSetLoyalty,
        comboItems,
        comboPrice: comboFigures.total,
      });
      if (product) {
        const { product: saved } = await apiClient.put<{ product: ProductDetail }>(`/api/products/${product._id}`, {
          ...payload,
          version: versionRef.current,
        });
        versionRef.current = new Date(saved.updatedAt).getTime();
        toast.success(tSafe("catalog.productForm.saved", "Product saved"));
        announceProductSaved(saved._id); // BT Wholesale QA (posmic D-804): the Units card saves a pack row left unsaved
        const next = productToFormValues(saved);
        form.reset(next.values);
        setMedia(next.media);
        setProductOptions(next.options);
        setVariants(next.variants);
        setComboItems(next.comboItems);
        router.refresh();
      } else {
        // Posmic D-835: the medicine is checked before the product is made, and saved right after it.
        let medicineBody: unknown = null;
        if (newMedicine && values.kind === "stock" && medicineRef.current) {
          const { newMedicineBodyOf } = await import("@/lib/pharmacy/medicine-view");
          const { problems, body } = newMedicineBodyOf(medicineRef.current.draft, medicineRef.current.generics);
          if (body && problems.length > 0) {
            toast.error(problems.map((problem) => tSafe(`pharmacy.medicine.problems.${problem}`, problem)).join(" "));
            return;
          }
          medicineBody = body;
        }
        const { product: created } = await apiClient.post<{ product: ProductDetail }>(
          "/api/products",
          openingSent ? { ...payload, openingStock: openingSent.payload } : payload,
          { headers: { "Idempotency-Key": idempotencyKey } },
        );
        if (medicineBody) {
          try {
            await apiClient.put(`/api/pharmacy/medicines/${created._id}`, medicineBody);
          } catch (error) {
            toast.error(describeApiError(error, tSafe("pharmacy.medicine.failed", "Could not save the medicine")));
          }
        }
        // The new service's booking goes with it; a refusal leaves the product saved, its card on the next page.
        if (values.kind === "service" && options.appointmentsOn) {
          await saveNewServiceBooking(created._id, newBooking).catch(() =>
            toast.error(tSafe("catalog.productForm.bookingNotSaved", "The service was saved, its booking was not: set it on the Booking card")),
          );
        }
        toast.success(tSafe("catalog.productForm.created", "Product created"));
        router.replace(`/products/${created._id}/edit`);
      }
    } catch (error) {
      if (error instanceof ApiClientError && error.errors) {
        for (const [field, messages] of Object.entries(error.errors)) {
          if (field in values) form.setError(field as keyof ProductFormData, { message: messages.join(" ") });
        }
        const mapped = openingSent ? openingErrorsFrom(error.errors, openingSent.keys) : null;
        if (mapped) setOpeningErrors(mapped);
      }
      toast.error(describeApiError(error, tSafe("catalog.productForm.saveFailed", "The product was not saved")));
    } finally {
      setSaving(false);
    }
  };

  const archive = async () => {
    if (!product) return;
    try {
      const { product: saved } = await apiClient.put<{ product: ProductDetail }>(`/api/products/${product._id}`, {
        status: "archived",
        version: versionRef.current,
      });
      versionRef.current = new Date(saved.updatedAt).getTime();
      form.setValue("status", "archived");
      toast.success(tSafe("catalog.productForm.archived", "Product archived"));
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.productForm.archiveFailed", "The product was not archived")));
    }
  };

  const handleDelete = async () => {
    if (!product) return;
    const confirmed = await confirm({
      title: t("admin.productsDataTable.dialogs.deleteSingle.title"),
      description: t("admin.productsDataTable.dialogs.deleteSingle.description", { name: product.name }),
      confirmText: t("admin.productsDataTable.dialogs.deleteSingle.confirm"),
      cancelText: t("admin.productsDataTable.dialogs.deleteSingle.cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    setDeleting(true);
    try {
      await apiClient.delete(`/api/products/${product._id}`);
      toast.success(t("admin.productsDataTable.toasts.deleteSingleSuccess"));
      router.replace("/products");
    } catch (error) {
      // History: the server refuses and the business archives instead. Stock on
      // hand is refused for an archive too, so the message (bring it to zero) is all.
      if (error instanceof ApiClientError && error.status === 409 && error.details?.reason === "HISTORY") {
        const archiveInstead = await confirm({
          title: tSafe("catalog.productForm.cannotDeleteTitle", "This product cannot be deleted"),
          description: `${error.message} ${tSafe("catalog.productForm.archiveInstead", "Archive it instead? It leaves the POS and the lists, and its history stays readable.")}`,
          confirmText: tSafe("catalog.productForm.archive", "Archive"),
          cancelText: t("common.cancel"),
        });
        if (archiveInstead) await archive();
      } else {
        toast.error(describeApiError(error, t("admin.productsDataTable.toasts.deleteSingleError")));
      }
    } finally {
      setDeleting(false);
    }
  };

  const openLabels = async () => {
    if (!product) return;
    try {
      const { items } = await apiClient.get<{ items: LabelItem[] }>("/api/products/labels", { query: { ids: product._id } });
      if (items.length === 0) {
        toast.error(tSafe("catalog.labels.none", "Save a barcode on this product first"));
        return;
      }
      setLabelItems(items);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.labels.loadFailed", "Labels could not be prepared")));
    }
  };

  const statusLabel = (status: ProductFormData["status"]) =>
    status === "active"
      ? t("admin.productForm.status.active")
      : status === "draft"
        ? t("admin.productForm.status.draft")
        : tSafe("catalog.products.status.archived", "Archived");

  return (
    <Form {...form}>
      <form
        onSubmit={(event) => void form.handleSubmit(onSubmit)(event)}
        onKeyDown={preventEnterSubmit}
        className="w-full space-y-4"
      >
        <AdminFormStickyHeader
          className="!mx-0 -mt-2 border-b-0 px-0 shadow-none md:px-0"
          title={watchedName || (isEdit ? t("admin.productForm.editProduct") : t("admin.productForm.addProduct"))}
          status={
            <StatusBadge domain="product" state={watchedStatus} label={statusLabel(watchedStatus)} />
          }
          actions={
            <>
              {product ? (
                <>
                  <Button type="button" variant="secondary" size="sm" onClick={() => void openLabels()} className="shrink-0">
                    <Barcode className="h-4 w-4" />
                    <span className="hidden sm:inline">{tSafe("catalog.labels.print", "Print labels")}</span>
                  </Button>
                  {watchedStatus !== "archived" ? (
                    <Button type="button" variant="secondary" size="sm" onClick={() => void archive()} className="shrink-0">
                      <Archive className="h-4 w-4" />
                      <span className="hidden sm:inline">{tSafe("catalog.productForm.archive", "Archive")}</span>
                    </Button>
                  ) : null}
                  {canDelete ? (
                    <Button
                      type="button"
                      variant="destructive-quiet"
                      size="sm"
                      onClick={() => void handleDelete()}
                      disabled={saving}
                      loading={deleting}
                      className="shrink-0"
                      aria-label={t("admin.productForm.actions.deleteProduct")}
                    >
                      <Trash2 className="h-4 w-4" />
                      <span className="hidden sm:inline">{t("admin.productForm.actions.deleteProduct")}</span>
                    </Button>
                  ) : null}
                </>
              ) : null}
            </>
          }
        />

        <FormLayout
          side={
            <>
              <SettingsCard title={tSafe("catalog.productForm.settings", "Settings")}>
                <FormField
                  control={form.control}
                  name="status"
                  render={({ field }) => (
                    <FormItem className="py-3">
                      <FormLabel>{tSafe("catalog.productForm.status", "Status")}</FormLabel>
                      <Select value={field.value} onValueChange={field.onChange}>
                        <FormControl>
                          <SelectTrigger className="w-full text-start">
                            <SelectValue />
                          </SelectTrigger>
                        </FormControl>
                        <SelectContent position="popper" sideOffset={4}>
                          <SelectItem value="active" description={tSafe("catalog.products.status.activeHelp", "Sold at the POS and shown on every list.")}>
                            {t("admin.productForm.status.active")}
                          </SelectItem>
                          <SelectItem value="draft" description={tSafe("catalog.products.status.draftHelp", "Being set up; never reaches the POS.")}>
                            {t("admin.productForm.status.draft")}
                          </SelectItem>
                          <SelectItem
                            value="archived"
                            description={tSafe("catalog.products.status.archivedHelp", "Kept for history; hidden and cannot be sold.")}
                          >
                            {tSafe("catalog.products.status.archived", "Archived")}
                          </SelectItem>
                        </SelectContent>
                      </Select>
                      <FormMessage />
                    </FormItem>
                  )}
                />
                {(options.kioskOrdering ?? options.kioskEnabled) ? (
                  <FormField
                    control={form.control}
                    name="hideOnKiosk"
                    render={({ field }) => (
                      <ToggleRow
                        title={tSafe("catalog.productForm.hideOnKiosk", "Hide on kiosk")}
                        description={tSafe("catalog.productForm.hideOnKioskHelp", "This product remains available at the POS but cannot be ordered from a kiosk.")}
                        checked={field.value}
                        onCheckedChange={field.onChange}
                      />
                    )}
                  />
                ) : null}
                {/* rst-t2: a raw material or an ingredient is kept off every selling list. */}
                {options.restaurantOn ? (
                  <FormField
                    control={form.control}
                    name="notForSale"
                    render={({ field }) => (
                      <ToggleRow
                        title={tSafe("catalog.productForm.notForSale", "Not for sale")}
                        description={tSafe("catalog.productForm.notForSaleHelp", "A raw material or an ingredient: kept off the till, the menu, the kiosk and the restaurant's item lists.")}
                        checked={field.value === true}
                        onCheckedChange={(checked) => field.onChange(checked)}
                      />
                    )}
                  />
                ) : null}
                {/* B6: where it is sold is part of the one Settings card, not a card of its own. */}
                {multiBranch ? <SoldAtCard form={form} branches={branches} /> : null}
              </SettingsCard>

              {options.appointmentsOn && loaded?.values.kind === "service" && product?._id ? <ServiceFields productId={product._id} /> : null}
              {options.appointmentsOn && !product?._id && watchedKind === "service" ? <NewServiceBookingFields value={newBooking} onChange={changeNewBooking} disabled={saving} /> : null}

              {options.restaurantOn ? <MenuMarksCard form={form} /> : null}

              <OrganizationCard
                form={form}
                categories={options.categories}
                brands={options.brands}
                suppliers={options.suppliers}
                onCategoryChange={handleCategoryChange}
              />
            </>
          }
          actionBar={
            <FormActionBar
              mode={isEdit ? "edit" : "create"}
              alwaysShow
              saving={saving}
              canSave={!deleting}
              saveLabel={continueSetup && !isEdit ? tSafe("electronics.product.saveContinue", "Save and continue setup") : t("common.save")}
              cancelLabel={t("common.cancel")}
              onCancel={() => router.push("/products")}
            />
          }
        >
          <DetailsCard form={form} kindLocked={isEdit} giftCards={options.giftCards !== false} />

          {newMedicine && !isEdit && watchedKind === "stock" ? <MedicineCard productId={null} initial={null} canEdit onDraftChange={onMedicineDraft} /> : null}

          <Card className="gap-2">
            <CardHeader>
              <CardTitle>{t("admin.productForm.sections.media")}</CardTitle>
            </CardHeader>
            <CardContent>
              <MediaUploader
                value={media.map((item) => ({ ...item }) as UploadedMedia)}
                onChange={(next) => {
                  setMedia(
                    next.map((item, index) => ({
                      _id: item._id,
                      url: item.url,
                      type: item.type,
                      mimeType: item.mimeType,
                      filename: item.filename,
                      alt: item.alt,
                      position: item.position ?? index,
                      size: item.size,
                      width: item.width,
                      height: item.height,
                      thumbnailUrl: item.thumbnailUrl,
                      provider: item.provider,
                      embedId: item.embedId,
                    })),
                  );
                  // A variant's picture must be one of the product's.
                  const valid = new Set(next.map((item) => item._id));
                  setVariants((current) =>
                    current.map((variant) => (variant.mediaId && !valid.has(variant.mediaId) ? { ...variant, mediaId: undefined } : variant)),
                  );
                }}
                maxFiles={MAX_PRODUCT_MEDIA}
                allowExternalVideo
                allowMediaLibrary
              />
            </CardContent>
          </Card>

          {isCombo ? (
            <>
              <ComboItemsCard items={comboItems} onChange={setComboItems} comboId={product?._id} disabled={saving} />
              <ComboPricingCard form={form} items={comboItems} canViewCost={canViewCost} pricesIncludeTax={options.pricesIncludeTax} />
            </>
          ) : (
            <PricingCard
              form={form}
              currencySymbol={currency.symbol}
              hasVariants={hasVariants}
              variantCount={variants.length}
              variantPriceRange={variantPriceRange}
              taxGroups={options.taxGroups}
              inheritedTaxGroup={inheritedTaxGroup}
              pricesIncludeTax={options.pricesIncludeTax}
              canViewCost={canViewCost}
            />
          )}

          {options.loyalty && !isCombo ? (
            <LoyaltyCard
              form={form}
              loyalty={options.loyalty}
              inherited={inheritedLoyalty}
              canSetLoyalty={canSetLoyalty}
              currencySymbol={currency.symbol}
            />
          ) : null}

          {multiBranch && watchedKind !== "gift_card" && !isCombo ? (
            <BranchPricesCard form={form} branches={branches} variants={variants} currencySymbol={currency.symbol} />
          ) : null}

          {(options.customerGroups?.length ?? 0) > 0 && watchedKind !== "gift_card" && !isCombo ? (
            <GroupPricesCard form={form} groups={options.customerGroups ?? []} variants={variants} currencySymbol={currency.symbol} />
          ) : null}

          <InventoryCard
            form={form}
            units={options.units}
            hasVariants={hasVariants && !isCombo}
            variantCount={variants.length}
            variantBarcodes={variantBarcodes}
            // G4: the per-branch card below replaces the all-branches figure when the page reads it.
            stockOnHand={product && !hasVariants && !branchStock ? product.stock : undefined}
            installmentsOn={options.installmentsOn === true}
            isNew={!product}
          />

          {product && branchStock && product.kind === "stock" && product.trackStock !== false ? (
            <ProductBranchStockCard
              branches={branchStock.branches}
              scoped={branchStock.scoped}
              decimals={product.unit?.decimals ?? 0}
              unitSymbol={product.unit?.symbol}
            />
          ) : null}

          {offersOpening ? (
            <OpeningStockCard
              context={opening}
              draft={openingDraft}
              onChange={setOpeningDraft}
              variants={variants.map((variant) => ({ key: variant.id, name: variant.name, cost: variant.cost }))}
              trackBatches={watchedTrackBatches}
              shelfLifeDays={watchedTrackBatches ? watchedShelfLifeDays : undefined}
              decimals={watchedUnit?.decimals ?? 0}
              unitSymbol={watchedUnit?.symbol}
              canViewCost={canViewCost}
              defaultCost={watchedCost}
              errors={openingErrors}
              disabled={saving}
            />
          ) : null}

          {product && opening && openingSlots.length > 0 && product.kind === "stock" && product.trackStock !== false ? (
            <OpeningStockButtonCard
              productId={product._id}
              context={opening}
              slots={openingSlots}
              variants={product.variants.map((variant) => ({ _id: variant._id, name: variant.name, cost: variant.cost }))}
              trackBatches={product.trackBatches === true}
              shelfLifeDays={product.shelfLifeDays ?? undefined}
              decimals={product.unit?.decimals ?? 0}
              unitSymbol={product.unit?.symbol}
              canViewCost={canViewCost}
              defaultCost={product.cost ?? undefined}
            />
          ) : null}

          {(options.restaurantOn || options.recipesOn) && product?._id && (product.kind === "stock" || product.kind === "service") ? (
            <RecipeSection
              productId={product._id}
              units={unitViewsOf(options.units)}
              prices={{ product: product.price, variants: Object.fromEntries(product.variants.map((variant) => [variant._id, variant.price])) }}
              canViewCost={canViewCost}
            />
          ) : null}

          {options.restaurantOn && product?._id ? <ProductModifierGroupsSection productId={product._id} /> : null}

          {!isCombo ? (
            <Card className="gap-2">
              <CardHeader>
                <CardTitle>{t("admin.productForm.sections.variants")}</CardTitle>
              </CardHeader>
              <CardContent>
                <VariantsManager
                  options={productOptions}
                  onOptionsChange={setProductOptions}
                  variants={variants}
                  onVariantsChange={setVariants}
                  mediaItems={media.filter((item) => item.type === "image").map((item) => ({ _id: item._id, url: item.url, alt: item.alt }))}
                  defaultPrice={watchedPrice}
                  canViewCost={canViewCost}
                  currencySymbol={currency.symbol}
                  skuBase={watchedSku || undefined}
                />
              </CardContent>
            </Card>
          ) : null}
        </FormLayout>
      </form>

      {labelItems ? (
        <BarcodeLabelStudio open onOpenChange={(open) => !open && setLabelItems(null)} items={labelItems} />
      ) : null}
    </Form>
  );
}
