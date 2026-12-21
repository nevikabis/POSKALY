"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { describeApiError } from "@/lib/api/client";
import { dayLabelOfDay, todayIn, useSay, whenLabel } from "../appointments/format";
import { labReport, patientTimeline, type TimelineEntry } from "./clinic-client";
import { PatientAlert, usePatientCard } from "./patient-alert";

/**
 * BT T3 Clinic (D-756): a patient's medical record at `/clinic/visits/patients/:id` (`clinic.view_records`): by day, newest first, each
 * visit (vitals, diagnosis, prescription; how often the record changed), each lab order with its results and report PDFs, each
 * appointment without a record and each bill.
 */

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; patient: { id: string; name: string; phone: string | null }; entries: TimelineEntry[] };

/** The entries grouped by the business's day, in their order. Pure. */
export function byDay(entries: readonly TimelineEntry[], dayOf: (at: string) => string): Array<{ day: string; entries: TimelineEntry[] }> {
  const out: Array<{ day: string; entries: TimelineEntry[] }> = [];
  for (const entry of entries) {
    const day = dayOf(entry.at);
    const last = out[out.length - 1];
    if (last && last.day === day) last.entries.push(entry);
    else out.push({ day, entries: [entry] });
  }
  return out;
}

const dayIn = (zone: string) => (at: string) => new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(at));

export function PatientRecordPage({ customerId, zone }: { customerId: string; zone: string }) {
  const say = useSay();
  const locale = useLocale();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  // Clinic port C (posmic CLN-C, D-943): allergies, long-term conditions, age and sex above the record (today's age).
  const card = usePatientCard(customerId);
  const reload = useCallback(() => {
    patientTimeline(customerId)
      .then((answer) => setLoad({ state: "ready", ...answer }))
      .catch((caught) => setLoad({ state: "error", message: describeApiError(caught, say("clinic.loadFailed", "Could not load the record")) }));
  }, [customerId, say]);
  useEffect(() => reload(), [reload]);

  if (load.state === "loading") return <div className="mx-auto max-w-[900px] space-y-3 p-6" aria-busy="true">{[0, 1, 2].map((row) => <Skeleton key={row} className="h-20 w-full" />)}</div>;
  if (load.state === "error") return <div className="mx-auto max-w-[900px] p-6"><p role="alert" className="text-status-danger-ink">{load.message}</p><Button variant="outline" onClick={reload}>{say("common.retry", "Retry")}</Button></div>;

  const openReport = (itemId: string) => void labReport(itemId).then((answer) => window.open(answer.url, "_blank", "noopener")).catch((caught) => toast.error(describeApiError(caught, say("drawer.failed", "That did not work"))));

  return (
    <PageShell data-testid="clinic-patient-record">
      <PageHeader title={say("clinic.recordTitle", "{name} · medical record", { name: load.patient.name })} description={load.patient.phone ?? undefined} />
      <PatientAlert card={card} onDay={todayIn(zone)} />
      {load.entries.length === 0 ? <p className="text-small text-ink-3">{say("clinic.emptyRecord", "Nothing yet: visits, tests and bills show here.")}</p> : null}
      {byDay(load.entries, dayIn(zone)).map((group) => (
        <section key={group.day} className="space-y-2" data-day={group.day}>
          <h2 className="text-small font-semibold text-ink-2">{dayLabelOfDay(group.day, locale)}</h2>
          {group.entries.map((entry, index) => {
            if (entry.kind === "visit") {
              const visit = entry.visit;
              const vitals = [visit.vitals.bpSystolic !== null ? `BP ${visit.vitals.bpSystolic}/${visit.vitals.bpDiastolic}` : null, visit.vitals.pulse !== null ? `${say("clinic.pulseShort", "Pulse")} ${visit.vitals.pulse}` : null, visit.vitals.temperatureC !== null ? `${visit.vitals.temperatureC} °C` : null, visit.vitals.weightKg !== null ? `${visit.vitals.weightKg} kg` : null].filter(Boolean).join(" · ");
              return (
                <article key={`v${visit.id}`} className="space-y-1 rounded-card border border-border p-3 text-small bg-card shadow-card" data-entry="visit">
                  <div className="flex flex-wrap items-center gap-2">
                    <Link className="font-medium text-link hover:underline" href={`/clinic/visits/${visit.id}`}>{say("clinic.visit", "Visit")}{visit.doctorName ? ` · ${visit.doctorName}` : ""}</Link>
                    <span className="text-ink-3">{say(`clinic.status.${visit.status}`, visit.status)}</span>
                    {entry.revisions > 1 ? <span className="text-ink-3">{say("clinic.changed", "changed {count} times", { count: entry.revisions })}</span> : null}
                  </div>
                  {visit.complaint ? <p className="text-ink-2">{visit.complaint}</p> : null}
                  {vitals ? <p className="text-ink-2">{vitals}</p> : null}
                  {visit.diagnosis ? <p><span className="text-ink-3">{say("clinic.diagnosis", "Diagnosis")}: </span>{visit.diagnosis}</p> : null}
                  {visit.prescription.length ? <ul className="list-disc ps-5">{visit.prescription.map((line, at) => <li key={at}>{[line.medicine, line.dose, line.frequency, line.durationDays ? say("clinic.forDays", "{days} days", { days: line.durationDays }) : null].filter(Boolean).join(" · ")}</li>)}</ul> : null}
                  {visit.followUpOn ? <p className="text-ink-3">{say("clinic.followUpOn", "Follow-up on")} {visit.followUpOn}</p> : null}
                  {visit.voidReason ? <p className="text-status-danger-ink">{visit.voidReason}</p> : null}
                </article>
              );
            }
            if (entry.kind === "lab") {
              return (
                <article key={`l${entry.order.id}`} className="space-y-1 rounded-card border border-border p-3 text-small bg-card shadow-card" data-entry="lab">
                  <div className="font-medium">{say("clinic.labOrder", "Lab tests")}{entry.order.orderedByName ? ` · ${entry.order.orderedByName}` : ""}</div>
                  <ul className="space-y-1">
                    {entry.order.tests.map((test) => (
                      <li key={test.id}>
                        <span className="font-medium">{test.name}</span> <span className="text-ink-3">{say(`lab.status.${test.status}`, test.status)}</span>
                        {test.resultText ? <div className="whitespace-pre-wrap text-ink-2">{test.resultText}</div> : null}
                        {test.resultFileId ? <Button size="sm" variant="ghost" onClick={() => openReport(test.id)}>{say("lab.openReport", "Report PDF")}</Button> : null}
                      </li>
                    ))}
                  </ul>
                </article>
              );
            }
            if (entry.kind === "appointment") {
              return <article key={`a${entry.appointment.id}-${index}`} className="rounded-card border border-dashed border-border p-3 text-small text-ink-2 bg-card" data-entry="appointment">{entry.appointment.number} · {entry.appointment.services.join(", ")} · {say(`status.${entry.appointment.status}`, entry.appointment.status)} · {whenLabel(entry.at, zone, locale)}</article>;
            }
            return <article key={`b${entry.bill.saleId}`} className="rounded-card border border-border bg-subtle p-3 text-small shadow-card" data-entry="bill">{say("clinic.bill", "Bill")} {entry.bill.number} · {entry.bill.total} · {entry.bill.status}</article>;
          })}
        </section>
      ))}
    </PageShell>
  );
}
