"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { cGet, cPost, cPut, fmtTime, num, STAFF_ROLES, type RosterShift, type SessionLogistics, type StaffRole, type StaffRow } from "./logistics-api";

/**
 * BT Catering C4 (D-808): add staff to a session, or change a row. With HR on, a roster shift of the session's day and branch
 * can be picked (its person, hours and times come from HR); otherwise, or for hired hands, a name (or a group: a role and a
 * count), hours and what they cost. The cost goes to the event's project once the session was served.
 */
export function StaffDialog({ session, row, hrOn, onClose, onDone }: { session: SessionLogistics; row: StaffRow | null; hrOn: boolean; onClose: () => void; onDone: () => void }) {
  const t = useTranslations("catering.c4.logistics.staff");
  const [shifts, setShifts] = useState<RosterShift[]>([]);
  const [shiftId, setShiftId] = useState(row?.shiftId ?? "");
  const [name, setName] = useState(row?.name ?? "");
  const [role, setRole] = useState<StaffRole>(row?.role ?? "helper");
  const [headcount, setHeadcount] = useState(String(row?.headcount ?? 1));
  const [hours, setHours] = useState(row?.hours ?? "");
  const [cost, setCost] = useState(row ? row.cost : "0");
  const [note, setNote] = useState(row?.note ?? "");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!hrOn || row) return;
    cGet<{ hrOn: boolean; shifts: RosterShift[] }>(`/logistics/sessions/${session.id}/roster`)
      .then((answer) => setShifts(answer.shifts))
      .catch(() => setShifts([]));
  }, [hrOn, row, session.id]);

  const fromShift = Boolean(shiftId) && !row;

  const save = async () => {
    setBusy(true);
    const body = {
      ...(fromShift ? { shiftId } : { name: name.trim() || null }),
      role,
      headcount: Math.max(1, Math.trunc(num(headcount))),
      hours: hours === "" ? null : num(hours),
      cost: num(cost),
      note: note.trim() || null,
    };
    try {
      if (row) await cPut(`/logistics/staff/${row.id}`, body);
      else await cPost(`/logistics/sessions/${session.id}/staff`, body);
      toast.success(t("done"));
      onDone();
    } catch (error) {
      toast.error(describeApiError(error, t("failed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className="max-w-md" data-testid="catering-staff">
        <DialogHeader>
          <DialogTitle>{row ? t("editTitle", { name: row.name }) : t("addTitle", { session: session.name })}</DialogTitle>
        </DialogHeader>
        <div className="space-y-3 text-small">
          {hrOn && !row ? (
            <div className="space-y-1">
              <Label>{t("shift")}</Label>
              <NativeSelect value={shiftId} onChange={(event) => setShiftId(event.target.value)}>
                <option value="">{t("noShift")}</option>
                {shifts.map((shift) => (
                  <option key={shift.id} value={shift.id}>
                    {`${shift.name} · ${fmtTime(shift.startsAt)}–${fmtTime(shift.endsAt)}${shift.label ? ` · ${shift.label}` : ""}`}
                  </option>
                ))}
              </NativeSelect>
              {shifts.length === 0 ? <p className="text-ink-3">{t("noShifts")}</p> : null}
            </div>
          ) : null}
          {!hrOn && !row ? <p className="text-ink-3">{t("hrOff")}</p> : null}
          {!fromShift ? (
            <div className="space-y-1">
              <Label>{t("name")}</Label>
              <Input value={name} onChange={(event) => setName(event.target.value)} placeholder={t("namePlaceholder")} />
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1">
              <Label>{t("role")}</Label>
              <NativeSelect value={role} onChange={(event) => setRole(event.target.value as StaffRole)}>
                {STAFF_ROLES.map((value) => (
                  <option key={value} value={value}>
                    {t(`roles.${value}`)}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-1">
              <Label>{t("headcount")}</Label>
              <Input type="number" min="1" step="1" value={headcount} disabled={fromShift} onChange={(event) => setHeadcount(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{t("hours")}</Label>
              <Input type="number" min="0" step="any" value={hours} placeholder={fromShift ? t("hoursFromShift") : ""} onChange={(event) => setHours(event.target.value)} />
            </div>
            <div className="space-y-1">
              <Label>{t("cost")}</Label>
              <Input type="number" min="0" step="any" value={cost} onChange={(event) => setCost(event.target.value)} />
            </div>
          </div>
          <div className="space-y-1">
            <Label>{t("note")}</Label>
            <Input value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>{t("cancel")}</Button>
          <Button disabled={busy || (!fromShift && !name.trim())} onClick={() => void save()}>
            {t("save")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
