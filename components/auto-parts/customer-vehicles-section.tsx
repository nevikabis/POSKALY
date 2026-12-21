"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { IconTile } from "@/components/common/icon-tile";
import { PagePrimary } from "@/components/common/section-page";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { RowMenu } from "@/components/gym/gym-ui";
import { Calendar } from "@/components/icons/i/calendar";
import { Car } from "@/components/icons/i/car";
import { Truck } from "@/components/icons/i/truck";
import { User } from "@/components/icons/i/user";
import { useShell } from "@/components/shell/shell-provider";
import { PersonAvatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Tabs } from "@/components/ui/tabs";
import { useDebouncedValue } from "@/lib/auto-parts/use-debounced-value";
import type { CustomerVehicle, FleetSummary, VehicleModel } from "@/lib/auto-parts/auto-parts-api";
import { nextServiceOf } from "@/lib/auto-parts/auto-parts-view";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { useDays } from "@/lib/format/use-days";
import type { AutoPartsCan } from "./auto-parts-page";
import { RecordServiceDialog, VehicleFormDialog, VehicleRecordDialog } from "./customer-vehicle-dialogs";

/**
 * BT P Auto Parts (D-777): customers' vehicles: find by registration, VIN, engine number, customer or phone; add or change
 * one (many per customer: registration, VIN/chassis, engine number, model and year, service every km/days); record an
 * odometer reading or a service; the vehicle's history (purchases, returns, jobs, readings, reminders, maintenance).
 * POS-107 3D: a list full width (the vehicles whose service is due first, then all); a row opens the vehicle's record in a
 * dialog; adding and changing are one dialog in three parts (the owner, the vehicle, its service).
 */

type Tab = "due" | "all";
interface DueSoon {
  id: string;
}

export function CustomerVehiclesSection({ can }: { can: AutoPartsCan }) {
  const t = useTranslations("autoParts.customers");
  const days = useDays();
  const fleetsOn = useShell()?.features?.includes("autoparts.fleets") === true;
  const [chosen, setTab] = useState<Tab | null>(null);
  const [word, setWord] = useState("");
  const q = useDebouncedValue(word.trim());
  const list = useAutoPartsRead<{ vehicles: CustomerVehicle[] }>("/customer-vehicles", { q });
  const due = useAutoPartsRead<{ dueSoon: DueSoon[] }>("/reminders");
  const models = useAutoPartsRead<{ models: VehicleModel[] }>("/vehicle-models");
  const fleets = useAutoPartsRead<{ fleets: FleetSummary[] }>("/fleets", { status: "active" }, can.editCustomers && fleetsOn);
  const [form, setForm] = useState<CustomerVehicle | "new" | null>(null);
  const [opened, setOpened] = useState<CustomerVehicle | null>(null);
  const [serving, setServing] = useState<CustomerVehicle | null>(null);

  // Until a tab is chosen, the vehicles whose service is due come first, or all of them when none is.
  const tab: Tab = chosen ?? (due.data && due.data.dueSoon.length === 0 ? "all" : "due");
  const dueIds = new Set((due.data?.dueSoon ?? []).map((row) => row.id));
  const all = list.data?.vehicles ?? null;
  const rows = all && (tab === "due" ? all.filter((row) => dueIds.has(row.id)) : all);
  const failure = list.failure ?? (tab === "due" ? due.failure : null);
  const ready = tab === "due" ? Boolean(rows && due.data) : Boolean(rows);
  const reload = async () => { await Promise.all([list.reload(), due.reload()]); };
  const searching = word.trim() !== "";

  const columns: RecordColumn[] = [
    { key: "vehicle", head: t("heads.vehicle"), icon: Car, width: "minmax(0,1fr)" },
    { key: "owner", head: t("heads.owner"), icon: User, width: "12rem" },
    ...(fleetsOn ? [{ key: "fleet", head: t("heads.fleet"), icon: Truck, width: "9rem" }] : []),
    { key: "next", head: t("heads.next"), icon: Calendar, width: "15rem" },
    { key: "act", head: <span className="sr-only">{t("heads.act")}</span>, width: "11rem" },
  ];
  const nextText = (row: CustomerVehicle) => {
    const next = nextServiceOf(row);
    if (next.kind === "both") return t("nextBoth", { day: days.short(next.day), km: next.km.toLocaleString() });
    if (next.kind === "day") return days.short(next.day);
    if (next.kind === "km") return t("nextKm", { km: next.km.toLocaleString() });
    return "";
  };

  return (
    <section className="space-y-4" data-testid="auto-parts-customer-vehicles">
      <PagePrimary>{can.editCustomers ? <Button onClick={() => setForm("new")}>{t("add")}</Button> : null}</PagePrimary>
      <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="due" count={due.data ? due.data.dueSoon.length : undefined}>{t("tabDue")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="all">{t("tabAll")}</UnderlineTabsTrigger>
        </UnderlineTabsList>
      </Tabs>
      <FiltersBar onClear={searching ? () => setWord("") : undefined}>
        <SearchField label={t("search")} value={word} onChange={setWord} />
      </FiltersBar>
      {failure ? (
        <EmptyState kind="error" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : rows && ready && rows.length === 0 ? (
        searching ? (
          <EmptyState kind="filtered" title={t("noneTitle")} primary={<Button variant="secondary" onClick={() => setWord("")}>{t("clearFilters")}</Button>} />
        ) : tab === "due" ? (
          <EmptyState kind="empty" icon={<Calendar />} title={t("noDueTitle")} description={t("noDueSoon")} secondary={<Button variant="secondary" onClick={() => setTab("all")}>{t("seeAll")}</Button>} />
        ) : (
          <EmptyState kind="empty" icon={<Car />} title={t("emptyTitle")} description={t("emptyText")} primary={can.editCustomers ? <Button onClick={() => setForm("new")}>{t("add")}</Button> : undefined} />
        )
      ) : (
        <RecordList columns={columns} aria-busy={!ready}>
          {rows && ready ? (
            <RecordRows>
              {rows.map((row) => {
                const isDue = dueIds.has(row.id);
                const next = nextText(row);
                const plate = row.registration ?? row.title;
                const model = [row.vehicleModel?.label ?? row.label, row.modelYear].filter(Boolean).join(" · ");
                return (
                  <li key={row.id} className={`${RECORD_ROW} relative`} data-testid="auto-parts-vehicle-row">
                    <RecordLead className="row-span-2 @3xl/records:row-span-1" mark={<IconTile size="sm" icon={<Car />} />}>
                      <button type="button" className="block w-full truncate rounded-field text-start text-body font-semibold text-ink outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset" onClick={() => setOpened(row)}>{plate}</button>
                      {model ? <span className="block truncate text-caption font-normal text-ink-3">{model}</span> : null}
                      <RecordFold className="line-clamp-2 text-caption font-normal text-ink-2">
                        {[row.customer.name, next ? t("nextShort", { when: next }) : ""].filter(Boolean).join(" · ")}
                      </RecordFold>
                    </RecordLead>
                    <RecordCell className="gap-2 text-body text-ink">
                      <PersonAvatar name={row.customer.name} id={row.customer.id} />
                      <span className="truncate">{row.customer.name}</span>
                    </RecordCell>
                    {fleetsOn ? (
                      <RecordCell className="flex-col items-start justify-center gap-0 text-body text-ink-2">
                        <span className="w-full truncate">{row.fleet?.name}</span>
                        {row.fleetUnitNo ? <span className="w-full truncate text-caption text-ink-3">{t("unitNo", { number: row.fleetUnitNo })}</span> : null}
                      </RecordCell>
                    ) : null}
                    <RecordCell className={isDue ? "text-status-warning-ink" : "text-ink"}>
                      <span className="truncate">{next}</span>
                    </RecordCell>
                    <RecordEnd className="relative row-span-1 self-end @3xl/records:justify-end">
                      {can.editCustomers ? (
                        <>
                          <Button size="sm" variant="secondary" className="max-sm:hidden" onClick={() => setServing(row)}>{t("recordService")}</Button>
                          <RowMenu label={t("actionsFor", { name: plate })} actions={[{ label: t("recordService"), onSelect: () => setServing(row) }, { label: t("edit"), onSelect: () => setForm(row) }]} />
                        </>
                      ) : null}
                    </RecordEnd>
                  </li>
                );
              })}
            </RecordRows>
          ) : <RecordLoading rows={6} face />}
        </RecordList>
      )}
      {form ? <VehicleFormDialog vehicle={form === "new" ? null : form} models={models.data?.models ?? []} fleets={fleets.data?.fleets ?? []} fleetsOn={fleetsOn} onClose={() => setForm(null)} onSaved={() => { setForm(null); void reload(); }} /> : null}
      {opened ? <VehicleRecordDialog vehicle={opened} can={can} onClose={() => setOpened(null)} onChanged={() => void reload()} onEdit={() => { setForm(opened); setOpened(null); }} /> : null}
      {serving ? <RecordServiceDialog vehicle={serving} onClose={() => setServing(null)} onSaved={() => { setServing(null); void reload(); }} /> : null}
    </section>
  );
}
