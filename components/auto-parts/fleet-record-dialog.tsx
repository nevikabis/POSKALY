"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { DialogFoot, DialogProblem, UnitInput } from "@/components/gym/gym-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { TradeTermsLine } from "@/components/hardware/trade-terms-line"; // BT HP2 (D-750)
import { describeApiError } from "@/lib/api/client";
import { apPost, num, type FleetDetail, type FleetSummary } from "@/lib/auto-parts/auto-parts-api";
import { monthEnd, monthsBack } from "@/lib/auto-parts/auto-parts-view";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { useDays } from "@/lib/format/use-days";
import { useMoney } from "@/lib/format/use-money";
import { useShopToday } from "@/lib/format/use-shop-today";
import { useCurrency } from "@/providers/currency-provider";
import type { AutoPartsCan } from "./auto-parts-page";

/** POS-107 3D: a fleet's record in a dialog: its vehicles, its maintenance plans (and what is due) and what it cost in a month. */

type Tab = "vehicles" | "plans" | "cost";
type Row = FleetDetail["schedule"][number];
interface CostRow { customerVehicleId: string; vehicle: string; partsAmount: string; returnsAmount: string; maintenanceCost: string; total: string; lines: number; tasks: number }

const digits = (value: string) => value.replace(/\D/g, "");
const stateVariant = (state: Row["state"]) => (state === "overdue" ? "warning" : state === "soon" ? "info" : "success");

export function FleetRecordDialog({ fleet, can, onClose, onChanged }: { fleet: FleetSummary; can: AutoPartsCan; onClose: () => void; onChanged: () => void }) {
  const t = useTranslations("autoParts.fleets");
  const [tab, setTab] = useState<Tab>("vehicles");
  const detail = useAutoPartsRead<FleetDetail>(`/fleets/${fleet.id}`);
  const [planning, setPlanning] = useState(false);
  const [doing, setDoing] = useState<Row | null>(null);
  const data = detail.data;
  const overdue = data?.schedule.filter((row) => row.state === "overdue").length ?? 0;

  const changed = () => { void detail.reload(); onChanged(); };

  return (
    <FormDialog
      testId="auto-parts-fleet-detail"
      title={fleet.name}
      description={[fleet.customer.name, t("vehicles", { count: data?.vehicles.length ?? fleet.vehicleCount })].join(" · ")}
      loading={!data && !detail.failure}
      onClose={onClose}
      foot={<Button type="button" variant="secondary" onClick={onClose}>{t("close")}</Button>}
    >
      {detail.failure ? (
        <EmptyState kind="error" variant="inline" title={t("loadFailed")} failure={detail.failure} onRetry={() => void detail.reload()} retryLabel={t("retry")} />
      ) : data ? (
        <Tabs value={tab} onValueChange={(value) => setTab(value as Tab)} className="py-3">
          {data.trade ? <div className="pb-3"><TradeTermsLine trade={data.trade} /></div> : null}
          <UnderlineTabsList>
            <UnderlineTabsTrigger value="vehicles" count={data.vehicles.length}>{t("tabVehicles")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="plans" count={overdue || undefined}>{t("tabPlans")}</UnderlineTabsTrigger>
            <UnderlineTabsTrigger value="cost">{t("tabCost")}</UnderlineTabsTrigger>
          </UnderlineTabsList>
          <TabsContent value="vehicles" className="pt-3">
            {data.vehicles.length === 0 ? (
              <EmptyState kind="empty" variant="inline" title={t("noVehiclesTitle")} description={t("noVehiclesText")} />
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border">
                {data.vehicles.map((vehicle) => <VehicleLine key={vehicle.id} vehicle={vehicle} />)}
              </ul>
            )}
          </TabsContent>
          <TabsContent value="plans" className="space-y-3 pt-3">
            {can.editCustomers ? <div className="flex justify-end"><Button type="button" variant="secondary" size="sm" onClick={() => setPlanning(true)}>{t("addPlan")}</Button></div> : null}
            {data.schedule.length === 0 ? (
              <EmptyState kind="empty" variant="inline" title={t("noPlansTitle")} description={t("noPlansText")} />
            ) : (
              <ul className="divide-y divide-border rounded-card border border-border" data-testid="auto-parts-fleet-schedule">
                {data.schedule.map((row) => <ScheduleLine key={`${row.planId}-${row.customerVehicleId}`} row={row} canDo={can.editCustomers} onDone={() => setDoing(row)} />)}
              </ul>
            )}
          </TabsContent>
          <TabsContent value="cost" className="pt-3">
            <CostTab fleetId={fleet.id} />
          </TabsContent>
        </Tabs>
      ) : null}
      {planning && data ? <AddPlanDialog fleetId={fleet.id} vehicles={data.vehicles} onClose={() => setPlanning(false)} onSaved={() => { setPlanning(false); changed(); }} /> : null}
      {doing ? <DoneDialog row={doing} onClose={() => setDoing(null)} onSaved={() => { setDoing(null); changed(); }} /> : null}
    </FormDialog>
  );
}

function VehicleLine({ vehicle }: { vehicle: FleetDetail["vehicles"][number] }) {
  const t = useTranslations("autoParts.fleets");
  const days = useDays();
  return (
    <li className="flex items-center justify-between gap-3 px-3 py-2.5">
      <span className="min-w-0">
        <span className="block truncate text-body font-semibold text-ink">{vehicle.registration ?? vehicle.title}</span>
        <span className="block truncate text-caption text-ink-3">{[vehicle.registration ? vehicle.title : null, vehicle.fleetUnitNo ? t("unitNo", { number: vehicle.fleetUnitNo }) : null].filter(Boolean).join(" · ")}</span>
      </span>
      {vehicle.lastOdometerKm !== null ? (
        <span className="shrink-0 text-end">
          <span className="block text-body tabular-nums text-ink">{t("kmValue", { km: vehicle.lastOdometerKm.toLocaleString() })}</span>
          {vehicle.lastOdometerOn ? <span className="block text-caption text-ink-3">{days.short(vehicle.lastOdometerOn)}</span> : null}
        </span>
      ) : null}
    </li>
  );
}

function ScheduleLine({ row, canDo, onDone }: { row: Row; canDo: boolean; onDone: () => void }) {
  const t = useTranslations("autoParts.fleets");
  const days = useDays();
  const due = [row.nextDueOn ? days.short(row.nextDueOn) : null, row.nextDueKm ? t("kmValue", { km: row.nextDueKm.toLocaleString() }) : null].filter(Boolean).join(` ${t("or")} `);
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2.5">
      <span className="min-w-0 flex-1">
        <span className="block truncate text-body font-semibold text-ink">{row.task}</span>
        <span className="block truncate text-caption text-ink-3">{[row.vehicle, due ? t("dueNext", { when: due }) : null].filter(Boolean).join(" · ")}</span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <Badge variant={stateVariant(row.state)} dot>{t(`states.${row.state}`)}</Badge>
        {canDo ? <Button type="button" size="sm" variant="secondary" onClick={onDone}>{t("markDone")}</Button> : null}
      </span>
    </li>
  );
}

/** What the fleet cost in a month, vehicle by vehicle. */
function CostTab({ fleetId }: { fleetId: string }) {
  const t = useTranslations("autoParts.fleets");
  const money = useMoney();
  const today = useShopToday();
  const months = monthsBack(today, 12);
  const format = useFormatter();
  const [month, setMonth] = useState(months[0]!);
  const { data, failure, reload } = useAutoPartsRead<{ rows: CostRow[]; total: string }>(`/fleets/${fleetId}/cost`, { fromDay: month, toDay: monthEnd(month) });
  const columns: RecordColumn[] = [
    { key: "vehicle", head: t("vehicle"), width: "minmax(0,1fr)" },
    { key: "parts", head: t("parts"), width: "6.5rem", end: true },
    { key: "returns", head: t("returns"), width: "6.5rem", end: true },
    { key: "maintenance", head: t("maintenance"), width: "7.5rem", end: true },
    { key: "total", head: t("total"), width: "6.5rem", end: true },
  ];
  const monthName = (first: string) => format.dateTime(new Date(`${first}T00:00:00Z`), { month: "long", year: "numeric", timeZone: "UTC" });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="w-44">
          <NativeSelect aria-label={t("month")} value={month} onChange={(event) => setMonth(event.target.value)}>
            {months.map((first) => <option key={first} value={first}>{monthName(first)}</option>)}
          </NativeSelect>
        </div>
        {data && Number(data.total) > 0 ? <StatStrip><StatStripCell label={t("costOf")} value={money(data.total)} /></StatStrip> : null}
      </div>
      {failure ? (
        <EmptyState kind="error" variant="inline" title={t("costFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : data && data.rows.length === 0 ? (
        <EmptyState kind="empty" variant="inline" title={t("noCostTitle")} description={t("noCost")} />
      ) : (
        <RecordList columns={columns} aria-busy={!data}>
          {data ? (
            <RecordRows>
              {data.rows.map((row) => (
                <li key={row.customerVehicleId} className={RECORD_ROW}>
                  <RecordLead>
                    <span className="block truncate text-body font-semibold text-ink">{row.vehicle}</span>
                    <RecordFold className="truncate text-caption">{[num(row.partsAmount) > 0 ? t("partsFold", { amount: money(row.partsAmount) }) : null, num(row.maintenanceCost) > 0 ? t("maintenanceFold", { amount: money(row.maintenanceCost) }) : null].filter(Boolean).join(" · ")}</RecordFold>
                  </RecordLead>
                  <RecordCell end>{num(row.partsAmount) ? money(row.partsAmount) : ""}</RecordCell>
                  <RecordCell end>{num(row.returnsAmount) ? money(row.returnsAmount) : ""}</RecordCell>
                  <RecordCell end>{num(row.maintenanceCost) ? money(row.maintenanceCost) : ""}</RecordCell>
                  <RecordCell end className="font-semibold text-ink">{money(row.total)}</RecordCell>
                  <RecordEnd className="@3xl/records:hidden"><span className="text-body font-semibold tabular-nums text-ink">{money(row.total)}</span></RecordEnd>
                </li>
              ))}
            </RecordRows>
          ) : <RecordLoading rows={4} />}
        </RecordList>
      )}
    </div>
  );
}

/** A maintenance task for the fleet: what, how often, and for which vehicle (or every one). */
function AddPlanDialog({ fleetId, vehicles, onClose, onSaved }: { fleetId: string; vehicles: FleetDetail["vehicles"]; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.fleets");
  const [plan, setPlan] = useState({ task: "", everyKm: "", everyDays: "", customerVehicleId: "" });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const ready = plan.task.trim() !== "" && (plan.everyKm !== "" || plan.everyDays !== "");

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    try {
      await apPost(`/fleets/${fleetId}/plans`, { task: plan.task.trim(), everyKm: plan.everyKm ? Number(plan.everyKm) : null, everyDays: plan.everyDays ? Number(plan.everyDays) : null, customerVehicleId: plan.customerVehicleId || null });
      toast.success(t("planAdded", { task: plan.task.trim() }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog size="sm" testId="auto-parts-fleet-plan" title={t("planTitle")} description={t("planText")} onClose={onClose} foot={<DialogFoot formId="auto-parts-fleet-plan-form" cancel={t("cancel")} verb={t("addPlan")} onCancel={onClose} busy={busy} disabled={!ready} />}>
      <form id="auto-parts-fleet-plan-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <FormField id="auto-parts-plan-task" label={t("task")}>
            <Input id="auto-parts-plan-task" autoFocus maxLength={120} value={plan.task} onChange={(event) => setPlan({ ...plan, task: event.target.value })} />
          </FormField>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-plan-km" label={t("everyKm")}><Input id="auto-parts-plan-km" inputMode="numeric" value={plan.everyKm} onChange={(event) => setPlan({ ...plan, everyKm: digits(event.target.value) })} /></FormField>
            <FormField id="auto-parts-plan-days" label={t("everyDays")}><Input id="auto-parts-plan-days" inputMode="numeric" value={plan.everyDays} onChange={(event) => setPlan({ ...plan, everyDays: digits(event.target.value) })} /></FormField>
          </div>
          <FormField id="auto-parts-plan-vehicle" label={t("forVehicle")}>
            <NativeSelect id="auto-parts-plan-vehicle" value={plan.customerVehicleId} onChange={(event) => setPlan({ ...plan, customerVehicleId: event.target.value })}>
              <option value="">{t("allVehicles")}</option>
              {vehicles.map((vehicle) => <option key={vehicle.id} value={vehicle.id}>{vehicle.title}</option>)}
            </NativeSelect>
          </FormField>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/** A task done on one vehicle: the odometer and what it cost. */
function DoneDialog({ row, onClose, onSaved }: { row: Row; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.fleets");
  const { currency } = useCurrency();
  const [km, setKm] = useState("");
  const [cost, setCost] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await apPost(`/fleets/plans/${row.planId}/done`, { customerVehicleId: row.customerVehicleId, odometerKm: km ? Number(km) : null, cost: cost || null });
      toast.success(t("doneToast", { task: row.task, vehicle: row.vehicle }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog size="sm" testId="auto-parts-fleet-done" title={t("doneTitle", { task: row.task })} description={row.vehicle} onClose={onClose} foot={<DialogFoot formId="auto-parts-fleet-done-form" cancel={t("cancel")} verb={t("doneVerb")} onCancel={onClose} busy={busy} />}>
      <form id="auto-parts-fleet-done-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-done-km" label={t("odometer")}><Input id="auto-parts-done-km" autoFocus inputMode="numeric" value={km} onChange={(event) => setKm(digits(event.target.value))} /></FormField>
            <FormField id="auto-parts-done-cost" label={t("cost")}><UnitInput id="auto-parts-done-cost" unit={currency.code} inputMode="decimal" value={cost} onChange={(event) => setCost(event.target.value.replace(/[^\d.]/g, ""))} /></FormField>
          </div>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}
