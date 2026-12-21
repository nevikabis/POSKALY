"use client";

import { useEffect, useRef, useState } from "react";
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { Check } from "@/components/icons/i/check";
import { GripVertical } from "@/components/icons/i/grip-vertical";
import { Layers } from "@/components/icons/i/layers";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast-notification";
import { ColorSwatchPicker } from "@/components/common/color-swatch-picker";
import { isColorOptionName, resolveColorNameToHex } from "@/lib/products/color-swatch";
import { generateId, type OptionValue, type ProductOption } from "@/components/catalog/option-helpers";
import type { GlobalVariantOption } from "@/components/catalog/use-global-variants";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";

const DEFAULT_COLOR_CODE = "#000000";

function isHexColor(value: string | undefined): value is string {
  return Boolean(value && /^#[0-9a-f]{6}$/i.test(value));
}

function optionValueColor(value: Pick<OptionValue, "colorCode">) {
  return isHexColor(value.colorCode) ? value.colorCode : DEFAULT_COLOR_CODE;
}

/**
 * The option-name field as a combobox. As the user types (or focuses the empty
 * field) it suggests saved option templates; picking one fills the option's
 * name and values in one step, while typing a new name just creates a fresh
 * option.
 */
function OptionNameCombobox({
  value,
  placeholder,
  globalVariants,
  usedNames,
  autoOpen,
  onNameChange,
  onPick,
}: {
  value: string;
  placeholder: string;
  globalVariants: GlobalVariantOption[];
  usedNames: Set<string>;
  autoOpen: boolean;
  onNameChange: (name: string) => void;
  onPick: (variant: GlobalVariantOption) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [open, setOpen] = useState(autoOpen);
  const containerRef = useRef<HTMLDivElement>(null);

  const query = value.trim().toLowerCase();
  const suggestions = globalVariants.filter((variant) => {
    const name = variant.name.trim().toLowerCase();
    if (!name || usedNames.has(name)) return false;
    // While typing an exact match, don't suggest that same name back.
    if (name === query) return false;
    return query ? name.includes(query) : true;
  });

  // Close the dropdown on any outside click.
  useEffect(() => {
    if (!open) return;
    const handler = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  return (
    <div ref={containerRef} className="relative mt-1">
      <Input
        value={value}
        autoFocus={autoOpen}
        onChange={(e) => {
          onNameChange(e.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") setOpen(false);
        }}
        placeholder={placeholder}
      />

      {open && suggestions.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 overflow-hidden rounded-lg border bg-popover shadow-md">
          <p className="flex items-center gap-1.5 border-b px-3 py-2 text-xs font-medium text-muted-foreground">
            <Layers className="size-3.5" />
            {tSafe("catalog.categoryOptions.savedTemplates", "Saved options")}
          </p>
          <div className="max-h-56 overflow-y-auto p-1">
            {suggestions.map((variant) => (
              <button
                key={variant._id}
                type="button"
                // Use onMouseDown so the pick fires before the input's blur.
                onMouseDown={(e) => {
                  e.preventDefault();
                  onPick(variant);
                  setOpen(false);
                }}
                className="flex w-full flex-col items-start gap-1 rounded-md px-2.5 py-2 text-left transition-colors hover:bg-muted"
              >
                <span className="text-sm font-medium">{variant.name}</span>
                <span className="flex flex-wrap gap-1">
                  {variant.values.slice(0, 8).map((v) => (
                    <span
                      key={v._id || v.value}
                      className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground"
                    >
                      {variant.type === "color" && isHexColor(v.colorCode) && (
                        <span
                          aria-hidden
                          className="size-2 rounded-full border border-border"
                          style={{ backgroundColor: v.colorCode }}
                        />
                      )}
                      {v.value}
                    </span>
                  ))}
                  {variant.values.length > 8 && (
                    <span className="text-xs text-muted-foreground">+{variant.values.length - 8}</span>
                  )}
                  {variant.values.length === 0 && (
                    <span className="text-xs text-muted-foreground">
                      {tSafe("catalog.categoryOptions.noValues", "No values")}
                    </span>
                  )}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function SortableValueItem({
  id,
  value,
  colorCode,
  showColorPicker,
  onValueChange,
  onColorChange,
  onRemove,
}: {
  id: string;
  value: string;
  colorCode?: string;
  showColorPicker: boolean;
  onValueChange: (newValue: string) => void;
  onColorChange: (newColor: string) => void;
  onRemove: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div ref={setNodeRef} style={style} className={cn("flex items-center gap-2", isDragging && "opacity-50")}>
      <button
        type="button"
        className="cursor-grab touch-none"
        aria-label={tSafe("catalog.categoryOptions.dragValue", "Drag to reorder")}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-4 w-4 text-muted-foreground" />
      </button>
      <Input value={value} onChange={(e) => onValueChange(e.target.value)} className="min-w-0 flex-1" />
      {showColorPicker && (
        <ColorSwatchPicker
          value={optionValueColor({ colorCode })}
          onChange={onColorChange}
          alpha={false}
          align="end"
          ariaLabel={tSafe("catalog.categoryOptions.pickColorFor", "Pick color for {value}", {
            value: value || tSafe("catalog.categoryOptions.optionValue", "option value"),
          })}
          className="h-8 w-10"
        />
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onRemove}
        aria-label={tSafe("catalog.categoryOptions.removeValue", "Remove value")}
        className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

/**
 * One option of a category's variant template: its name (with saved-template
 * suggestions) and its values, reorderable, with colour swatches for a colour
 * option. Collapsed it reads as a row of value badges.
 */
export function OptionEditor({
  option,
  namePlaceholder,
  isExpanded,
  onToggle,
  onUpdate,
  onDelete,
  canDelete,
  canSaveTemplate = false,
  globalVariants = [],
  existingOptionNames = [],
}: {
  option: ProductOption;
  namePlaceholder: string;
  isExpanded: boolean;
  onToggle: () => void;
  onUpdate: (option: ProductOption) => void;
  onDelete: () => void;
  canDelete: boolean;
  /** Offer "Save for reuse" (POST /api/global-variants needs products.create). */
  canSaveTemplate?: boolean;
  globalVariants?: GlobalVariantOption[];
  existingOptionNames?: string[];
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const [newValue, setNewValue] = useState("");
  const [newValueColor, setNewValueColor] = useState(DEFAULT_COLOR_CODE);
  const [savingForReuse, setSavingForReuse] = useState(false);
  const [savedForReuse, setSavedForReuse] = useState(false);
  const optionName = option.name.trim();
  const isColorOption = isColorOptionName(optionName);
  const sortedValues = [...option.values].sort((a, b) => a.position - b.position);

  // Names already taken by the *other* options, so a saved template can't be
  // suggested (and duplicated) into two options at once.
  const usedNames = new Set(existingOptionNames.map((name) => name.trim().toLowerCase()).filter(Boolean));

  // Seed a swatch on each value when the option becomes a colour option.
  const seedColorValues = (values: OptionValue[]): OptionValue[] =>
    values.map((v) => ({
      ...v,
      colorCode: isHexColor(v.colorCode) ? v.colorCode : (resolveColorNameToHex(v.value) ?? DEFAULT_COLOR_CODE),
    }));

  // Pull a saved template in as this option's name and values.
  const handlePickGlobalVariant = (variant: GlobalVariantOption) => {
    onUpdate({
      ...option,
      name: variant.name,
      values: variant.values.map((value, index) => ({
        id: generateId(),
        value: value.value,
        colorCode: value.colorCode,
        position: index,
      })),
    });
  };

  // "Save for reuse" — keep this option as a saved template so it's offered
  // on other categories and products. Only for a named option with values
  // that isn't saved yet.
  const alreadySaved = globalVariants.some((gv) => gv.name.trim().toLowerCase() === optionName.toLowerCase());
  const canSaveForReuse =
    canSaveTemplate && optionName.length > 0 && option.values.some((v) => v.value.trim()) && !alreadySaved;

  const handleSaveForReuse = async () => {
    if (savingForReuse || savedForReuse) return;
    setSavingForReuse(true);
    try {
      await apiClient.post("/api/global-variants", {
        name: optionName,
        type: isColorOption ? "color" : "text",
        values: sortedValues
          .filter((v) => v.value.trim())
          .map((v) => ({
            value: v.value.trim(),
            ...(isColorOption && isHexColor(v.colorCode) ? { colorCode: v.colorCode } : {}),
          })),
      });
      setSavedForReuse(true);
      toast.success(tSafe("catalog.categoryOptions.savedToast", "\"{name}\" saved for reuse", { name: optionName }));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.categoryOptions.saveFailed", "The option could not be saved")));
    } finally {
      setSavingForReuse(false);
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleAddValue = () => {
    const trimmed = newValue.trim();
    if (!trimmed) return;
    if (option.values.some((v) => v.value.trim().toLowerCase() === trimmed.toLowerCase())) {
      setNewValue("");
      return;
    }

    const newOptionValue: OptionValue = {
      id: generateId(),
      value: trimmed,
      colorCode: isColorOption ? (resolveColorNameToHex(trimmed) ?? newValueColor) : undefined,
      position: option.values.length,
    };

    onUpdate({ ...option, values: [...option.values, newOptionValue] });
    setNewValue("");
    setNewValueColor(DEFAULT_COLOR_CODE);
  };

  const handleRemoveValue = (valueId: string) => {
    onUpdate({
      ...option,
      values: sortedValues.filter((v) => v.id !== valueId).map((v, idx) => ({ ...v, position: idx })),
    });
  };

  const handleValueChange = (valueId: string, nextValue: string) => {
    onUpdate({
      ...option,
      values: option.values.map((v) =>
        v.id === valueId
          ? {
              ...v,
              value: nextValue,
              // For colour options, track the typed name → swatch. Unresolved
              // names (e.g. "titanium red") keep the current colour.
              ...(isColorOption
                ? { colorCode: resolveColorNameToHex(nextValue) ?? optionValueColor(v) }
                : {}),
            }
          : v,
      ),
    });
  };

  const handleColorChange = (valueId: string, newColor: string) => {
    const colorCode = newColor.toLowerCase();
    onUpdate({
      ...option,
      values: option.values.map((v) => (v.id === valueId ? { ...v, colorCode } : v)),
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sortedValues.findIndex((v) => v.id === active.id);
    const newIndex = sortedValues.findIndex((v) => v.id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    onUpdate({
      ...option,
      values: arrayMove(sortedValues, oldIndex, newIndex).map((v, idx) => ({ ...v, position: idx })),
    });
  };

  // Collapsed view - show as badge row
  if (!isExpanded) {
    return (
      <div
        role="button"
        tabIndex={0}
        className="cursor-pointer rounded-lg border p-3 transition-colors hover:bg-muted/50"
        onClick={onToggle}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            onToggle();
          }
        }}
      >
        <div className="flex items-center gap-2">
          <GripVertical className="h-4 w-4 shrink-0 text-muted-foreground" />
          <span className={cn("min-w-[80px] font-medium", !optionName && "text-muted-foreground")}>
            {optionName || namePlaceholder}
          </span>
          <div className="flex min-w-0 flex-wrap gap-1">
            {sortedValues.map((v) => (
              <Badge key={v.id} variant="secondary" className="gap-1.5 text-xs">
                {isColorOption && (
                  <span
                    aria-hidden="true"
                    className="h-2.5 w-2.5 rounded-full border border-border"
                    style={{ backgroundColor: optionValueColor(v) }}
                  />
                )}
                {v.value}
              </Badge>
            ))}
          </div>
        </div>
      </div>
    );
  }

  // Expanded view - full editor
  return (
    <div className="space-y-4 rounded-lg border p-4">
      <div className="flex items-start gap-2">
        <GripVertical className="mt-2 h-5 w-5 shrink-0 cursor-grab text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-4">
          <div>
            <label className="text-sm font-medium text-muted-foreground">
              {tSafe("catalog.categoryOptions.optionName", "Option name")}
            </label>
            <OptionNameCombobox
              value={option.name}
              placeholder={namePlaceholder}
              globalVariants={globalVariants}
              usedNames={usedNames}
              autoOpen={!optionName}
              onNameChange={(nextName) => {
                onUpdate({
                  ...option,
                  name: nextName,
                  values: isColorOptionName(nextName) ? seedColorValues(option.values) : option.values,
                });
              }}
              onPick={handlePickGlobalVariant}
            />
          </div>

          {/* Option values */}
          <div>
            <label className="text-sm font-medium text-muted-foreground">
              {tSafe("catalog.categoryOptions.optionValues", "Option values")}
            </label>
            <div className="mt-2 space-y-2">
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext items={sortedValues.map((v) => v.id)} strategy={verticalListSortingStrategy}>
                  {sortedValues.map((v) => (
                    <SortableValueItem
                      key={v.id}
                      id={v.id}
                      value={v.value}
                      colorCode={v.colorCode}
                      showColorPicker={isColorOption}
                      onValueChange={(next) => handleValueChange(v.id, next)}
                      onColorChange={(next) => handleColorChange(v.id, next)}
                      onRemove={() => handleRemoveValue(v.id)}
                    />
                  ))}
                </SortableContext>
              </DndContext>

              {/* Add value input */}
              <div className="flex items-center gap-2">
                <div className="w-4 shrink-0" />
                <Input
                  value={newValue}
                  onChange={(e) => {
                    const next = e.target.value;
                    setNewValue(next);
                    if (isColorOption) setNewValueColor(resolveColorNameToHex(next) ?? DEFAULT_COLOR_CODE);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault();
                      handleAddValue();
                    }
                  }}
                  onBlur={() => {
                    if (newValue.trim()) handleAddValue();
                  }}
                  placeholder={tSafe("catalog.categoryOptions.addAnotherValue", "Add another value")}
                  className="min-w-0 flex-1"
                />
                {isColorOption && (
                  <ColorSwatchPicker
                    value={newValueColor}
                    onChange={setNewValueColor}
                    alpha={false}
                    align="end"
                    ariaLabel={tSafe("catalog.categoryOptions.pickColorForNew", "Pick color for new option value")}
                    className="h-8 w-10"
                  />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleAddValue}
                  aria-label={tSafe("catalog.categoryOptions.addValue", "Add value")}
                  className="h-8 w-8 shrink-0 text-muted-foreground hover:text-foreground"
                >
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Footer with Delete, Save-for-reuse, and Done */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
        {canDelete ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onDelete}
            className="text-destructive hover:text-destructive"
          >
            {t("common.delete")}
          </Button>
        ) : (
          <div />
        )}
        <div className="flex flex-wrap items-center gap-2">
          {(canSaveForReuse || savedForReuse) && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleSaveForReuse}
              disabled={savingForReuse || savedForReuse}
              className="gap-1.5"
              title={tSafe("catalog.categoryOptions.saveForReuseHint", "Keep this option for other categories and products")}
            >
              {savedForReuse ? (
                <>
                  <Check className="h-4 w-4" /> {tSafe("catalog.categoryOptions.savedForReuse", "Saved for reuse")}
                </>
              ) : savingForReuse ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("catalog.categoryOptions.saving", "Saving…")}
                </>
              ) : (
                <>
                  <Layers className="h-4 w-4" /> {tSafe("catalog.categoryOptions.saveForReuse", "Save for reuse")}
                </>
              )}
            </Button>
          )}
          <Button type="button" size="sm" onClick={onToggle}>
            <Check className="mr-1 h-4 w-4" />
            {t("common.done")}
          </Button>
        </div>
      </div>
    </div>
  );
}
