"use client";

import { useCallback, useEffect, useState } from "react";
import { EmptyState } from "@/components/common/empty-state";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { IconTile } from "@/components/common/icon-tile";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { RecordCell, RecordEnd, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, RECORD_ROW, type RecordColumn } from "@/components/common/record-list";
import { DialogFoot, DialogProblem, RowMenu, UnitInput } from "@/components/gym/gym-ui";
import { Gauge } from "@/components/icons/i/gauge";
import { Truck } from "@/components/icons/i/truck";
import { User } from "@/components/icons/i/user";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { useDays } from "@/lib/format/use-days";
import { lengthText, num, numOrNull, vehicleStateOf, type Vehicle, type VehicleTrip } from "@/lib/hardware/hardware-view";
import { useHardwareT } from "./pickers";

const STATUSES = ["active", "maintenance", "retired"] as const;
const STATUS_WORDS: Record<(typeof STATUSES)[number], string> = { active: "Active", maintenance: "In repair", retired: "Retired" };

interface VehicleDraft {
  id: string | null;
  registration: string;
  name: string;
  capacityKg: string;
  status: (typeof STATUSES)[number];
  note: string;
}

const draftOf = (vehicle?: Vehicle): VehicleDraft => ({
  id: vehicle?.id ?? null,
  registration: vehicle?.registration ?? "",
  name: vehicle?.name ?? "",
  capacityKg: vehicle?.capacityKg === null || vehicle?.capacityKg === undefined ? "" : String(num(vehicle.capacityKg)),
  status: vehicle?.status ?? "active",
  note: vehicle?.note ?? "",
});

/** A vehicle's state as a dot and a word: on the road (with how many deliveries), in repair, retired, or free. */
function VehicleState({ vehicle }: { vehicle: Vehicle }) {
  const t = useHardwareT();
  const state = vehicleStateOf(vehicle);
  if (state === "onRoad") {
    return (
      <Badge variant="info" dot>
        {t("hardware.vehicles.open", "On the road {count}", { count: vehicle.openDeliveries })}
      </Badge>
    );
  }
  return (
    <Badge variant={state === "active" ? "success" : state === "maintenance" ? "warning" : "neutral"} dot>
      {t(`hardware.vehicles.statuses.${state}`, STATUS_WORDS[state])}
    </Badge>
  );
}

/**
 * BT Lane H Hardware (D-776): Sales → Vehicles, at `/sales/vehicles` (Settings → Inventory "Delivery vehicles"; hardware
 * starts with it on). The shop's trucks and vans with their capacity and usual driver, each one's trips; a delivery is given
 * its vehicle from the delivery's page (`DeliveryVehicleCard`). `sales_orders.manage` adds and edits; a vehicle is retired,
 * never deleted.
 *
 * POS-107 3E: a list with the state of each vehicle; adding and editing are one dialog; the trips are a dialog list.
 */
export function VehiclesPage({ canEdit }: { canEdit: boolean }) {
  const t = useHardwareT();
  const [items, setItems] = useState<Vehicle[] | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const [draft, setDraft] = useState<VehicleDraft | null>(null);
  const [tripsOf, setTripsOf] = useState<Vehicle | null>(null);

  const load = useCallback(async () => {
    try {
      setItems((await native(api.GET("/api/v1/delivery-vehicles", { params: { query: { status: "any" } } }))).vehicles as Vehicle[]);
      setFailure(null);
    } catch (error) {
      setFailure(error);
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const columns: RecordColumn[] = [
    { key: "vehicle", head: t("hardware.vehicles.vehicleHead", "Vehicle"), icon: Truck, width: "minmax(0,1fr)" },
    { key: "carries", head: t("hardware.vehicles.carriesHead", "Carries"), icon: Gauge, width: "7rem", end: true },
    { key: "driver", head: t("hardware.vehicles.driverHead", "Driver"), icon: User, width: "10rem" },
    { key: "state", head: t("hardware.vehicles.stateHead", "State"), width: "8.5rem" },
    { key: "act", width: "9rem" },
  ];

  return (
    <PageShell data-testid="hardware-vehicles">
      <PageHeader
        title={t("hardware.vehicles.title", "Vehicles")}
        count={items?.length}
        description={t("hardware.vehicles.shortDescription", "Your delivery trucks and vans, and the trips each made.")}
        primary={canEdit ? <Button onClick={() => setDraft(draftOf())}>{t("hardware.vehicles.add", "Add vehicle")}</Button> : undefined}
      />
      {failure ? (
        <EmptyState kind="error" title={t("hardware.vehicles.loadFailed", "The vehicles could not be loaded")} failure={failure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
      ) : items && items.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={<Truck />}
          title={t("hardware.vehicles.emptyTitle", "No vehicles yet")}
          description={t("hardware.vehicles.emptyHelp", "Add your trucks and vans, then give each delivery its vehicle from the delivery's page.")}
          primary={canEdit ? <Button onClick={() => setDraft(draftOf())}>{t("hardware.vehicles.add", "Add vehicle")}</Button> : undefined}
        />
      ) : (
        <RecordList columns={columns} aria-busy={!items}>
          {items ? (
            <RecordRows>
              {items.map((vehicle) => (
                <li key={vehicle.id} className={RECORD_ROW} data-testid="vehicle-row">
                  <RecordLead className="row-span-2 @3xl/records:row-span-1" mark={<IconTile size="sm" icon={<Truck />} />}>
                    <span className="block truncate text-body font-semibold text-ink">{vehicle.registration}</span>
                    {vehicle.name ? <span className="block truncate text-caption font-normal text-ink-3">{vehicle.name}</span> : null}
                    <RecordFold className="truncate text-caption">{[numOrNull(vehicle.capacityKg) !== null ? lengthText(vehicle.capacityKg, "kg") : "", vehicle.defaultDriverName].filter(Boolean).join(" · ")}</RecordFold>
                    <span className="mt-1 block @3xl/records:hidden">
                      <VehicleState vehicle={vehicle} />
                    </span>
                  </RecordLead>
                  <RecordCell end className="text-body text-ink">
                    {numOrNull(vehicle.capacityKg) !== null ? lengthText(vehicle.capacityKg, "kg") : ""}
                  </RecordCell>
                  <RecordCell className="text-body text-ink-2">
                    <span className="truncate">{vehicle.defaultDriverName}</span>
                  </RecordCell>
                  <RecordCell>
                    <VehicleState vehicle={vehicle} />
                  </RecordCell>
                  <RecordEnd className="row-span-1 flex-wrap self-end @3xl/records:justify-end">
                    <Button type="button" size="sm" variant="secondary" aria-label={t("hardware.vehicles.tripsFor", "Trips of {registration}", { registration: vehicle.registration })} onClick={() => setTripsOf(vehicle)}>
                      {t("hardware.vehicles.trips", "Trips")}
                    </Button>
                    {canEdit ? <RowMenu label={t("hardware.vehicles.actionsFor", "More actions for {registration}", { registration: vehicle.registration })} actions={[{ label: t("hardware.common.edit", "Edit"), onSelect: () => setDraft(draftOf(vehicle)) }]} /> : null}
                  </RecordEnd>
                </li>
              ))}
            </RecordRows>
          ) : (
            <RecordLoading rows={4} face />
          )}
        </RecordList>
      )}
      {draft ? (
        <VehicleDialog
          draft={draft}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            void load();
          }}
        />
      ) : null}
      {tripsOf ? <TripsDialog vehicle={tripsOf} onClose={() => setTripsOf(null)} /> : null}
    </PageShell>
  );
}

/** Add a vehicle or change one (the same dialog): its plate, name, what it carries, its state and a note. */
function VehicleDialog({ draft: first, onClose, onSaved }: { draft: VehicleDraft; onClose: () => void; onSaved: () => void }) {
  const t = useHardwareT();
  const [draft, setDraft] = useState(first);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const editing = draft.id !== null;
  const ready = draft.registration.trim() !== "";

  const save = async () => {
    if (!ready) return;
    setBusy(true);
    setProblem(null);
    const body = { registration: draft.registration.trim(), name: draft.name.trim() || null, capacityKg: draft.capacityKg.trim() === "" ? null : Number(draft.capacityKg), status: draft.status, note: draft.note.trim() || null };
    try {
      if (draft.id) await native(api.PUT("/api/v1/delivery-vehicles/{vehicleId}", { params: { path: { vehicleId: draft.id } }, body: body as never }));
      else await native(api.POST("/api/v1/delivery-vehicles", { body: body as never }));
      toast.success(t(editing ? "hardware.vehicles.savedToast" : "hardware.vehicles.addedToast", editing ? "{registration} saved" : "{registration} added", { registration: body.registration }));
      onSaved();
    } catch (error) {
      setProblem(describeApiError(error, t("hardware.vehicles.saveFailed", "The vehicle could not be saved")));
      setBusy(false);
    }
  };

  return (
    <FormDialog
      size="sm"
      testId="vehicle-editor"
      title={editing ? t("hardware.vehicles.editTitle", "Change {registration}", { registration: first.registration }) : t("hardware.vehicles.addTitle", "Add a vehicle")}
      description={t("hardware.vehicles.addText", "A truck or van that carries your deliveries.")}
      onClose={onClose}
      foot={<DialogFoot formId="vehicle-form" cancel={t("hardware.common.cancel", "Cancel")} verb={editing ? t("hardware.vehicles.saveVerb", "Save vehicle") : t("hardware.vehicles.addVerb", "Add vehicle")} onCancel={onClose} busy={busy} disabled={!ready} />}
    >
      <form
        id="vehicle-form"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FormSection>
          <div className="grid gap-4 sm:grid-cols-2">
            <FormField id="vehicle-plate" label={t("hardware.vehicles.registration", "Registration")}>
              <Input id="vehicle-plate" autoFocus value={draft.registration} maxLength={40} onChange={(event) => setDraft({ ...draft, registration: event.target.value })} />
            </FormField>
            <FormField id="vehicle-name" label={t("hardware.vehicles.name", "Name")}>
              <Input id="vehicle-name" placeholder={t("hardware.vehicles.nameHint", "Small truck")} value={draft.name} maxLength={80} onChange={(event) => setDraft({ ...draft, name: event.target.value })} />
            </FormField>
            <FormField id="vehicle-capacity" label={t("hardware.vehicles.carries", "Carries")} help={t("hardware.vehicles.carriesHelp", "Leave empty if it does not matter.")}>
              <UnitInput id="vehicle-capacity" unit="kg" inputMode="decimal" value={draft.capacityKg} onChange={(event) => setDraft({ ...draft, capacityKg: event.target.value.replace(/[^\d.]/g, "") })} />
            </FormField>
            <FormField id="vehicle-status" label={t("hardware.common.status", "Status")}>
              <NativeSelect id="vehicle-status" value={draft.status} onChange={(event) => setDraft({ ...draft, status: event.target.value as VehicleDraft["status"] })}>
                {STATUSES.map((value) => (
                  <option key={value} value={value}>
                    {t(`hardware.vehicles.statuses.${value}`, STATUS_WORDS[value])}
                  </option>
                ))}
              </NativeSelect>
            </FormField>
          </div>
          <FormField id="vehicle-note" label={t("hardware.common.note", "Note")}>
            <Input id="vehicle-note" value={draft.note} maxLength={500} onChange={(event) => setDraft({ ...draft, note: event.target.value })} />
          </FormField>
          <DialogProblem>{problem}</DialogProblem>
        </FormSection>
      </form>
    </FormDialog>
  );
}

/** The trips one vehicle made, newest as the server sent them. */
function TripsDialog({ vehicle, onClose }: { vehicle: Vehicle; onClose: () => void }) {
  const t = useHardwareT();
  const days = useDays();
  const [trips, setTrips] = useState<VehicleTrip[] | null>(null);
  const [failure, setFailure] = useState<unknown>(null);
  const load = useCallback(async () => {
    try {
      setTrips(((await native(api.GET("/api/v1/delivery-vehicles/{vehicleId}/trips", { params: { path: { vehicleId: vehicle.id } } }))) as { trips: VehicleTrip[] }).trips);
      setFailure(null);
    } catch (error) {
      setFailure(error);
    }
  }, [vehicle.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const columns: RecordColumn[] = [
    { key: "delivery", head: t("hardware.vehicles.deliveryHead", "Delivery"), width: "minmax(0,1fr)" },
    { key: "day", head: t("hardware.vehicles.dayHead", "Day"), width: "6rem" },
    { key: "driver", head: t("hardware.vehicles.driverHead", "Driver"), width: "8rem" },
    { key: "load", head: t("hardware.vehicles.loadHead", "Load"), width: "6rem", end: true },
  ];
  return (
    <FormDialog size="lg" testId="vehicle-trips" title={t("hardware.vehicles.tripsOf", "Trips of {registration}", { registration: vehicle.registration })} description={vehicle.name ?? undefined} onClose={onClose} loading={!trips && !failure}>
      <FormSection>
        {failure ? (
          <EmptyState kind="error" variant="inline" title={t("hardware.vehicles.tripsFailed", "The trips could not be loaded")} failure={failure} onRetry={() => void load()} retryLabel={t("hardware.common.retry", "Try again")} />
        ) : trips && trips.length === 0 ? (
          <EmptyState kind="empty" variant="inline" icon={<Truck />} title={t("hardware.vehicles.noTrips", "No trip yet")} description={t("hardware.vehicles.noTripsHelp", "A delivery given to this vehicle shows here.")} />
        ) : (
          <RecordList columns={columns}>
            <RecordRows>
              {(trips ?? []).map((trip) => (
                <li key={trip.id} className={RECORD_ROW}>
                  <RecordLead>
                    <span className="block truncate text-body font-semibold text-ink">{trip.deliveryNumber}</span>
                    <span className="block truncate text-caption text-ink-3">
                      {trip.orderNumber}
                      {trip.status === "released" ? ` · ${t("hardware.vehicles.released", "taken off")}` : ""}
                    </span>
                    <RecordFold className="truncate text-caption">{[days.short(trip.assignedAt.slice(0, 10)), trip.driverName, numOrNull(trip.loadKg) !== null ? lengthText(trip.loadKg, "kg") : ""].filter(Boolean).join(" · ")}</RecordFold>
                  </RecordLead>
                  <RecordCell className="text-ink-2">{days.short(trip.assignedAt.slice(0, 10))}</RecordCell>
                  <RecordCell className="text-ink-2">
                    <span className="truncate">{trip.driverName}</span>
                  </RecordCell>
                  <RecordCell end>{numOrNull(trip.loadKg) !== null ? lengthText(trip.loadKg, "kg") : ""}</RecordCell>
                </li>
              ))}
            </RecordRows>
          </RecordList>
        )}
      </FormSection>
    </FormDialog>
  );
}

/** A delivery's vehicle and driver, on the delivery's page: assign, change, take off. */
export function DeliveryVehicleCard({ deliveryId, canAssign }: { deliveryId: string; canAssign: boolean }) {
  const t = useHardwareT();
  const [current, setCurrent] = useState<VehicleTrip | null | undefined>(undefined);
  const [vehicles, setVehicles] = useState<Vehicle[]>([]);
  const [vehicleId, setVehicleId] = useState("");
  const [loadKg, setLoadKg] = useState("");

  const load = useCallback(async () => {
    try {
      const [assignment, list] = await Promise.all([
        native(api.GET("/api/v1/delivery-vehicles/deliveries/{deliveryId}", { params: { path: { deliveryId } } })),
        native(api.GET("/api/v1/delivery-vehicles", { params: { query: { status: "active" } } })),
      ]);
      setCurrent((assignment.assignment ?? null) as VehicleTrip | null);
      setVehicles(list.vehicles as Vehicle[]);
    } catch {
      setCurrent(null);
    }
  }, [deliveryId]);
  useEffect(() => {
    void load();
  }, [load]);

  if (current === undefined || (current === null && vehicles.length === 0)) return null;
  return (
    <div className="space-y-2 rounded-md border border-line p-3 text-sm" data-testid="delivery-vehicle">
      <div className="font-medium">{t("hardware.vehicles.card", "Vehicle")}</div>
      {current ? (
        <p>
          {current.registration}
          {current.driverName ? ` · ${current.driverName}` : ""}
          {numOrNull(current.loadKg) !== null ? ` · ${num(current.loadKg)} kg` : ""}
        </p>
      ) : (
        <p className="text-muted-foreground">{t("hardware.vehicles.none", "No vehicle given yet.")}</p>
      )}
      {canAssign ? (
        <div className="flex flex-wrap items-end gap-2">
          <NativeSelect aria-label={t("hardware.vehicles.card", "Vehicle")} value={vehicleId} onChange={(event) => setVehicleId(event.target.value)}>
            <option value="">{t("hardware.vehicles.choose", "Choose a vehicle")}</option>
            {vehicles.map((vehicle) => (
              <option key={vehicle.id} value={vehicle.id}>
                {vehicle.registration}
                {vehicle.name ? ` · ${vehicle.name}` : ""}
              </option>
            ))}
          </NativeSelect>
          <Input aria-label={t("hardware.vehicles.load", "Load (kg)")} className="h-9 w-[120px]" inputMode="decimal" placeholder={t("hardware.vehicles.load", "Load (kg)")} value={loadKg} onChange={(event) => setLoadKg(event.target.value)} />
          <Button
            size="sm"
            disabled={!vehicleId}
            onClick={async () => {
              try {
                await native(api.POST("/api/v1/delivery-vehicles/assignments", { body: { deliveryId, vehicleId, ...(loadKg.trim() ? { loadKg: Number(loadKg) } : {}) } as never }));
                await load();
              } catch (error) {
                toast.error(describeApiError(error, t("hardware.vehicles.assignFailed", "The vehicle could not be given")));
              }
            }}
          >
            {t("hardware.vehicles.assign", "Give vehicle")}
          </Button>
          {current ? (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                try {
                  await native(api.POST("/api/v1/delivery-vehicles/deliveries/{deliveryId}/release", { params: { path: { deliveryId } } }));
                  await load();
                } catch (error) {
                  toast.error(describeApiError(error, t("hardware.vehicles.assignFailed", "The vehicle could not be taken off")));
                }
              }}
            >
              {t("hardware.vehicles.release", "Take off")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
