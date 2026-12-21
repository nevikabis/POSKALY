"use client";

import { useCallback, useEffect, useState } from "react";
import { useLocale } from "next-intl";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { EmptyState } from "@/components/common/empty-state";
import { RECORD_ROW, RecordCell, RecordFold, RecordLead, RecordList, RecordLoading, RecordRows, type RecordColumn } from "@/components/common/record-list";
import { Clock } from "@/components/icons/i/clock";
import { HeartPulse } from "@/components/icons/i/heart-pulse";
import { Stethoscope } from "@/components/icons/i/stethoscope";
import { User } from "@/components/icons/i/user";
import { PersonAvatar } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
import { describeApiError } from "@/lib/api/client";
import { useSay, whenLabel } from "../appointments/format";
import { listOpenVisits, type Visit } from "./clinic-client";

/**
 * BT T3 Clinic (D-756): Appointments → Visits, at `/clinic/visits` (`clinic.view_records`): the records not yet signed, newest
 * first. A visit is opened from its appointment (the drawer's "Visit record"); signed ones are found on the patient's record.
 */
export function VisitsPage({ zone }: { zone: string }) {
  const say = useSay();
  const locale = useLocale();
  const [visits, setVisits] = useState<Visit[] | null>(null);
  const reload = useCallback(() => {
    setVisits(null);
    listOpenVisits()
      .then(setVisits)
      .catch((caught) => {
        setVisits([]);
        toast.error(describeApiError(caught, say("clinic.loadFailed", "Could not load the record")));
      });
  }, [say]);
  useEffect(() => reload(), [reload]);

  const columns: RecordColumn[] = [
    { key: "patient", head: say("clinic.patient", "Patient"), icon: User, width: "minmax(0,1fr)" },
    { key: "time", head: say("visits.time", "Time"), icon: Clock, width: "11rem" },
    { key: "doctor", head: say("clinic.doctor", "Doctor"), icon: Stethoscope, width: "12rem" },
    { key: "vitals", head: say("visits.vitals", "Vitals"), icon: HeartPulse, width: "8rem" },
    { key: "diagnosis", head: say("visits.diagnosis", "Diagnosis"), width: "minmax(0,1fr)" },
  ];

  return (
    <PageShell data-testid="clinic-visits">
      <PageHeader title={say("clinic.visitsTitle", "Visits")} description={say("clinic.visitsHelp", "Records still to sign. Open one from its appointment with \"Visit record\".")} secondary={[<Button key="refresh" variant="secondary" onClick={reload}>{say("clinic.refresh", "Refresh")}</Button>]} />
      {visits === null ? (
        <RecordList columns={columns} aria-busy="true">
          <RecordLoading face />
        </RecordList>
      ) : visits.length === 0 ? (
        <EmptyState
          kind="empty"
          icon={<Stethoscope />}
          title={say("visits.none", "No patients waiting")}
          description={say("clinic.noOpenVisits", "Every record is signed.")}
        />
      ) : (
        <RecordList columns={columns}>
          <RecordRows>
            {visits.map((visit) => (
              <li key={visit.id} data-visit={visit.id}>
                <Link href={`/clinic/visits/${visit.id}`} className={`${RECORD_ROW} outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset`}>
                  <RecordLead mark={<PersonAvatar name={visit.customerName} />}>
                    <span className="block truncate text-body font-semibold text-ink">{visit.customerName}</span>
                    <RecordFold>{[whenLabel(visit.visitAt, zone, locale), visit.doctorName].filter(Boolean).join(", ")}</RecordFold>
                    <RecordFold className="text-caption text-ink-3">{visit.vitals.at ? say("clinic.vitalsTaken", "Vitals taken") : say("clinic.vitalsWaiting", "Vitals waiting")}</RecordFold>
                  </RecordLead>
                  <RecordCell className="text-ink tabular-nums">{whenLabel(visit.visitAt, zone, locale)}</RecordCell>
                  <RecordCell className="text-ink-2"><span className="truncate">{visit.doctorName}</span></RecordCell>
                  <RecordCell>{visit.vitals.at ? <Badge dot variant="success">{say("visits.taken", "Taken")}</Badge> : <Badge dot variant="neutral">{say("visits.notYet", "Not yet")}</Badge>}</RecordCell>
                  <RecordCell className="text-ink-2"><span className="truncate">{visit.diagnosis}</span></RecordCell>
                </Link>
              </li>
            ))}
          </RecordRows>
        </RecordList>
      )}
    </PageShell>
  );
}
