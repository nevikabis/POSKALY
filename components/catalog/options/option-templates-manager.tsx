"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
import { Loader2 } from "@/components/icons/i/loader-2";
import { Palette } from "@/components/icons/i/palette";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Type } from "@/components/icons/i/type";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ColorSwatchPicker } from "@/components/common/color-swatch-picker";
import { Input } from "@/components/ui/input";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { EmptyState } from "@/components/common/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { isColorOptionName, resolveColorNameToHex } from "@/lib/products/color-swatch";
import type { OptionTemplate, OptionType } from "./types";

const DEFAULT_COLOR = "#e11d2a";
/** The most values a template keeps (the service's limit). */
const MAX_VALUES = 100;

// ── Local draft shapes ─────────────────────────────────────────────
interface DraftValue {
  key: string;
  /** The saved value's id, sent back so the value keeps it. */
  savedId?: string;
  value: string;
  colorCode?: string;
}

interface Draft {
  name: string;
  type: OptionType;
  values: DraftValue[];
}

let uidCounter = 0;
function uid() {
  uidCounter += 1;
  return `ov-${uidCounter}-${Math.floor(performance.now())}`;
}

function isHex(value: string | undefined): value is string {
  return Boolean(value && /^#[0-9a-f]{6}$/i.test(value));
}

function emptyDraft(): Draft {
  return { name: "", type: "text", values: [] };
}

function toDraft(item: OptionTemplate): Draft {
  return {
    name: item.name,
    type: item.type === "color" ? "color" : "text",
    values: [...item.values]
      .sort((a, b) => a.position - b.position)
      .map((v) => ({
        key: v._id || uid(),
        savedId: v._id || undefined,
        value: v.value,
        colorCode: v.colorCode,
      })),
  };
}

// Give every value a swatch when the template turns to colours, so existing
// values light up without touching each one.
function seedSwatches(values: DraftValue[]): DraftValue[] {
  return values.map((v) => ({
    ...v,
    colorCode: isHex(v.colorCode)
      ? v.colorCode
      : (resolveColorNameToHex(v.value) ?? DEFAULT_COLOR),
  }));
}

// ── A single, drag-sortable option-value row ───────────────────────
function SortableValueRow({
  item,
  isColor,
  onChange,
  onColorChange,
  onRemove,
}: {
  item: DraftValue;
  isColor: boolean;
  onChange: (value: string) => void;
  onColorChange: (color: string) => void;
  onRemove: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item.key });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  const pickLabel = tSafe("catalog.options.pickColorFor", "Pick colour for {value}", {
    value: item.value || tSafe("catalog.options.valueFallback", "value"),
  });

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn("flex items-center gap-2", isDragging && "opacity-60")}
    >
      <button
        type="button"
        className="cursor-grab touch-none text-muted-foreground/60 hover:text-muted-foreground"
        aria-label={tSafe("catalog.options.reorderValue", "Reorder value")}
        {...attributes}
        {...listeners}
      >
        <GripVertical className="size-4" />
      </button>

      <Input
        value={item.value}
        maxLength={100}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 min-w-0 flex-1"
      />

      {isColor && (
        <ColorSwatchPicker
          value={isHex(item.colorCode) ? item.colorCode : DEFAULT_COLOR}
          onChange={onColorChange}
          alpha={false}
          align="end"
          ariaLabel={pickLabel}
        >
          <button
            type="button"
            aria-label={pickLabel}
            title={tSafe("catalog.options.pickColor", "Pick colour")}
            className="relative size-11 shrink-0 cursor-pointer overflow-hidden rounded-control border border-border"
            style={{ backgroundColor: isHex(item.colorCode) ? item.colorCode : "#ffffff" }}
          />
        </ColorSwatchPicker>
      )}

      <button
        type="button"
        onClick={onRemove}
        className="flex size-11 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-destructive"
        aria-label={tSafe("catalog.options.removeValue", "Remove value")}
      >
        <Trash2 className="size-4" />
      </button>
    </div>
  );
}

// ── The full expanded editor card ──────────────────────────────────
function OptionTemplateEditor({
  initial,
  isNew,
  saving,
  deleting,
  canDelete,
  onSave,
  onDelete,
  onCancel,
}: {
  initial: Draft;
  isNew: boolean;
  saving: boolean;
  deleting: boolean;
  canDelete: boolean;
  onSave: (draft: Draft) => void;
  onDelete: () => void;
  onCancel: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [draft, setDraft] = useState<Draft>(initial);
  const [pendingValue, setPendingValue] = useState("");
  const [pendingColor, setPendingColor] = useState(DEFAULT_COLOR);

  const isColor = draft.type === "color";

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const update = useCallback((patch: Partial<Draft>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  // Naming it "Colour" turns on swatches, as main-app's editor did; the
  // type picker can still switch them off.
  const handleNameChange = (name: string) => {
    setDraft((prev) => {
      const becameColor = isColorOptionName(name) && !isColorOptionName(prev.name);
      if (!becameColor || prev.type === "color") return { ...prev, name };
      return { ...prev, name, type: "color", values: seedSwatches(prev.values) };
    });
  };

  const handleTypeChange = (type: OptionType) => {
    setDraft((prev) => ({
      ...prev,
      type,
      values: type === "color" ? seedSwatches(prev.values) : prev.values,
    }));
  };

  // `quiet` on blur: leaving the box should not raise a toast.
  const commitPendingValue = (quiet = false) => {
    const label = pendingValue.trim();
    if (!label) return;
    if (draft.values.some((v) => v.value.trim().toLowerCase() === label.toLowerCase())) {
      if (!quiet) toast.error(tSafe("catalog.options.duplicateValue", "\"{value}\" is already in the list", { value: label }));
      return;
    }
    if (draft.values.length >= MAX_VALUES) {
      if (!quiet) toast.error(tSafe("catalog.options.tooManyValues", "An option can have at most {count} values", { count: MAX_VALUES }));
      return;
    }
    const nextValue: DraftValue = {
      key: uid(),
      value: label,
      colorCode: isColor ? (resolveColorNameToHex(label) ?? pendingColor) : undefined,
    };
    update({ values: [...draft.values, nextValue] });
    setPendingValue("");
    setPendingColor(DEFAULT_COLOR);
  };

  const updateValue = (key: string, patch: Partial<DraftValue>) => {
    update({
      values: draft.values.map((v) => (v.key === key ? { ...v, ...patch } : v)),
    });
  };

  const removeValue = (key: string) => {
    update({ values: draft.values.filter((v) => v.key !== key) });
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      const oldIndex = draft.values.findIndex((v) => v.key === active.id);
      const newIndex = draft.values.findIndex((v) => v.key === over.id);
      update({ values: arrayMove(draft.values, oldIndex, newIndex) });
    }
  };

  const busy = saving || deleting;
  const newValueColorLabel = tSafe("catalog.options.pickColorForNew", "Pick colour for new value");

  return (
    <div className="rounded-card border border-border bg-card p-5 shadow-card sm:p-6">
      <div className="space-y-5">
        {/* Option name + what its values are */}
        <div className="grid gap-5 sm:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor="option-template-name" className="text-body font-semibold text-foreground">
              {tSafe("catalog.options.name", "Option name")}
            </label>
            <Input
              id="option-template-name"
              value={draft.name}
              maxLength={100}
              onChange={(e) => handleNameChange(e.target.value)}
              placeholder={tSafe("catalog.options.namePlaceholder", "e.g. Colour, Size, Storage")}
              className="h-11"
            />
            <p className="text-caption text-ink-3">
              {tSafe("catalog.options.nameHint", "Name it “Colour” (or “Color”) to get colour swatches automatically.")}
            </p>
          </div>

          <div className="space-y-2">
            <label htmlFor="option-template-type" className="text-body font-semibold text-foreground">
              {tSafe("catalog.options.type", "Values are")}
            </label>
            <Select value={draft.type} onValueChange={(value) => handleTypeChange(value as OptionType)}>
              <SelectTrigger id="option-template-type" className="h-11 w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="text">
                  <span className="flex items-center gap-2">
                    <Type className="size-4" />
                    {tSafe("catalog.options.typeText", "Text")}
                  </span>
                </SelectItem>
                <SelectItem value="color">
                  <span className="flex items-center gap-2">
                    <Palette className="size-4" />
                    {tSafe("catalog.options.typeColor", "Colours, with a swatch")}
                  </span>
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        {/* Option values */}
        <div className="space-y-3">
          <p className="text-body font-semibold text-foreground">{tSafe("catalog.options.values", "Option values")}</p>

          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
            <SortableContext items={draft.values.map((v) => v.key)} strategy={verticalListSortingStrategy}>
              <div className="space-y-2">
                {draft.values.map((value) => (
                  <SortableValueRow
                    key={value.key}
                    item={value}
                    isColor={isColor}
                    onChange={(next) =>
                      updateValue(value.key, {
                        value: next,
                        ...(isColor
                          ? {
                              colorCode:
                                resolveColorNameToHex(next) ??
                                (isHex(value.colorCode) ? value.colorCode : DEFAULT_COLOR),
                            }
                          : {}),
                      })
                    }
                    onColorChange={(color) => updateValue(value.key, { colorCode: color })}
                    onRemove={() => removeValue(value.key)}
                  />
                ))}
              </div>
            </SortableContext>
          </DndContext>

          {/* Add-another-value row */}
          <div className="flex items-center gap-2">
            <span className="w-4 shrink-0" />
            <Input
              value={pendingValue}
              maxLength={100}
              onChange={(e) => {
                const next = e.target.value;
                setPendingValue(next);
                if (isColor) {
                  setPendingColor(resolveColorNameToHex(next) ?? DEFAULT_COLOR);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  commitPendingValue();
                }
              }}
              onBlur={() => commitPendingValue(true)}
              placeholder={
                draft.values.length === 0
                  ? tSafe("catalog.options.addFirstValue", "Add a value, e.g. Small")
                  : tSafe("catalog.options.addAnotherValue", "Add another value")
              }
              className="h-11 min-w-0 flex-1"
            />
            {isColor && (
              <ColorSwatchPicker
                value={pendingColor}
                onChange={setPendingColor}
                alpha={false}
                align="end"
                ariaLabel={newValueColorLabel}
              >
                <button
                  type="button"
                  aria-label={newValueColorLabel}
                  title={tSafe("catalog.options.pickColor", "Pick colour")}
                  className="relative size-11 shrink-0 cursor-pointer overflow-hidden rounded-control border border-border"
                  style={{ backgroundColor: isHex(pendingColor) ? pendingColor : "#ffffff" }}
                />
              </ColorSwatchPicker>
            )}
            <button
              type="button"
              onClick={() => commitPendingValue()}
              className="flex size-11 shrink-0 items-center justify-center rounded-full border text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
              aria-label={tSafe("catalog.options.addValue", "Add value")}
            >
              <Plus className="size-4" />
            </button>
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
          {isNew ? (
            <Button type="button" variant="secondary" onClick={onCancel} disabled={busy}>
              {tSafe("catalog.options.discard", "Discard")}
            </Button>
          ) : canDelete ? (
            <Button
              type="button"
              variant="destructive-quiet"
              onClick={onDelete}
              disabled={busy}
            >
              {deleting ? <Loader2 className="size-4 animate-spin" /> : tSafe("common.delete", "Delete")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2">
            {isNew ? null : (
              <Button type="button" variant="quiet" onClick={onCancel} disabled={busy}>
                {tSafe("common.cancel", "Cancel")}
              </Button>
            )}
            <Button type="button" variant="primary" onClick={() => onSave(draft)} disabled={busy}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : tSafe("common.save", "Save")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ── Collapsed saved-template row ───────────────────────────────────
function CollapsedRow({
  item,
  sortable,
  busy,
  canEdit,
  canDelete,
  onEdit,
  onDelete,
  onToggleActive,
}: {
  item: OptionTemplate;
  sortable: boolean;
  busy: boolean;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: () => void;
  onDelete: () => void;
  onToggleActive: (isActive: boolean) => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: item._id, disabled: !sortable });
  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  };
  const isColor = item.type === "color";
  const values = [...item.values].sort((a, b) => a.position - b.position);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-card border border-border bg-card px-5 py-4",
        isDragging && "relative z-10 opacity-60",
      )}
    >
      <div className="flex min-w-0 items-center gap-3">
        {sortable && (
          <button
            type="button"
            className="cursor-grab touch-none text-muted-foreground/60 hover:text-muted-foreground"
            aria-label={tSafe("catalog.options.reorderTemplate", "Reorder {name}", { name: item.name })}
            {...attributes}
            {...listeners}
          >
            <GripVertical className="size-4" />
          </button>
        )}
        <div className={cn("flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2", !item.isActive && "opacity-60")}>
          <span className="flex items-center gap-2 text-body font-semibold text-foreground">
            {item.name}
            {item.isActive ? null : (
              <Badge variant="neutral" dot>
                {tSafe("catalog.options.inactive", "Inactive")}
              </Badge>
            )}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {values.map((value) => (
              <span
                key={value._id}
                className="inline-flex items-center gap-1.5 rounded-full bg-subtle px-2.5 py-1 text-caption font-medium text-ink-2"
              >
                {isColor && isHex(value.colorCode) && (
                  <span
                    aria-hidden
                    className="size-2.5 rounded-full border border-border"
                    style={{ backgroundColor: value.colorCode }}
                  />
                )}
                {value.value}
              </span>
            ))}
            {values.length === 0 && (
              <span className="text-caption text-ink-3">
                {tSafe("catalog.options.noValues", "No values yet")}
              </span>
            )}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {canEdit && (
          <Switch
            checked={item.isActive}
            disabled={busy}
            onCheckedChange={onToggleActive}
            aria-label={tSafe("catalog.options.activeLabel", "{name} offered on products", { name: item.name })}
            title={
              item.isActive
                ? tSafe("catalog.options.activeHint", "Offered when adding options to a product")
                : tSafe("catalog.options.inactiveHint", "Hidden from the product form")
            }
          />
        )}
        {canEdit ? (
          // B4: the row's next step is a word, always visible, not an icon that looks like every other pencil.
          <Button type="button" variant="ghost" size="sm" onClick={onEdit} aria-label={tSafe("catalog.options.editTemplate", "Edit {name}", { name: item.name })} className="text-ink-2 hover:text-foreground">
            {tSafe("common.edit", "Edit")}
          </Button>
        ) : canDelete ? (
          <IconButton
            variant="destructive-quiet"
            label={tSafe("catalog.options.deleteTemplate", "Delete {name}", { name: item.name })}
            onClick={onDelete}
            disabled={busy}
          >
            <Trash2 className="size-4" />
          </IconButton>
        ) : null}
      </div>
    </div>
  );
}

// ── Top-level manager ──────────────────────────────────────────────

/**
 * Products → Options: reusable options (Size, Colour) a product picks from
 * instead of typing its values again. From main-app's global variants
 * manager; a template is copied into a product when added, so edits here
 * never change a product that already has it.
 */
export function OptionTemplatesManager(props: {
  /** Templates read by the page; null when that read failed and the list loads here. */
  initialTemplates: OptionTemplate[] | null;
  canCreate: boolean;
  canEdit: boolean;
  canDelete: boolean;
}) {
  const { canCreate, canEdit, canDelete } = props;
  const tSafe = useFallbackTranslator(useTranslations());
  const { confirm } = useConfirmation();
  const [items, setItems] = useState<OptionTemplate[]>(props.initialTemplates ?? []);
  const [loading, setLoading] = useState(props.initialTemplates === null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    }),
  );

  const load = useCallback(async () => {
    try {
      const data = await apiClient.get<{ variants: OptionTemplate[] }>("/api/global-variants");
      setItems(data.variants);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.options.loadFailed", "Could not load the option templates")));
    } finally {
      setLoading(false);
    }
  }, [tSafe]);

  useEffect(() => {
    // The page's rows are read once; later changes come from this screen.
    if (props.initialTemplates !== null) return;
    const timer = window.setTimeout(() => void load(), 0);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const replaceItem = (next: OptionTemplate) =>
    setItems((prev) => prev.map((item) => (item._id === next._id ? next : item)));

  const draftToPayload = (draft: Draft) => {
    const color = draft.type === "color";
    return {
      name: draft.name.trim(),
      type: draft.type,
      values: draft.values
        .filter((v) => v.value.trim())
        .map((v) => ({
          ...(v.savedId ? { _id: v.savedId } : {}),
          value: v.value.trim(),
          ...(color && isHex(v.colorCode) ? { colorCode: v.colorCode } : {}),
        })),
    };
  };

  const handleCreate = async (draft: Draft) => {
    if (!draft.name.trim()) {
      toast.error(tSafe("catalog.options.nameRequired", "Give the option a name"));
      return;
    }
    setSavingId("__new__");
    try {
      const { variant } = await apiClient.post<{ variant: OptionTemplate }>("/api/global-variants", {
        ...draftToPayload(draft),
        isActive: true,
      });
      setItems((prev) => [...prev, variant]);
      setCreating(false);
      toast.success(tSafe("catalog.options.created", "Option template created"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.options.saveFailed", "The option template was not saved")));
    } finally {
      setSavingId(null);
    }
  };

  const handleUpdate = async (id: string, draft: Draft) => {
    if (!draft.name.trim()) {
      toast.error(tSafe("catalog.options.nameRequired", "Give the option a name"));
      return;
    }
    setSavingId(id);
    // The edit sends the whole values list, so it is pinned to the version on
    // screen: someone else's save meanwhile answers 412 instead of losing values.
    const updatedAt = items.find((item) => item._id === id)?.updatedAt;
    const version = updatedAt ? new Date(updatedAt).getTime() : undefined;
    try {
      const { variant } = await apiClient.put<{ variant: OptionTemplate }>(
        `/api/global-variants/${id}`,
        version === undefined ? draftToPayload(draft) : { ...draftToPayload(draft), version },
      );
      replaceItem(variant);
      setEditingId(null);
      toast.success(tSafe("catalog.options.updated", "Option template updated"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.options.saveFailed", "The option template was not saved")));
    } finally {
      setSavingId(null);
    }
  };

  const handleDelete = async (item: OptionTemplate) => {
    const confirmed = await confirm({
      title: tSafe("catalog.options.deleteTitle", "Delete option template"),
      description: tSafe(
        "catalog.options.deleteConfirm",
        "Delete \"{name}\"? Products that already use it keep their options and values.",
        { name: item.name },
      ),
      confirmText: tSafe("common.delete", "Delete"),
      cancelText: tSafe("common.cancel", "Cancel"),
      variant: "destructive",
    });
    if (!confirmed) return;
    setDeletingId(item._id);
    try {
      await apiClient.delete(`/api/global-variants/${item._id}`);
      setEditingId(null);
      setItems((prev) => prev.filter((row) => row._id !== item._id));
      toast.success(tSafe("catalog.options.deleted", "Option template deleted"));
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.options.deleteFailed", "The option template was not deleted")));
    } finally {
      setDeletingId(null);
    }
  };

  const handleToggleActive = async (item: OptionTemplate, isActive: boolean) => {
    setBusyId(item._id);
    replaceItem({ ...item, isActive });
    try {
      const { variant } = await apiClient.put<{ variant: OptionTemplate }>(
        `/api/global-variants/${item._id}`,
        { isActive },
      );
      replaceItem(variant);
    } catch (error) {
      replaceItem(item);
      toast.error(describeApiError(error, tSafe("catalog.options.saveFailed", "The option template was not saved")));
    } finally {
      setBusyId(null);
    }
  };

  const sortedItems = useMemo(
    () => [...items].sort((a, b) => a.position - b.position),
    [items],
  );

  // The list's order is the product form's: a move renumbers the templates
  // and saves the positions that changed.
  const handleReorder = async (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = sortedItems.findIndex((item) => item._id === active.id);
    const newIndex = sortedItems.findIndex((item) => item._id === over.id);
    if (oldIndex < 0 || newIndex < 0) return;
    const moved = arrayMove(sortedItems, oldIndex, newIndex);
    const changed = moved
      .map((item, index) => ({ item, index }))
      .filter(({ item, index }) => item.position !== index);
    setItems(moved.map((item, index) => ({ ...item, position: index })));
    try {
      const saved = await Promise.all(
        changed.map(({ item, index }) =>
          apiClient.put<{ variant: OptionTemplate }>(`/api/global-variants/${item._id}`, { position: index }),
        ),
      );
      // Each save moved its template's version; the next edit pins to the new one.
      for (const { variant } of saved) replaceItem(variant);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("catalog.options.reorderFailed", "The new order was not saved")));
      await load();
    }
  };

  // Reordering while an editor is open would move the card being edited.
  const sortable = canEdit && !creating && editingId === null && sortedItems.length > 1;

  return (
    <PageShell width="form">
      <PageHeader
        title={tSafe("catalog.options.pageTitle", "Variant options")}
        description={tSafe("catalog.options.pageLine", "Set up Size or Colour once, then add it to any product.")}
        info={tSafe(
          "catalog.options.description",
          "Create an option like Size or Colour once, then add it to any product. A product copies the values when you add it, so later edits here don't change it.",
        )}
        primary={
          !creating && canCreate ? (
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                setEditingId(null);
                setCreating(true);
              }}
            >
              <Plus className="size-4" />
              {tSafe("catalog.options.add", "Add option")}
            </Button>
          ) : undefined
        }
      />

      {loading ? (
        <div className="space-y-3">
          <Skeleton className="h-20 w-full rounded-card" />
          <Skeleton className="h-20 w-full rounded-card" />
        </div>
      ) : (
        <div className="space-y-3">
          {sortedItems.length === 0 && !creating ? (
            <EmptyState kind="empty" icon={<Palette />} tone="neutral" size="sm" title={tSafe("catalog.options.empty", "No option templates yet.")} />
          ) : null}

          <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={(event) => void handleReorder(event)}>
            <SortableContext items={sortedItems.map((item) => item._id)} strategy={verticalListSortingStrategy}>
              {sortedItems.map((item) =>
                editingId === item._id ? (
                  <OptionTemplateEditor
                    key={item._id}
                    initial={toDraft(item)}
                    isNew={false}
                    saving={savingId === item._id}
                    deleting={deletingId === item._id}
                    canDelete={canDelete}
                    onSave={(draft) => void handleUpdate(item._id, draft)}
                    onDelete={() => void handleDelete(item)}
                    onCancel={() => setEditingId(null)}
                  />
                ) : (
                  <CollapsedRow
                    key={item._id}
                    item={item}
                    sortable={sortable}
                    busy={busyId === item._id || deletingId === item._id}
                    canEdit={canEdit}
                    canDelete={canDelete}
                    onEdit={() => {
                      setCreating(false);
                      setEditingId(item._id);
                    }}
                    onDelete={() => void handleDelete(item)}
                    onToggleActive={(isActive) => void handleToggleActive(item, isActive)}
                  />
                ),
              )}
            </SortableContext>
          </DndContext>

          {creating && (
            <OptionTemplateEditor
              key="__new__"
              initial={emptyDraft()}
              isNew
              saving={savingId === "__new__"}
              deleting={false}
              canDelete={false}
              onSave={(draft) => void handleCreate(draft)}
              onDelete={() => setCreating(false)}
              onCancel={() => setCreating(false)}
            />
          )}

        </div>
      )}
    </PageShell>
  );
}
