"use client";

import { LayoutGrid } from "@/components/icons/filled/layout-grid";
import { useTranslations } from "next-intl";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { KitchenStation } from "@/lib/restaurant/restaurant-view";
import { stationIcon } from "./ticket-head";

const ALL = "all";
/** Drawn 40 px tall in its track; touched over the track's whole 44 px. */
const TAB = "relative flex-none px-3 text-title-3 after:absolute after:inset-x-0 after:-inset-y-0.5";

/** E-D-6: a station with nothing today shows no count, not a "0". */
const shown = (count: number) => (count > 0 ? count : undefined);

/**
 * Owner, 26 Nov 2026: one station at a time, the kit's segmented tabs, not chips. POS-032: with the station's
 * kind as its icon (the kitchen's chef hat, the bar's glass, packaging's box) and the number of its tickets that are today's.
 */
export function StationTabs({
  stations,
  counts,
  total,
  value,
  onValueChange,
}: {
  stations: readonly Pick<KitchenStation, "id" | "name" | "kind">[];
  counts: ReadonlyMap<string, number>;
  total: number;
  /** The station shown; null: every station. */
  value: string | null;
  onValueChange: (stationId: string | null) => void;
}) {
  const t = useTranslations("restaurant.kitchen");
  return (
    <Tabs value={value ?? ALL} onValueChange={(next) => onValueChange(next === ALL ? null : next)} className="min-w-0">
      <TabsList aria-label={t("stations")} className="h-11 flex-nowrap justify-start overflow-x-auto p-0.5">
        <TabsTrigger value={ALL} icon={LayoutGrid} count={shown(total)} className={TAB} data-kitchen-station={t("allStations")}>
          {t("allStations")}
        </TabsTrigger>
        {stations.map((station) => (
          <TabsTrigger key={station.id} value={station.id} icon={stationIcon(station.kind)} count={shown(counts.get(station.id) ?? 0)} className={TAB} data-kitchen-station={station.name}>
            {station.name}
          </TabsTrigger>
        ))}
      </TabsList>
    </Tabs>
  );
}
