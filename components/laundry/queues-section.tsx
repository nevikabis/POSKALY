"use client";

import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar } from "@/components/common/filters-bar";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { TableFrame } from "@/components/common/table-frame";
import { useBranches } from "@/components/jobs/job-pickers";
import { ListChecks } from "@/components/icons/i/list-checks";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { lGet, lPost, type QueueView } from "@/lib/laundry/laundry-api";
import { LAUNDRY_DEPARTMENTS, type LaundryDepartment } from "@/lib/laundry/laundry-sections";
import { GarmentScan } from "./garment-scan";
import type { LaundryCan } from "./laundry-page";

/**
 * BT L Laundry (D-780): a department's queue: the garments in it now, oldest in first, how long each has waited, its job's
 * due time and its stains or colour-bleed warning; the tabs count every department. Chosen garments move on to their next
 * department ("Done"); at QC an inspector passes a garment (it moves on when chosen) or fails it with the reason (it goes
 * back for another wash).
 *
 * BT L2 (D-783): a scan opens the scanned garment's department and ticks it (at QC, the inspector then passes or fails it).
 */
export function QueuesSection({ can }: { can: LaundryCan }) {
  const t = useTranslations("laundry.queues");
  const tDept = useTranslations("laundry.departments");
  const branches = useBranches();
  const [department, setDepartment] = useState<LaundryDepartment>("sorting");
  const [locationId, setLocationId] = useState("");
  const [queue, setQueue] = useState<QueueView | null>(null);
  const [chosen, setChosen] = useState<string[]>([]);
  const [failing, setFailing] = useState<{ id: string; reason: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const loaded = await lGet<QueueView>(`/queues/${department}`, { locationId: locationId || undefined });
      setQueue(loaded);
      setChosen(picked && loaded.items.some((item) => item.garment.id === picked) ? [picked] : []);
    } catch (error) {
      toast.error(describeApiError(error, t("loadFailed")));
    }
  }, [department, locationId, picked, t]);
  useEffect(() => void load(), [load]);

  const run = async (work: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await work();
      await load();
    } catch (error) {
      toast.error(describeApiError(error, t("saveFailed")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="space-y-4" data-testid="laundry-queues">
      <GarmentScan
        locationId={locationId || null}
        autoFocus
        onGarment={(garment) => {
          if (!garment.department) {
            toast.error(t("notInDepartment", { number: garment.number }));
            return;
          }
          setPicked(garment.id);
          setDepartment(garment.department);
        }}
      />
      <FiltersBar end={can.update && chosen.length > 0 ? <Button disabled={busy} onClick={() => void run(() => lPost("/garments/move", { garmentIds: chosen, from: department }))}>{t("moveOn", { count: chosen.length })}</Button> : undefined}>
        <NativeSelect aria-label={t("branch")} value={locationId} onChange={(event) => setLocationId(event.target.value)}>
          <option value="">{t("allBranches")}</option>
          {branches.map((branch) => <option key={branch.id} value={branch.id}>{branch.name}</option>)}
        </NativeSelect>
      </FiltersBar>
      <nav className="flex flex-wrap gap-2" aria-label={t("departments")}>
        {LAUNDRY_DEPARTMENTS.map((key) => (
          <Button key={key} size="sm" variant={key === department ? "default" : "secondary"} onClick={() => setDepartment(key)}>
            {tDept(key)} {queue?.counts[key] ? `(${queue.counts[key]})` : ""}
          </Button>
        ))}
      </nav>
      {queue && queue.items.length === 0 ? <EmptyState kind="empty" icon={<ListChecks />} title={t("empty")} description={t("emptyText")} /> : null}
      {queue && queue.items.length > 0 ? (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead className="w-10"><span className="sr-only">{t("garment")}</span></TableHead>
              <TableHead>{t("garment")}</TableHead>
              <TableHead>{t("job")}</TableHead>
              <TableHead>{t("waiting")}</TableHead>
              <TableHead>{t("warnings")}</TableHead>
              <TableHead className="w-px" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {queue.items.map(({ garment, waitingMinutes, overdue }) => (
              <TableRow key={garment.id}>
                <TableCell>
                  {can.update ? (
                    <Checkbox aria-label={garment.number} checked={chosen.includes(garment.id)} onCheckedChange={(checked) => setChosen(checked ? [...chosen, garment.id] : chosen.filter((id) => id !== garment.id))} />
                  ) : null}
                </TableCell>
                <TableCell>
                  <strong>{garment.number}</strong> {garment.kind} {garment.colour ?? ""} · {garment.service}
                  {garment.qcState !== "pending" ? <Badge className="ms-1" variant={garment.qcState === "passed" ? "success" : "danger"}>{t(`qc.${garment.qcState}`)}</Badge> : null}
                </TableCell>
                <TableCell>
                  {garment.jobNumber} · {garment.customerName}
                  {overdue ? <Badge className="ms-1" variant="danger">{t("overdue")}</Badge> : null}
                </TableCell>
                <TableCell className="tabular-nums">{t("minutes", { minutes: waitingMinutes })}</TableCell>
                <TableCell>
                  {[...garment.marks.filter((mark) => mark.status === "active").map((mark) => mark.label), garment.bleedRisk ? t("bleed") : null].filter(Boolean).join("; ")}
                </TableCell>
                <TableCell className="text-end">
                  {can.qc && department === "qc" ? (
                    <span className="flex justify-end gap-1">
                      <Button size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => lPost(`/garments/${garment.id}/qc`, { result: "pass" }))}>{t("pass")}</Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => setFailing({ id: garment.id, reason: "" })}>{t("fail")}</Button>
                    </span>
                  ) : null}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      ) : null}
      {failing ? (
        <FormDialog
          size="sm"
          title={t("fail")}
          onClose={() => setFailing(null)}
          foot={
            <>
              <Button variant="secondary" onClick={() => setFailing(null)}>{t("cancel")}</Button>
              <Button disabled={busy || !failing.reason.trim()} onClick={() => void run(async () => { await lPost(`/garments/${failing.id}/qc`, { result: "fail", reasons: [failing.reason.trim()] }); setFailing(null); })}>{t("sendBack")}</Button>
            </>
          }
        >
          <FormSection>
            <FormField id="laundry-fail-reason" label={t("failReason")}>
              <Input id="laundry-fail-reason" value={failing.reason} onChange={(event) => setFailing({ ...failing, reason: event.target.value })} />
            </FormField>
          </FormSection>
        </FormDialog>
      ) : null}
    </section>
  );
}
