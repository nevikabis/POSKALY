"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { Users } from "@/components/icons/i/users";
import Link from "@/components/language/link";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Switch } from "@/components/ui/switch";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { TABS_LIST_CLASS, TABS_TRIGGER_CLASS } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { ActionBar } from "@/components/common/action-bar";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { TableFrame } from "@/components/common/table-frame";
import { describeApiError } from "@/lib/api/client";
import { DEFAULT_APPOINTMENT_SETTINGS, type StaffLevel } from "@/lib/appointments/appointment-settings";
import { listServiceProducts, listStaff, readAppointmentSettings, readDoctorProfiles, saveStaff, saveStaffMatrix, type DoctorProfile, type StaffSetup } from "./appointments-client";
import { DoctorProfileDialog } from "./doctor-profile-dialog";
import { useSay } from "./format";
import { StarterServicesCard } from "./starter-services-card";

/**
 * SV3 Staff and skills (A1 with a segmented List · Matrix): who can be booked, for which services and at which level. Working
 * hours stay in HR shifts. The Matrix (a person per column, a service per row) keeps its changes in a sticky save bar and saves
 * them through `PUT /api/appointments/staff`; one person's set-up is a modal. Needs `appointments.settings`.
 *
 * CLN-A (D-941): the doctors' switch comes with the doctors' list (`GET /api/appointments/doctors` `enabled`), which
 * every `appointments.settings` holder may read; the settings document needs a `settings.*` key a clinic manager does not
 * hold, so it is read for the levels only, and when it is refused the levels are the ones the staff already wear.
 */
export function StaffPage() {
  const say = useSay();
  const [staff, setStaff] = useState<StaffSetup[] | null>(null);
  const [services, setServices] = useState<Array<{ id: string; name: string }>>([]);
  const [levels, setLevels] = useState<StaffLevel[]>(DEFAULT_APPOINTMENT_SETTINGS.levels);
  const [failed, setFailed] = useState<string | null>(null);
  const [mode, setMode] = useState<"list" | "matrix">("list");
  const [search, setSearch] = useState("");
  const [editing, setEditing] = useState<StaffSetup | null>(null);
  const [changes, setChanges] = useState<Record<string, Set<string>>>({});
  const [saving, setSaving] = useState(false);
  // BT T2 Clinic (D-755): doctors' profiles, while Settings → Appointments `doctorProfiles` is on (a clinic's type default).
  const [doctorsOn, setDoctorsOn] = useState(false);
  const [doctors, setDoctors] = useState<Record<string, DoctorProfile>>({});
  const [doctorFor, setDoctorFor] = useState<StaffSetup | null>(null);
  // CLN-A (D-941): the settings document was refused (no `settings.*` key): the levels are read off the staff.
  const [levelsUnread, setLevelsUnread] = useState(false);
  const loadDoctors = useCallback(() => {
    readDoctorProfiles()
      .then((answer) => {
        setDoctorsOn(answer.enabled);
        setDoctors(Object.fromEntries(answer.items.map((item) => [item.employeeId, item])));
      })
      .catch(() => {
        setDoctorsOn(false);
        setDoctors({});
      });
  }, []);

  const load = useCallback(() => {
    setFailed(null);
    listStaff().then((answer) => setStaff(answer.items)).catch((caught) => setFailed(describeApiError(caught, say("staff.loadFailed", "Could not load staff"))));
  }, [say]);
  useEffect(() => {
    load();
    listServiceProducts().then(setServices).catch(() => setServices([]));
    loadDoctors();
    readAppointmentSettings()
      .then((answer) => setLevels((answer.data.levels as StaffLevel[] | undefined) ?? []))
      .catch(() => setLevelsUnread(true));
  }, [load, loadDoctors]);
  const levelsShown = useMemo<StaffLevel[]>(() => {
    if (!levelsUnread) return levels;
    const worn = new Map<string, string>();
    for (const person of staff ?? []) if (person.levelId && person.levelName) worn.set(person.levelId, person.levelName);
    return [...worn].map(([id, name]) => ({ id, name }));
  }, [levelsUnread, levels, staff]);

  const shown = (staff ?? []).filter((person) => !search.trim() || person.name.toLowerCase().includes(search.trim().toLowerCase()));
  const bookable = (staff ?? []).filter((person) => person.isBookable);
  const has = (person: StaffSetup, serviceId: string) => (changes[person.employeeId] ?? new Set(person.serviceIds)).has(serviceId);
  const toggle = (person: StaffSetup, serviceId: string, on: boolean) =>
    setChanges((current) => {
      const next = new Set(current[person.employeeId] ?? person.serviceIds);
      if (on) next.add(serviceId);
      else next.delete(serviceId);
      return { ...current, [person.employeeId]: next };
    });
  const changeCount = useMemo(() => Object.entries(changes).reduce((sum, [id, set]) => { const base = new Set(staff?.find((person) => person.employeeId === id)?.serviceIds ?? []); let diff = 0; for (const value of set) if (!base.has(value)) diff++; for (const value of base) if (!set.has(value)) diff++; return sum + diff; }, 0), [changes, staff]);
  const saveMatrix = async () => {
    setSaving(true);
    try {
      await saveStaffMatrix(Object.entries(changes).map(([employeeId, set]) => ({ employeeId, serviceIds: [...set] })));
      setChanges({});
      toast.success(say("staff.saved", "Saved"));
      load();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <PageShell data-testid="appointments-staff">
      <PageHeader title={say("staff.title", "Staff and skills")} count={staff?.length} description={doctorsOn ? say("staff.descriptionDoctors", "Who can be booked and for what. Working hours come from Shifts and, for a doctor, their chamber hours.") : say("staff.description", "Who can be booked and for what. Working hours come from Shifts.")} secondary={[<Button key="shifts" variant="outline" asChild><Link href="/hr/shifts">{say("staff.openShifts", "Open shifts")}</Link></Button>]} />
      {/* BT T2 (D-753): the type's starter services, until each is added. */}
      <StarterServicesCard
        onAdded={() => {
          listServiceProducts().then(setServices).catch(() => setServices([]));
          load();
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-full sm:w-72" value={search} onChange={(event) => setSearch(event.target.value)} placeholder={say("staff.search", "Search staff")} aria-label={say("staff.search", "Search staff")} />
        {/* Owner, 26 Nov 2026: a view toggle is the kit's segmented tabs (ui/tabs.tsx). */}
        <div role="tablist" aria-label={say("staff.view", "View")} className={cn(TABS_LIST_CLASS, "ms-auto hidden md:inline-flex")}>
          {(["list", "matrix"] as const).map((value) => <button key={value} type="button" role="tab" aria-selected={mode === value} data-state={mode === value ? "active" : "inactive"} onClick={() => setMode(value)} className={TABS_TRIGGER_CLASS}>{value === "list" ? say("staff.list", "List") : say("staff.matrix", "Matrix")}</button>)}
        </div>
      </div>

      {failed ? <EmptyState kind="error" title={failed} onRetry={load} retryLabel={say("common.retry", "Retry")} /> : staff === null ? <div className="space-y-2" aria-busy="true">{[0, 1, 2, 3, 4].map((row) => <Skeleton key={row} className="h-11 w-full" />)}</div> : staff.length === 0 ? (
        <EmptyState kind="empty" icon={<Users />} title={say("staff.empty", "Add staff first")} description={say("staff.emptyHelp", "People come from HR. Add them there, then choose what they do here.")} secondary={<Button variant="outline" asChild><Link href="/hr/employees">{say("staff.goStaff", "Go to staff")}</Link></Button>} />
      ) : mode === "list" ? (
        <TableFrame tableClassName="min-w-[760px]">
          <TableHeader><TableRow><TableHead>{say("staff.col.person", "Person")}</TableHead><TableHead>{say("staff.col.bookable", "Bookable")}</TableHead><TableHead>{say("staff.level", "Level")}</TableHead><TableHead>{say("staff.col.services", "Services")}</TableHead><TableHead>{say("staff.col.skills", "Skills")}</TableHead><TableHead /></TableRow></TableHeader>
          <TableBody>
            {shown.map((person) => (
              <TableRow key={person.employeeId} className="cursor-pointer" onClick={() => setEditing(person)}>
                <TableCell><div className="flex items-center gap-3"><Avatar className="size-8"><AvatarFallback>{person.name.slice(0, 1)}</AvatarFallback></Avatar><div><div className="text-body font-medium text-ink">{doctors[person.employeeId]?.displayName ?? person.name}</div><div className="text-caption text-ink-3">{[person.role, doctors[person.employeeId]?.specialty].filter(Boolean).join(" · ")}</div></div></div></TableCell>
                <TableCell><Badge variant={person.isBookable ? "success" : "neutral"}>{person.isBookable ? say("resources.on", "On") : say("resources.off", "Off")}</Badge></TableCell>
                <TableCell className="text-small text-ink-2">{person.levelName ?? "–"}</TableCell>
                <TableCell className="text-small tabular-nums text-ink-2">{say("staff.ofTotal", "{n} of {total}", { n: person.serviceIds.length, total: services.length })}</TableCell>
                <TableCell className="text-small text-ink-2">{person.skills.slice(0, 3).join(", ")}{person.skills.length > 3 ? ` +${person.skills.length - 3}` : ""}</TableCell>
                <TableCell className="text-end">
                  {doctorsOn ? <Button size="sm" variant="ghost" data-doctor-open={person.employeeId} onClick={(event) => { event.stopPropagation(); setDoctorFor(person); }}>{doctors[person.employeeId] ? say("doctor.edit", "Doctor profile") : say("doctor.add", "Make a doctor")}</Button> : null}
                  <Button size="sm" variant="ghost">{say("resources.edit", "Edit")}</Button>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      ) : (
        <TableFrame tableClassName="min-w-[640px]">
          <TableHeader><TableRow><TableHead className="sticky start-0 min-w-60 bg-card">{say("staff.col.services", "Services")}</TableHead>{bookable.map((person) => <TableHead key={person.employeeId} className="w-[72px] text-center">{person.name.split(" ")[0]}</TableHead>)}</TableRow></TableHeader>
          <TableBody>
            {services.map((service) => (
              <TableRow key={service.id}>
                <TableCell className="sticky start-0 bg-card text-body">{service.name}</TableCell>
                {bookable.map((person) => <TableCell key={person.employeeId} className="text-center"><Checkbox checked={has(person, service.id)} onCheckedChange={(value) => toggle(person, service.id, value === true)} aria-label={`${person.name}: ${service.name}`} /></TableCell>)}
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}

      {/* One save bar, sticky at the foot of the page's column (B3), shown only while the matrix has changes. */}
      <ActionBar visible={changeCount > 0} note={say("staff.unsavedCount", "{n} unsaved changes", { n: changeCount })}>
        <Button variant="ghost" onClick={() => setChanges({})}>{say("staff.discard", "Discard")}</Button>
        <Button disabled={saving} onClick={() => void saveMatrix()}>{say("common.save", "Save")}</Button>
      </ActionBar>

      {doctorFor ? <DoctorProfileDialog employeeId={doctorFor.employeeId} name={doctorFor.name} profile={doctors[doctorFor.employeeId] ?? null} services={services} onClose={() => setDoctorFor(null)} onSaved={(saved) => { setDoctorFor(null); setDoctors((current) => ({ ...current, [saved.employeeId]: saved })); load(); }} /> : null}
      {editing ? <StaffDialog person={editing} services={services} levels={levelsShown} doctor={Boolean(doctors[editing.employeeId]?.isActive)} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); load(); }} /> : null}
    </PageShell>
  );
}

function StaffDialog({ person, services, levels, doctor = false, onClose, onSaved }: { person: StaffSetup; services: Array<{ id: string; name: string }>; levels: StaffLevel[]; doctor?: boolean; onClose: () => void; onSaved: () => void }) {
  const say = useSay();
  const [isBookable, setIsBookable] = useState(person.isBookable);
  const [bookableOnline, setBookableOnline] = useState(person.bookableOnline);
  const [levelId, setLevelId] = useState(person.levelId ?? "");
  const [serviceIds, setServiceIds] = useState(person.serviceIds);
  const [skills, setSkills] = useState(person.skills.join(", "));
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[520px]">
        <DialogHeader><DialogTitle>{say("staff.dialogTitle", "{name} · appointments", { name: person.name })}</DialogTitle><DialogDescription>{doctor ? say("staff.dialogHelpDoctor", "Working hours come from Shifts and this doctor's chamber hours (Doctor profile).") : say("staff.dialogHelp", "Working hours come from Shifts.")}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          <label className="flex items-center justify-between text-small"><span>{say("staff.canBook", "Can be booked")}</span><Switch checked={isBookable} onCheckedChange={setIsBookable} /></label>
          <label className="flex items-center justify-between text-small"><span>{say("staff.online", "Bookable online")}</span><Switch checked={bookableOnline} onCheckedChange={setBookableOnline} /></label>
          <div className="space-y-1.5"><Label htmlFor="st-level">{say("staff.level", "Level")}</Label><NativeSelect id="st-level" value={levelId} onChange={(event) => setLevelId(event.target.value)}><option value="">–</option>{levels.map((level) => <option key={level.id} value={level.id}>{level.name}</option>)}</NativeSelect></div>
          <fieldset className="space-y-1.5"><legend className="text-small font-medium">{say("staff.col.services", "Services")}</legend><div className="max-h-44 space-y-1 overflow-y-auto rounded-field border border-border p-2">{services.map((service) => <label key={service.id} className="flex items-center gap-2 text-small"><Checkbox checked={serviceIds.includes(service.id)} onCheckedChange={(value) => setServiceIds((current) => (value === true ? [...new Set([...current, service.id])] : current.filter((entry) => entry !== service.id)))} />{service.name}</label>)}</div></fieldset>
          <div className="space-y-1.5"><Label htmlFor="st-skills">{say("staff.col.skills", "Skills")}</Label><Input id="st-skills" value={skills} onChange={(event) => setSkills(event.target.value)} placeholder={say("staff.skillsHelp", "Separate with commas")} /></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button><Button disabled={busy} onClick={async () => { setBusy(true); try { await saveStaff(person.employeeId, { isBookable, bookableOnline, levelId: levelId || null, serviceIds, skills: skills.split(",").map((entry) => entry.trim()).filter(Boolean) }); onSaved(); } catch (caught) { toast.error(describeApiError(caught, say("drawer.failed", "That did not work"))); setBusy(false); } }}>{say("common.save", "Save")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
