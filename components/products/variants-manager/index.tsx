"use client";

import { useState, useMemo, useCallback } from "react";
import { useTranslations } from "next-intl";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Plus } from "@/components/icons/i/plus";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { generateBarcode } from "@/lib/products/codes";
import {
  ALL_VARIANTS_GROUP,
  MAX_OPTION_COUNT,
  collectVariantBarcodes,
  collectVariantSkus,
  generateAllCombinations,
  generateId,
  generateVariantSku,
  groupVariantsByOption,
  mergeVariants,
  optionNamePlaceholderMessage,
  sumVariantStock,
} from "@/components/products/variants-manager/helpers";
import { OptionEditor } from "@/components/products/variants-manager/option-editor";
import { useGlobalVariants } from "@/components/catalog/use-global-variants";
import {
  VariantEditModal,
  formatStock,
} from "@/components/products/variants-manager/variant-edit-modal";
import {
  BulkPricePopover,
  VariantGroup,
  variantCountLabel,
} from "@/components/products/variants-manager/variant-rows";
import type {
  ProductOption,
  ProductVariant,
  VariantsManagerProps,
} from "@/components/products/variants-manager/helpers";

export type {
  MediaItem,
  OptionValue,
  ProductOption,
  ProductVariant,
  VariantOptionValue,
  VariantsManagerProps,
} from "@/components/products/variants-manager/helpers";

/**
 * The product form's options and variants: the option editor (with option
 * templates), the generated combinations grouped by an option, bulk price and
 * code actions, and a per-variant edit modal. Controlled: the form owns
 * `options` and `variants`.
 *
 * Stock is shown, never edited — it moves only through the stock ledger.
 */
export function VariantsManager({
  options,
  onOptionsChange,
  variants,
  onVariantsChange,
  mediaItems = [],
  defaultPrice = 0,
  canViewCost = false,
  currencySymbol = "",
  skuBase,
}: VariantsManagerProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { variants: globalVariants } = useGlobalVariants();
  const [expandedOptionId, setExpandedOptionId] = useState<string | null>(null);
  const [groupByOptionId, setGroupByOptionId] = useState<string | null>(null);
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [selectedVariants, setSelectedVariants] = useState<Set<string>>(
    new Set(),
  );
  const [collapseAll, setCollapseAll] = useState(false);
  const [editingVariantId, setEditingVariantId] = useState<string | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const sortedOptions = useMemo(
    () => [...options].sort((a, b) => a.position - b.position),
    [options],
  );
  const groupableOptions = useMemo(
    () => sortedOptions.filter((option) => option.name.trim()),
    [sortedOptions],
  );
  const activeGroupByOptionId =
    groupableOptions.some((option) => option.id === groupByOptionId)
      ? groupByOptionId
      : (groupableOptions[0]?.id ?? null);
  const editingVariant =
    variants.find((variant) => variant.id === editingVariantId) ?? null;
  // Selection only ever names variants that still exist (an option edit can
  // drop combinations).
  const selectedIds = useMemo(() => {
    const live = new Set<string>();
    for (const variant of variants) {
      if (selectedVariants.has(variant.id)) live.add(variant.id);
    }
    return live;
  }, [variants, selectedVariants]);

  // Regenerate variants when options change
  const regenerateVariants = useCallback(
    (newOptions: ProductOption[]) => {
      const combinations = generateAllCombinations(newOptions);
      onVariantsChange(mergeVariants(combinations, variants, defaultPrice));
    },
    [variants, defaultPrice, onVariantsChange],
  );

  const handleAddOption = () => {
    if (options.length >= MAX_OPTION_COUNT) return;

    const newOption: ProductOption = {
      id: generateId(),
      name: "",
      values: [],
      position: options.length,
    };

    const newOptions = [...options, newOption];
    onOptionsChange(newOptions);
    setExpandedOptionId(newOption.id);
  };

  const handleUpdateOption = (updatedOption: ProductOption) => {
    const newOptions = options.map((o) =>
      o.id === updatedOption.id ? updatedOption : o,
    );
    onOptionsChange(newOptions);
    regenerateVariants(newOptions);
  };

  const handleDeleteOption = (optionId: string) => {
    const newOptions = sortedOptions
      .filter((o) => o.id !== optionId)
      .map((o, idx) => ({ ...o, position: idx }));
    onOptionsChange(newOptions);
    regenerateVariants(newOptions);

    if (groupByOptionId === optionId) {
      setGroupByOptionId(
        newOptions.find((option) => option.name.trim())?.id ?? null,
      );
    }
  };

  const handleUpdateVariant = (updatedVariant: ProductVariant) => {
    onVariantsChange(
      variants.map((v) => (v.id === updatedVariant.id ? updatedVariant : v)),
    );
  };

  const handleUpdateGroupPrice = (variantIds: string[], price: number) => {
    const groupIds = new Set(variantIds);
    onVariantsChange(
      variants.map((variant) =>
        groupIds.has(variant.id) ? { ...variant, price } : variant,
      ),
    );
  };

  const handleRemoveVariant = (variantId: string) => {
    onVariantsChange(variants.filter((variant) => variant.id !== variantId));
    setSelectedVariants((current) => {
      const next = new Set(current);
      next.delete(variantId);
      return next;
    });
    if (editingVariantId === variantId) {
      setEditingVariantId(null);
    }
  };

  const handleSelectVariant = (variantId: string, selected: boolean) => {
    const newSelected = new Set(selectedIds);
    if (selected) {
      newSelected.add(variantId);
    } else {
      newSelected.delete(variantId);
    }
    setSelectedVariants(newSelected);
  };

  const handleSelectGroupAll = (
    groupVariants: ProductVariant[],
    selected: boolean,
  ) => {
    const newSelected = new Set(selectedIds);
    for (const v of groupVariants) {
      if (selected) {
        newSelected.add(v.id);
      } else {
        newSelected.delete(v.id);
      }
    }
    setSelectedVariants(newSelected);
  };

  const toggleGroup = (groupName: string) => {
    const newExpanded = new Set(expandedGroups);
    if (newExpanded.has(groupName)) {
      newExpanded.delete(groupName);
    } else {
      newExpanded.add(groupName);
    }
    setExpandedGroups(newExpanded);
  };

  // Group variants
  const groupedVariants = useMemo(() => {
    if (!activeGroupByOptionId) {
      return new Map([[ALL_VARIANTS_GROUP, variants]]);
    }
    return groupVariantsByOption(variants, activeGroupByOptionId);
  }, [variants, activeGroupByOptionId]);

  const handleCollapseAllToggle = () => {
    if (collapseAll) {
      setExpandedGroups(new Set(groupedVariants.keys()));
    } else {
      setExpandedGroups(new Set());
    }
    setCollapseAll(!collapseAll);
  };

  // Bulk image set for multiple variants
  const handleBulkImageSet = (
    variantIds: string[],
    mediaId: string | undefined,
  ) => {
    onVariantsChange(
      variants.map((v) => (variantIds.includes(v.id) ? { ...v, mediaId } : v)),
    );
  };

  const handleGenerateSkus = () => {
    const taken = collectVariantSkus(
      variants.filter((variant) => !selectedIds.has(variant.id)),
    );
    onVariantsChange(
      variants.map((variant) => {
        if (!selectedIds.has(variant.id)) return variant;
        const sku = generateVariantSku(variant, skuBase, taken);
        taken.add(sku.toLowerCase());
        return { ...variant, sku };
      }),
    );
  };

  const handleGenerateBarcodes = () => {
    const usedBarcodes = collectVariantBarcodes(
      variants.filter((variant) => !selectedIds.has(variant.id)),
    );
    onVariantsChange(
      variants.map((variant) => {
        if (!selectedIds.has(variant.id)) return variant;
        const barcode = generateBarcode(usedBarcodes);
        usedBarcodes.add(barcode);
        return {
          ...variant,
          barcode,
          barcodeFormat: "ean13" as const,
          barcodeSource: "internal" as const,
        };
      }),
    );
  };

  const handleDeleteSelected = () => {
    onVariantsChange(variants.filter((v) => !selectedIds.has(v.id)));
    setSelectedVariants(new Set());
    setConfirmingDelete(false);
  };

  // The stock column shows only when some variant carries a stock cache
  // (a saved product); a new product has none to show.
  const showStock = variants.some((v) => typeof v.stock === "number");
  const totalStock = sumVariantStock(variants);
  const hasValidOptions = options.some(
    (o) => o.name.trim() && o.values.length > 0,
  );
  const selectedCount = selectedIds.size;

  return (
    <div className="space-y-4">
      {/* Options Section */}
      <div className="space-y-3">
        {sortedOptions.map((option, index) => {
          const placeholder = optionNamePlaceholderMessage(index);
          return (
            <OptionEditor
              key={option.id}
              option={option}
              namePlaceholder={tSafe(
                `catalog.variants.${placeholder.key}`,
                placeholder.fallback,
                placeholder.values,
              )}
              isExpanded={expandedOptionId === option.id}
              onToggle={() =>
                setExpandedOptionId(
                  expandedOptionId === option.id ? null : option.id,
                )
              }
              onUpdate={handleUpdateOption}
              onDelete={() => handleDeleteOption(option.id)}
              canDelete={true}
              globalVariants={globalVariants}
              existingOptionNames={sortedOptions
                .filter((o) => o.id !== option.id)
                .map((o) => o.name)}
            />
          );
        })}

        {options.length < MAX_OPTION_COUNT && (
          <button
            type="button"
            onClick={handleAddOption}
            className="flex items-center gap-2 text-sm font-medium text-foreground hover:text-foreground/80 transition-colors py-1"
          >
            <Plus className="h-4 w-4 rounded-full border border-current p-0.5" />
            {options.length === 0
              ? tSafe("catalog.variants.addFirstOption", "Add options like size or color")
              : tSafe("catalog.variants.addAnotherOption", "Add another option")}
          </button>
        )}
      </div>

      {/* Variants Table */}
      {hasValidOptions && variants.length > 0 && (
        <>
          <Separator />

          {/* Variants Header */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-sm text-muted-foreground">
                {tSafe("catalog.variants.groupBy", "Group by")}
              </span>
              <Select
                value={activeGroupByOptionId || ""}
                onValueChange={setGroupByOptionId}
              >
                <SelectTrigger
                  className="w-[120px] h-8"
                  aria-label={tSafe("catalog.variants.groupBy", "Group by")}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {groupableOptions.map((opt) => (
                    <SelectItem key={opt.id} value={opt.id}>
                      {opt.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="text-sm text-muted-foreground">
              {variantCountLabel(tSafe, variants.length)}
            </div>
          </div>

          {/* Bulk Actions Bar - shows when variants selected */}
          {selectedCount > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 py-2 px-3 bg-primary/10 border border-primary/20 rounded-lg">
              <span className="text-sm font-medium whitespace-nowrap">
                {tSafe("catalog.variants.selectedCount", "{count} selected", {
                  count: selectedCount,
                })}
              </span>
              <div className="flex flex-wrap items-center gap-2">
                <BulkPricePopover
                  count={selectedCount}
                  onApply={(price) => {
                    onVariantsChange(
                      variants.map((v) =>
                        selectedIds.has(v.id) ? { ...v, price } : v,
                      ),
                    );
                  }}
                />
                <BulkPricePopover
                  count={selectedCount}
                  field="comparePrice"
                  onApply={(price) => {
                    onVariantsChange(
                      variants.map((v) =>
                        selectedIds.has(v.id)
                          ? { ...v, comparePrice: price > 0 ? price : undefined }
                          : v,
                      ),
                    );
                  }}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  onClick={handleGenerateSkus}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {tSafe("catalog.variants.generateSkus", "Generate SKUs")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="gap-2"
                  onClick={handleGenerateBarcodes}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  {tSafe("catalog.variants.generateBarcodes", "Generate barcodes")}
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  aria-label={tSafe("catalog.variants.deleteSelected", "Delete selected variants")}
                  title={tSafe("catalog.variants.deleteSelected", "Delete selected variants")}
                  onClick={() => setConfirmingDelete(true)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            </div>
          )}

          {/* Variants Table — scrolls sideways inside itself on a phone */}
          <div className="rounded-lg border">
            <div className="overflow-x-auto">
              <div className={showStock ? "min-w-[480px]" : "min-w-[400px]"}>
                <div className="flex items-center gap-3 py-2 px-3 bg-muted/50 border-b text-sm font-medium">
                  <div className="w-4 shrink-0" />
                  <div className="w-10 shrink-0" />
                  <div className="flex-1 min-w-[120px]">
                    <button
                      type="button"
                      onClick={handleCollapseAllToggle}
                      className="text-sm hover:underline"
                    >
                      {collapseAll
                        ? tSafe("catalog.variants.variantExpandAll", "Variant · Expand all")
                        : tSafe("catalog.variants.variantCollapseAll", "Variant · Collapse all")}
                    </button>
                  </div>
                  <div className="w-36 shrink-0 text-center">
                    {tSafe("catalog.variants.price", "Price")}
                  </div>
                  {showStock && (
                    <div className="w-20 shrink-0 text-center">
                      {tSafe("catalog.variants.onHandColumn", "On hand")}
                    </div>
                  )}
                </div>

                {/* Variant Groups */}
                {Array.from(groupedVariants.entries()).map(
                  ([groupName, groupVariants]) => (
                    <VariantGroup
                      key={groupName}
                      groupName={groupName}
                      variants={groupVariants}
                      groupByOptionId={activeGroupByOptionId}
                      isExpanded={expandedGroups.has(groupName)}
                      onToggle={() => toggleGroup(groupName)}
                      onUpdateVariant={handleUpdateVariant}
                      onUpdateGroupPrice={handleUpdateGroupPrice}
                      onEditVariant={setEditingVariantId}
                      mediaItems={mediaItems}
                      selectedVariants={selectedIds}
                      onSelectVariant={handleSelectVariant}
                      onSelectAll={(selected) =>
                        handleSelectGroupAll(groupVariants, selected)
                      }
                      onBulkImageSet={handleBulkImageSet}
                      currencySymbol={currencySymbol}
                      showStock={showStock}
                    />
                  ),
                )}
              </div>
            </div>

            {/* Footer: the stock cache, for display */}
            {showStock && (
              <div className="py-3 px-3 bg-muted/30 text-sm text-muted-foreground text-center border-t">
                {tSafe("catalog.variants.totalOnHand", "Total on hand across branches: {count}", {
                  count: formatStock(totalStock),
                })}
              </div>
            )}
          </div>

          <VariantEditModal
            key={editingVariant?.id ?? "variant-edit-modal"}
            variant={editingVariant}
            variants={variants}
            open={editingVariant !== null}
            onClose={() => setEditingVariantId(null)}
            onUpdate={handleUpdateVariant}
            onRemove={handleRemoveVariant}
            mediaItems={mediaItems}
            canViewCost={canViewCost}
            currencySymbol={currencySymbol}
            skuBase={skuBase}
          />

          <ConfirmDialog
            open={confirmingDelete}
            onOpenChange={setConfirmingDelete}
            onConfirm={handleDeleteSelected}
            type="danger"
            title={
              selectedCount === 1
                ? tSafe("catalog.variants.deleteSelectedTitleOne", "Delete 1 selected variant?")
                : tSafe("catalog.variants.deleteSelectedTitleMany", "Delete {count} selected variants?", {
                    count: selectedCount,
                  })
            }
            description={tSafe(
              "catalog.variants.deleteSelectedHelp",
              "They are removed when you save the product.",
            )}
            confirmText={tSafe("catalog.variants.delete", "Delete")}
            cancelText={tSafe("catalog.variants.cancel", "Cancel")}
          />
        </>
      )}
    </div>
  );
}
