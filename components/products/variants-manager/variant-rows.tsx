"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { ChevronUp } from "@/components/icons/i/chevron-up";
import { Image as ImageIcon } from "@/components/icons/i/image";
import { Button } from "@/components/ui/button";
import { NumberInput } from "@/components/ui/number-input";
import { CurrencyNumberInput } from "@/components/ui/currency-input";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { AppImage } from "@/components/ui/app-image";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";
import {
  ALL_VARIANTS_GROUP,
  OTHER_GROUP,
  isHexColor,
  sumVariantStock,
  type VariantOptionValue,
  type MediaItem,
  type ProductVariant,
} from "@/components/products/variants-manager/helpers";
import {
  ImageSelectorModal,
  formatStock,
} from "@/components/products/variants-manager/variant-edit-modal";

type TranslateFn = ReturnType<typeof useFallbackTranslator>;

/** "1 variant" / "{count} variants". */
export function variantCountLabel(tSafe: TranslateFn, count: number): string {
  return count === 1
    ? tSafe("catalog.variants.variantCountOne", "1 variant")
    : tSafe("catalog.variants.variantCountMany", "{count} variants", { count });
}

/** A swatch for an option value that carries a colour code. */
function ColorSwatch({ optionValue }: { optionValue?: VariantOptionValue }) {
  if (!optionValue || !isHexColor(optionValue.colorCode)) return null;

  return (
    <span
      aria-hidden="true"
      className="inline-block h-3 w-3 shrink-0 rounded-full border border-border align-middle"
      style={{ backgroundColor: optionValue.colorCode }}
    />
  );
}

function VariantRow({
  variant,
  groupByOptionId,
  onUpdate,
  onEdit,
  mediaItems,
  isSelected,
  onSelectChange,
  showStock,
  tSafe,
}: {
  variant: ProductVariant;
  groupByOptionId: string | null;
  onUpdate: (variant: ProductVariant) => void;
  onEdit: () => void;
  mediaItems: MediaItem[];
  isSelected: boolean;
  onSelectChange: (selected: boolean) => void;
  showStock: boolean;
  tSafe: TranslateFn;
}) {
  const [pickerOpen, setPickerOpen] = useState(false);

  const visibleOptionValues = variant.optionValues.filter(
    (ov) => ov.optionId !== groupByOptionId,
  );

  const mediaUrl = mediaItems.find((m) => m._id === variant.mediaId)?.url;

  return (
    <>
      <div
        className="flex cursor-pointer items-center gap-3 rounded px-3 py-2 hover:bg-muted/30"
        onClick={onEdit}
        data-testid="variant-row"
      >
        <input
          type="checkbox"
          checked={isSelected}
          onChange={(e) => onSelectChange(e.target.checked)}
          onClick={(e) => e.stopPropagation()}
          aria-label={tSafe("catalog.variants.selectVariant", "Select {name}", { name: variant.name })}
          className="h-4 w-4 shrink-0 rounded border-gray-300"
        />

        {/* Media thumbnail — opens the product media gallery picker */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPickerOpen(true);
            }}
            title={tSafe("catalog.variants.selectImageTitle", "Select image from product media")}
            aria-label={tSafe("catalog.variants.selectImageTitle", "Select image from product media")}
            className={cn(
              "relative h-10 w-10 rounded border-2 border-dotted border-primary/50 bg-muted/30 flex items-center justify-center overflow-hidden cursor-pointer transition-all hover:border-primary hover:bg-primary/5",
              mediaUrl && "border-solid border-transparent",
            )}
          >
            {mediaUrl ? (
              <AppImage src={mediaUrl} alt="" fill sizes="40px" className="object-cover" />
            ) : (
              <ImageIcon className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
        </div>

        {/* Variant name */}
        <div className="flex-1 min-w-[120px]">
          <span className="flex flex-wrap items-center gap-1.5 text-sm">
            {visibleOptionValues.length > 0
              ? visibleOptionValues.map((ov, index) => (
                  <span
                    key={ov.valueId}
                    className="inline-flex items-center gap-1.5"
                  >
                    <ColorSwatch optionValue={ov} />
                    <span>{ov.value}</span>
                    {index < visibleOptionValues.length - 1 && <span>/</span>}
                  </span>
                ))
              : variant.name}
          </span>
        </div>

        {/* Price */}
        <div className="w-36 shrink-0">
          <NumberInput
            step="0.01"
            min={0}
            value={variant.price}
            whenEmpty={0}
            onClick={(e) => e.stopPropagation()}
            onValueChange={(next) => onUpdate({ ...variant, price: next ?? 0 })}
            placeholder="0.00"
            aria-label={tSafe("catalog.variants.priceFor", "Price for {name}", { name: variant.name })}
            className="h-8 text-sm"
          />
        </div>

        {/* On hand — the stock cache, read-only */}
        {showStock && (
          <div className="w-20 shrink-0 text-center text-sm tabular-nums text-muted-foreground">
            {formatStock(variant.stock)}
          </div>
        )}
      </div>

      {/* Outside the row: a click in the picker must not bubble (through the
          portal) into the row's own click, which opens the edit modal. */}
      <ImageSelectorModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        mediaItems={mediaItems}
        selectedId={variant.mediaId}
        onSelect={(id) => onUpdate({ ...variant, mediaId: id })}
      />
    </>
  );
}

// The collapsed group's price cell:
// - all child variants share a price -> shows that single value
// - children differ -> shows the "min - max" range
// - all zero/unset -> empty placeholder
// Typing a number applies it to every child variant.
function GroupPriceInput({
  variants,
  groupLabel,
  currencySymbol,
  onApplyPrice,
  tSafe,
}: {
  variants: ProductVariant[];
  groupLabel: string;
  currencySymbol: string;
  onApplyPrice: (price: number) => void;
  tSafe: TranslateFn;
}) {
  // True once a price has been typed during this focus, so an all-zero group
  // shows what is being typed ("0.5") instead of snapping back to empty.
  const [editing, setEditing] = useState(false);

  const prices = variants.map((v) => v.price || 0);
  const min = prices.length ? Math.min(...prices) : 0;
  const max = prices.length ? Math.max(...prices) : 0;
  const allSame = min === max;
  const hasAnyPrice = max > 0;

  return (
    <CurrencyNumberInput
      currencySymbol={currencySymbol}
      step="0.01"
      min={0}
      whenEmpty="keep"
      value={allSame && (hasAnyPrice || editing) ? min : undefined}
      placeholder={
        hasAnyPrice && !allSame
          ? `${min.toFixed(2)} - ${max.toFixed(2)}`
          : "0.00"
      }
      aria-label={tSafe("catalog.variants.groupPriceFor", "Price for every variant in {name}", {
        name: groupLabel,
      })}
      className="h-8 text-sm"
      onClick={(e) => e.stopPropagation()}
      onValueChange={(next) => {
        if (typeof next !== "number") return;
        setEditing(true);
        onApplyPrice(next);
      }}
      onBlur={() => setEditing(false)}
    />
  );
}

function BulkNumberPopover({
  buttonLabel,
  heading,
  onApply,
  tSafe,
}: {
  buttonLabel: string;
  heading: string;
  onApply: (value: number) => void;
  tSafe: TranslateFn;
}) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState<number | undefined>(undefined);

  const isValid = typeof value === "number" && value >= 0;

  const apply = () => {
    if (typeof value !== "number" || value < 0) return;
    onApply(value);
    setOpen(false);
    setValue(undefined);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          {buttonLabel}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-72">
        <div className="space-y-3">
          <div className="text-sm font-medium">{heading}</div>
          <NumberInput
            autoFocus
            step="0.01"
            min={0}
            placeholder="0.00"
            value={value}
            onValueChange={setValue}
            aria-label={heading}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                apply();
              }
            }}
          />
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => {
                setOpen(false);
                setValue(undefined);
              }}
            >
              {tSafe("catalog.variants.cancel", "Cancel")}
            </Button>
            <Button
              type="button"
              size="sm"
              onClick={apply}
              disabled={!isValid}
            >
              {tSafe("catalog.variants.apply", "Apply")}
            </Button>
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// Bulk price editor: small popover with a numeric input + Apply.
// Used for both `price` and `comparePrice` (compare-at) bulk edits.
export function BulkPricePopover({
  count,
  field = "price",
  onApply,
}: {
  count: number;
  field?: "price" | "comparePrice";
  onApply: (price: number) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const buttonLabel =
    field === "price"
      ? tSafe("catalog.variants.setPrice", "Set price")
      : tSafe("catalog.variants.setComparePrice", "Set compare-at price");
  const heading =
    field === "price"
      ? count === 1
        ? tSafe("catalog.variants.setPriceForOne", "Set price for 1 variant")
        : tSafe("catalog.variants.setPriceForMany", "Set price for {count} variants", { count })
      : count === 1
        ? tSafe("catalog.variants.setComparePriceForOne", "Set compare-at price for 1 variant")
        : tSafe("catalog.variants.setComparePriceForMany", "Set compare-at price for {count} variants", {
            count,
          });

  return (
    <BulkNumberPopover
      buttonLabel={buttonLabel}
      heading={heading}
      onApply={onApply}
      tSafe={tSafe}
    />
  );
}

/** A group's display name: the option value, or "Other" / "All variants". */
export function groupDisplayName(
  tSafe: TranslateFn,
  groupName: string,
  hasOptionValue: boolean,
): string {
  if (hasOptionValue) return groupName;
  if (groupName === OTHER_GROUP) return tSafe("catalog.variants.otherGroup", "Other");
  if (groupName === ALL_VARIANTS_GROUP) {
    return tSafe("catalog.variants.allVariantsGroup", "All variants");
  }
  return groupName;
}

export function VariantGroup({
  groupName,
  variants,
  groupByOptionId,
  isExpanded,
  onToggle,
  onUpdateVariant,
  onUpdateGroupPrice,
  onEditVariant,
  mediaItems,
  selectedVariants,
  onSelectVariant,
  onSelectAll,
  onBulkImageSet,
  currencySymbol,
  showStock,
}: {
  groupName: string;
  variants: ProductVariant[];
  groupByOptionId: string | null;
  isExpanded: boolean;
  onToggle: () => void;
  onUpdateVariant: (variant: ProductVariant) => void;
  onUpdateGroupPrice: (variantIds: string[], price: number) => void;
  onEditVariant: (variantId: string) => void;
  mediaItems: MediaItem[];
  selectedVariants: Set<string>;
  onSelectVariant: (variantId: string, selected: boolean) => void;
  onSelectAll: (selected: boolean) => void;
  onBulkImageSet: (variantIds: string[], mediaId: string | undefined) => void;
  currencySymbol: string;
  showStock: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [pickerOpen, setPickerOpen] = useState(false);

  const allSelected = variants.every((v) => selectedVariants.has(v.id));
  const someSelected =
    variants.some((v) => selectedVariants.has(v.id)) && !allSelected;

  // The group's picture is its first variant's.
  const groupMediaId = variants[0]?.mediaId;
  const groupMediaUrl = mediaItems.find((m) => m._id === groupMediaId)?.url;
  const groupOptionValue = variants[0]?.optionValues.find(
    (ov) => ov.optionId === groupByOptionId && ov.value === groupName,
  );
  const displayName = groupDisplayName(tSafe, groupName, Boolean(groupOptionValue));

  return (
    <div className="border-b last:border-b-0">
      {/* Group header */}
      <div
        className="flex items-center gap-3 py-3 px-3 cursor-pointer hover:bg-muted/30"
        onClick={onToggle}
        aria-expanded={isExpanded}
      >
        <input
          type="checkbox"
          checked={allSelected}
          ref={(el) => {
            if (el) el.indeterminate = someSelected;
          }}
          onChange={(e) => {
            e.stopPropagation();
            onSelectAll(e.target.checked);
          }}
          onClick={(e) => e.stopPropagation()}
          aria-label={tSafe("catalog.variants.selectGroup", "Select all in {name}", { name: displayName })}
          className="h-4 w-4 shrink-0 rounded border-gray-300"
        />

        {/* Group image — opens the product media gallery picker */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setPickerOpen(true);
            }}
            title={tSafe("catalog.variants.selectImageTitle", "Select image from product media")}
            aria-label={tSafe("catalog.variants.selectImageTitle", "Select image from product media")}
            className={cn(
              "relative h-10 w-10 rounded border-2 border-dotted border-primary/50 bg-muted/30 flex items-center justify-center overflow-hidden cursor-pointer transition-all hover:border-primary hover:bg-primary/5",
              groupMediaUrl && "border-solid border-transparent",
            )}
          >
            {groupMediaUrl ? (
              <AppImage
                src={groupMediaUrl}
                alt=""
                fill
                sizes="40px"
                className="object-cover"
              />
            ) : (
              <ImageIcon className="h-4 w-4 text-muted-foreground" />
            )}
          </button>
        </div>

        <div className="flex-1 min-w-[120px]">
          <div className="flex items-center gap-2">
            <ColorSwatch optionValue={groupOptionValue} />
            <span className="font-medium">{displayName}</span>
            {isExpanded ? (
              <ChevronUp className="h-4 w-4 shrink-0 text-muted-foreground" />
            ) : (
              <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
            )}
          </div>
          <span className="text-xs text-muted-foreground">
            {variantCountLabel(tSafe, variants.length)}
          </span>
        </div>

        {/* Group-level bulk price + on hand - always visible */}
        <div className="w-36 shrink-0">
          <GroupPriceInput
            variants={variants}
            groupLabel={displayName}
            currencySymbol={currencySymbol}
            tSafe={tSafe}
            onApplyPrice={(price) =>
              onUpdateGroupPrice(
                variants.map((variant) => variant.id),
                price,
              )
            }
          />
        </div>
        {showStock && (
          <div className="w-20 shrink-0 text-center">
            <span className="text-sm tabular-nums text-muted-foreground">
              {formatStock(sumVariantStock(variants))}
            </span>
          </div>
        )}
      </div>

      {/* Expanded variants */}
      {isExpanded && (
        <div className="pl-6 pb-2">
          {variants.map((variant) => (
            <VariantRow
              key={variant.id}
              variant={variant}
              groupByOptionId={groupByOptionId}
              onUpdate={onUpdateVariant}
              onEdit={() => onEditVariant(variant.id)}
              mediaItems={mediaItems}
              isSelected={selectedVariants.has(variant.id)}
              onSelectChange={(selected) =>
                onSelectVariant(variant.id, selected)
              }
              showStock={showStock}
              tSafe={tSafe}
            />
          ))}
        </div>
      )}

      <ImageSelectorModal
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        mediaItems={mediaItems}
        selectedId={groupMediaId}
        onSelect={(id) => onBulkImageSet(variants.map((v) => v.id), id)}
        isBulk
        bulkCount={variants.length}
      />
    </div>
  );
}
