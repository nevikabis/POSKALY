"use client";

import { useEffect, useState } from "react";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { listBranches, saveDoctorProfile, type ChamberSitting, type DoctorProfile, type DoctorProfileBody } from "./appointments-client";
import { useSay } from "./format";

/**
 * BT T2 Clinic (D-755): one doctor's profile, from Appointments → Staff and skills (shown while Settings → Appointments
 * `doctorProfiles` is on, a clinic's type default): who they are, their weekly chamber hours by branch (bookable time beside
 * Shifts), the consultation service and its fees (new, follow-up within days, report-only within days) and their own serial.
 * Saved whole (`PUT /api/appointments/doctors/:employeeId`); the server's refusals are shown by field.
 */

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
const MONEY = /^\d+(\.\d{1,4})?$/;

export interface DoctorProfileDialogProps {
  employeeId: string;
  name: string;
  profile: DoctorProfile | null;
  services: Array<{ id: string; name: string }>;
  onClose: () => void;
  onSaved: (profile: DoctorProfile) => void;
}

const text = (value: string) => value.trim() || null;
const days = (value: string) => (value.trim() ? Number(value) : null);

/** What the form would send, or the field it stops at (checked as the server checks it). Pure. */
export function doctorProfileBody(form: {
  displayName: string;
  specialty: string;
  degrees: string;
  registrationNo: string;
  chambers: ChamberSitting[];
  consultationProductId: string;
  newFee: string;
  followUpFee: string;
  followUpDays: string;
  reportFee: string;
  reportDays: string;
  ownSerial: boolean;
  consultationSharePct?: string;
  labSharePct?: string;
  isActive: boolean;
}): { body: DoctorProfileBody } | { field: string } {
  for (const field of ["newFee", "followUpFee", "reportFee"] as const) if (form[field].trim() && !MONEY.test(form[field].trim())) return { field };
  // BT T3 (D-756): the share rates, 0 to 100 percent.
  for (const field of ["consultationSharePct", "labSharePct"] as const) {
    const value = (form[field] ?? "").trim();
    if (value && !(MONEY.test(value) && Number(value) <= 100)) return { field };
  }
  for (const field of ["followUpDays", "reportDays"] as const) {
    const value = form[field].trim();
    if (value && !(/^\d+$/.test(value) && Number(value) >= 1 && Number(value) <= 90)) return { field };
  }
  if (Boolean(form.followUpFee.trim()) !== Boolean(form.followUpDays.trim())) return { field: "followUpDays" };
  if (Boolean(form.reportFee.trim()) !== Boolean(form.reportDays.trim())) return { field: "reportDays" };
  if ((form.followUpFee.trim() || form.reportFee.trim()) && !form.newFee.trim()) return { field: "newFee" };
  if (form.newFee.trim() && !form.consultationProductId) return { field: "consultationProductId" };
  for (const [index, sitting] of form.chambers.entries()) if (!sitting.locationId || !(sitting.to > sitting.from)) return { field: `chambers.${index}` };
  return {
    body: {
      displayName: text(form.displayName),
      specialty: text(form.specialty),
      degrees: text(form.degrees),
      registrationNo: text(form.registrationNo),
      chambers: form.chambers,
      consultationProductId: form.consultationProductId || null,
      newFee: text(form.newFee),
      followUpFee: text(form.followUpFee),
      followUpDays: days(form.followUpDays),
      reportFee: text(form.reportFee),
      reportDays: days(form.reportDays),
      ownSerial: form.ownSerial,
      consultationSharePct: text(form.consultationSharePct ?? ""),
      labSharePct: text(form.labSharePct ?? ""),
      isActive: form.isActive,
    },
  };
}

export function DoctorProfileDialog({ employeeId, name, profile, services, onClose, onSaved }: DoctorProfileDialogProps) {
  const say = useSay();
  const [branches, setBranches] = useState<Array<{ id: string; name: string }>>([]);
  const [form, setForm] = useState(() => ({
    displayName: profile?.displayName && profile.displayName !== name ? profile.displayName : "",
    specialty: profile?.specialty ?? "",
    degrees: profile?.degrees ?? "",
    registrationNo: profile?.registrationNo ?? "",
    chambers: profile?.chambers ?? [],
    consultationProductId: profile?.consultationProductId ?? "",
    newFee: profile?.fees.newFee ?? "",
    followUpFee: profile?.fees.followUpFee ?? "",
    followUpDays: profile?.fees.followUpDays ? String(profile.fees.followUpDays) : "",
    reportFee: profile?.fees.reportFee ?? "",
    reportDays: profile?.fees.reportDays ? String(profile.fees.reportDays) : "",
    ownSerial: profile?.ownSerial ?? true,
    consultationSharePct: profile?.consultationSharePct ?? "",
    labSharePct: profile?.labSharePct ?? "",
    isActive: profile?.isActive ?? true,
  }));
  const [bad, setBad] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    listBranches().then(setBranches).catch(() => setBranches([]));
  }, []);

  const set = <K extends keyof typeof form>(key: K, value: (typeof form)[K]) => {
    setBad(null);
    setForm((current) => ({ ...current, [key]: value }));
  };
  const setSitting = (index: number, patch: Partial<ChamberSitting>) => set("chambers", form.chambers.map((sitting, at) => (at === index ? { ...sitting, ...patch } : sitting)));
  const invalid = (field: string) => (bad === field ? true : undefined);

  const save = async () => {
    const outcome = doctorProfileBody(form);
    if ("field" in outcome) return setBad(outcome.field);
    setBusy(true);
    try {
      const saved = await saveDoctorProfile(employeeId, outcome.body);
      toast.success(say("doctor.saved", "Doctor profile saved"));
      onSaved(saved);
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-[620px] overflow-y-auto" data-testid="doctor-profile">
        <DialogHeader>
          <DialogTitle>{say("doctor.title", "{name} · doctor profile", { name })}</DialogTitle>
          <DialogDescription>{say("doctor.helpBookable", "Saving makes the doctor bookable and adds the consultation service to theirs. Chamber hours are their working time at that branch, beside any shift. Fees price the consultation by visit.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="dr-name">{say("doctor.displayName", "Name patients see")}</Label><Input id="dr-name" value={form.displayName} placeholder={`Dr ${name}`} onChange={(event) => set("displayName", event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="dr-specialty">{say("doctor.specialty", "Specialty")}</Label><Input id="dr-specialty" value={form.specialty} onChange={(event) => set("specialty", event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="dr-degrees">{say("doctor.degrees", "Degrees")}</Label><Input id="dr-degrees" value={form.degrees} placeholder="MBBS, FCPS" onChange={(event) => set("degrees", event.target.value)} /></div>
            <div className="space-y-1.5"><Label htmlFor="dr-reg">{say("doctor.registration", "Registration number (BMDC)")}</Label><Input id="dr-reg" value={form.registrationNo} onChange={(event) => set("registrationNo", event.target.value)} /></div>
          </div>

          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{say("doctor.chambers", "Chamber hours")}</legend>
            {form.chambers.length === 0 ? <p className="text-small text-ink-3">{say("doctor.noChambers", "No chamber hours: the doctor is booked by Shifts only.")}</p> : null}
            {form.chambers.map((sitting, index) => (
              <div key={index} className="grid grid-cols-[1fr_1fr_auto_auto_auto] items-center gap-2" data-chamber={index}>
                <NativeSelect aria-label={say("doctor.branch", "Branch")} aria-invalid={invalid(`chambers.${index}`)} value={sitting.locationId} onChange={(event) => setSitting(index, { locationId: event.target.value })}>
                  <option value="">{say("doctor.chooseBranch", "Branch")}</option>
                  {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
                </NativeSelect>
                <NativeSelect aria-label={say("doctor.weekday", "Day")} value={String(sitting.weekday)} onChange={(event) => setSitting(index, { weekday: Number(event.target.value) })}>
                  {WEEKDAYS.map((day, weekday) => <option key={day} value={weekday}>{say(`doctor.day.${weekday}`, day)}</option>)}
                </NativeSelect>
                <Input type="time" className="w-28" aria-label={say("doctor.from", "From")} aria-invalid={invalid(`chambers.${index}`)} value={sitting.from} onChange={(event) => setSitting(index, { from: event.target.value })} />
                <Input type="time" className="w-28" aria-label={say("doctor.to", "To")} aria-invalid={invalid(`chambers.${index}`)} value={sitting.to} onChange={(event) => setSitting(index, { to: event.target.value })} />
                <Button variant="ghost" size="icon" aria-label={say("create.remove", "Remove")} onClick={() => set("chambers", form.chambers.filter((_, at) => at !== index))}><X className="size-4" aria-hidden /></Button>
              </div>
            ))}
            <Button variant="ghost" size="sm" onClick={() => set("chambers", [...form.chambers, { locationId: branches[0]?.id ?? "", weekday: 6, from: "17:00", to: "21:00" }])}><Plus className="me-1 size-3.5" aria-hidden />{say("doctor.addChamber", "Add hours")}</Button>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{say("doctor.fees", "Consultation fees")}</legend>
            <div className="space-y-1.5">
              <Label htmlFor="dr-service">{say("doctor.service", "Consultation service")}</Label>
              <NativeSelect id="dr-service" aria-invalid={invalid("consultationProductId")} value={form.consultationProductId} onChange={(event) => set("consultationProductId", event.target.value)}>
                <option value="">{say("doctor.noService", "None: the service's own price")}</option>
                {services.map((service) => <option key={service.id} value={service.id}>{service.name}</option>)}
              </NativeSelect>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5"><Label htmlFor="dr-new">{say("doctor.newFee", "New patient")}</Label><Input id="dr-new" inputMode="decimal" aria-invalid={invalid("newFee")} value={form.newFee} onChange={(event) => set("newFee", event.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="dr-follow">{say("doctor.followUpFee", "Follow-up")}</Label><Input id="dr-follow" inputMode="decimal" aria-invalid={invalid("followUpFee")} value={form.followUpFee} onChange={(event) => set("followUpFee", event.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="dr-follow-days">{say("doctor.followUpDays", "Within (days)")}</Label><Input id="dr-follow-days" inputMode="numeric" aria-invalid={invalid("followUpDays")} value={form.followUpDays} placeholder="7" onChange={(event) => set("followUpDays", event.target.value)} /></div>
              <div className="space-y-1.5 sm:col-start-2"><Label htmlFor="dr-report">{say("doctor.reportFee", "Report only")}</Label><Input id="dr-report" inputMode="decimal" aria-invalid={invalid("reportFee")} value={form.reportFee} onChange={(event) => set("reportFee", event.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="dr-report-days">{say("doctor.reportDays", "Within (days)")}</Label><Input id="dr-report-days" inputMode="numeric" aria-invalid={invalid("reportDays")} value={form.reportDays} placeholder="15" onChange={(event) => set("reportDays", event.target.value)} /></div>
            </div>
            <p className="text-caption text-ink-3">{say("doctor.feesHelp", "A follow-up counts from the patient's last full-fee visit with this doctor.")}</p>
          </fieldset>

          <fieldset className="space-y-2">
            <legend className="text-small font-medium">{say("doctor.share", "Doctor's share")}</legend>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5"><Label htmlFor="dr-share-consult">{say("doctor.consultationShare", "Of consultations (%)")}</Label><Input id="dr-share-consult" inputMode="decimal" aria-invalid={invalid("consultationSharePct")} value={form.consultationSharePct} placeholder="0" onChange={(event) => set("consultationSharePct", event.target.value)} /></div>
              <div className="space-y-1.5"><Label htmlFor="dr-share-lab">{say("doctor.labShare", "Of tests ordered (%)")}</Label><Input id="dr-share-lab" inputMode="decimal" aria-invalid={invalid("labSharePct")} value={form.labSharePct} placeholder="0" onChange={(event) => set("labSharePct", event.target.value)} /></div>
            </div>
            <p className="text-caption text-ink-3">{say("doctor.shareHelp", "Counted on what the bills come to after discount, less refunds, in Doctor settlements.")}</p>
          </fieldset>

          <label className="flex items-center justify-between text-small"><span>{say("doctor.ownSerial", "Own serial at each chamber branch")}</span><Switch checked={form.ownSerial} onCheckedChange={(value) => set("ownSerial", value)} /></label>
          {profile?.serials.length ? <p className="text-caption text-ink-3">{say("doctor.serials", "Serial letter: {letters}", { letters: profile.serials.map((serial) => serial.letter).join(", ") })}</p> : null}
          <label className="flex items-center justify-between text-small"><span>{say("doctor.active", "Active")}</span><Switch checked={form.isActive} onCheckedChange={(value) => set("isActive", value)} /></label>
          {bad ? <p role="alert" className="text-small text-status-danger-ink">{say("doctor.fix", "Check the highlighted field.")}</p> : null}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button>
          <Button disabled={busy} onClick={() => void save()} data-doctor-save>{say("common.save", "Save")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
