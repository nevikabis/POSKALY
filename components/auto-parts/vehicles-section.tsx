"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { IconTile } from "@/components/common/icon-tile";
import { PagePrimary } from "@/components/common/section-page";
import { RECORD_ROW, RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { RowMenu } from "@/components/gym/gym-ui";
import { Car } from "@/components/icons/i/car";
import { Fuel } from "@/components/icons/i/fuel";
import { Gauge } from "@/components/icons/i/gauge";
import { Tag } from "@/components/icons/i/tag";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { useDebouncedValue } from "@/lib/auto-parts/use-debounced-value";
import { useOpenByAddress } from "@/hooks/use-open-by-address";
import { describeApiError } from "@/lib/api/client";
import { apPost, type VehicleModel } from "@/lib/auto-parts/auto-parts-api";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { blankModel, draftOfModel, makesOf, type ModelDraft } from "@/lib/auto-parts/vehicle-model-form";
import type { AutoPartsCan } from "./auto-parts-page";
import { FitmentPanel } from "./fitment-panel";
import { VehicleModelDialog } from "./vehicle-model-dialog";

/**
 * BT P Auto Parts (D-777): the vehicle master (type, make, model, years, engine, cc, fuel) and a part's fitment (the vehicles it fits,
 * each checked or not, saved whole) with its core deposit (per unit, days to return).
 * POS-107 3C (design 4.8): two tabs, By vehicle (a list; Add and Change are one dialog whose type must be chosen) and By part.
 */

type Tab = "vehicle" | "part";

export function VehiclesSection({ can, cores }: { can: AutoPartsCan; cores: boolean }) {
  const t = useTranslations("autoParts.vehicles");
  const { confirm } = useConfirmation();
  const [tab, setTab] = useState<Tab>("vehicle");
  const [word, setWord] = useState("");
  const q = useDebouncedValue(word.trim());
  const list = useAutoPartsRead<{ models: VehicleModel[] }>("/vehicle-models", { q });
  const every = useAutoPartsRead<{ models: VehicleModel[] }>("/vehicle-models");
  const [draft, setDraft] = useState<ModelDraft | null>(null);
  const rows = list.data?.models ?? null;
  const searching = word.trim() !== "";
  const reload = async () => { await Promise.all([list.reload(), every.reload()]); };

  useOpenByAddress(() => { setTab("vehicle"); setDraft(blankModel()); }, can.editCatalogue);

  const archive = async (row: VehicleModel) => {
    const name = `${row.make} ${row.model}`;
    const accepted = await confirm({ title: t("archiveTitle", { name }), description: t("archiveText"), confirmText: t("archive"), cancelText: t("cancel") });
    if (!accepted) return;
    try {
      await apPost(`/vehicle-models/${row.id}/status`, { status: "archived" });
      toast.success(t("archivedToast", { name }));
      await reload();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    }
  };

  const columns: RecordColumn[] = [
    { key: "vehicle", head: t("heads.vehicle"), icon: Car, width: "minmax(0,1fr)" },
    { key: "type", head: t("type"), icon: Tag, width: "9rem" },
    { key: "engine", head: t("engine"), icon: Gauge, width: "14rem" },
    { key: "fuel", head: t("fuel"), icon: Fuel, width: "7rem" },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "4.5rem" },
  ];
  const years = (row: VehicleModel) => (row.yearTo ? t("years", { from: row.yearFrom, to: row.yearTo }) : t("yearsSince", { from: row.yearFrom }));
  const engine = (row: VehicleModel) => [row.engine, row.engineCc ? t("ccShown", { cc: row.engineCc }) : ""].filter(Boolean).join(" · ");

  return (
    <section className="space-y-4" data-testid="auto-parts-vehicle-master">
      {tab === "vehicle" ? <PagePrimary>{can.editCatalogue ? <Button onClick={() => setDraft(blankModel())}>{t("add")}</Button> : null}</PagePrimary> : null}
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="vehicle">{t("tabVehicle")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="part">{t("tabPart")}</UnderlineTabsTrigger>
        </UnderlineTabsList>
        <TabsContent value="vehicle" className="mt-4 space-y-4">
          <FiltersBar onClear={searching ? () => setWord("") : undefined} end={rows && !list.failure && rows.length > 0 ? t("count", { count: rows.length }) : null}>
            <SearchField label={t("search")} value={word} onChange={setWord} />
          </FiltersBar>
          {list.failure ? (
            <EmptyState kind="error" title={t("loadFailed")} failure={list.failure} onRetry={() => void list.reload()} retryLabel={t("retry")} />
          ) : rows && rows.length === 0 ? (
            searching ? (
              <EmptyState kind="filtered" title={t("noneTitle")} primary={<Button variant="secondary" onClick={() => setWord("")}>{t("clearFilters")}</Button>} />
            ) : (
              <EmptyState kind="empty" icon={<Car />} title={t("emptyTitle")} description={t("emptyText")} />
            )
          ) : (
            <RecordList columns={columns} aria-busy={!rows}>
              {rows ? (
                <RecordRows>
                  {rows.map((row) => (
                    <li key={row.id} className={RECORD_ROW} data-testid="auto-parts-vehicle-model-row">
                      <RecordLead className="row-span-2 @3xl/records:row-span-1" mark={<IconTile size="sm" icon={<Car />} />}>
                        <span className="block truncate text-body font-semibold text-ink">{`${row.make} ${row.model}`}</span>
                        <span className="block truncate text-caption font-normal text-ink-3">{years(row)}</span>
                        <RecordFold className="truncate text-caption">{[t(`types.${row.vehicleType}`), engine(row)].filter(Boolean).join(" · ")}</RecordFold>
                      </RecordLead>
                      <RecordCell className="text-body text-ink-2"><span className="truncate">{t(`types.${row.vehicleType}`)}</span></RecordCell>
                      <RecordCell className="text-body text-ink-2"><span className="truncate">{engine(row)}</span></RecordCell>
                      <RecordCell className="text-body text-ink-2"><span className="truncate">{row.fuel ? t(`fuels.${row.fuel}`) : ""}</span></RecordCell>
                      <RecordEnd className="row-span-1 self-center @3xl/records:justify-end">
                        {can.editCatalogue ? <RowMenu label={t("actionsFor", { name: `${row.make} ${row.model}` })} actions={[{ label: t("edit"), onSelect: () => setDraft(draftOfModel(row)) }, { label: t("archive"), destructive: true, onSelect: () => void archive(row) }]} /> : null}
                      </RecordEnd>
                    </li>
                  ))}
                </RecordRows>
              ) : <RecordLoading rows={6} face />}
            </RecordList>
          )}
        </TabsContent>
        <TabsContent value="part" className="mt-4">
          <FitmentPanel can={can} models={every.data?.models ?? []} cores={cores} />
        </TabsContent>
      </Tabs>
      {draft ? <VehicleModelDialog start={draft} makes={makesOf(every.data?.models ?? [])} onClose={() => setDraft(null)} onSaved={() => { setDraft(null); void reload(); }} /> : null}
    </section>
  );
}
