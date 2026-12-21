"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { AllocateDialog } from "./allocate-dialog";
import { cGet, cPost, cPut, fmtDay, fmtQty, fmtTime, fmtWhen, fromLocalInput, num, toLocalInput, type Allocation, type EventLogistics, type SessionLogistics, type StaffRow, type VehicleOptions } from "./logistics-api";
import { ReturnDialog } from "./return-dialog";
import { StaffDialog } from "./staff-dialog";
import { useCurrencyFormatter } from "@/providers/currency-provider";
import { MomentField } from "@/components/common/moment-field";

/**
 * BT Catering C4 (D-808; 19-catering.md §9.5 "Web"): the event page's Logistics tab (C1's page mounts it). Each session that is
 * not cancelled with its vehicle, driver and departure; the equipment allocated to it (allocate, record what came back,
 * release one nothing of which went out); its staff; and, once it was served, its labour and transport written to the
 * event's project. The two prints (event sheet, contract) open from here.
 */
export default function EventLogisticsTab({ eventId }: { eventId: string }) {
  const t = useTranslations("catering.c4.logistics");
  const formatMoney = useCurrencyFormatter();
  const fmtMoney = (value: string | number | null | undefined) => formatMoney(num(value));
  const [view, setView] = useState<EventLogistics | null>(null);
  const [vehicles, setVehicles] = useState<VehicleOptions | null>(null);
  const [allocating, setAllocating] = useState<SessionLogistics | null>(null);
  const [returning, setReturning] = useState<Allocation | null>(null);
  const [staffing, setStaffing] = useState<{ session: SessionLogistics; row: StaffRow | null } | null>(null);

  const load = useCallback(async () => {
    try {
      setView(await cGet<EventLogistics>(`/logistics/events/${eventId}`));
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [eventId, t]);

  useEffect(() => void load(), [load]);
  useEffect(() => {
    cGet<VehicleOptions>("/logistics/vehicles")
      .then(setVehicles)
      .catch(() => setVehicles({ vehicles: [], drivers: [] }));
  }, []);

  if (!view) return <Skeleton className="h-60 w-full" />;

  const sessions = view.sessions.filter((session) => session.status !== "cancelled");
  const done = () => {
    setAllocating(null);
    setReturning(null);
    setStaffing(null);
    void load();
  };

  return (
    <div className="space-y-6" data-testid="catering-logistics-tab">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-small text-ink-3">{view.hrOn ? t("hrOn") : t("hrOff")}</p>
        <div className="flex gap-2">
          <Button asChild size="sm" variant="outline">
            <Link href={`/catering/reports/events/${eventId}/sheet`}>{t("printSheet")}</Link>
          </Button>
          <Button asChild size="sm" variant="outline">
            <Link href={`/catering/reports/events/${eventId}/contract`}>{t("printContract")}</Link>
          </Button>
        </div>
      </div>

      {sessions.length === 0 ? <p className="text-small text-ink-3">{t("noSessions")}</p> : null}
      {sessions.map((session) => (
        <SessionCard
          key={session.id}
          session={session}
          view={view}
          vehicles={vehicles}
          onAllocate={() => setAllocating(session)}
          onReturn={setReturning}
          onStaff={(row) => setStaffing({ session, row })}
          onChanged={() => void load()}
        />
      ))}

      <section className="space-y-2">
        <h3 className="font-medium">{t("costs.title")}</h3>
        {!view.projectId ? <p className="text-small text-ink-3">{t("costs.noProject")}</p> : null}
        {view.projectId && view.costs.length === 0 ? <p className="text-small text-ink-3">{t("costs.none")}</p> : null}
        {view.costs.length > 0 ? (
          <table className="w-full text-small">
            <thead className="text-start text-ink-3">
              <tr>
                <th className="text-start font-normal">{t("costs.day")}</th>
                <th className="text-start font-normal">{t("costs.kind")}</th>
                <th className="text-start font-normal">{t("costs.description")}</th>
                <th className="text-end font-normal">{t("costs.amount")}</th>
              </tr>
            </thead>
            <tbody>
              {view.costs.map((cost) => (
                <tr key={`${cost.sourceKind}:${cost.sourceId}`} className={cost.status === "void" ? "text-ink-3 line-through" : ""}>
                  <td>{fmtDay(cost.day)}</td>
                  <td>{t(`costs.kinds.${cost.kind}`)}</td>
                  <td>{cost.description}</td>
                  <td className="text-end tabular-nums">{fmtMoney(cost.amount)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </section>

      {allocating ? <AllocateDialog session={allocating} locationId={view.locationId} canOverride={view.can.override} onClose={() => setAllocating(null)} onDone={done} /> : null}
      {returning ? <ReturnDialog allocation={returning} onClose={() => setReturning(null)} onDone={done} /> : null}
      {staffing ? <StaffDialog session={staffing.session} row={staffing.row} hrOn={view.hrOn} onClose={() => setStaffing(null)} onDone={done} /> : null}
    </div>
  );
}

function SessionCard({
  session,
  view,
  vehicles,
  onAllocate,
  onReturn,
  onStaff,
  onChanged,
}: {
  session: SessionLogistics;
  view: EventLogistics;
  vehicles: VehicleOptions | null;
  onAllocate: () => void;
  onReturn: (allocation: Allocation) => void;
  onStaff: (row: StaffRow | null) => void;
  onChanged: () => void;
}) {
  const t = useTranslations("catering.c4.logistics");
  const formatMoney = useCurrencyFormatter();
  const fmtMoney = (value: string | number | null | undefined) => formatMoney(num(value));
  // The time the card was drawn (a render must not read the clock; the tab reloads after every change).
  const [now] = useState(() => Date.now());
  const can = view.can;
  const guests = Math.max(session.guestsExpected ?? 0, session.guestsGuaranteed ?? 0);
  const equipment = session.equipment.filter((row) => row.status !== "released");
  const staff = session.staff.filter((row) => row.status === "active");

  const release = async (allocation: Allocation) => {
    try {
      await cPost(`/logistics/allocations/${allocation.id}/release`, { reason: null });
      toast.success(t("equipment.released"));
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    }
  };
  const releaseStaff = async (row: StaffRow) => {
    try {
      await cPost(`/logistics/staff/${row.id}/release`, {});
      toast.success(t("staff.released"));
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    }
  };

  return (
    <section className="space-y-4 rounded-control border border-border p-4" data-testid="catering-logistics-session">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h3 className="font-medium">{session.name}</h3>
          <p className="text-small text-ink-3">
            {[fmtDay(session.serveDate), session.serveAt ? fmtTime(session.serveAt) : null, session.venue, t("guests", { count: guests })].filter(Boolean).join(" · ")}
          </p>
        </div>
        <Badge variant={session.status === "served" ? "success" : "info"}>{t(`sessionStatus.${session.status}`)}</Badge>
      </header>

      <VehicleRow session={session} vehicles={vehicles} canEdit={can.logistics && session.status === "planned"} onChanged={onChanged} />

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-small font-medium">{t("equipment.title")}</h4>
          {can.allocate && session.status === "planned" ? (
            <Button size="sm" variant="outline" onClick={onAllocate}>
              {t("equipment.allocate")}
            </Button>
          ) : null}
        </div>
        {equipment.length === 0 ? (
          <p className="text-small text-ink-3">{t("equipment.none")}</p>
        ) : (
          <table className="w-full text-small">
            <thead className="text-ink-3">
              <tr>
                <th className="text-start font-normal">{t("equipment.item")}</th>
                <th className="text-end font-normal">{t("equipment.qty")}</th>
                <th className="text-start font-normal">{t("equipment.window")}</th>
                <th className="text-end font-normal">{t("equipment.back")}</th>
                <th className="text-end font-normal">{t("equipment.damagedLost")}</th>
                <th className="text-end font-normal">{t("equipment.stillOut")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {equipment.map((row) => {
                const overdue = row.status === "active" && num(row.outstanding) > 0 && Date.parse(row.dueBackAt) < now;
                return (
                  <tr key={row.id} className="align-top">
                    <td>
                      {row.variantName ? `${row.productName} · ${row.variantName}` : row.productName}
                      {row.overrideReason ? <span className="block text-ink-3">{t("equipment.override", { reason: row.overrideReason })}</span> : null}
                    </td>
                    <td className="text-end tabular-nums">{fmtQty(row.qty)}</td>
                    <td className={overdue ? "text-status-danger-ink" : ""}>
                      {fmtWhen(row.outAt)} → {fmtWhen(row.dueBackAt)}
                    </td>
                    <td className="text-end tabular-nums">{fmtQty(row.returnedQty)}</td>
                    <td className="text-end tabular-nums">
                      {fmtQty(row.damagedQty)} / {fmtQty(row.lostQty)}
                    </td>
                    <td className="text-end tabular-nums">{row.status === "closed" ? t("equipment.closed") : fmtQty(row.outstanding)}</td>
                    <td className="text-end">
                      {can.logistics && row.status === "active" ? (
                        <div className="flex justify-end gap-1">
                          <Button size="sm" variant="ghost" onClick={() => onReturn(row)}>
                            {t("equipment.return")}
                          </Button>
                          {row.returns.length === 0 ? (
                            <Button size="sm" variant="ghost" onClick={() => void release(row)}>
                              {t("equipment.release")}
                            </Button>
                          ) : null}
                        </div>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <h4 className="text-small font-medium">{t("staff.title")}</h4>
          {can.logistics && session.status !== "cancelled" ? (
            <Button size="sm" variant="outline" onClick={() => onStaff(null)}>
              {t("staff.add")}
            </Button>
          ) : null}
        </div>
        {staff.length === 0 ? (
          <p className="text-small text-ink-3">{t("staff.none")}</p>
        ) : (
          <table className="w-full text-small">
            <thead className="text-ink-3">
              <tr>
                <th className="text-start font-normal">{t("staff.name")}</th>
                <th className="text-start font-normal">{t("staff.role")}</th>
                <th className="text-end font-normal">{t("staff.headcount")}</th>
                <th className="text-end font-normal">{t("staff.hours")}</th>
                <th className="text-end font-normal">{t("staff.cost")}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {staff.map((row) => (
                <tr key={row.id}>
                  <td>
                    {row.name}
                    {row.shiftStartsAt ? <span className="block text-ink-3">{`${fmtTime(row.shiftStartsAt)}–${fmtTime(row.shiftEndsAt)}`}</span> : null}
                  </td>
                  <td>{t(`staff.roles.${row.role}`)}</td>
                  <td className="text-end tabular-nums">{row.headcount}</td>
                  <td className="text-end tabular-nums">{row.hours === null ? "—" : fmtQty(row.hours)}</td>
                  <td className="text-end tabular-nums">{fmtMoney(row.cost)}</td>
                  <td className="text-end">
                    {can.logistics ? (
                      <div className="flex justify-end gap-1">
                        <Button size="sm" variant="ghost" onClick={() => onStaff(row)}>
                          {t("staff.edit")}
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void releaseStaff(row)}>
                          {t("staff.remove")}
                        </Button>
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-medium">
                <td colSpan={4}>{t("staff.total")}</td>
                <td className="text-end tabular-nums">{fmtMoney(session.staffCost)}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        )}
      </div>

      {can.logistics && session.status === "served" ? <CostsRow session={session} hasProject={Boolean(view.projectId)} posted={view.costs.some((cost) => cost.sourceKind === "catering_transport" && cost.sourceId === session.id)} onChanged={onChanged} /> : null}
    </section>
  );
}

function VehicleRow({ session, vehicles, canEdit, onChanged }: { session: SessionLogistics; vehicles: VehicleOptions | null; canEdit: boolean; onChanged: () => void }) {
  const t = useTranslations("catering.c4.logistics.vehicle");
  const [vehicleId, setVehicleId] = useState(session.vehicleId ?? "");
  const [driverId, setDriverId] = useState(session.driverStaffId ?? "");
  const [departAt, setDepartAt] = useState(toLocalInput(session.departAt));
  const [busy, setBusy] = useState(false);

  if (!canEdit) {
    return (
      <p className="text-small">
        <span className="text-ink-3">{t("label")}: </span>
        {[session.vehicleName ?? t("none"), session.driverName, session.departAt ? t("departs", { time: fmtWhen(session.departAt) }) : null].filter(Boolean).join(" · ")}
      </p>
    );
  }

  const save = async () => {
    setBusy(true);
    try {
      const answer = await cPut<{ warnings: string[] }>(`/logistics/sessions/${session.id}/vehicle`, { vehicleId: vehicleId || null, driverStaffId: driverId || null, departAt: fromLocalInput(departAt) });
      toast.success(t("saved"));
      for (const warning of answer.warnings) toast.warning(warning);
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="grid gap-2 sm:grid-cols-4 sm:items-end">
      <div className="space-y-1">
        <Label>{t("vehicle")}</Label>
        <NativeSelect value={vehicleId} onChange={(event) => setVehicleId(event.target.value)}>
          <option value="">{t("none")}</option>
          {(vehicles?.vehicles ?? []).map((vehicle) => (
            <option key={vehicle.id} value={vehicle.id}>
              {[vehicle.registration, vehicle.name, vehicle.status === "maintenance" ? t("maintenance") : null].filter(Boolean).join(" · ")}
            </option>
          ))}
        </NativeSelect>
      </div>
      <div className="space-y-1">
        <Label>{t("driver")}</Label>
        <NativeSelect value={driverId} onChange={(event) => setDriverId(event.target.value)}>
          <option value="">{t("usualDriver")}</option>
          {(vehicles?.drivers ?? []).map((driver) => (
            <option key={driver.id} value={driver.id}>
              {driver.name}
            </option>
          ))}
        </NativeSelect>
      </div>
      <MomentField id="depart-at" label={t("departAt")} value={departAt} onChange={setDepartAt} />
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void save()}>
        {t("save")}
      </Button>
    </div>
  );
}

function CostsRow({ session, hasProject, posted, onChanged }: { session: SessionLogistics; hasProject: boolean; posted: boolean; onChanged: () => void }) {
  const t = useTranslations("catering.c4.logistics.costs");
  const [transport, setTransport] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  if (!hasProject) return <p className="text-small text-ink-3">{t("noProject")}</p>;

  const save = async () => {
    setBusy(true);
    try {
      await cPost(`/logistics/sessions/${session.id}/costs`, { transportCost: transport === "" ? null : num(transport), transportNote: note.trim() || null });
      toast.success(t("written"));
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-control bg-muted p-3">
      <p className="text-small text-ink-3">{t("hint")}</p>
      <div className="grid gap-2 sm:grid-cols-3 sm:items-end">
        {!posted ? (
          <>
            <div className="space-y-1">
              <Label>{t("transport")}</Label>
              <Input type="number" min="0" step="any" value={transport} onChange={(event) => setTransport(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{t("transportNote")}</Label>
              <Input value={note} onChange={(event) => setNote(event.target.value)} />
            </div>
          </>
        ) : (
          <p className="text-small sm:col-span-2">{t("transportWritten")}</p>
        )}
        <Button size="sm" disabled={busy} onClick={() => void save()}>
          {t("write")}
        </Button>
      </div>
    </div>
  );
}
