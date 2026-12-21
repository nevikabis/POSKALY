"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Car } from "@/components/icons/i/car";
import { Plus } from "@/components/icons/i/plus";
import Link from "@/components/language/link";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { TableFrame } from "@/components/common/table-frame";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { hasPermission } from "@/lib/access/permissions";
import { describeApiError } from "@/lib/api/client";
import { apGet, apPost, todayDay, type CustomerVehicle, type VehicleModel } from "@/lib/auto-parts/auto-parts-api";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { vehicleModelYear } from "@/components/jobs/job-vehicle";
import { VehicleFormDialog, VehicleRecordDialog } from "@/components/auto-parts/customer-vehicle-dialogs";
import type { AutoPartsCan } from "@/components/auto-parts/auto-parts-page";
import { useShell } from "@/components/shell/shell-provider";
import { useAutoPartsRead } from "@/lib/auto-parts/use-auto-parts-read";
import type { FleetSummary } from "@/lib/auto-parts/auto-parts-api";
import type { CustomerTabContext } from "./customer-tabs";

const WRITE_VEHICLES = ["customers.edit", "customers.create", "pos.access"] as const;
const intOrNull = (text: string) => (text.trim() ? Math.round(Number(text)) : null);

/**
 * Auto parts port (tab 4): the customer page's Vehicles tab, while `autoparts.vehicles` is open (`customers.view`). Their
 * vehicles, active and archived, from `/api/v1/auto-parts/customer-vehicles`; "Add vehicle" (`customers.edit`) with the model
 * from the vehicle master; "Record odometer" per vehicle. The registration opens the vehicle's record (posmic's
 * VehicleRecordDialog): its history, a service, archive, and Edit. The whole register is Auto parts › Customers' vehicles.
 */
export function CustomerVehiclesTab({ customer, permissions }: CustomerTabContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [rows, setRows] = useState<CustomerVehicle[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [reading, setReading] = useState<CustomerVehicle | null>(null);
  const canAdd = hasPermission(permissions, "customers.edit") && customer.isActive;
  const canRead = hasPermission(permissions, WRITE_VEHICLES);
  const [opened, setOpened] = useState<CustomerVehicle | null>(null);
  const [editing, setEditing] = useState<CustomerVehicle | null>(null);
  // The record's rights, as Auto parts › Customers' vehicles gives them (app/[locale]/(app)/auto-parts/[section]/page.tsx).
  const can: AutoPartsCan = {
    editCatalogue: hasPermission(permissions, "products.edit"),
    editCustomers: hasPermission(permissions, ["customers.edit", "customers.create"]),
    settleCores: hasPermission(permissions, ["pos.return", "sales.edit"]),
    editSettings: hasPermission(permissions, "settings.inventory"),
  };
  const fleetsOn = useShell()?.features?.includes("autoparts.fleets") === true;
  const models = useAutoPartsRead<{ models: VehicleModel[] }>("/vehicle-models", {}, editing !== null);
  const fleets = useAutoPartsRead<{ fleets: FleetSummary[] }>("/fleets", { status: "active" }, editing !== null && fleetsOn);

  const load = useCallback(
    () =>
      Promise.all((["active", "archived"] as const).map((status) => apGet<{ vehicles: CustomerVehicle[] }>("/customer-vehicles", { customerId: customer.id, status }))).then(
        ([active, archived]) => {
          setRows([...active!.vehicles, ...archived!.vehicles]);
          setFailed(null);
        },
        (error: unknown) => setFailed(describeApiError(error, tSafe("customerVehicles.loadFailed", "The vehicles could not be loaded"))),
      ),
    [customer.id, tSafe],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const km = (value: number | null) => (value === null ? null : tSafe("jobVehicle.km", "{km} km", { km: new Intl.NumberFormat(locale).format(value) }));
  const nextDue = (vehicle: CustomerVehicle) => [vehicle.nextServiceOn ? formatCalendarDay(vehicle.nextServiceOn, locale) : null, km(vehicle.nextServiceKm)].filter(Boolean).join(" · ") || "–";

  return (
    <section className="space-y-3" data-testid="customer-vehicles-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Link href="/auto-parts/customers" className="text-small text-primary underline-offset-4 hover:underline">
          {tSafe("customerVehicles.allLink", "Auto parts › Customers' vehicles")}
        </Link>
        {canAdd ? (
          <Button size="sm" onClick={() => setAdding(true)} data-testid="customer-vehicle-add">
            <Plus className="size-4" aria-hidden />
            {tSafe("customerVehicles.add", "Add vehicle")}
          </Button>
        ) : null}
      </div>

      {failed ? (
        <EmptyState kind="error" variant="inline" title={failed} primary={<Button variant="outline" size="sm" onClick={() => void load()}>{tSafe("common.tryAgain", "Try again")}</Button>} />
      ) : !rows ? (
        <Skeleton className="h-40 w-full rounded-card" />
      ) : rows.length === 0 ? (
        <EmptyState kind="empty" icon={<Car />} title={tSafe("customerVehicles.empty", "No vehicles yet")} description={tSafe("customerVehicles.emptyHelp", "Add the vehicles this customer brings in, to find the parts that fit and remind them of a service.")} />
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("customerVehicles.registration", "Registration")}</TableHead>
              <TableHead>{tSafe("customerVehicles.modelYear", "Model and year")}</TableHead>
              <TableHead className="text-right">{tSafe("customerVehicles.lastOdometer", "Last odometer")}</TableHead>
              <TableHead>{tSafe("customerVehicles.nextService", "Next service due")}</TableHead>
              <TableHead>{tSafe("customerVehicles.status", "Status")}</TableHead>
              {canRead ? <TableHead className="w-0" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((vehicle) => (
              <TableRow key={vehicle.id} data-testid="customer-vehicle-row">
                <TableCell className="font-mono">
                  <button type="button" className="text-start underline-offset-4 hover:underline" onClick={() => setOpened(vehicle)} data-testid="customer-vehicle-open">
                    {vehicle.registration ?? vehicle.title}
                  </button>
                </TableCell>
                <TableCell>{vehicleModelYear(vehicle) ?? "–"}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {km(vehicle.lastOdometerKm) ?? "–"}
                  {vehicle.lastOdometerOn ? <span className="block text-small text-ink-3">{formatCalendarDay(vehicle.lastOdometerOn, locale)}</span> : null}
                </TableCell>
                <TableCell>{nextDue(vehicle)}</TableCell>
                <TableCell>
                  <Badge variant={vehicle.status === "active" ? "success" : "neutral"}>
                    {vehicle.status === "active" ? tSafe("customerVehicles.active", "Active") : tSafe("customerVehicles.archived", "Archived")}
                  </Badge>
                </TableCell>
                {canRead ? (
                  <TableCell className="text-right">
                    {vehicle.status === "active" ? (
                      <Button size="sm" variant="outline" onClick={() => setReading(vehicle)}>
                        {tSafe("customerVehicles.recordOdometer", "Record odometer")}
                      </Button>
                    ) : null}
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}

      {adding ? <AddVehicleDialog customerId={customer.id} onClose={() => setAdding(false)} onSaved={() => { setAdding(false); void load(); }} /> : null}
      {opened ? <VehicleRecordDialog vehicle={opened} can={can} onClose={() => setOpened(null)} onChanged={() => void load()} onEdit={() => { setEditing(opened); setOpened(null); }} /> : null}
      {editing ? <VehicleFormDialog vehicle={editing} models={models.data?.models ?? []} fleets={fleets.data?.fleets ?? []} fleetsOn={fleetsOn} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); void load(); }} /> : null}
      {reading ? <OdometerDialog vehicle={reading} onClose={() => setReading(null)} onSaved={() => { setReading(null); void load(); }} /> : null}
    </section>
  );
}

function AddVehicleDialog({ customerId, onClose, onSaved }: { customerId: string; onClose: () => void; onSaved: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [models, setModels] = useState<VehicleModel[] | null>(null);
  const [modelId, setModelId] = useState("");
  const [registration, setRegistration] = useState("");
  const [vin, setVin] = useState("");
  const [year, setYear] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    apGet<{ models: VehicleModel[] }>("/vehicle-models", { status: "active" })
      .then((answer) => setModels(answer.models))
      .catch(() => setModels([]));
  }, []);

  const save = async () => {
    if (!registration.trim() && !vin.trim()) {
      setError(tSafe("customerVehicles.needIdentity", "Give the registration or the VIN/chassis"));
      return;
    }
    setBusy(true);
    try {
      await apPost("/customer-vehicles", { customerId, vehicleModelId: modelId || null, registration: registration.trim() || null, vin: vin.trim() || null, modelYear: intOrNull(year) });
      toast.success(tSafe("customerVehicles.added", "Vehicle added"));
      onSaved();
    } catch (caught) {
      setError(describeApiError(caught, tSafe("customerVehicles.saveFailed", "The vehicle was not saved")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      title={tSafe("customerVehicles.add", "Add vehicle")}
      onClose={onClose}
      testId="customer-vehicle-add-dialog"
      footStart={error ? <span className="text-status-danger-ink" role="alert">{error}</span> : null}
      foot={
        <>
          <Button variant="secondary" onClick={onClose}>{tSafe("common.cancel", "Cancel")}</Button>
          <Button onClick={() => void save()} disabled={busy}>{tSafe("customerVehicles.add", "Add vehicle")}</Button>
        </>
      }
    >
      <FormSection>
        <FormField id="cv-model" label={tSafe("customerVehicles.model", "Model")}>
          <NativeSelect id="cv-model" value={modelId} disabled={!models} onChange={(event) => setModelId(event.target.value)}>
            <option value="">{tSafe("customerVehicles.noModel", "Not in the vehicle list")}</option>
            {(models ?? []).map((model) => (
              <option key={model.id} value={model.id}>
                {model.label}
              </option>
            ))}
          </NativeSelect>
        </FormField>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="cv-registration" label={tSafe("customerVehicles.registration", "Registration")}>
            <Input id="cv-registration" className="font-mono" value={registration} maxLength={40} onChange={(event) => setRegistration(event.target.value)} />
          </FormField>
          <FormField id="cv-year" label={tSafe("customerVehicles.year", "Year")}>
            <Input id="cv-year" type="number" inputMode="numeric" min={1900} max={2100} value={year} onChange={(event) => setYear(event.target.value)} />
          </FormField>
        </div>
        <FormField id="cv-vin" label={tSafe("customerVehicles.vin", "VIN / chassis")}>
          <Input id="cv-vin" className="font-mono" value={vin} maxLength={40} onChange={(event) => setVin(event.target.value)} />
        </FormField>
      </FormSection>
    </FormDialog>
  );
}

function OdometerDialog({ vehicle, onClose, onSaved }: { vehicle: CustomerVehicle; onClose: () => void; onSaved: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [reading, setReading] = useState("");
  const [day, setDay] = useState(todayDay());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const readingKm = intOrNull(reading);
    if (readingKm === null || readingKm < 0) {
      setError(tSafe("customerVehicles.needReading", "Type the reading in km"));
      return;
    }
    setBusy(true);
    try {
      await apPost(`/customer-vehicles/${vehicle.id}/odometer`, { readingKm, readOn: day });
      toast.success(tSafe("customerVehicles.readingSaved", "Odometer recorded"));
      onSaved();
    } catch (caught) {
      setError(describeApiError(caught, tSafe("customerVehicles.saveFailed", "The vehicle was not saved")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      title={tSafe("customerVehicles.recordOdometer", "Record odometer")}
      description={vehicle.registration ?? vehicle.title}
      onClose={onClose}
      testId="customer-vehicle-odometer-dialog"
      footStart={error ? <span className="text-status-danger-ink" role="alert">{error}</span> : null}
      foot={
        <>
          <Button variant="secondary" onClick={onClose}>{tSafe("common.cancel", "Cancel")}</Button>
          <Button onClick={() => void save()} disabled={busy}>{tSafe("customerVehicles.recordOdometer", "Record odometer")}</Button>
        </>
      }
    >
      <FormSection>
        <div className="grid gap-4 sm:grid-cols-2">
          <FormField id="cv-reading" label={tSafe("jobVehicle.odometer", "Odometer km")} help={vehicle.lastOdometerKm !== null ? tSafe("customerVehicles.lastWas", "Last: {km} km", { km: vehicle.lastOdometerKm }) : undefined}>
            <Input id="cv-reading" type="number" inputMode="numeric" min={0} step={1} value={reading} onChange={(event) => setReading(event.target.value)} />
          </FormField>
          <FormField id="cv-day" label={tSafe("customerVehicles.readOn", "Day")}>
            <Input id="cv-day" type="date" max={todayDay()} value={day} onChange={(event) => setDay(event.target.value)} />
          </FormField>
        </div>
      </FormSection>
    </FormDialog>
  );
}
