"use client";

import type { ReactNode } from "react";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { useTranslations } from "next-intl";
import { IconButton } from "@/components/ui/icon-button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { defaultSize, GRID_LIMITS, TABLE_SHAPES, type Place, type TableShape } from "@/lib/restaurant/floor-layout";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { RestaurantFloor, RestaurantTable } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { CELL } from "./floor-canvas";
import { FloorTableCard } from "./floor-table-card";

/**
 * L10 (the owner, 26 Nov: "improve the table edit"): the table's form, one look in the double-click dialog and in the editor's
 * inspector panel. A live preview of the table at the top (the shared card in editor mode), then the name, the seats as a
 * stepper, the shape as three option cards with a tiny drawing each (round, square, long) and the section. Colour is the
 * ring of the chosen shape and nothing else.
 */

export type FloorSection = NonNullable<RestaurantFloor["sections"]>[number];

export interface TableDraft {
  name: string;
  seats: number;
  shape: TableShape;
  width: number;
  height: number;
  /** Degrees, 0–315 in steps of 45. */
  rotation: number;
  floorId: string;
  isActive: boolean;
}

/** What a saved table looks like as a draft; `place` carries a drag not saved yet (its turn too). */
export function draftOf(table: RestaurantTable, place?: Place | null): TableDraft {
  return { name: table.name, seats: table.seats, shape: table.shape, width: table.width, height: table.height, rotation: place?.rotation ?? table.rotation ?? 0, floorId: table.floorId, isActive: table.isActive };
}

/** A new shape takes its own default size while the table still has the old shape's default; a size the person set is kept. */
export function withShape(draft: TableDraft, shape: TableShape): TableDraft {
  const old = defaultSize(draft.shape);
  const keep = draft.width !== old.width || draft.height !== old.height;
  return { ...draft, shape, ...(keep ? {} : defaultSize(shape)) };
}

/** The section a table stands in, by id ("" for none). */
export function sectionOf(sections: readonly FloorSection[], tableId: string): string {
  return sections.find((section) => section.isActive && section.tableIds.includes(tableId))?.id ?? sections.find((section) => section.tableIds.includes(tableId))?.id ?? "";
}

/** Saves a table's change (`PATCH /api/restaurant/tables/:id`); a drag not saved yet goes with it, so the table stays where it was put. */
export async function patchTable(table: RestaurantTable, draft: TableDraft, place: Place | null): Promise<{ id: string }> {
  const at = place ?? table;
  return restaurantApi.updateTable(table.id, {
    name: draft.name.trim(),
    seats: draft.seats,
    shape: draft.shape,
    width: draft.width,
    height: draft.height,
    rotation: draft.rotation,
    isActive: draft.isActive,
    x: at.x,
    y: at.y,
    ...(draft.floorId !== table.floorId ? { floorId: draft.floorId } : {}),
  });
}

/** Puts a table in one section (or none): a table is in one section at most, so it leaves the others. */
export async function syncSection(sections: readonly FloorSection[], tableId: string, to: string): Promise<void> {
  for (const section of sections) {
    const has = section.tableIds.includes(tableId);
    if (section.id === to && !has) {
      await restaurantApi.updateSection(section.id, { tableIds: [...new Set([...section.tableIds, tableId])] });
    } else if (section.id !== to && has) {
      await restaurantApi.updateSection(section.id, { tableIds: section.tableIds.filter((id) => id !== tableId) });
    }
  }
}

/**
 * The section step of a save, after the table itself was saved (`patchTable`, or the create): a table is saved by one call
 * and its section by others, so the second can fail with the first done. Resolves null when the section is as asked, or the
 * error when it is not, so the caller reloads what was saved and says which part failed instead of calling it all failed.
 */
export async function syncSectionAfterSave(sections: readonly FloorSection[], tableId: string, to: string): Promise<{ error: unknown } | null> {
  try {
    await syncSection(sections, tableId, to);
    return null;
  } catch (error) {
    return { error };
  }
}

/** The table as the floor will draw it, in a quiet well: its shape, seat marks, name and seats. */
export function TablePreview({ draft, className }: { draft: Pick<TableDraft, "name" | "seats" | "shape" | "width" | "height" | "rotation">; className?: string }) {
  const full = Math.max(draft.width, draft.height) * CELL;
  const scale = Math.min(1.4, 112 / Math.max(1, full));
  const width = Math.round(draft.width * CELL * scale);
  const height = Math.round(draft.height * CELL * scale);
  return (
    <div className={cn("flex items-center justify-center rounded-xl border border-border bg-subtle px-4 py-7", className)} data-table-preview="">
      <div className="relative" style={{ width, height }}>
        <FloorTableCard mode="editor" name={draft.name.trim() || "—"} seats={draft.seats} shape={draft.shape} width={width} height={height} rotation={draft.rotation} />
      </div>
    </div>
  );
}

/** Seats as a stepper: − 4 +, the number typeable. */
export function SeatsStepper({ id, value, onChange, disabled }: { id: string; value: number; onChange: (value: number) => void; disabled?: boolean }) {
  const tf = useFallbackTranslator(useTranslations());
  const step = (by: number) => onChange(Math.max(1, Math.min(GRID_LIMITS.seats, value + by)));
  return (
    <div className="inline-flex items-center gap-1.5">
      <IconButton label={tf("rtbo.editor.fewerSeats", "Fewer seats")} variant="secondary" size="md" type="button" disabled={disabled || value <= 1} onClick={() => step(-1)} data-seats-step="down">
        <Minus className="size-4" />
      </IconButton>
      <NumberInput id={id} className="w-16 text-center tabular-nums" min={1} max={GRID_LIMITS.seats} whenEmpty="keep" normalize={Math.trunc} value={value} onValueChange={(next) => next !== undefined && onChange(next)} disabled={disabled} />
      <IconButton label={tf("rtbo.editor.moreSeats", "More seats")} variant="secondary" size="md" type="button" disabled={disabled || value >= GRID_LIMITS.seats} onClick={() => step(1)} data-seats-step="up">
        <Plus className="size-4" />
      </IconButton>
    </div>
  );
}

/** The three shapes as option cards, each with a tiny drawing; the chosen one wears the 2px ring. */
export function ShapeCards({ value, onChange, disabled }: { value: TableShape; onChange: (shape: TableShape) => void; disabled?: boolean }) {
  const tShape = useTranslations("restaurant.floors.shapes");
  const drawing = (shape: TableShape): ReactNode => (
    <svg viewBox="0 0 40 28" className="h-7 w-10 fill-muted stroke-ink-3" strokeWidth={1.5} aria-hidden>
      {shape === "round" ? <circle cx="20" cy="14" r="10" /> : shape === "square" ? <rect x="10" y="4" width="20" height="20" rx="4" /> : <rect x="3" y="7" width="34" height="14" rx="4" />}
    </svg>
  );
  return (
    <div role="radiogroup" className="grid grid-cols-3 gap-2" data-table-shapes="">
      {TABLE_SHAPES.map((shape) => {
        const on = shape === value;
        return (
          <button
            key={shape}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            onClick={() => onChange(shape)}
            className={cn(
              "flex flex-col items-center gap-1.5 rounded-xl border bg-card px-2 py-2.5 text-caption font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft disabled:opacity-50",
              on ? "border-foreground text-foreground ring-2 ring-ring" : "border-border-strong text-ink-2 hover:bg-muted",
            )}
            data-table-shape={shape}
          >
            {drawing(shape)}
            {tShape(shape)}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The name, seats and shape of a table: the part of the form both places share. `ids` keeps the labels unique on one page.
 * `compact` (the floor editor's bottom sheet at its peek, QA round 3): the name and the seats side by side in one row and no shape,
 * so the two main fields fit a short sheet beside its Save.
 */
export function TableFields({ draft, onChange, disabled, ids, compact = false }: { draft: TableDraft; onChange: (change: TableDraft) => void; disabled?: boolean; ids: string; compact?: boolean }) {
  const t = useTranslations("restaurant.floors.table");
  return (
    <div className={compact ? "grid grid-cols-[minmax(0,1fr)_auto] items-end gap-3" : "space-y-4"}>
      <div className="min-w-0 space-y-1.5">
        <Label htmlFor={`${ids}-name`} required>{t("name")}</Label>
        <Input id={`${ids}-name`} value={draft.name} maxLength={GRID_LIMITS.tableName} onChange={(event) => onChange({ ...draft, name: event.target.value })} disabled={disabled} autoComplete="off" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${ids}-seats`}>{t("seats")}</Label>
        <SeatsStepper id={`${ids}-seats`} value={draft.seats} onChange={(seats) => onChange({ ...draft, seats })} disabled={disabled} />
      </div>
      {compact ? null : (
        <div className="space-y-1.5">
          <Label>{t("shape")}</Label>
          <ShapeCards value={draft.shape} onChange={(shape) => onChange(withShape(draft, shape))} disabled={disabled} />
        </div>
      )}
    </div>
  );
}
