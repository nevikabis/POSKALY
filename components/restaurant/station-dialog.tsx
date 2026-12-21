"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { describeApiError } from "@/lib/api/client";
import { RESTAURANT_LIMITS } from "@/lib/restaurant/restaurant-values";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { CategoryChoice, KitchenStation } from "@/lib/restaurant/restaurant-view";
import {
  categoriesToPick,
  categoryStations,
  createStationBody,
  draftOfStation,
  prints,
  STATION_OUTPUTS,
  stationProblems,
  updateStationBody,
  type PaperWidth,
  type StationDraft,
  type StationOutput,
} from "@/lib/restaurant/station-draft";

/**
 * RST5 (D-330): adding a kitchen station to the branch, or changing one: its name, where its tickets go (its
 * kitchen display, its printer, or both; a printer by the name the ordering till's QZ Tray knows it, with its
 * paper), whether it is the branch's default (which takes every item no station names), and the categories
 * it makes. A category another station makes too is marked: its items then go to both.
 */
export function StationDialog({
  open,
  onOpenChange,
  locationId,
  station,
  stations,
  categories,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locationId: string;
  /** The station to change; null to add one. */
  station: KitchenStation | null;
  /** The branch's stations, for what the others make. */
  stations: readonly KitchenStation[];
  categories: readonly CategoryChoice[];
  onSaved: (station: KitchenStation) => void;
}) {
  const t = useTranslations("restaurant.stations.dialog");
  const tOutput = useTranslations("restaurant.stations.outputs");
  const tProblem = useTranslations("restaurant.stations.problems");
  const tc = useTranslations("common");
  const isFirst = stations.length === 0;
  const [draft, setDraft] = useState<StationDraft>(() => draftOfStation(station, isFirst));
  const [search, setSearch] = useState("");
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(draftOfStation(station, isFirst));
    setSearch("");
    setBusy(false);
    setTried(false);
    setProblem(null);
  }, [open, station, isFirst]);

  const problems = useMemo(() => stationProblems(draft), [draft]);
  const valid = Object.keys(problems).length === 0;
  const shown = (field: keyof typeof problems) => (tried && problems[field] ? tProblem(problems[field]!, { max: RESTAURANT_LIMITS.categoriesPerStation }) : null);
  const others = useMemo(() => categoryStations(stations, station?.id ?? null), [stations, station]);
  const listed = useMemo(() => categoriesToPick(categories, draft.categoryIds, search), [categories, draft.categoryIds, search]);
  const set = (change: Partial<StationDraft>) => setDraft((current) => ({ ...current, ...change }));
  const toggleCategory = (id: string, on: boolean) => set({ categoryIds: on ? [...draft.categoryIds, id] : draft.categoryIds.filter((each) => each !== id) });
  // The branch keeps one default: the default station is not un-defaulted here, another is made the default instead.
  const defaultLocked = station?.isDefault === true || isFirst;

  async function submit() {
    setTried(true);
    if (busy || !valid) return;
    setBusy(true);
    setProblem(null);
    try {
      const saved = station
        ? await restaurantApi.updateStation(station.id, updateStationBody(draft))
        : await restaurantApi.createStation(createStationBody(draft, locationId));
      onOpenChange(false);
      onSaved(saved);
    } catch (error) {
      setBusy(false);
      setProblem(describeApiError(error, t("failed")));
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-station-dialog={station ? "edit" : "add"}>
        <DialogHeader>
          <DialogTitle>{station ? t("editTitle", { name: station.name }) : t("addTitle")}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-5"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="station-name" required>{t("name")}</Label>
            <Input id="station-name" value={draft.name} maxLength={RESTAURANT_LIMITS.stationName} placeholder={t("namePlaceholder")} onChange={(event) => set({ name: event.target.value })} disabled={busy} autoComplete="off" aria-invalid={Boolean(shown("name"))} />
            <FieldProblem text={shown("name")} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="station-output">{t("output")}</Label>
            <NativeSelect id="station-output" value={draft.output} onChange={(event) => set({ output: event.target.value as StationOutput })} disabled={busy}>
              {STATION_OUTPUTS.map((output) => (
                <option key={output} value={output}>
                  {tOutput(output)}
                </option>
              ))}
            </NativeSelect>
          </div>

          {prints(draft.output) ? (
            <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
              <div className="space-y-1.5">
                <Label htmlFor="station-printer" required>{t("printer")}</Label>
                <Input id="station-printer" value={draft.printerName} maxLength={RESTAURANT_LIMITS.printerName} placeholder={t("printerPlaceholder")} onChange={(event) => set({ printerName: event.target.value })} disabled={busy} autoComplete="off" aria-invalid={Boolean(shown("printer"))} />
                <p className="text-caption text-ink-3">{t("printerHint")}</p>
                <FieldProblem text={shown("printer")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="station-paper">{t("paper")}</Label>
                <NativeSelect id="station-paper" value={String(draft.paperWidth)} onChange={(event) => set({ paperWidth: Number(event.target.value) as PaperWidth })} disabled={busy}>
                  <option value="80">80 mm</option>
                  <option value="58">58 mm</option>
                </NativeSelect>
              </div>
            </div>
          ) : null}

          <div className="flex items-start justify-between gap-4 rounded-control border p-3">
            <div>
              <Label htmlFor="station-default">{t("isDefault")}</Label>
              <p className="mt-1 text-caption text-ink-3">{defaultLocked ? t("isDefaultLocked") : t("isDefaultHint")}</p>
              <FieldProblem text={shown("isDefault")} />
            </div>
            <Switch id="station-default" checked={draft.isDefault} onCheckedChange={(value) => set({ isDefault: value })} disabled={busy || defaultLocked} />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{t("categories")}</legend>
            <p className="text-caption text-ink-3">{draft.isDefault ? t("categoriesDefaultHint") : t("categoriesHint")}</p>
            {categories.length > 8 ? (
              <div className="relative">
                <Search className="pointer-events-none absolute start-2.5 top-1/2 size-4 -translate-y-1/2 text-ink-3" />
                <Input type="search" className="ps-8" value={search} placeholder={t("searchCategories")} aria-label={t("searchCategories")} onChange={(event) => setSearch(event.target.value)} />
              </div>
            ) : null}
            <ul className="max-h-56 space-y-1 overflow-y-auto rounded-control border p-2">
              {listed.map((category) => {
                const checked = draft.categoryIds.includes(category.id);
                const elsewhere = others.get(category.id);
                return (
                  <li key={category.id}>
                    <label className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-small hover:bg-subtle">
                      <Checkbox checked={checked} onCheckedChange={(value) => toggleCategory(category.id, value === true)} disabled={busy} />
                      <span className="flex-1 truncate">{category.name}</span>
                      {elsewhere ? <span className="truncate text-caption text-ink-3">{t("alsoAt", { stations: elsewhere.join(", ") })}</span> : null}
                    </label>
                  </li>
                );
              })}
              {listed.length === 0 ? <li className="px-1.5 py-1 text-small text-ink-3">{t("noCategories")}</li> : null}
            </ul>
            <FieldProblem text={shown("categoryIds")} />
          </fieldset>

          {station ? (
            <div className="flex items-start justify-between gap-4 rounded-control border p-3">
              <div>
                <Label htmlFor="station-active">{t("active")}</Label>
                <p className="mt-1 text-caption text-ink-3">{t("activeHint")}</p>
              </div>
              <Switch id="station-active" checked={draft.isActive} onCheckedChange={(value) => set({ isActive: value })} disabled={busy || station.isDefault} />
            </div>
          ) : null}

          {problem ? (
            <p role="alert" className="rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink" data-station-problem="">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={busy}>
              {tc("cancel")}
            </Button>
            <Button type="submit" disabled={busy || (tried && !valid)}>
              {busy ? <Loader2 className="size-4 animate-spin" /> : null}
              {station ? tc("save") : t("add")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FieldProblem({ text }: { text: string | null }) {
  return text ? <p className="text-caption text-status-danger-ink">{text}</p> : null;
}
