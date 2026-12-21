"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import Link from "@/components/language/link";
import { Plus } from "@/components/icons/i/plus";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { describeApiError } from "@/lib/api/client";
import { useRouter } from "@/hooks/use-locale-navigation";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { Printer } from "@/components/icons/i/printer";
import { useShell } from "@/components/shell/shell-provider";
import { useDays } from "@/lib/format/use-days";
import { printHtmlInBrowser } from "@/lib/pos/receipt-print";
import { PatientAlert, patientSummaryLine, usePatientCard } from "./patient-alert";
import { prescriptionHtml } from "./prescription-print";
import { completeAppointment, listServiceProducts } from "../appointments/appointments-client";
import { stashAppointmentCart, tillPathFor } from "../appointments/till-handoff";
import { labTillLinesOf } from "./lab-till";
import { dayOf, useSay, whenLabel, type Say } from "../appointments/format";
import { amendVisit, createLabOrder, getVisit, labCartOfPatient, labTestChoices, listLabOrders, prescriptionSheet, saveNote, saveVitals, signVisit, visitHistory, vitalsBodyOf, voidVisit, type LabOrder, type LabTestChoice, type NoteBody, type PrescriptionSheet, type PrescriptionLine, type Revision, type Visit } from "./clinic-client";

/**
 * BT T3 Clinic (D-756): one visit's record, at `/clinic/visits/:id`. The nurse's part (complaint and vitals, `clinic.record_vitals`)
 * and the doctor's (diagnosis, note, plan, follow-up, referral and the prescription, `clinic.write_notes`), each saved on its own;
 * Sign closes it; a signed record changes only by Amend (a reason) or Void (a reason). The tests the doctor orders, and the record's
 * edit history. Every save sends the version read: someone else's save first is a 409 that says reload.
 */

export interface VisitPageProps {
  visitId: string;
  zone: string;
  canVitals: boolean;
  canNotes: boolean;
  canOrder: boolean;
  /** Clinic port B (posmic CLN-B, D-942): "Bill the visit" (completes the appointment and opens the till: `appointments.book` and `pos.access`). */
  canBill?: boolean;
}

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; visit: Visit };

const blankLine = (): PrescriptionLine => ({ medicine: "", productId: null, dose: null, frequency: null, durationDays: null, instructions: null });
const numberText = (value: number | null) => (value === null ? "" : String(value));

function vitalsFormOf(visit: Visit) {
  return { complaint: visit.complaint ?? "", bpSystolic: numberText(visit.vitals.bpSystolic), bpDiastolic: numberText(visit.vitals.bpDiastolic), pulse: numberText(visit.vitals.pulse), temperatureC: numberText(visit.vitals.temperatureC), weightKg: numberText(visit.vitals.weightKg) };
}
function noteFormOf(visit: Visit) {
  return { diagnosis: visit.diagnosis ?? "", note: visit.note ?? "", plan: visit.plan ?? "", followUpOn: visit.followUpOn ?? "", referral: visit.referral ?? "", prescription: visit.prescription.length ? visit.prescription : [] };
}
/** What the doctor's form would send. Pure. */
export function noteBodyOf(form: ReturnType<typeof noteFormOf>): { body: NoteBody } | { field: string } {
  const lines = form.prescription.filter((line) => line.medicine.trim() || line.dose || line.frequency || line.instructions);
  for (const [index, line] of lines.entries()) {
    if (!line.medicine.trim()) return { field: `prescription.${index}.medicine` };
    if (line.durationDays !== null && !(Number.isInteger(line.durationDays) && line.durationDays >= 1 && line.durationDays <= 3650)) return { field: `prescription.${index}.durationDays` };
  }
  if (form.followUpOn && !/^\d{4}-\d{2}-\d{2}$/.test(form.followUpOn)) return { field: "followUpOn" };
  const text = (value: string) => value.trim() || null;
  return {
    body: {
      diagnosis: text(form.diagnosis),
      note: text(form.note),
      plan: text(form.plan),
      followUpOn: form.followUpOn || null,
      referral: text(form.referral),
      prescription: lines.map((line) => ({ medicine: line.medicine.trim(), productId: line.productId, dose: line.dose?.trim() || null, frequency: line.frequency?.trim() || null, durationDays: line.durationDays, instructions: line.instructions?.trim() || null })),
    },
  };
}

export function VisitPage({ visitId, zone, canVitals, canNotes, canOrder, canBill = false }: VisitPageProps) {
  const say = useSay();
  const locale = useLocale();
  const router = useRouter();
  const [billing, setBilling] = useState(false);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  // Clinic port C (posmic CLN-C, D-943): the patient's allergies, conditions, age and sex, above everything written about this visit.
  const patient = usePatientCard(load.state === "ready" ? load.visit.customerId : null);
  const words = useFallbackTranslator(useTranslations());
  const days = useDays();
  const clinic = useShell()?.businessName ?? "";
  const [vitals, setVitals] = useState<ReturnType<typeof vitalsFormOf> | null>(null);
  const [note, setNote] = useState<ReturnType<typeof noteFormOf> | null>(null);
  const [bad, setBad] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [orders, setOrders] = useState<LabOrder[]>([]);
  const [history, setHistory] = useState<Revision[] | null>(null);
  const [asking, setAsking] = useState<null | "amend" | "void">(null);
  const [ordering, setOrdering] = useState(false);
  // A signed record: Amend opens the fields; "Save amendment" asks the reason.
  const [amending, setAmending] = useState(false);

  const show = useCallback((visit: Visit) => {
    setLoad({ state: "ready", visit });
    setVitals(vitalsFormOf(visit));
    setNote(noteFormOf(visit));
    setBad(null);
    setAmending(false);
  }, []);
  const reload = useCallback(async () => {
    try {
      const visit = await getVisit(visitId);
      show(visit);
      setOrders(await listLabOrders({ encounterId: visitId, state: "all" }).catch(() => []));
      setHistory(null);
    } catch (caught) {
      setLoad({ state: "error", message: describeApiError(caught, say("clinic.loadFailed", "Could not load the record")) });
    }
  }, [say, show, visitId]);
  useEffect(() => {
    void reload();
  }, [reload]);

  if (load.state === "loading" || !vitals || !note) return <div className="mx-auto max-w-[1000px] space-y-3 p-6" aria-busy="true">{[0, 1, 2].map((row) => <Skeleton key={row} className="h-24 w-full" />)}</div>;
  if (load.state === "error") return <div className="mx-auto max-w-[1000px] p-6"><p role="alert" className="text-status-danger-ink">{load.message}</p><Button variant="outline" onClick={() => void reload()}>{say("common.retry", "Retry")}</Button></div>;
  const visit = load.visit;
  const open = visit.status === "open";
  const signed = visit.status === "signed";

  const run = async (work: () => Promise<Visit>, words: string) => {
    setBusy(true);
    try {
      show(await work());
      toast.success(words);
      setHistory(null);
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
    } finally {
      setBusy(false);
    }
  };
  const saveVitalsNow = () => {
    const outcome = vitalsBodyOf(vitals);
    if ("field" in outcome) return setBad(outcome.field);
    void run(() => saveVitals(visit.id, visit.version, outcome.body), say("clinic.vitalsSaved", "Vitals saved"));
  };
  const saveNoteNow = () => {
    const outcome = noteBodyOf(note);
    if ("field" in outcome) return setBad(outcome.field);
    void run(() => saveNote(visit.id, visit.version, outcome.body), say("clinic.noteSaved", "Note saved"));
  };
  // Clinic port B (posmic CLN-B, D-942): one bill for the visit: the consultation and every test ordered at it not billed yet.
  // Nothing left to bill is a 409 (the consultation goes alone); another failure says so, and the tests wait in Lab → To bill.
  const billVisit = async () => {
    if (!visit.appointmentId) return;
    setBilling(true);
    try {
      const tests = await labCartOfPatient({ customerId: visit.customerId, locationId: visit.locationId, encounterId: visit.id }).catch((caught: unknown) => {
        if ((caught as { status?: number } | null)?.status !== 409) toast.warning(say("clinic.testsNotAdded", "The tests could not be added. Bill them from Lab after this sale."));
        return null;
      });
      const { cart } = await completeAppointment(visit.appointmentId, "till");
      if (!cart) throw new Error("no cart");
      stashAppointmentCart(cart, {}, tests ? labTillLinesOf(tests) : []);
      router.push(tillPathFor(visit.appointmentId));
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
      setBilling(false);
    }
  };
  // Clinic port C (posmic CLN-C, D-943): the patient's copy, as a prescription pad: the branch's address and phone, the doctor's
  // degrees, specialty and BMDC number, the patient's age, sex and allergies, the diagnosis, Rx, tests, advice and next visit come
  // from the prescription sheet; without it (a refusal, no network) the visit alone still prints.
  const print = async () => {
    const sheet: PrescriptionSheet | null = await prescriptionSheet(visit.id).catch(() => null);
    const visitDay = dayOf(visit.visitAt, zone);
    const html = prescriptionHtml(
      visit,
      {
        clinic,
        title: say("clinic.prescription", "Prescription"),
        day: days.day(visitDay),
        patient: say("clinic.patient", "Patient"),
        doctor: say("clinic.doctor", "Doctor"),
        signature: say("clinic.doctorSignature", "Doctor's signature"),
        line: (index) => medicineLine(visit.prescription[index]!, say),
        patientSummary: sheet ? patientSummaryLine(sheet.patient, visitDay, words) : "",
        phone: say("clinic.print.phone", "Phone"),
        registration: say("clinic.print.registration", "BMDC reg. no."),
        allergies: say("clinic.print.allergies", "Allergies"),
        diagnosis: say("clinic.diagnosis", "Diagnosis"),
        tests: say("clinic.print.tests", "Tests"),
        advice: say("clinic.print.advice", "Advice"),
        followUp: say("clinic.print.followUp", "Next visit"),
        followUpDay: visit.followUpOn ? days.day(visit.followUpOn) : "",
      },
      sheet,
    );
    if (!printHtmlInBrowser(html, say("clinic.prescription", "Prescription"))) toast.error(say("drawer.failed", "That did not work"));
  };
  const setLine = (index: number, patch: Partial<PrescriptionLine>) => setNote({ ...note, prescription: note.prescription.map((line, at) => (at === index ? { ...line, ...patch } : line)) });
  const invalid = (field: string) => (bad === field ? true : undefined);
  const editVitals = (open && canVitals) || (amending && canNotes);
  const editNote = (open && canNotes) || amending;

  return (
    <PageShell data-testid="clinic-visit">
      <PageHeader
        title={say("clinic.visitTitle", "{name} · visit", { name: visit.customerName })}
        description={[whenLabel(visit.visitAt, zone, locale), visit.doctorName ? say("clinic.withDoctor", "with {name}", { name: visit.doctorName }) : null, visit.appointmentNumber].filter(Boolean).join(" · ")}
      />
      <PatientAlert card={patient} onDay={dayOf(visit.visitAt, zone)} />
      <div className="flex flex-wrap items-center gap-2 text-small">
        <span data-visit-status={visit.status} className={signed ? "rounded bg-status-success-surface px-2 py-0.5 text-status-success-ink" : visit.status === "void" ? "rounded bg-status-danger-surface px-2 py-0.5 text-status-danger-ink" : "rounded bg-surface-2 px-2 py-0.5"}>
          {say(`clinic.status.${visit.status}`, visit.status === "open" ? "Open" : visit.status === "signed" ? "Signed" : "Voided")}
        </span>
        {visit.signedAt ? <span className="text-ink-3">{say("clinic.signedBy", "Signed by {name}, {when}", { name: visit.signedBy ?? "", when: whenLabel(visit.signedAt, zone, locale) })}</span> : null}
        {visit.voidReason ? <span className="text-status-danger-ink">{visit.voidReason}</span> : null}
        <Link className="ms-auto text-link underline-offset-2 hover:underline" href={`/clinic/visits/patients/${visit.customerId}`}>{say("clinic.openTimeline", "Medical record")}</Link>
        {visit.status !== "void" && visit.prescription.length ? <Button size="sm" variant="outline" onClick={() => void print()} data-print-prescription><Printer className="size-4" aria-hidden />{say("clinic.printPrescription", "Print prescription")}</Button> : null}
        {canBill && visit.appointmentId && visit.status !== "void" ? <Button size="sm" variant="secondary" disabled={billing} onClick={() => void billVisit()} data-bill-visit>{say("clinic.billVisit", "Bill the visit")}</Button> : null}
      </div>

      <section className="space-y-3 rounded-card border border-border p-4 bg-card shadow-card" aria-labelledby="vitals-title">
        <h2 id="vitals-title" className="text-body font-semibold">{say("clinic.vitals", "Complaint and vitals")}</h2>
        <div className="space-y-1.5"><Label htmlFor="v-complaint">{say("clinic.complaint", "Complaint")}</Label><Textarea id="v-complaint" disabled={!editVitals} value={vitals.complaint} onChange={(event) => setVitals({ ...vitals, complaint: event.target.value })} /></div>
        <div className="grid gap-3 sm:grid-cols-5">
          {([
            ["bpSystolic", say("clinic.bpSystolic", "BP systolic")],
            ["bpDiastolic", say("clinic.bpDiastolic", "BP diastolic")],
            ["pulse", say("clinic.pulse", "Pulse /min")],
            ["temperatureC", say("clinic.temperature", "Temp °C")],
            ["weightKg", say("clinic.weight", "Weight kg")],
          ] as const).map(([field, label]) => (
            <div key={field} className="space-y-1.5"><Label htmlFor={`v-${field}`}>{label}</Label><Input id={`v-${field}`} inputMode="decimal" disabled={!editVitals} aria-invalid={invalid(field)} value={vitals[field]} onChange={(event) => { setBad(null); setVitals({ ...vitals, [field]: event.target.value }); }} /></div>
          ))}
        </div>
        {visit.vitals.by ? <p className="text-caption text-ink-3">{say("clinic.takenBy", "Taken by {name}", { name: visit.vitals.by })}</p> : null}
        {editVitals && !amending ? <Button disabled={busy} onClick={saveVitalsNow} data-save-vitals>{say("clinic.saveVitals", "Save vitals")}</Button> : null}
      </section>

      <section className="space-y-3 rounded-card border border-border p-4 bg-card shadow-card" aria-labelledby="note-title">
        <h2 id="note-title" className="text-body font-semibold">{say("clinic.consultation", "Consultation")}</h2>
        <div className="space-y-1.5"><Label htmlFor="n-diagnosis">{say("clinic.diagnosis", "Diagnosis")}</Label><Input id="n-diagnosis" disabled={!editNote} value={note.diagnosis} onChange={(event) => setNote({ ...note, diagnosis: event.target.value })} /></div>
        <div className="space-y-1.5"><Label htmlFor="n-note">{say("clinic.note", "Note")}</Label><Textarea id="n-note" rows={4} disabled={!editNote} value={note.note} onChange={(event) => setNote({ ...note, note: event.target.value })} /></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5"><Label htmlFor="n-plan">{say("clinic.plan", "Plan")}</Label><Textarea id="n-plan" disabled={!editNote} value={note.plan} onChange={(event) => setNote({ ...note, plan: event.target.value })} /></div>
          <div className="space-y-3">
            <div className="space-y-1.5"><Label htmlFor="n-follow">{say("clinic.followUpOn", "Follow-up on")}</Label><DateField id="n-follow" clearable disabled={!editNote} invalid={invalid("followUpOn")} value={note.followUpOn} onChange={(followUpOn) => setNote({ ...note, followUpOn })} /></div>
            <div className="space-y-1.5"><Label htmlFor="n-referral">{say("clinic.referral", "Referral")}</Label><Input id="n-referral" disabled={!editNote} value={note.referral} onChange={(event) => setNote({ ...note, referral: event.target.value })} /></div>
          </div>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-small font-medium">{say("clinic.prescription", "Prescription")}</legend>
          {note.prescription.length === 0 ? <p className="text-small text-ink-3">{say("clinic.noMedicines", "No medicines.")}</p> : null}
          {note.prescription.map((line, index) => (
            <div key={index} className="grid grid-cols-2 gap-2 sm:grid-cols-[2fr_1fr_1fr_80px_2fr_auto]" data-rx={index}>
              <Input aria-label={say("clinic.medicine", "Medicine")} placeholder={say("clinic.medicine", "Medicine")} disabled={!editNote} aria-invalid={invalid(`prescription.${index}.medicine`)} value={line.medicine} onChange={(event) => setLine(index, { medicine: event.target.value })} />
              <Input aria-label={say("clinic.dose", "Dose")} placeholder={say("clinic.dose", "Dose")} disabled={!editNote} value={line.dose ?? ""} onChange={(event) => setLine(index, { dose: event.target.value })} />
              <Input aria-label={say("clinic.frequency", "How often")} placeholder="1+0+1" disabled={!editNote} value={line.frequency ?? ""} onChange={(event) => setLine(index, { frequency: event.target.value })} />
              <Input aria-label={say("clinic.days", "Days")} placeholder={say("clinic.days", "Days")} inputMode="numeric" disabled={!editNote} aria-invalid={invalid(`prescription.${index}.durationDays`)} value={line.durationDays === null ? "" : String(line.durationDays)} onChange={(event) => setLine(index, { durationDays: event.target.value.trim() ? Number(event.target.value) : null })} />
              <Input aria-label={say("clinic.instructions", "Instructions")} placeholder={say("clinic.instructions", "Instructions")} disabled={!editNote} value={line.instructions ?? ""} onChange={(event) => setLine(index, { instructions: event.target.value })} />
              {editNote ? <Button variant="ghost" size="icon" aria-label={say("create.remove", "Remove")} onClick={() => setNote({ ...note, prescription: note.prescription.filter((_, at) => at !== index) })}><X className="size-4" aria-hidden /></Button> : <span />}
            </div>
          ))}
          {editNote ? <Button variant="ghost" size="sm" onClick={() => setNote({ ...note, prescription: [...note.prescription, blankLine()] })}><Plus className="me-1 size-3.5" aria-hidden />{say("clinic.addMedicine", "Add medicine")}</Button> : null}
        </fieldset>
        {bad ? <p role="alert" className="text-small text-status-danger-ink">{say("doctor.fix", "Check the highlighted field.")}</p> : null}
        <div className="flex flex-wrap gap-2">
          {editNote && !amending ? <Button disabled={busy} onClick={saveNoteNow} data-save-note>{say("clinic.saveNote", "Save note")}</Button> : null}
          {editNote && !amending ? <Button variant="outline" disabled={busy || (!visit.diagnosis && !visit.note)} onClick={() => void run(() => signVisit(visit.id, visit.version), say("clinic.signed", "Record signed"))} data-sign>{say("clinic.sign", "Sign")}</Button> : null}
          {signed && canNotes && !amending ? <Button variant="outline" disabled={busy} onClick={() => setAmending(true)} data-amend>{say("clinic.amend", "Amend")}</Button> : null}
          {amending ? <Button disabled={busy} onClick={() => setAsking("amend")} data-save-amendment>{say("clinic.saveAmendment", "Save amendment")}</Button> : null}
          {amending ? <Button variant="ghost" onClick={() => show(visit)}>{say("common.cancel", "Cancel")}</Button> : null}
          {visit.status !== "void" && canNotes && !amending ? <Button variant="ghost" disabled={busy} onClick={() => setAsking("void")}>{say("clinic.void", "Void")}</Button> : null}
        </div>
        {editNote && !amending && !visit.diagnosis && !visit.note ? <p className="text-caption text-ink-3">{say("clinic.signHelp", "Save a diagnosis or a note before signing.")}</p> : null}
      </section>

      <section className="space-y-3 rounded-card border border-border p-4 bg-card shadow-card" aria-labelledby="tests-title">
        <div className="flex items-center justify-between"><h2 id="tests-title" className="text-body font-semibold">{say("clinic.tests", "Tests")}</h2>{canOrder && visit.status !== "void" ? <Button size="sm" variant="outline" onClick={() => setOrdering(true)}>{say("clinic.orderTests", "Order tests")}</Button> : null}</div>
        {orders.length === 0 ? <p className="text-small text-ink-3">{say("clinic.noTests", "No tests ordered.")}</p> : null}
        {orders.map((order) => (
          <ul key={order.id} className="divide-y divide-border rounded-card border border-border bg-card shadow-card">
            {order.tests.map((test) => (
              <li key={test.id} className="flex flex-wrap items-center gap-2 px-3 py-2 text-small">
                <span className="font-medium">{test.name}</span>
                <span className="text-ink-3">{say(`lab.status.${test.status}`, test.status)}</span>
                {test.refunded ? <span className="text-ink-3">{say("lab.refunded", "Refunded")}</span> : test.billed ? <span className="text-status-success-ink">{say("lab.billed", "Paid")}</span> : test.status !== "cancelled" ? <span className="text-status-warning-ink">{say("lab.unbilled", "Not paid")}</span> : null}
                {test.resultText ? <span className="w-full whitespace-pre-wrap text-ink-2">{test.resultText}</span> : null}
              </li>
            ))}
          </ul>
        ))}
      </section>

      <section className="space-y-2" aria-labelledby="history-title">
        <div className="flex items-center gap-2"><h2 id="history-title" className="text-body font-semibold">{say("clinic.history", "Edit history")}</h2>{history === null ? <Button size="sm" variant="ghost" onClick={() => void visitHistory(visit.id).then(setHistory).catch((caught) => toast.error(describeApiError(caught, say("drawer.failed", "That did not work"))))}>{say("clinic.showHistory", "Show")}</Button> : null}</div>
        {history ? (
          <ol className="space-y-1 text-small" data-history>
            {history.map((row) => (
              <li key={row.revision} className="text-ink-2">
                <span className="font-medium text-ink">{say(`clinic.kind.${row.kind}`, row.kind)}</span> · {row.actorName} · {whenLabel(row.at, zone, locale)}
                {row.reason ? <span> · “{row.reason}”</span> : null}
                {row.changes.length ? <span className="text-ink-3"> · {row.changes.map((change) => change.field).join(", ")}</span> : null}
              </li>
            ))}
          </ol>
        ) : null}
      </section>

      {asking ? <ReasonDialog kind={asking} onClose={() => setAsking(null)} onConfirm={(reason) => {
        setAsking(null);
        if (asking === "void") return void run(() => voidVisit(visit.id, visit.version, reason), say("clinic.voided", "Record voided"));
        const notes = noteBodyOf(note);
        const vitalsOut = vitalsBodyOf(vitals);
        if ("field" in notes) return setBad(notes.field);
        if ("field" in vitalsOut) return setBad(vitalsOut.field);
        void run(() => amendVisit(visit.id, visit.version, { reason, vitals: vitalsOut.body, note: notes.body }), say("clinic.amended", "Record amended"));
      }} /> : null}
      {ordering ? <OrderTestsDialog visitId={visit.id} onClose={() => setOrdering(false)} onDone={(order) => { setOrdering(false); setOrders([order, ...orders]); }} /> : null}
    </PageShell>
  );
}

function ReasonDialog({ kind, onClose, onConfirm }: { kind: "amend" | "void"; onClose: () => void; onConfirm: (reason: string) => void }) {
  const say = useSay();
  const [reason, setReason] = useState("");
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[460px]">
        <DialogHeader>
          <DialogTitle>{kind === "void" ? say("clinic.voidTitle", "Void this record") : say("clinic.amendTitle", "Amend this signed record")}</DialogTitle>
          <DialogDescription>{kind === "void" ? say("clinic.voidHelp", "It stays in the history as voided; the appointment may then have a new record.") : say("clinic.amendDialogHelp", "What the form shows now is saved as the record; the history keeps what it said before.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1.5"><Label htmlFor="reason">{say("clinic.reason", "Reason")}</Label><Input id="reason" value={reason} maxLength={200} onChange={(event) => setReason(event.target.value)} /></div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button>
          <Button disabled={!reason.trim()} onClick={() => onConfirm(reason.trim())}>{kind === "void" ? say("clinic.void", "Void") : say("clinic.amend", "Amend")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function OrderTestsDialog({ visitId, customer, onClose, onDone }: { visitId?: string; customer?: { customerId: string; locationId: string }; onClose: () => void; onDone: (order: LabOrder) => void }) {
  const say = useSay();
  const [services, setServices] = useState<LabTestChoice[]>([]);
  const [chosen, setChosen] = useState<string[]>([]);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // Clinic port B (posmic CLN-B, D-942): the lab's tests first; should the list fail, every service, unsorted.
    labTestChoices()
      .catch(() => listServiceProducts().then((rows) => rows.map((row) => ({ ...row, lab: false }))))
      .then(setServices)
      .catch(() => setServices([]));
  }, []);
  const submit = async () => {
    setBusy(true);
    try {
      onDone(await createLabOrder({ ...(visitId ? { encounterId: visitId } : {}), ...(customer ?? {}), tests: chosen }));
      toast.success(say("clinic.ordered", "Tests ordered"));
    } catch (caught) {
      toast.error(describeApiError(caught, say("drawer.failed", "That did not work")));
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-w-[480px]" data-testid="order-tests">
        <DialogHeader><DialogTitle>{say("clinic.orderTests", "Order tests")}</DialogTitle><DialogDescription>{say("clinic.orderHelp", "Each test at its price now. The desk bills them at the till.")}</DialogDescription></DialogHeader>
        <div className="flex gap-2">
          <NativeSelect aria-label={say("clinic.test", "Test")} value={pick} onChange={(event) => setPick(event.target.value)} className="flex-1">
            <option value="">{say("clinic.chooseTest", "Choose a test")}</option>
            {groupedTests(services, chosen).map((group) =>
              group.label === null ? (
                group.rows.map((service) => <option key={service.id} value={service.id}>{service.name} · {service.price}</option>)
              ) : (
                <optgroup key={group.key} label={group.key === "lab" ? say("clinic.labTests", "Lab tests") : say("clinic.otherServices", "Other services")}>
                  {group.rows.map((service) => <option key={service.id} value={service.id}>{service.name} · {service.price}</option>)}
                </optgroup>
              ),
            )}
          </NativeSelect>
          <Button variant="outline" disabled={!pick} onClick={() => { setChosen([...chosen, pick]); setPick(""); }}>{say("clinic.add", "Add")}</Button>
        </div>
        <ul className="space-y-1 text-small">
          {chosen.map((id) => <li key={id} className="flex items-center justify-between"><span>{services.find((service) => service.id === id)?.name ?? id}</span><Button variant="ghost" size="icon" aria-label={say("create.remove", "Remove")} onClick={() => setChosen(chosen.filter((other) => other !== id))}><X className="size-4" aria-hidden /></Button></li>)}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{say("common.cancel", "Cancel")}</Button>
          <Button disabled={busy || chosen.length === 0} onClick={() => void submit()}>{say("clinic.order", "Order")}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Clinic port C (posmic visit-parts.tsx): "1 tablet, 1+0+1, 5 days. After food". */
export function medicineLine(line: PrescriptionLine, say: Say): string {
  const days = line.durationDays === null ? null : line.durationDays === 1 ? say("clinic.oneDay", "1 day") : say("clinic.forDays", "{days} days", { days: line.durationDays });
  return [[line.dose, line.frequency, days].filter(Boolean).join(", "), line.instructions].filter(Boolean).join(". ");
}

/**
 * Clinic port B (posmic CLN-B, D-942): the tests to choose from, not yet chosen: the lab's first, the other services after.
 * With no service under a lab category there is one plain list (`label` null); otherwise two groups, "lab" first. Pure.
 */
export function groupedTests<T extends { id: string; lab: boolean }>(services: readonly T[], chosen: readonly string[]): Array<{ key: "lab" | "other" | "all"; label: string | null; rows: T[] }> {
  const open = services.filter((service) => !chosen.includes(service.id));
  const lab = open.filter((service) => service.lab);
  const other = open.filter((service) => !service.lab);
  if (!services.some((service) => service.lab)) return open.length ? [{ key: "all", label: null, rows: open }] : [];
  return [...(lab.length ? [{ key: "lab" as const, label: "lab", rows: lab }] : []), ...(other.length ? [{ key: "other" as const, label: "other", rows: other }] : [])];
}
