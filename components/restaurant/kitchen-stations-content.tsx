"use client";

import { useCallback, useMemo, useState } from "react";
import { ChefHat } from "@/components/icons/i/chef-hat";
import { Monitor } from "@/components/icons/i/monitor";
import { Pencil } from "@/components/icons/i/pencil";
import { Plus } from "@/components/icons/i/plus";
import { Printer } from "@/components/icons/i/printer";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { PageShell } from "@/components/common/page-shell";
import { IconTile } from "@/components/common/icon-tile";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { IconButton } from "@/components/ui/icon-button";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { restaurantApi } from "@/lib/restaurant/restaurant-client";
import type { BranchChoice, KitchenSetup, KitchenStation, StationsReads } from "@/lib/restaurant/restaurant-view";
import { prints, unroutedCategories } from "@/lib/restaurant/station-draft";
import { cn } from "@/lib/utils";
import { NeverToKitchenCard } from "./never-to-kitchen-card";
import { PrintTillCard } from "./print-till-card";
import { NoBranch, RestaurantPageHeader } from "./restaurant-page-header";
import { StationDialog } from "./station-dialog";

/**
 * RST5 (D-330): Restaurant → Kitchen stations (`/restaurant/stations`): a branch's stations ("Kitchen",
 * "Bar"), where each sends its tickets (its kitchen display, a printer, or both) and the categories it makes.
 * An item whose category no station names goes to the branch's default station: the page lists those
 * categories, so nothing lands somewhere unexpected. Stations are switched off, never deleted (tickets name
 * them); the default stays on. RST10 (D-348): a "Never to the kitchen" card beside them keeps categories out of the
 * kitchen altogether (Settings → Restaurant's list): their items go to no station, so they are not in that note.
 * CG-KP (D-473): a "Printing till" card chooses the register whose till prints the tickets no till printed at the branch.
 */
export function KitchenStationsContent({ branches, branch, reads }: { branches: readonly BranchChoice[]; branch: BranchChoice | null; reads: StationsReads | null }) {
  const t = useTranslations("restaurant.stations");
  const tOutput = useTranslations("restaurant.stations.outputs");
  const [setup, setSetup] = useState<KitchenSetup | null>(reads?.setup ?? null);
  const [dialog, setDialog] = useState<{ station: KitchenStation | null } | null>(null);
  const categories = useMemo(() => reads?.categories ?? [], [reads]);
  const nameOf = useMemo(() => new Map(categories.map((category) => [category.id, category.name])), [categories]);
  const stations = useMemo(() => setup?.stations ?? [], [setup]);
  // RST10: the categories kept from the kitchen (null: the person's role cannot read them).
  const [never, setNever] = useState<string[] | null>(reads?.neverToKitchen ?? null);
  // The Restaurant section's fingerprint: both cards save that one section, so each save hands the next its new one.
  const [settingsVersion, setSettingsVersion] = useState<string | null>(reads?.settingsVersion ?? null);
  const unrouted = useMemo(() => unroutedCategories(stations, categories, never ?? []), [stations, categories, never]);
  const defaultStation = stations.find((station) => station.isDefault && station.isActive);

  const reload = useCallback(async () => {
    if (!branch) return;
    try {
      setSetup(await restaurantApi.kitchenSetup(branch.id));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [branch, t]);

  const header = (
    <RestaurantPageHeader
      title={t("title")}
      description={t("description")}
      branches={branches}
      branch={branch}
      primary={
        setup ? (
          <Button type="button" onClick={() => setDialog({ station: null })} data-add-station="">
            <Plus className="size-4" />
            {t("add")}
          </Button>
        ) : null
      }
    />
  );

  if (!branch) {
    return (
      <PageShell width="form">
        {header}
        <NoBranch choose={branches.length > 1} />
      </PageShell>
    );
  }

  return (
    <PageShell width="form" data-kitchen-stations={branch.id}>
      {header}
      {setup && stations.length === 0 ? (
        <Card>
          <EmptyState kind="empty" icon={<ChefHat />} title={t("empty")} />
        </Card>
      ) : null}

      <div className="grid gap-4 md:grid-cols-2">
        {stations.map((station) => (
          <Card key={station.id} className={cn("gap-3 py-4", station.isActive ? null : "opacity-70")} data-station={station.name}>
            <CardContent className="space-y-3 px-4">
              <div className="flex items-start gap-3">
                <IconTile icon={prints(station.output) ? <Printer /> : <Monitor />} size="sm" />
                <div className="min-w-0 flex-1 space-y-1">
                  <h2 className="flex flex-wrap items-center gap-2 text-body font-medium text-ink">
                    <span className="truncate">{station.name}</span>
                    {station.isDefault ? <Badge variant="info">{t("default")}</Badge> : null}
                    {station.isActive ? null : <Badge variant="neutral">{t("off")}</Badge>}
                  </h2>
                  <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-caption text-ink-3">
                    <span className="inline-flex items-center gap-1">{tOutput(station.output)}</span>
                    {station.printer ? <span className="truncate">{t("printerName", { name: station.printer.name, width: station.printer.paperWidth ?? 80 })}</span> : null}
                  </p>
                </div>
                <IconButton label={t("edit", { name: station.name })} onClick={() => setDialog({ station })}>
                  <Pencil />
                </IconButton>
              </div>
              <ul className="flex flex-wrap gap-1.5">
                {station.categoryIds.map((id) => (
                  <li key={id}>
                    <Badge variant="chip">{nameOf.get(id) ?? t("unknownCategory")}</Badge>
                  </li>
                ))}
                {station.categoryIds.length === 0 ? <li className="text-caption text-ink-3">{station.isDefault ? t("takesTheRest") : t("noCategories")}</li> : null}
              </ul>
            </CardContent>
          </Card>
        ))}
      </div>

      {stations.length > 0 && unrouted.length > 0 ? (
        <p className="text-small text-ink-2" data-unrouted="">
          {defaultStation
            ? t("unrouted", { station: defaultStation.name, categories: unrouted.map((category) => category.name).join(", ") })
            : t("unroutedNoDefault", { categories: unrouted.map((category) => category.name).join(", ") })}
        </p>
      ) : null}

      {reads ? <NeverToKitchenCard
          categories={categories}
          initial={never}
          version={settingsVersion}
          onSaved={(ids, version) => {
            setNever(ids);
            setSettingsVersion(version);
          }}
        /> : null}

      {/* CG-KP (D-473): only where a station prints: the till that prints what no till printed. */}
      {reads && stations.some((each) => each.isActive && prints(each.output)) ? (
        <PrintTillCard
          key={branch.id}
          branchId={branch.id}
          registers={reads.registers}
          initial={reads.printTills}
          version={settingsVersion}
          onSaved={(_tills, version) => setSettingsVersion(version)}
        />
      ) : null}

      <StationDialog
        open={dialog !== null}
        onOpenChange={(open) => !open && setDialog(null)}
        locationId={branch.id}
        station={dialog?.station ?? null}
        stations={stations}
        categories={categories}
        onSaved={() => void reload()}
      />
    </PageShell>
  );
}
