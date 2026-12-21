"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { ToggleRow } from "@/components/common/toggle-row";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { DialogFoot, DialogProblem } from "@/components/gym/gym-ui";
import { CustomerPicker, type PickedCustomer } from "@/components/jobs/job-pickers";
import { Button } from "@/components/ui/button";
import { useConfirmation } from "@/components/ui/confirmation-dialog";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apPost, apPut, type CustomerVehicle, type FleetSummary, type VehicleHistory, type VehicleModel } from "@/lib/auto-parts/auto-parts-api";
import { nextServiceOf } from "@/lib/auto-parts/auto-parts-view";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import { useDays } from "@/lib/format/use-days";
import { useMoney } from "@/lib/format/use-money";
import { useShopToday } from "@/lib/format/use-shop-today";
import type { AutoPartsCan } from "./auto-parts-page";

/** POS-107 3D: the dialogs of Customers' vehicles: add or change one (the owner, the vehicle, its service), its record, and a service done. */

interface Draft {
  customer: PickedCustomer | null;
  vehicleModelId: string;
  fleetId: string;
  registration: string;
  vin: string;
  engineNo: string;
  modelYear: string;
  colour: string;
  label: string;
  serviceEveryKm: string;
  serviceEveryDays: string;
  remindersOn: boolean;
}

const blank = (): Draft => ({ customer: null, vehicleModelId: "", fleetId: "", registration: "", vin: "", engineNo: "", modelYear: "", colour: "", label: "", serviceEveryKm: "", serviceEveryDays: "", remindersOn: true });

const draftOf = (row: CustomerVehicle): Draft => ({
  customer: { id: row.customer.id, name: row.customer.name, phone: row.customer.phone },
  vehicleModelId: row.vehicleModel?.id ?? "",
  fleetId: row.fleet?.id ?? "",
  registration: row.registration ?? "",
  vin: row.vin ?? "",
  engineNo: row.engineNo ?? "",
  modelYear: row.modelYear ? String(row.modelYear) : "",
  colour: row.colour ?? "",
  label: row.label ?? "",
  serviceEveryKm: row.serviceEveryKm ? String(row.serviceEveryKm) : "",
  serviceEveryDays: row.serviceEveryDays ? String(row.serviceEveryDays) : "",
  remindersOn: row.remindersOn,
});

const nullable = (value: string) => (value.trim() ? value.trim() : null);
const intOrNull = (value: string) => (/^\d+$/.test(value) ? Number(value) : null);
const digits = (value: string) => value.replace(/\D/g, "");

/** Add a vehicle or change one: three parts, the owner, the vehicle and how often it is serviced. */
export function VehicleFormDialog({ vehicle, models, fleets, fleetsOn, onClose, onSaved }: { vehicle: CustomerVehicle | null; models: VehicleModel[]; fleets: FleetSummary[]; fleetsOn: boolean; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.customers");
  const [draft, setDraft] = useState<Draft>(() => (vehicle ? draftOf(vehicle) : blank()));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const editing = vehicle !== null;
  const ownerFleets = fleets.filter((fleet) => fleet.customer.id === draft.customer?.id);
  const showFleet = fleetsOn && (ownerFleets.length > 0 || draft.fleetId !== "");
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setDraft((now) => ({ ...now, [key]: value }));

  const save = async () => {
    if (!draft.customer) return;
    setBusy(true);
    setProblem(null);
    const body = {
      customerId: draft.customer.id,
      fleetId: draft.fleetId || null,
      vehicleModelId: draft.vehicleModelId || null,
      registration: nullable(draft.registration),
      vin: nullable(draft.vin),
      engineNo: nullable(draft.engineNo),
      modelYear: intOrNull(draft.modelYear),
      colour: nullable(draft.colour),
      label: nullable(draft.label),
      serviceEveryKm: intOrNull(draft.serviceEveryKm),
      serviceEveryDays: intOrNull(draft.serviceEveryDays),
      remindersOn: draft.remindersOn,
    };
    try {
      if (vehicle) await apPut(`/customer-vehicles/${vehicle.id}`, body);
      else await apPost("/customer-vehicles", body);
      toast.success(t(editing ? "savedToast" : "addedToast", { name: body.registration ?? draft.customer.name }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      testId="auto-parts-vehicle-form"
      title={editing ? t("editTitle", { name: vehicle.title }) : t("addTitle")}
      description={t("formText")}
      onClose={onClose}
      foot={<DialogFoot formId="auto-parts-vehicle-form-body" cancel={t("cancel")} verb={editing ? t("save") : t("addVerb")} onCancel={onClose} busy={busy} disabled={!draft.customer} />}
    >
      <form id="auto-parts-vehicle-form-body" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection title={t("partOwner")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-vehicle-owner" label={t("owner")}>
              <CustomerPicker inputId="auto-parts-vehicle-owner" value={draft.customer} onChange={(customer) => setDraft((now) => ({ ...now, customer, fleetId: "" }))} disabled={editing} />
            </FormField>
            {showFleet ? (
              <FormField id="auto-parts-vehicle-fleet" label={t("fleet")}>
                <NativeSelect id="auto-parts-vehicle-fleet" value={draft.fleetId} onChange={(event) => set("fleetId", event.target.value)}>
                  <option value="">{t("noFleet")}</option>
                  {draft.fleetId && !ownerFleets.some((fleet) => fleet.id === draft.fleetId) ? <option value={draft.fleetId}>{vehicle?.fleet?.name}</option> : null}
                  {ownerFleets.map((fleet) => <option key={fleet.id} value={fleet.id}>{fleet.name}</option>)}
                </NativeSelect>
              </FormField>
            ) : null}
          </div>
        </FormSection>
        <FormSection title={t("partVehicle")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-vehicle-model" label={t("model")}>
              <NativeSelect id="auto-parts-vehicle-model" value={draft.vehicleModelId} onChange={(event) => set("vehicleModelId", event.target.value)}>
                <option value="">{t("chooseModel")}</option>
                {models.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
              </NativeSelect>
            </FormField>
            <FormField id="auto-parts-vehicle-year" label={t("modelYear")}>
              <Input id="auto-parts-vehicle-year" inputMode="numeric" value={draft.modelYear} onChange={(event) => set("modelYear", digits(event.target.value).slice(0, 4))} />
            </FormField>
            <FormField id="auto-parts-vehicle-registration" label={t("registration")}>
              <Input id="auto-parts-vehicle-registration" value={draft.registration} onChange={(event) => set("registration", event.target.value)} />
            </FormField>
            <FormField id="auto-parts-vehicle-colour" label={t("colour")}>
              <Input id="auto-parts-vehicle-colour" value={draft.colour} onChange={(event) => set("colour", event.target.value)} />
            </FormField>
            <FormField id="auto-parts-vehicle-vin" label={t("vin")}>
              <Input id="auto-parts-vehicle-vin" value={draft.vin} onChange={(event) => set("vin", event.target.value)} />
            </FormField>
            <FormField id="auto-parts-vehicle-engine" label={t("engineNo")}>
              <Input id="auto-parts-vehicle-engine" value={draft.engineNo} onChange={(event) => set("engineNo", event.target.value)} />
            </FormField>
            <FormField id="auto-parts-vehicle-label" label={t("label")} className="sm:col-span-2">
              <Input id="auto-parts-vehicle-label" value={draft.label} onChange={(event) => set("label", event.target.value)} />
            </FormField>
          </div>
        </FormSection>
        <FormSection title={t("partService")}>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-vehicle-every-km" label={t("everyKm")} help={t("everyHelp")}>
              <Input id="auto-parts-vehicle-every-km" inputMode="numeric" value={draft.serviceEveryKm} onChange={(event) => set("serviceEveryKm", digits(event.target.value))} />
            </FormField>
            <FormField id="auto-parts-vehicle-every-days" label={t("everyDays")}>
              <Input id="auto-parts-vehicle-every-days" inputMode="numeric" value={draft.serviceEveryDays} onChange={(event) => set("serviceEveryDays", digits(event.target.value))} />
            </FormField>
          </div>
          <ToggleRow id="auto-parts-vehicle-reminders" title={t("remindersOn")} description={t("remindersHelp")} checked={draft.remindersOn} onCheckedChange={(checked) => set("remindersOn", checked)} />
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/** A service done: the day and, if known, the odometer. */
export function RecordServiceDialog({ vehicle, onClose, onSaved }: { vehicle: Pick<CustomerVehicle, "id" | "title" | "lastOdometerKm">; onClose: () => void; onSaved: () => void }) {
  const t = useTranslations("autoParts.customers");
  const today = useShopToday();
  const [day, setDay] = useState(today);
  const [km, setKm] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await apPost(`/customer-vehicles/${vehicle.id}/service`, { doneOn: day, km: intOrNull(km) });
      toast.success(t("serviceRecorded", { name: vehicle.title }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="auto-parts-service-dialog"
      title={t("serviceTitle", { name: vehicle.title })}
      description={t("serviceText")}
      onClose={onClose}
      foot={<DialogFoot formId="auto-parts-service-form" cancel={t("cancel")} verb={t("serviceVerb")} onCancel={onClose} busy={busy} disabled={!day} />}
    >
      <form id="auto-parts-service-form" onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <FormSection>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="auto-parts-service-day" label={t("day")}><DateField id="auto-parts-service-day" value={day} disableAfter={dayToLocalDate(today)} onChange={setDay} /></FormField>
            <FormField id="auto-parts-service-km" label={t("odometer")} help={vehicle.lastOdometerKm !== null ? t("lastReading", { km: vehicle.lastOdometerKm.toLocaleString() }) : undefined}>
              <Input id="auto-parts-service-km" inputMode="numeric" autoFocus value={km} onChange={(event) => setKm(digits(event.target.value))} />
            </FormField>
          </div>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/** A vehicle's record: who owns it, what is known of it, its odometer and service, and what was bought, read and reminded. */
export function VehicleRecordDialog({ vehicle, can, onClose, onChanged, onEdit }: { vehicle: CustomerVehicle; can: AutoPartsCan; onClose: () => void; onChanged: () => void; onEdit: () => void }) {
  const t = useTranslations("autoParts.customers");
  const days = useDays();
  const money = useMoney();
  const today = useShopToday();
  const { confirm } = useConfirmation();
  const { data, failure, reload } = useAutoPartsRead<VehicleHistory>(`/customer-vehicles/${vehicle.id}/history`);
  const [tab, setTab] = useState<"bought" | "readings" | "reminders">("bought");
  const [day, setDay] = useState(today);
  const [km, setKm] = useState("");
  const [serving, setServing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const now = data?.vehicle ?? vehicle;
  const next = nextServiceOf(now);

  const recordReading = async () => {
    setBusy(true);
    setProblem(null);
    try {
      if (now.lastOdometerKm !== null && Number(km) < now.lastOdometerKm) {
        const accepted = await confirm({ title: t("lowerReading"), description: t("lowerReadingDetail", { km: now.lastOdometerKm.toLocaleString() }), confirmText: t("recordReading"), cancelText: t("cancel") });
        if (!accepted) return;
      }
      await apPost(`/customer-vehicles/${vehicle.id}/odometer`, { readingKm: Number(km), readOn: day });
      setKm("");
      await reload();
      onChanged();
    } catch (error) {
      setProblem(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  const facts = [
    { label: t("owner"), value: [vehicle.customer.name, vehicle.customer.phone].filter(Boolean).join(" · ") },
    { label: t("model"), value: [now.vehicleModel?.label, now.modelYear, now.colour].filter(Boolean).join(" · ") },
    { label: t("registration"), value: now.registration },
    { label: t("vin"), value: now.vin },
    { label: t("engineNo"), value: now.engineNo },
    { label: t("fleet"), value: [now.fleet?.name, now.fleetUnitNo ? t("unitNo", { number: now.fleetUnitNo }) : null].filter(Boolean).join(" · ") },
    { label: t("serviceEvery"), value: [now.serviceEveryKm ? t("everyKmValue", { km: now.serviceEveryKm.toLocaleString() }) : null, now.serviceEveryDays ? t("everyDaysValue", { count: now.serviceEveryDays }) : null].filter(Boolean).join(" · ") },
  ].filter((fact) => fact.value);

  return (
    <FormDialog
      testId="auto-parts-vehicle-record"
      title={now.title}
      description={[vehicle.customer.name, now.vehicleModel?.label].filter(Boolean).join(" · ")}
      loading={!data && !failure}
      onClose={onClose}
      footStart={can.editCustomers ? <Button type="button" variant="ghost" onClick={onEdit}>{t("edit")}</Button> : undefined}
      foot={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>{t("close")}</Button>
          {can.editCustomers ? <Button type="button" onClick={() => setServing(true)}>{t("recordService")}</Button> : null}
        </>
      }
    >
      {failure ? (
        <EmptyState kind="error" variant="inline" title={t("loadFailed")} failure={failure} onRetry={() => void reload()} retryLabel={t("retry")} />
      ) : data ? (
        <div data-testid="auto-parts-vehicle-history">
          <FormSection>
            <StatStrip>
              <StatStripCell label={t("odometerHead")} value={now.lastOdometerKm !== null ? t("kmValue", { km: now.lastOdometerKm.toLocaleString() }) : t("noReading")} hint={data.projectedKmToday !== null ? t("aboutToday", { km: data.projectedKmToday.toLocaleString() }) : undefined} />
              <StatStripCell label={t("nextHead")} value={next.kind === "none" ? t("notSet") : next.kind === "km" ? t("kmValue", { km: next.km.toLocaleString() }) : days.short(next.day)} hint={next.kind === "both" ? t("kmValue", { km: next.km.toLocaleString() }) : undefined} />
              {Number(data.spentTotal) > 0 ? <StatStripCell label={t("spentHead")} value={money(data.spentTotal)} /> : null}
            </StatStrip>
            {facts.length > 0 ? (
              <dl className="grid gap-x-6 sm:grid-cols-2">
                {facts.map((fact) => (
                  <div key={fact.label} className="flex min-h-9 items-center justify-between gap-4 border-b border-border py-2">
                    <dt className="shrink-0 text-caption text-ink-3">{fact.label}</dt>
                    <dd className="min-w-0 text-end text-body text-ink [overflow-wrap:anywhere]">{fact.value}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </FormSection>
          {can.editCustomers ? (
            <FormSection title={t("odometerHead")}>
              <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
                <FormField id="auto-parts-reading-km" label={t("readingKm")}><Input id="auto-parts-reading-km" inputMode="numeric" value={km} onChange={(event) => setKm(digits(event.target.value))} /></FormField>
                <FormField id="auto-parts-reading-day" label={t("day")}><DateField id="auto-parts-reading-day" value={day} disableAfter={dayToLocalDate(today)} onChange={setDay} /></FormField>
                <Button type="button" variant="secondary" loading={busy} disabled={!km} onClick={() => void recordReading()}>{t("recordReading")}</Button>
              </div>
              <DialogProblem>{problem}</DialogProblem>
            </FormSection>
          ) : null}
          <FormSection>
            <Tabs value={tab} onValueChange={(value) => setTab(value as typeof tab)}>
              <UnderlineTabsList>
                <UnderlineTabsTrigger value="bought" count={data.lines.length}>{t("purchases")}</UnderlineTabsTrigger>
                <UnderlineTabsTrigger value="readings" count={data.readings.length}>{t("readings")}</UnderlineTabsTrigger>
                <UnderlineTabsTrigger value="reminders" count={data.reminders.length}>{t("reminders")}</UnderlineTabsTrigger>
              </UnderlineTabsList>
              <TabsContent value="bought" className="pt-2">
                <ul className="divide-y divide-border">
                  {data.lines.map((line, index) => (
                    <li key={`${line.documentId}-${index}`} className="flex items-center justify-between gap-3 py-2">
                      <span className="min-w-0">
                        <span className="block truncate text-body text-ink">{line.itemName}</span>
                        <span className="block truncate text-caption text-ink-3">
                          {[t(`kinds.${line.kind}`), line.documentNumber, days.short(line.at.slice(0, 10)), line.returnReason ? t(`reasons.${line.returnReason}`) : null].filter(Boolean).join(" · ")}
                        </span>
                      </span>
                      {line.amount !== null ? <span className="shrink-0 text-body tabular-nums text-ink">{money(line.amount)}</span> : null}
                    </li>
                  ))}
                  {data.lines.length === 0 ? <li className="py-3 text-ink-3">{t("noPurchases")}</li> : null}
                </ul>
              </TabsContent>
              <TabsContent value="readings" className="pt-2">
                <ul className="divide-y divide-border">
                  {data.readings.map((reading) => (
                    <li key={reading.id} className="flex items-center justify-between gap-3 py-2">
                      <span className="text-body text-ink">{days.short(reading.readOn)}</span>
                      <span className="text-body tabular-nums text-ink">{t("kmValue", { km: reading.readingKm.toLocaleString() })} <span className="text-caption text-ink-3">· {t(`sources.${reading.source}`)}</span></span>
                    </li>
                  ))}
                  {data.readings.length === 0 ? <li className="py-3 text-ink-3">{t("noReadings")}</li> : null}
                </ul>
              </TabsContent>
              <TabsContent value="reminders" className="pt-2">
                <ul className="divide-y divide-border">
                  {data.reminders.map((reminder) => (
                    <li key={reminder.id} className="flex items-center justify-between gap-3 py-2">
                      <span className="text-body text-ink">{[reminder.dueOn ? days.short(reminder.dueOn) : null, reminder.dueKm ? t("kmValue", { km: reminder.dueKm.toLocaleString() }) : null].filter(Boolean).join(" · ")}</span>
                      <span className="text-caption text-ink-3">{t(`reminderStatus.${reminder.status}`)}</span>
                    </li>
                  ))}
                  {data.reminders.length === 0 ? <li className="py-3 text-ink-3">{t("noReminders")}</li> : null}
                </ul>
              </TabsContent>
            </Tabs>
          </FormSection>
        </div>
      ) : null}
      {serving ? <RecordServiceDialog vehicle={now} onClose={() => setServing(false)} onSaved={() => { setServing(false); void reload(); onChanged(); }} /> : null}
    </FormDialog>
  );
}
