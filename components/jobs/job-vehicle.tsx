"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useShell } from "@/components/shell/shell-provider";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { apGet, apPost, type CustomerVehicle } from "@/lib/auto-parts/auto-parts-api";

/**
 * Auto parts port (tab 4): the vehicle a job card is for, while `autoparts.vehicles` is open. The app layout hands the open
 * business-type features to every page through `useShell().features` (`useOpenFeatures()` alone is filled only on the till).
 * The link is `POST /api/v1/auto-parts/jobs/:jobId/vehicle` (once per job; it records the odometer too), read back by GET.
 */
export const VEHICLES_FEATURE = "autoparts.vehicles";

export function useVehiclesOpen(): boolean {
  return useShell()?.features?.includes(VEHICLES_FEATURE) === true;
}

/** "DHA-12-3456 · Yamaha FZ 2021": registration, make and model, year. */
export function vehicleModelYear(vehicle: CustomerVehicle): string | null {
  const model = vehicle.vehicleModel ? `${vehicle.vehicleModel.make} ${vehicle.vehicleModel.model}` : null;
  return [model, vehicle.modelYear].filter(Boolean).join(" ") || null;
}
export function vehicleName(vehicle: CustomerVehicle): string {
  return [vehicle.registration, vehicleModelYear(vehicle)].filter(Boolean).join(" · ") || vehicle.title;
}

export interface JobVehicleDraft {
  vehicleId: string;
  odometer: string;
}
export const NO_VEHICLE: JobVehicleDraft = { vehicleId: "", odometer: "" };

export const linkJobVehicle = (jobId: string, draft: JobVehicleDraft) =>
  apPost<{ linked: number }>(`/jobs/${jobId}/vehicle`, { customerVehicleId: draft.vehicleId, odometerKm: draft.odometer.trim() ? Math.round(Number(draft.odometer)) : null });

export interface JobVehicle {
  customerVehicleId: string | null;
  label: string | null;
  odometerKm: number | null;
}
export const getJobVehicle = async (jobId: string) => (await apGet<{ vehicle: JobVehicle | null }>(`/jobs/${jobId}/vehicle`)).vehicle;

/** The job form's Vehicle select (the customer's active vehicles) and optional odometer. */
export function JobVehicleFields({ customerId, value, onChange }: { customerId: string; value: JobVehicleDraft; onChange: (draft: JobVehicleDraft) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  // Whose vehicles were read: another customer's list reads as loading, with no reset inside the effect.
  const [read, setRead] = useState<{ customerId: string; vehicles: CustomerVehicle[] } | null>(null);
  const vehicles = read?.customerId === customerId ? read.vehicles : null;

  useEffect(() => {
    let live = true;
    apGet<{ vehicles: CustomerVehicle[] }>("/customer-vehicles", { customerId, status: "active" })
      .then((answer) => live && setRead({ customerId, vehicles: answer.vehicles.filter((vehicle) => vehicle.status === "active") }))
      .catch(() => live && setRead({ customerId, vehicles: [] }));
    return () => {
      live = false;
    };
  }, [customerId]);

  return (
    <div className="grid gap-4 sm:grid-cols-2" data-testid="job-vehicle-fields">
      <div className="space-y-1.5">
        <Label htmlFor="job-vehicle">
          {tSafe("jobVehicle.vehicle", "Vehicle")} <span className="text-ink-3">({tSafe("cg3Jobs.optional", "Optional")})</span>
        </Label>
        <NativeSelect id="job-vehicle" value={value.vehicleId} disabled={!vehicles} onChange={(event) => onChange({ ...value, vehicleId: event.target.value })}>
          <option value="">{vehicles && vehicles.length === 0 ? tSafe("jobVehicle.none", "This customer has no vehicles") : tSafe("jobVehicle.choose", "No vehicle")}</option>
          {(vehicles ?? []).map((vehicle) => (
            <option key={vehicle.id} value={vehicle.id}>
              {vehicleName(vehicle)}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="job-odometer">
          {tSafe("jobVehicle.odometer", "Odometer km")} <span className="text-ink-3">({tSafe("cg3Jobs.optional", "Optional")})</span>
        </Label>
        <Input id="job-odometer" type="number" inputMode="numeric" min={0} step={1} value={value.odometer} disabled={!value.vehicleId} onChange={(event) => onChange({ ...value, odometer: event.target.value })} />
      </div>
    </div>
  );
}

/**
 * The job record's Vehicle row value: what was linked, null for none, undefined while it is read (or vehicles are shut).
 * `version`: bump it to read again (after a link).
 */
export function useJobVehicle(jobId: string, open: boolean, version = 0): JobVehicle | null | undefined {
  const [read, setRead] = useState<{ key: string; vehicle: JobVehicle | null } | null>(null);
  const key = `${jobId}:${version}`;
  useEffect(() => {
    if (!open) return;
    let live = true;
    getJobVehicle(jobId)
      .then((answer) => live && setRead({ key, vehicle: answer }))
      .catch(() => live && setRead({ key, vehicle: null }));
    return () => {
      live = false;
    };
  }, [jobId, open, key]);
  return open && read?.key === key ? read.vehicle : undefined;
}

/** A job with no vehicle yet: pick the customer's vehicle (and odometer) on the record, once (the link is once per job). */
export function JobVehicleLinker({ jobId, customerId, onLinked }: { jobId: string; customerId: string; onLinked: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [draft, setDraft] = useState<JobVehicleDraft | null>(null);
  const [busy, setBusy] = useState(false);

  if (!draft) {
    return (
      <Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => setDraft(NO_VEHICLE)} data-testid="job-vehicle-add">
        {tSafe("jobVehicle.add", "Add vehicle")}
      </Button>
    );
  }
  const save = async () => {
    if (!draft.vehicleId) return;
    setBusy(true);
    try {
      await linkJobVehicle(jobId, draft);
      onLinked();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("jobVehicle.linkOnlyFailed", "The vehicle was not linked")));
      setBusy(false);
    }
  };
  return (
    <div className="space-y-2 pt-1" data-testid="job-vehicle-linker">
      <JobVehicleFields customerId={customerId} value={draft} onChange={setDraft} />
      <div className="flex gap-2">
        <Button type="button" size="sm" disabled={busy || !draft.vehicleId} onClick={() => void save()}>
          {tSafe("jobVehicle.link", "Link vehicle")}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
          {tSafe("common.cancel", "Cancel")}
        </Button>
      </div>
    </div>
  );
}
