"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { defaultSize, freeSpot, GRID_LIMITS, type Place } from "@/lib/restaurant/floor-layout";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { RestaurantFloor, RestaurantTable } from "@/lib/restaurant/restaurant-view";
import type { TableLook } from "./floor-canvas";
import { draftOf, patchTable, sectionOf, syncSectionAfterSave, TableFields, TablePreview, type TableDraft } from "./table-form";

/** A table turns in steps of 45 degrees. */
const ROTATIONS = [0, 45, 90, 135, 180, 225, 270, 315] as const;

/**
 * RST5 (D-330): adding a table to a floor, or changing one: its label (the branch's own), seats, shape and
 * size, the floor it stands on, and whether it is switched on (a switched-off table is not offered at the
 * till; a table is never deleted, since tabs name it). A new table goes to the first free place on the
 * floor, where the person then drags it. A refusal (a label the branch has, the floor full) is said here.
 *
 * FLOOR (owner, 26 Nov): changing a table, every change shows live on the plan behind (`onDraft`) and the footer says
 * "Unsaved changes"; Save commits, Cancel or Esc closes and the table is drawn as saved again.
 */
export function TableDialog({
  open,
  onOpenChange,
  floor,
  floors,
  table,
  suggestedName,
  places,
  place = null,
  onSaved,
  onDraft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The floor shown: a new table's, or the one the table stands on. */
  floor: RestaurantFloor;
  /** The branch's floors, to move a table to. */
  floors: readonly RestaurantFloor[];
  /** The table to change; null to add one. */
  table: RestaurantTable | null;
  suggestedName: string;
  /** Where the floor's tables sit now (the free place is found among them). */
  places: readonly Place[];
  /** Where the table being changed sits now, a drag not saved yet included: saved with the change. */
  place?: Place | null;
  /** Hears the table saved, by id. */
  onSaved: (tableId: string) => void;
  /** FLOOR: hears the table being changed as the form draws it while it has changes not saved yet; null otherwise. */
  onDraft?: (look: TableLook | null) => void;
}) {
  const t = useTranslations("restaurant.floors.table");
  const tGu = useTranslations("glowUp.restaurant");
  const tc = useTranslations("common");
  const tf = useFallbackTranslator(useTranslations());
  const [section, setSection] = useState("");
  const [draft, setDraft] = useState<TableDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setBusy(false);
    setProblem(null);
    setSection(table ? sectionOf(floor.sections ?? [], table.id) : "");
    setDraft(
      table
        ? draftOf(table, place)
        : { name: suggestedName, seats: 4, shape: "square", ...defaultSize("square"), rotation: 0, floorId: floor.id, isActive: true },
    );
  }, [open, table, suggestedName, floor.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const base = table ? draftOf(table, place) : null;
  const dirty = Boolean(
    open &&
      table &&
      draft &&
      base &&
      (draft.name.trim() !== base.name ||
        draft.seats !== base.seats ||
        draft.shape !== base.shape ||
        draft.width !== base.width ||
        draft.height !== base.height ||
        draft.rotation !== base.rotation ||
        draft.floorId !== base.floorId ||
        draft.isActive !== base.isActive ||
        section !== sectionOf(floor.sections ?? [], table.id)),
  );
  const lookName = draft?.name.trim() || "—";
  useEffect(() => {
    onDraft?.(dirty && table && draft ? { id: table.id, name: lookName, seats: draft.seats, shape: draft.shape, width: draft.width, height: draft.height, rotation: draft.rotation } : null);
  }, [dirty, draft, lookName, table, onDraft]);
  useEffect(() => () => onDraft?.(null), [onDraft]);

  if (!draft) return null;
  const set = (change: Partial<TableDraft>) => setDraft((current) => (current ? { ...current, ...change } : current));
  const name = draft.name.trim();
  const complete = name.length > 0 && name.length <= GRID_LIMITS.tableName;

  async function submit() {
    if (busy || !draft || !complete) return;
    setBusy(true);
    setProblem(null);
    try {
      let saved: { id: string };
      if (table) {
        // A drag not saved yet goes with the change, so the table stays where the person put it.
        saved = await patchTable(table, draft, place ?? null);
      } else {
        const spot = freeSpot(places, { width: draft.width, height: draft.height });
        saved = await restaurantApi.createTable({ floorId: floor.id, name, seats: draft.seats, shape: draft.shape, width: draft.width, height: draft.height, rotation: draft.rotation, ...spot });
      }
      // The table exists from here (a retry would add a second one): a section that fails is said, the dialog closes and the
      // page reloads what was saved.
      const partial = (floor.sections ?? []).length > 0 && section !== sectionOf(floor.sections ?? [], saved.id) ? await syncSectionAfterSave(floor.sections ?? [], saved.id, section) : null;
      if (partial) toast.error(t("sectionFailed"));
      onOpenChange(false);
      onSaved(saved.id);
    } catch (error) {
      setBusy(false);
      setProblem(describeApiError(error, t("failed")));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-md" data-table-dialog={table ? "edit" : "add"}>
        <DialogHeader>
          <DialogTitle>{table ? t("editTitle", { name: table.name }) : t("addTitle", { floor: floor.name })}</DialogTitle>
          <DialogDescription>{table ? t("editDescription") : t("addDescription")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <TablePreview draft={draft} />
          <TableFields draft={draft} onChange={setDraft} disabled={busy} ids="table" />
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="table-width">{t("width")}</Label>
              <NumberInput id="table-width" min={1} max={12} whenEmpty="keep" normalize={Math.trunc} value={draft.width} onValueChange={(value) => value !== undefined && set({ width: value })} disabled={busy} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="table-height">{t("height")}</Label>
              <NumberInput id="table-height" min={1} max={12} whenEmpty="keep" normalize={Math.trunc} value={draft.height} onValueChange={(value) => value !== undefined && set({ height: value })} disabled={busy} />
            </div>
            <p className="text-caption text-ink-3 sm:col-span-2">{t("sizeHint")}</p>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="table-rotation">{tGu("rotation")}</Label>
            <NativeSelect id="table-rotation" value={String(draft.rotation)} onChange={(event) => set({ rotation: Number(event.target.value) })} disabled={busy}>
              {ROTATIONS.map((degrees) => (
                <option key={degrees} value={degrees}>
                  {degrees}°
                </option>
              ))}
            </NativeSelect>
          </div>
          {(floor.sections ?? []).length > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="table-section">{tf("rtbo.editor.section", "Section")}</Label>
              <NativeSelect id="table-section" value={section} onChange={(event) => setSection(event.target.value)} disabled={busy}>
                <option value="">{tf("rtbo.editor.noSection", "No section")}</option>
                {(floor.sections ?? []).filter((each) => each.isActive || each.id === section).map((each) => (
                  <option key={each.id} value={each.id}>
                    {each.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          {table ? (
            <>
              {floors.length > 1 ? (
                <div className="space-y-1.5">
                  <Label htmlFor="table-floor">{t("floor")}</Label>
                  <NativeSelect id="table-floor" value={draft.floorId} onChange={(event) => set({ floorId: event.target.value })} disabled={busy}>
                    {floors.map((choice) => (
                      <option key={choice.id} value={choice.id}>
                        {choice.name}
                      </option>
                    ))}
                  </NativeSelect>
                </div>
              ) : null}
              <div className="flex items-start justify-between gap-4 rounded-xl border p-3">
                <div>
                  <Label htmlFor="table-active">{t("active")}</Label>
                  <p className="mt-1 text-caption text-ink-3">{t("activeHint")}</p>
                </div>
                <Switch id="table-active" checked={draft.isActive} onCheckedChange={(value) => set({ isActive: value })} disabled={busy} />
              </div>
            </>
          ) : null}
          {problem ? (
            <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink" data-table-problem="">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            {dirty ? (
              <span className="me-auto inline-flex items-center gap-1.5 self-center text-caption text-ink-2" data-table-dialog-unsaved="">
                <span aria-hidden className="size-1.5 rounded-full bg-action" />
                {tf("rtbo.editor.unsavedChanges", "Unsaved changes")}
              </span>
            ) : null}
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={busy || !complete}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {table ? tc("save") : t("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
