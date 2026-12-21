"use client";

import { useEffect, useState, useRef, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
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
import { GripVertical } from "@/components/icons/i/grip-vertical";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Check } from "@/components/icons/i/check";
import { Layers } from "@/components/icons/i/layers";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Button } from "@/components/ui/button";
import { ColorSwatchPicker } from "@/components/common/color-swatch-picker";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import {
  isColorOptionName,
  resolveColorNameToHex,
} from "@/lib/products/color-swatch";
import {
  generateId,
  isHexColor,
  type OptionValue,
  type ProductOption,
} from "@/components/products/variants-manager/helpers";
import type { GlobalVariantOption } from "@/components/catalog/use-global-variants";

const DEFAULT_COLOR_CODE = "#000000";

type TranslateFn = ReturnType<typeof useFallbackTranslator>;

/**
 * The option-name field as a combobox. As the merchant types (or focuses the
 * empty field) it suggests option templates; picking one fills the option's
 * name and values in a single step, while typing a new name just creates a
 * fresh option.
 */
function OptionNameCombobox({
  value,
  placeholder,
  globalVariants,
  usedNames,
  autoOpen,
  onNameChange,
  onPick,
  tSafe,
}: {
  value: string;
  placeholder: string;
  globalVariants: GlobalVariantOption[];
  usedNames: Set<string>;
  autoOpen: boolean;
  onNameChange: (name: string) => void;
  onPick: (variant: GlobalVariantOption) => void;
  tSafe: TranslateFn;
}) {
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
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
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
        aria-label={tSafe("catalog.variants.optionName", "Option name")}
      />

      {open && suggestions.length > 0 && (
        <div className="absolute left-0 right-0 top-full z-50 mt-1 overflow-hidden rounded-lg border bg-popover shadow-md">
          <p className="flex items-center gap-1.5 border-b px-3 py-2 text-xs font-medium text-muted-foreground">
            <Layers className="size-3.5" />
            {tSafe("catalog.variants.savedTemplates", "Option templates")}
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
                      key={v._id}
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
                    <span className="text-xs text-muted-foreground">
                      +{variant.values.length - 8}
                    </span>
                  )}
                  {variant.values.length === 0 && (
                    <span className="text-xs text-muted-foreground">
                      {tSafe("catalog.variants.noValues", "No values")}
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

function optionValueColor(value: OptionValue) {
  if (isHexColor(value.colorCode)) return value.colorCode;
  return DEFAULT_COLOR_CODE;
}

function SortableValueItem({
  id,
  value,
  colorCode,
  showColorPicker,
  onValueChange,
  onColorChange,
  onRemove,
  tSafe,
}: {
  id: string;
  value: string;
  colorCode?: string;
  showColorPicker: boolean;
  onValueChange: (newValue: string) => void;
  onColorChange: (newColor: string) => void;
  onRemove: () => void;
  tSafe: TranslateFn;
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn("flex items-center gap-2", isDragging && "opacity-50")}
    >
      <button
        type="button"
        className="cursor-grab touch-none"
        aria-label={tSafe("catalog.variants.dragToReorder", "Drag to reorder")}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="h-4 w-4 text-muted-foreground" />
      </button>
      <Input
        value={value}
        onChange={(e) => onValueChange(e.target.value)}
        className="min-w-0 flex-1"
      />
      {showColorPicker && (
        <ColorSwatchPicker
          value={isHexColor(colorCode) ? colorCode : DEFAULT_COLOR_CODE}
          onChange={onColorChange}
          alpha={false}
          align="end"
          ariaLabel={
            value
              ? tSafe("catalog.variants.pickColorFor", "Pick color for {value}", { value })
              : tSafe("catalog.variants.pickColorForValue", "Pick color for option value")
          }
          className="h-8 w-10"
        />
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onRemove}
        aria-label={tSafe("catalog.variants.removeValue", "Remove {value}", { value })}
        className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
      >
        <Trash2 className="h-4 w-4" />
      </Button>
    </div>
  );
}

// Option Editor Component
export function OptionEditor({
  option,
  namePlaceholder,
  isExpanded,
  onToggle,
  onUpdate,
  onDelete,
  canDelete,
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
  globalVariants?: GlobalVariantOption[];
  existingOptionNames?: string[];
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [newValue, setNewValue] = useState("");
  const [newValueColor, setNewValueColor] = useState(DEFAULT_COLOR_CODE);
  const [savingForReuse, setSavingForReuse] = useState(false);
  const [savedForReuse, setSavedForReuse] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const optionName = option.name.trim();
  // Colour mode (a swatch per value) is on for a "Color" name, or once the
  // values carry colour codes (a colour template, under any name).
  const isColorOption =
    isColorOptionName(optionName) ||
    option.values.some((v) => isHexColor(v.colorCode));
  const sortedValues = [...option.values].sort((a, b) => a.position - b.position);

  // Names already taken by the *other* options, so a template can't be
  // suggested (and duplicated) into two options at once.
  const usedNames = new Set(
    existingOptionNames
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  );

  // Seed a swatch on each value when we enter colour mode.
  const seedColorValues = (values: OptionValue[]): OptionValue[] =>
    values.map((v) => ({
      ...v,
      colorCode: isHexColor(v.colorCode)
        ? v.colorCode
        : (resolveColorNameToHex(v.value) ?? DEFAULT_COLOR_CODE),
    }));

  // Pull a template in as this option's name + values. Only a colour template
  // brings its swatches.
  const handlePickGlobalVariant = (variant: GlobalVariantOption) => {
    onUpdate({
      ...option,
      name: variant.name,
      values: variant.values.map((value, index) => ({
        id: generateId(),
        value: value.value,
        ...(variant.type === "color" && isHexColor(value.colorCode)
          ? { colorCode: value.colorCode }
          : {}),
        position: index,
      })),
    });
  };

  // "Save for reuse" — keep this option as a template so it's offered on
  // future products. Only for a named option with values that isn't one yet.
  const alreadyGlobal = globalVariants.some(
    (gv) => gv.name.trim().toLowerCase() === optionName.toLowerCase(),
  );
  const canSaveForReuse =
    optionName.length > 0 &&
    option.values.some((v) => v.value.trim()) &&
    !alreadyGlobal;

  const handleSaveForReuse = async () => {
    if (savingForReuse || savedForReuse) return;
    setSavingForReuse(true);
    try {
      await apiClient.post(
        "/api/global-variants",
        {
          name: optionName,
          type: isColorOption ? "color" : "text",
          values: sortedValues
            .filter((v) => v.value.trim())
            .map((v) => ({
              value: v.value.trim(),
              ...(isColorOption && isHexColor(v.colorCode)
                ? { colorCode: v.colorCode }
                : {}),
            })),
        },
        { headers: { "Idempotency-Key": generateId() } },
      );
      setSavedForReuse(true);
      toast.success(
        tSafe("catalog.variants.savedForReuseToast", "\"{name}\" saved as an option template", {
          name: optionName,
        }),
      );
    } catch (error) {
      toast.error(
        describeApiError(
          error,
          tSafe("catalog.variants.saveForReuseFailed", "Couldn't save the option template"),
        ),
      );
    } finally {
      setSavingForReuse(false);
    }
  };

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const handleAddValue = () => {
    if (!newValue.trim()) return;
    if (
      option.values.some(
        (v) => v.value.toLowerCase() === newValue.toLowerCase().trim(),
      )
    ) {
      return;
    }

    const newOptionValue: OptionValue = {
      id: generateId(),
      value: newValue.trim(),
      ...(isColorOption
        ? { colorCode: resolveColorNameToHex(newValue.trim()) ?? newValueColor }
        : {}),
      position: option.values.length,
    };

    onUpdate({
      ...option,
      values: [...option.values, newOptionValue],
    });
    setNewValue("");
    setNewValueColor(DEFAULT_COLOR_CODE);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleAddValue();
    }
  };

  const handleRemoveValue = (valueId: string) => {
    onUpdate({
      ...option,
      values: sortedValues
        .filter((v) => v.id !== valueId)
        .map((v, idx) => ({ ...v, position: idx })),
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
                ? {
                    colorCode:
                      resolveColorNameToHex(nextValue) ??
                      (isHexColor(v.colorCode)
                        ? v.colorCode
                        : DEFAULT_COLOR_CODE),
                  }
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
      values: option.values.map((v) =>
        v.id === valueId ? { ...v, colorCode } : v,
      ),
    });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = sortedValues.findIndex((v) => v.id === active.id);
      const newIndex = sortedValues.findIndex((v) => v.id === over.id);
      const newValues = arrayMove(sortedValues, oldIndex, newIndex).map(
        (v, idx) => ({ ...v, position: idx }),
      );
      onUpdate({ ...option, values: newValues });
    }
  };

  // Collapsed view - show as badge row
  if (!isExpanded) {
    return (
      <div
        role="button"
        tabIndex={0}
        className="rounded-lg border p-3 cursor-pointer hover:bg-muted/50 transition-colors"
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
          <span
            className={cn(
              "font-medium min-w-[80px]",
              !optionName && "text-muted-foreground",
            )}
          >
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
    <div className="rounded-lg border p-4 space-y-4">
      <div className="flex items-start gap-2">
        <GripVertical className="h-5 w-5 shrink-0 text-muted-foreground mt-2 cursor-grab" />
        <div className="min-w-0 flex-1 space-y-4">
          {/* Option name (combobox) */}
          <div>
            <label className="text-sm font-medium text-muted-foreground">
              {tSafe("catalog.variants.optionName", "Option name")}
            </label>
            <OptionNameCombobox
              value={option.name}
              placeholder={namePlaceholder}
              globalVariants={globalVariants}
              usedNames={usedNames}
              autoOpen={!optionName}
              tSafe={tSafe}
              onNameChange={(nextName) => {
                onUpdate({
                  ...option,
                  name: nextName,
                  values: isColorOptionName(nextName)
                    ? seedColorValues(option.values)
                    : option.values,
                });
              }}
              onPick={handlePickGlobalVariant}
            />
          </div>

          {/* Option values */}
          <div>
            <label className="text-sm font-medium text-muted-foreground">
              {tSafe("catalog.variants.optionValues", "Option values")}
            </label>
            <div className="mt-2 space-y-2">
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragEnd={handleDragEnd}
              >
                <SortableContext
                  items={sortedValues.map((v) => v.id)}
                  strategy={verticalListSortingStrategy}
                >
                  {sortedValues.map((v) => (
                    <SortableValueItem
                      key={v.id}
                      id={v.id}
                      value={v.value}
                      colorCode={v.colorCode}
                      showColorPicker={isColorOption}
                      tSafe={tSafe}
                      onValueChange={(newVal) =>
                        handleValueChange(v.id, newVal)
                      }
                      onColorChange={(newColor) =>
                        handleColorChange(v.id, newColor)
                      }
                      onRemove={() => handleRemoveValue(v.id)}
                    />
                  ))}
                </SortableContext>
              </DndContext>

              {/* Auto-expanding add value input */}
              <div className="flex items-center gap-2">
                <div className="w-4 shrink-0" />
                <Input
                  ref={inputRef}
                  value={newValue}
                  onChange={(e) => {
                    const next = e.target.value;
                    setNewValue(next);
                    if (isColorOption) {
                      setNewValueColor(
                        resolveColorNameToHex(next) ?? DEFAULT_COLOR_CODE,
                      );
                    }
                  }}
                  onKeyDown={handleKeyDown}
                  onBlur={() => {
                    if (newValue.trim()) handleAddValue();
                  }}
                  placeholder={tSafe("catalog.variants.addAnotherValue", "Add another value")}
                  aria-label={tSafe("catalog.variants.addAnotherValue", "Add another value")}
                  className="min-w-0 flex-1"
                />
                {isColorOption && (
                  <ColorSwatchPicker
                    value={newValueColor}
                    onChange={setNewValueColor}
                    alpha={false}
                    align="end"
                    ariaLabel={tSafe("catalog.variants.pickColorNewValue", "Pick color for new option value")}
                    className="h-8 w-10"
                  />
                )}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  onClick={handleAddValue}
                  aria-label={tSafe("catalog.variants.addValue", "Add value")}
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
      <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t">
        {canDelete ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onDelete}
            className="text-destructive hover:text-destructive"
          >
            {tSafe("catalog.variants.delete", "Delete")}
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
              title={tSafe("catalog.variants.saveForReuseHint", "Save this option as a template for future products")}
            >
              {savedForReuse ? (
                <>
                  <Check className="h-4 w-4" />{" "}
                  {tSafe("catalog.variants.savedForReuse", "Saved for reuse")}
                </>
              ) : savingForReuse ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />{" "}
                  {tSafe("catalog.variants.saving", "Saving…")}
                </>
              ) : (
                <>
                  <Layers className="h-4 w-4" />{" "}
                  {tSafe("catalog.variants.saveForReuse", "Save for reuse")}
                </>
              )}
            </Button>
          )}
          <Button type="button" size="sm" onClick={onToggle}>
            <Check className="mr-1 h-4 w-4" />
            {tSafe("catalog.variants.done", "Done")}
          </Button>
        </div>
      </div>
    </div>
  );
}
