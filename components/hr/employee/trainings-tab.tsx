"use client";

import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ExternalLink } from "@/components/icons/i/external-link";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { TrainingStateBadge, usePerformanceText } from "@/components/hr/performance/appraisal-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient } from "@/lib/api/client";
import { EMPLOYEE_DOCUMENT_ACCEPT, employeeDocumentUrl } from "@/lib/hr/employee-document-rules";
import { TRAINING_NOTE_MAX, trainingExpiry } from "@/lib/hr/training-rules";
import type { EmployeeTrainings, TrainingRecordView, TrainingView } from "@/lib/hr/trainings";

/**
 * The Training tab (docs/HRM2_PLAN.md §4.14): the trainings this person must
 * have and where they stand on each, and every record of a training they
 * did, its certificate kept as a `training` document (opened from here
 * with the private tier). `hr.manage_training` records and removes them.
 */
export function EmployeeTrainingsTab({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  const text = usePerformanceText();
  const { tSafe } = text;
  const [data, setData] = useState<EmployeeTrainings | null>(null);
  const [trainings, setTrainings] = useState<TrainingView[]>([]);
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((value) => value + 1), []);
  const seesPrivate = hasPermission(permissions, "hr.view_private");

  useEffect(() => {
    let live = true;
    Promise.all([apiClient.get<EmployeeTrainings>(`/api/hr/employees/${employeeId}/trainings`), apiClient.get<{ trainings: TrainingView[] }>("/api/hr/trainings")])
      .then(([records, list]) => {
        if (!live) return;
        setData(records);
        setTrainings(list.trainings.filter((training) => training.isActive));
      })
      .catch((error) => live && toast.error(text.error(error, tSafe("hr.trainings.loadFailed", "The training records could not be loaded"))));
    return () => {
      live = false;
    };
  }, [employeeId, reload, tSafe, text]);

  const remove = async (record: TrainingRecordView) => {
    setRemoving(record.id);
    try {
      await apiClient.delete(`/api/hr/employees/${employeeId}/trainings/${record.id}`);
      toast.success(tSafe("hr.trainings.removed", "The record was removed"));
      refresh();
    } catch (error) {
      toast.error(text.error(error, tSafe("hr.appraisals.saveFailed", "It could not be saved")));
    } finally {
      setRemoving(null);
    }
  };

  if (!data) return <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />;

  return (
    <div className="space-y-4" data-testid="hr-employee-trainings">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
          <div className="space-y-1.5">
            <CardTitle>{tSafe("hr.trainings.mustHave", "Trainings they must have")}</CardTitle>
            <CardDescription>{tSafe("hr.trainings.mustHaveHint", "From the trainings list: by their department, job title or role.")}</CardDescription>
          </div>
          {data.canManage ? (
            <Button type="button" onClick={() => setAdding(true)} disabled={trainings.length === 0} data-testid="hr-training-record-new">
              <Plus className="me-2 h-4 w-4" />
              {tSafe("hr.trainings.record", "Record a training")}
            </Button>
          ) : null}
        </CardHeader>
        <CardContent>
          {data.required.length === 0 ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.trainings.noneRequired", "No training is required of them.")}</p>
          ) : (
            <ul className="divide-y rounded-lg border">
              {data.required.map((entry) => (
                <li key={entry.trainingId} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <span className="text-sm font-medium">{entry.name}</span>
                  <span className="flex items-center gap-2">
                    {entry.expiresOn ? <span className="text-muted-foreground text-xs">{tSafe("hr.trainings.runsOut", "Runs out {date}", { date: text.day(entry.expiresOn) })}</span> : null}
                    <TrainingStateBadge state={entry.state} />
                  </span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("hr.trainings.records", "Records")}</CardTitle>
          <CardDescription>{tSafe("hr.trainings.recordsHint", "Every training they did, newest first. A later record of the same training replaces the older one.")}</CardDescription>
        </CardHeader>
        <CardContent>
          {data.records.length === 0 ? (
            <p className="text-muted-foreground text-sm">{tSafe("hr.trainings.noRecords", "No training recorded yet.")}</p>
          ) : (
            <ul className="divide-y rounded-lg border" data-testid="hr-training-records">
              {data.records.map((record) => (
                <li key={record.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
                  <div className="min-w-0">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">
                      {record.trainingName}
                      {record.replaced ? <Badge variant="secondary">{tSafe("hr.trainings.replaced", "Replaced")}</Badge> : <TrainingStateBadge state={record.state} />}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {tSafe("hr.trainings.doneOn", "Done {date}", { date: text.day(record.doneOn) })}
                      {record.expiresOn ? ` · ${tSafe("hr.trainings.runsOut", "Runs out {date}", { date: text.day(record.expiresOn) })}` : ""}
                      {record.by ? ` · ${record.by}` : ""}
                    </p>
                    {record.note ? <p className="text-muted-foreground text-xs">{record.note}</p> : null}
                  </div>
                  <div className="flex gap-1">
                    {record.documentId && seesPrivate ? (
                      <Button asChild variant="ghost" size="sm">
                        <a href={employeeDocumentUrl(employeeId, record.documentId)} target="_blank" rel="noopener noreferrer">
                          <ExternalLink className="me-2 h-4 w-4" />
                          {tSafe("hr.trainings.certificate", "Certificate")}
                        </a>
                      </Button>
                    ) : null}
                    {data.canManage ? (
                      <Button type="button" variant="ghost" size="sm" disabled={removing !== null} onClick={() => void remove(record)} aria-label={tSafe("hr.trainings.remove", "Remove the record")}>
                        {removing === record.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <RecordDialog employeeId={employeeId} trainings={trainings} today={data.today} open={adding} onOpenChange={setAdding} onSaved={refresh} />
    </div>
  );
}

/** Sends one record, with its certificate when one is picked; throws the server's own words when refused. */
async function sendRecord(employeeId: string, values: { trainingId: string; doneOn: string; expiresOn: string; note: string }, file: File | null, fallback: string) {
  const body = new FormData();
  body.append("trainingId", values.trainingId);
  body.append("doneOn", values.doneOn);
  if (values.expiresOn) body.append("expiresOn", values.expiresOn);
  if (values.note.trim()) body.append("note", values.note.trim());
  if (file) body.append("file", file);
  const response = await fetch(`/api/hr/employees/${employeeId}/trainings`, { method: "POST", body });
  const json = (await response.json().catch(() => null)) as { success?: boolean; message?: string; errors?: Record<string, string[]> } | null;
  if (!response.ok || !json?.success) throw new Error(Object.values(json?.errors ?? {})[0]?.[0] || json?.message || fallback);
}

function RecordDialog({
  employeeId,
  trainings,
  today,
  open,
  onOpenChange,
  onSaved,
}: {
  employeeId: string;
  trainings: TrainingView[];
  today: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const { tSafe, day } = usePerformanceText();
  const [trainingId, setTrainingId] = useState("");
  const [doneOn, setDoneOn] = useState("");
  const [expiresOn, setExpiresOn] = useState("");
  const [note, setNote] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    if (!open) return;
    setTrainingId(trainings[0]?.id ?? "");
    setDoneOn(today);
    setExpiresOn("");
    setNote("");
    setFile(null);
  }, [open, trainings, today]);
  const training = trainings.find((entry) => entry.id === trainingId);
  const worked = training && doneOn ? trainingExpiry(doneOn, training.validMonths) : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await sendRecord(employeeId, { trainingId, doneOn, expiresOn, note }, file, tSafe("hr.appraisals.saveFailed", "It could not be saved"));
      toast.success(tSafe("hr.appraisals.saved", "Saved"));
      onSaved();
      onOpenChange(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tSafe("hr.appraisals.saveFailed", "It could not be saved"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="sm:max-w-lg" data-testid="hr-training-record-dialog">
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{tSafe("hr.trainings.record", "Record a training")}</DialogTitle>
            <DialogDescription>{tSafe("hr.trainings.recordHint", "When it runs out is worked out from the training; change it only if the certificate says otherwise.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5">
            <Label htmlFor="training-record-training" required>{tSafe("hr.trainings.training", "Training")}</Label>
            <Select value={trainingId} onValueChange={setTrainingId} disabled={saving}>
              <SelectTrigger id="training-record-training">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {trainings.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {entry.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="training-record-done" required>{tSafe("hr.trainings.doneOnLabel", "Done on")}</Label>
              <DateField id="training-record-done" value={doneOn} onChange={setDoneOn} disabled={saving} disableAfter={new Date(`${today}T23:59:59`)} yearPicker />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="training-record-expires">{tSafe("hr.trainings.expiresOnLabel", "Runs out on")}</Label>
              <DateField
                id="training-record-expires"
                value={expiresOn}
                onChange={setExpiresOn}
                disabled={saving}
                placeholder={worked ? day(worked) : tSafe("hr.trainings.holdsAlways", "Never runs out")}
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="training-record-note">{tSafe("hr.trainings.note", "Note (optional)")}</Label>
            <Input id="training-record-note" value={note} maxLength={TRAINING_NOTE_MAX} onChange={(event) => setNote(event.target.value)} disabled={saving} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="training-record-file">{tSafe("hr.trainings.certificateFile", "Certificate (optional)")}</Label>
            <Input id="training-record-file" type="file" accept={EMPLOYEE_DOCUMENT_ACCEPT} disabled={saving} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
            <p className="text-muted-foreground text-xs">{tSafe("hr.trainings.certificateHint", "Kept privately with their documents.")}</p>
          </div>
          <DialogFooter>
            <Button type="submit" disabled={saving || !trainingId || !doneOn}>
              {saving ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
              {tSafe("common.save", "Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
