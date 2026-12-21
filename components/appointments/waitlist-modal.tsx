"use client";

import { useEffect, useState } from "react";
import { Button, PlainButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { addWaitlist, listStaff, searchCustomers, type StaffSetup, type TimeOfDay } from "./appointments-client";
import { useSay } from "./format";
import { useShell } from "@/components/shell/shell-provider";

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** SV7 "Add to waiting list" (modal 520): who, for which days and time of day, which person, a note. `POST /api/appointments/waitlist`. */
export function WaitlistModal({ locationId, productId, day, onClose }: { locationId: string; productId: string; day: string; onClose: () => void }) {
  const say = useSay();
  // Clinic port fixes: a clinic waits for a doctor, not "Staff".
  const isClinic = useShell()?.features?.includes("clinic.records") === true;
  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<Array<{ id: string; name: string; phone: string | null }>>([]);
  const [customer, setCustomer] = useState<{ id: string; name: string } | null>(null);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const [timeOfDay, setTimeOfDay] = useState<TimeOfDay>("any");
  const [employeeId, setEmployeeId] = useState("");
  const [note, setNote] = useState("");
  const [staff, setStaff] = useState<StaffSetup[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    listStaff({ locationId }).then((answer) => setStaff(answer.items.filter((person) => person.isBookable))).catch(() => setStaff([]));
  }, [locationId]);
  useEffect(() => {
    if (term.trim().length < 2) return void setHits([]);
    const timer = setTimeout(() => searchCustomers(term.trim()).then(setHits).catch(() => setHits([])), 250);
    return () => clearTimeout(timer);
  }, [term]);
  const save = async () => {
    setBusy(true);
    try {
      await addWaitlist({ locationId, productId, ...(customer ? { customerId: customer.id } : { newCustomer: { name: name.trim(), phone: phone.trim() || null } }), weekdays, timeOfDay, employeeId: employeeId || null, fromDay: day, note: note.trim() || null });
      toast.success(say("waitlist.added", "Added to the waiting list"));
      onClose();
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      {/* Opened from the appointment drawer, so above its sheet (z-80/90), as the drawer's own dialogs. */}
      <DialogContent className="z-[110] max-w-[520px]">
        <DialogHeader><DialogTitle>{say("waitlist.title", "Add to waiting list")}</DialogTitle><DialogDescription>{say("waitlist.help", "We offer a freed time to the first match.")}</DialogDescription></DialogHeader>
        <div className="space-y-3">
          {customer ? <p className="text-body">{customer.name} <Button variant="link" size="sm" onClick={() => setCustomer(null)}>{say("create.change", "Change")}</Button></p> : (
            <div className="space-y-2">
              <Input aria-label={isClinic ? say("create.patient", "Patient") : say("create.customerSearch", "Search by name or phone")} placeholder={say("create.customerSearch", "Search by name or phone")} value={term} onChange={(event) => setTerm(event.target.value)} />
              {hits.map((hit) => <PlainButton key={hit.id} type="button" className="block w-full rounded-field px-3 py-1.5 text-start text-small hover:bg-muted" onClick={() => setCustomer(hit)}>{hit.name} {hit.phone ? <span className="text-ink-3">{hit.phone}</span> : null}</PlainButton>)}
              <div className="grid gap-2 sm:grid-cols-2"><Input aria-label={say("create.name", "Name")} placeholder={say("waitlist.newName", "Or a new name")} value={name} onChange={(event) => setName(event.target.value)} /><Input aria-label={say("create.phone", "Phone")} placeholder={say("create.phone", "Phone")} value={phone} onChange={(event) => setPhone(event.target.value)} /></div>
            </div>
          )}
          <fieldset className="space-y-1.5"><legend className="text-small font-medium">{say("waitlist.days", "Days")}</legend><div className="flex flex-wrap gap-3">{WEEKDAYS.map((word, index) => <label key={word} className="flex items-center gap-1.5 text-small"><Checkbox checked={weekdays.includes(index)} onCheckedChange={(value) => setWeekdays((current) => (value === true ? [...current, index] : current.filter((entry) => entry !== index)))} />{say(`waitlist.day${index}`, word)}</label>)}</div></fieldset>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5"><Label htmlFor="wl-tod">{say("waitlist.timeOfDay", "Time of day")}</Label><NativeSelect id="wl-tod" value={timeOfDay} onChange={(event) => setTimeOfDay(event.target.value as TimeOfDay)}><option value="any">{say("waitlist.any", "Any time")}</option><option value="morning">{say("slots.morning", "Morning")}</option><option value="afternoon">{say("slots.afternoon", "Afternoon")}</option><option value="evening">{say("slots.evening", "Evening")}</option></NativeSelect></div>
            <div className="space-y-1.5"><Label htmlFor="wl-staff">{isClinic ? say("create.doctor", "Doctor") : say("create.staff", "Staff")}</Label><NativeSelect id="wl-staff" value={employeeId} onChange={(event) => setEmployeeId(event.target.value)}><option value="">{say("create.anyone", "Anyone available")}</option>{staff.map((person) => <option key={person.employeeId} value={person.employeeId}>{person.name}</option>)}</NativeSelect></div>
          </div>
          <div className="space-y-1.5"><Label htmlFor="wl-note">{say("create.note", "Note")}</Label><Textarea id="wl-note" rows={2} value={note} onChange={(event) => setNote(event.target.value)} /></div>
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button><Button onClick={() => void save()} disabled={busy || (!customer && !name.trim())}>{say("waitlist.add", "Add")}</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
