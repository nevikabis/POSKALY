"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { addDays } from "@/lib/dates/business-time";
import type { TimeEntryView } from "@/lib/hr/attendance";
import { REASON_MAX, type EntryProblem } from "@/lib/hr/attendance-rules";
import { instantOf, localParts, problemsOf, useAttendanceText } from "./attendance-ui";

/** Add an entry for someone on a day, or change one. */
export type TimeEntryTarget =
  | { mode: "new"; employeeId: string; employeeName: string; day: string; locationId: string }
  | { mode: "edit"; employeeName: string; entry: TimeEntryView };

interface BreakRow {
  start: string;
  end: string;
}

/**
 * Types or changes a time entry by hand (P16): the branch, the day it started,
 * the clock in and out (an out before the in runs into the next day), the
 * breaks, and the reason, which is required and goes to the Activity log.
 * An entry still open at the till may keep running; one with its clock out
 * missing is fixed by giving one. Changing an approved entry takes its
 * approval off; the dialog says so. The times are on the branch's clock.
 */
export function TimeEntryDialog({
  target,
  branches,
  timeZoneOf,
  onOpenChange,
  onSaved,
}: {
  target: TimeEntryTarget | null;
  branches: ReadonlyArray<{ _id: string; name: string }>;
  /** A branch's clock. */
  timeZoneOf: (locationId: string) => string;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const text = useAttendanceText();
  const requestKey = useRequestKey("hr-time-entry");
  const [locationId, setLocationId] = useState("");
  const [day, setDay] = useState("");
  const [clockIn, setClockIn] = useState("09:00");
  const [clockOut, setClockOut] = useState("17:00");
  const [breaks, setBreaks] = useState<BreakRow[]>([]);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState<"save" | "delete" | null>(null);
  const [problems, setProblems] = useState<EntryProblem[]>([]);

  const entry = target?.mode === "edit" ? target.entry : null;
  const stillOpen = entry?.status === "open";
  const timeZone = locationId ? timeZoneOf(locationId) : "UTC";

  useEffect(() => {
    if (!target) return;
    requestKey.reset();
    setProblems([]);
    setReason("");
    if (target.mode === "edit") {
      const zone = timeZoneOf(target.entry.locationId);
      const start = localParts(target.entry.clockInAt, zone);
      setLocationId(target.entry.locationId);
      setDay(start.day);
      setClockIn(start.time);
      setClockOut(target.entry.clockOutAt ? localParts(target.entry.clockOutAt, zone).time : "");
      setBreaks(target.entry.breaks.map((span) => ({ start: localParts(span.startsAt, zone).time, end: span.endsAt ? localParts(span.endsAt, zone).time : "" })));
    } else {
      setLocationId(target.locationId);
      setDay(target.day);
      setClockIn("09:00");
      setClockOut("17:00");
      setBreaks([]);
    }
  }, [target, timeZoneOf, requestKey]);

  /** A time on the entry's day, or the next day when it comes before the clock in. */
  const instant = useMemo(
    () => (time: string) => {
      if (!time || !day) return null;
      return instantOf(time < clockIn ? addDays(day, 1) : day, time, timeZone);
    },
    [clockIn, day, timeZone],
  );

  const inAt = day ? instantOf(day, clockIn, timeZone) : null;
  const outAt = clockOut ? instant(clockOut) : null;
  const nextDay = Boolean(clockOut) && clockOut < clockIn;
  const needsOut = !stillOpen;
  const ready = Boolean(inAt) && (!needsOut || Boolean(outAt)) && reason.trim().length > 0 && breaks.every((row) => row.start);

  const save = async () => {
    if (!target || !inAt || !ready) return;
    setBusy("save");
    setProblems([]);
    const spans = breaks.map((row) => ({ startsAt: instant(row.start)!, endsAt: row.end ? instant(row.end) : null }));
    try {
      const headers = { "Idempotency-Key": requestKey.current() };
      if (target.mode === "new") {
        await apiClient.post("/api/hr/timesheets/entries", { employeeId: target.employeeId, locationId, clockInAt: inAt, clockOutAt: outAt, breaks: spans, reason: reason.trim() }, { headers });
      } else {
        await apiClient.patch(
          `/api/hr/timesheets/entries/${target.entry.id}`,
          { version: target.entry.version, locationId, clockInAt: inAt, clockOutAt: outAt, breaks: spans, reason: reason.trim() },
          { headers },
        );
      }
      requestKey.settle();
      toast.success(target.mode === "new" ? tSafe("hr.timesheets.entry.added", "Time entry added") : tSafe("hr.timesheets.entry.saved", "Time entry changed"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      const found = error instanceof ApiClientError ? problemsOf(error.details) : null;
      if (found) setProblems(found);
      else toast.error(describeApiError(error, tSafe("hr.timesheets.entry.saveFailed", "The time entry was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (target?.mode !== "edit" || !reason.trim()) return;
    setBusy("delete");
    try {
      await apiClient.delete(`/api/hr/timesheets/entries/${target.entry.id}`, { query: { version: target.entry.version, reason: reason.trim() } });
      toast.success(tSafe("hr.timesheets.entry.deleted", "Time entry taken out"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.timesheets.entry.deleteFailed", "The time entry was not taken out")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => (busy ? undefined : onOpenChange(open))}>
      <DialogContent className="sm:max-w-lg" data-testid="hr-time-entry-dialog">
        <DialogHeader>
          <DialogTitle>{target?.mode === "edit" ? tSafe("hr.timesheets.entry.editTitle", "Change time entry") : tSafe("hr.timesheets.entry.newTitle", "Add time entry")}</DialogTitle>
          <DialogDescription>{target ? `${target.employeeName}${day ? ` · ${text.longDay(day)}` : ""}` : ""}</DialogDescription>
        </DialogHeader>

        {entry?.approvedAt ? (
          <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-100">
            {tSafe("hr.timesheets.entry.approvedNotice", "This entry is approved. Changing it takes the approval off; approve it again afterwards.")}
          </p>
        ) : null}
        {entry?.status === "missing_out" ? (
          <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
            {tSafe("hr.timesheets.entry.missingNotice", "Nobody clocked out of this entry. Ask when they left and give the clock out; until then it counts no hours.")}
          </p>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          {branches.length > 1 ? (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="hr-entry-branch">{tSafe("hr.timesheets.entry.branch", "Branch")}</Label>
              <NativeSelect id="hr-entry-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)}>
                {branches.map((branch) => (
                  <option key={branch._id} value={branch._id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
          ) : null}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="hr-entry-day" required>{tSafe("hr.timesheets.entry.day", "Day it started")}</Label>
            <DateField id="hr-entry-day" value={day} onChange={setDay} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-entry-in" required>{tSafe("hr.timesheets.entry.clockIn", "Clock in")}</Label>
            <Input id="hr-entry-in" type="time" value={clockIn} onChange={(event) => setClockIn(event.target.value)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="hr-entry-out" required={needsOut}>{tSafe("hr.timesheets.entry.clockOut", "Clock out")}</Label>
            <Input id="hr-entry-out" type="time" value={clockOut} onChange={(event) => setClockOut(event.target.value)} />
            {nextDay ? <p className="text-muted-foreground text-xs">{tSafe("hr.timesheets.entry.nextDay", "The next day")}</p> : null}
            {stillOpen && !clockOut ? <p className="text-muted-foreground text-xs">{tSafe("hr.timesheets.entry.stillOpen", "Empty: still clocked in")}</p> : null}
          </div>

          <div className="space-y-2 sm:col-span-2">
            <div className="flex items-center justify-between">
              <Label>{tSafe("hr.timesheets.entry.breaks", "Breaks")}</Label>
              <Button type="button" variant="ghost" size="sm" onClick={() => setBreaks((rows) => [...rows, { start: "13:00", end: "13:30" }])} disabled={breaks.length >= 10}>
                <Plus className="me-1 h-4 w-4" />
                {tSafe("hr.timesheets.entry.addBreak", "Add break")}
              </Button>
            </div>
            {breaks.length === 0 ? <p className="text-muted-foreground text-xs">{tSafe("hr.timesheets.entry.noBreaks", "No breaks.")}</p> : null}
            {breaks.map((row, index) => (
              <div key={index} className="flex items-center gap-2">
                <Input
                  type="time"
                  aria-label={tSafe("hr.timesheets.entry.breakStart", "Break starts")}
                  value={row.start}
                  onChange={(event) => setBreaks((rows) => rows.map((item, at) => (at === index ? { ...item, start: event.target.value } : item)))}
                />
                <span className="text-muted-foreground">–</span>
                <Input
                  type="time"
                  aria-label={tSafe("hr.timesheets.entry.breakEnd", "Break ends")}
                  value={row.end}
                  onChange={(event) => setBreaks((rows) => rows.map((item, at) => (at === index ? { ...item, end: event.target.value } : item)))}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={tSafe("hr.timesheets.entry.removeBreak", "Remove break")}
                  onClick={() => setBreaks((rows) => rows.filter((_, at) => at !== index))}
                >
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>

          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="hr-entry-reason" required>{tSafe("hr.timesheets.entry.reason", "Reason (required)")}</Label>
            <Textarea
              id="hr-entry-reason"
              rows={2}
              maxLength={REASON_MAX}
              value={reason}
              placeholder={tSafe("hr.timesheets.entry.reasonHint", "e.g. Forgot to clock out; left at 17:10 (told the manager)")}
              onChange={(event) => setReason(event.target.value)}
            />
            <p className="text-muted-foreground text-xs">{tSafe("hr.timesheets.entry.reasonHelp", "The Activity log keeps the times before and after, with this reason.")}</p>
          </div>
        </div>

        {problems.length > 0 ? (
          <ul className="text-destructive list-disc space-y-1 ps-5 text-sm" data-testid="hr-time-entry-problems">
            {problems.map((problem, index) => (
              <li key={`${problem.kind}-${index}`}>{text.problem(problem, timeZone)}</li>
            ))}
          </ul>
        ) : null}

        <DialogFooter className="gap-2 sm:justify-between">
          {target?.mode === "edit" ? (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive"
              disabled={busy !== null || !reason.trim()}
              title={reason.trim() ? undefined : tSafe("hr.timesheets.entry.reasonFirst", "Write the reason first")}
              onClick={() => void remove()}
              data-testid="hr-time-entry-delete"
            >
              {busy === "delete" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Trash2 className="me-1.5 h-4 w-4" />}
              {tSafe("hr.timesheets.entry.delete", "Take out")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={busy !== null || !ready} onClick={() => void save()} data-testid="hr-time-entry-save">
              {busy === "save" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {t("common.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
