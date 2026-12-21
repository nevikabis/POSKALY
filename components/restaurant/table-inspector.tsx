"use client";

import { useCallback, useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Pencil } from "@/components/icons/i/pencil";
import { RotateCcw } from "@/components/icons/i/rotate-ccw";
import { useTranslations } from "next-intl";
import { IconButton } from "@/components/ui/icon-button";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { cn } from "@/lib/utils";
import { clampPlace, GRID_LIMITS, type Place } from "@/lib/restaurant/floor-layout";
import type { RestaurantFloor, RestaurantTable } from "@/lib/restaurant/restaurant-view";
import type { TableLook } from "./floor-canvas";
import { draftOf, patchTable, sectionOf, syncSectionAfterSave, TableFields, TablePreview, type TableDraft } from "./table-form";

/**
 * L10: the floor plan editor's right panel (320): the table chosen on the plan as a form (a live preview, the name, the seats as a
 * stepper, the shape as option cards, the section), saved with one button; "More options" opens the full dialog (size, turn,
 * floor, on or off). With no table chosen it says what to do.
 *
 * DC-17 (second try): `peek` is the bottom sheet at its peek height on a phone: the live preview and the shape are left out (the plan above shows
 * the table), the name and the seats share a row, and Save (with Reset once there is a change) stands at the end of the heading row, so the name, the
 * seats and Save are all in view with nothing over them (QA round 3: the sticky save bar had lain over the seats at 360x640). The rest (shape, section,
 * More options) is under the grab bar's "More".
 *
 * FLOOR (owner, 26 Nov): every change shows live on the plan's table (`onDraft`, drawn with a dashed ring) and the save bar says
 * "Unsaved changes"; Save commits, Reset or Esc puts the table back as it was saved.
 */
export function TableInspector({
  table,
  floor,
  place,
  peek = false,
  onPlace,
  onMore,
  onSaved,
  onDraft,
}: {
  table: RestaurantTable | null;
  floor: RestaurantFloor;
  /** Where the table sits now (a drag not saved yet included): saved with the change. */
  place: Place | null;
  /** The sheet is at its peek height: a short form with Save beside the title (see above). */
  peek?: boolean;
  /** The Position fields moved the table (WCAG 2.5.7: a way to place a table without dragging); a draft of the layout, saved with "Save layout". */
  onPlace: (place: Place) => void;
  onMore: (table: RestaurantTable) => void;
  onSaved: (tableId: string) => void;
  /** FLOOR: hears the table as the form draws it while it has changes not saved yet; null once saved, reset or let go. */
  onDraft?: (look: TableLook | null) => void;
}) {
  const tf = useFallbackTranslator(useTranslations());
  if (!table) {
    return (
      <p className="rounded-xl border border-dashed border-border-strong px-4 py-6 text-center text-small text-ink-3" data-table-inspector="empty">
        {tf("rtbo.editor.pickTable", "Pick a table on the plan to see it here and change it.")}
      </p>
    );
  }
  // A saved change (or a turn on the plan) starts the form again from what is true now.
  return <InspectorForm key={`${table.id}|${table.name}|${table.seats}|${table.shape}|${place?.rotation ?? table.rotation ?? 0}`} table={table} floor={floor} place={place} peek={peek} onPlace={onPlace} onMore={onMore} onSaved={onSaved} onDraft={onDraft} />;
}

function InspectorForm({
  table,
  floor,
  place,
  peek,
  onPlace,
  onMore,
  onSaved,
  onDraft,
}: {
  table: RestaurantTable;
  floor: RestaurantFloor;
  place: Place | null;
  peek: boolean;
  onPlace: (place: Place) => void;
  onMore: (table: RestaurantTable) => void;
  onSaved: (tableId: string) => void;
  onDraft?: (look: TableLook | null) => void;
}) {
  const t = useTranslations("restaurant.floors");
  const tf = useFallbackTranslator(useTranslations());
  const sections = floor.sections ?? [];
  /** Where the table stands now, a drag or a move not saved yet included. */
  const where: Place = place ?? table;
  const first = draftOf(table, place);
  const firstSection = sectionOf(sections, table.id);
  const [draft, setDraft] = useState<TableDraft>(first);
  const [section, setSection] = useState(firstSection);
  const [busy, setBusy] = useState(false);
  const name = draft.name.trim();
  const dirty = name !== table.name || draft.seats !== first.seats || draft.shape !== first.shape || draft.width !== first.width || draft.height !== first.height || section !== firstSection;
  const complete = name.length > 0 && name.length <= GRID_LIMITS.tableName;
  const reset = useCallback(() => {
    setDraft(first);
    setSection(firstSection);
  }, [first, firstSection]);

  // The plan draws the table as the form says while anything is unsaved, and as saved again after.
  useEffect(() => {
    onDraft?.(dirty ? { id: table.id, name: name || "—", seats: draft.seats, shape: draft.shape, width: draft.width, height: draft.height } : null);
  }, [dirty, draft, name, table.id, onDraft]);
  useEffect(() => () => onDraft?.(null), [onDraft]);

  // Esc puts the table back (not while a dialog is open over the page: Esc closes that).
  useEffect(() => {
    if (!dirty || busy) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || document.querySelector("[role=dialog]")) return;
      reset();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [dirty, busy, reset]);

  async function save() {
    if (busy || !dirty || !complete) return;
    setBusy(true);
    try {
      const saved = await patchTable(table, draft, place);
      // The table is saved from here: a section that fails is said, and the page reloads what was saved either way.
      const partial = sections.length > 0 && section !== firstSection ? await syncSectionAfterSave(sections, saved.id, section) : null;
      if (partial) toast.error(t("table.sectionFailed"));
      onSaved(saved.id);
    } catch (error) {
      toast.error(describeApiError(error, t("table.failed")));
    } finally {
      setBusy(false);
    }
  }

  const saveButton = (
    <Button type="submit" size="lg" disabled={!dirty || !complete || busy} data-inspector-save="">
      {busy ? <Loader2 className="size-4 animate-spin" /> : null}
      {tf("rtbo.editor.saveTable", "Save table")}
    </Button>
  );
  return (
    <form
      className="space-y-4"
      data-table-inspector={table.name}
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <div className="flex items-center justify-between gap-2" data-inspector-title-row="">
        {/* The name gives way to an ellipsis before the seat count does: the count is never cut. */}
        <h2 className="flex min-w-0 items-baseline gap-2 text-body font-semibold text-foreground" title={table.name}>
          <span className="min-w-0 truncate">{table.name}</span>
          <span className="shrink-0 whitespace-nowrap text-caption font-normal text-ink-3">
            {t("seatsShort", { seats: table.seats })}
            {table.isActive ? "" : ` · ${t("off")}`}
          </span>
        </h2>
        {peek ? (
          <div className="flex shrink-0 items-center gap-2">
            {dirty ? (
              <IconButton label={tf("rtbo.editor.reset", "Reset")} size="lg" className="size-11" type="button" variant="quiet" disabled={busy} onClick={reset}>
                <RotateCcw className="size-4" />
              </IconButton>
            ) : null}
            {saveButton}
          </div>
        ) : null}
      </div>
      {peek ? null : <TablePreview draft={draft} />}
      <TableFields draft={draft} onChange={setDraft} disabled={busy} ids="inspector" compact={peek} />
      {peek ? null : (
        <fieldset className="space-y-1.5" data-table-position="">
          <Label asChild>
            <legend>{t("table.position")}</legend>
          </Label>
          <div className="grid grid-cols-2 gap-3">
            {(["x", "y"] as const).map((axis) => (
              <div key={axis} className="space-y-1">
                <Label htmlFor={`inspector-position-${axis}`} className="font-normal text-ink-3">
                  {axis === "x" ? t("table.column") : t("table.row")}
                </Label>
                <NumberInput
                  id={`inspector-position-${axis}`}
                  className="tabular-nums"
                  min={0}
                  max={GRID_LIMITS.place}
                  whenEmpty="keep"
                  normalize={Math.trunc}
                  value={where[axis]}
                  onValueChange={(next) => next !== undefined && onPlace(clampPlace({ ...where, [axis]: next }))}
                  disabled={busy}
                />
              </div>
            ))}
          </div>
        </fieldset>
      )}
      {sections.length > 0 && !peek ? (
        <div className="space-y-1.5">
          <Label htmlFor="inspector-section">{tf("rtbo.editor.section", "Section")}</Label>
          <NativeSelect id="inspector-section" value={section} onChange={(event) => setSection(event.target.value)} disabled={busy}>
            <option value="">{tf("rtbo.editor.noSection", "No section")}</option>
            {sections
              .filter((each) => each.isActive || each.id === section)
              .map((each) => (
                <option key={each.id} value={each.id}>
                  {each.name}
                </option>
              ))}
          </NativeSelect>
        </div>
      ) : null}
      {peek ? null : (
        <div className={cn("flex flex-wrap items-center gap-2", dirty ? "sticky bottom-0 z-10 -mx-1 rounded-control bg-card px-1 py-2" : "")} data-inspector-bar={dirty ? "unsaved" : ""}>
          {dirty ? (
            <span className="flex w-full items-center gap-1.5 text-caption text-ink-2" data-inspector-unsaved="">
              <span aria-hidden className="size-1.5 rounded-full bg-action" />
              {tf("rtbo.editor.unsavedChanges", "Unsaved changes")}
              <span className="text-ink-3">· {tf("rtbo.editor.escToReset", "Esc to reset")}</span>
            </span>
          ) : null}
          {saveButton}
          {dirty ? (
            <Button
              type="button"
              size="lg"
              variant="quiet"
              disabled={busy}
              onClick={reset}
            >
              <RotateCcw className="size-4" />
              {tf("rtbo.editor.reset", "Reset")}
            </Button>
          ) : null}
          <Button type="button" size="lg" variant="secondary" className="ms-auto" onClick={() => onMore(table)} data-edit-table={table.name}>
            <Pencil className="size-4" />
            {tf("rtbo.editor.moreOptions", "More options")}
          </Button>
        </div>
      )}
    </form>
  );
}
