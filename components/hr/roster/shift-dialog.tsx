"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import type { RosterShiftRow } from "@/lib/hr/roster";
import { MAX_BREAK_MINUTES, SHIFT_LABEL_MAX, SHIFT_NOTE_MAX, minuteText, parseMinute, shiftMinutes, shiftTimesProblem, typedLength, type RosterCheck } from "@/lib/hr/roster-rules";
import { businessMinuteOfDay } from "@/lib/dates/business-time";
import type { ShiftTemplateRow } from "@/lib/hr/shift-templates";
import { RosterIssues } from "./roster-issues";
import { issuesOf, useDayFormat } from "./roster-ui";

/** The cell clicked: a new shift for a person on a day, or one of the shifts there. */
export type ShiftDialogTarget =
  | { mode: "new"; employeeId: string; employeeName: string; day: string }
  | { mode: "edit"; employeeName: string; shift: RosterShiftRow };

const CUSTOM = "custom";

/**
 * The shift dialog (§4.5): a template's times, or the shift's own, with its
 * break, label and note. An end at or before the start runs into the next
 * day. A new shift is a draft; a published one changed or cancelled is told
 * to its person, and the dialog says so before it is saved.
 */
export function ShiftDialog({
  target,
  locationId,
  timeZone,
  templates,
  onOpenChange,
  onSaved,
}: {
  target: ShiftDialogTarget | null;
  locationId: string;
  timeZone: string;
  templates: readonly ShiftTemplateRow[];
  onOpenChange: (open: boolean) => void;
  onSaved: (issues?: RosterCheck) => void;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { long } = useDayFormat();
  const requestKey = useRequestKey("hr-shift");
  const [templateId, setTemplateId] = useState<string>(CUSTOM);
  const [day, setDay] = useState("");
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [breakMinutes, setBreakMinutes] = useState(0);
  // When the break starts (empty: not placed, it blocks no booking).
  const [breakStart, setBreakStart] = useState("");
  const [label, setLabel] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState<"save" | "cancel" | null>(null);
  const [refusal, setRefusal] = useState<RosterCheck | null>(null);

  useEffect(() => {
    if (!target) return;
    requestKey.reset();
    setRefusal(null);
    if (target.mode === "edit") {
      const { startMinute, endMinute } = shiftMinutes(target.shift, timeZone);
      setTemplateId(target.shift.templateId && templates.some((tpl) => tpl._id === target.shift.templateId) ? target.shift.templateId : CUSTOM);
      setDay(target.shift.day);
      setStart(minuteText(startMinute));
      setEnd(minuteText(endMinute));
      setBreakMinutes(target.shift.breakMinutes);
      setBreakStart(target.shift.breakStartsAt ? minuteText(businessMinuteOfDay(new Date(target.shift.breakStartsAt), timeZone)) : "");
      setLabel(target.shift.label ?? "");
      setNote(target.shift.note ?? "");
    } else {
      const first = templates[0];
      setTemplateId(first?._id ?? CUSTOM);
      setDay(target.day);
      setStart(minuteText(first?.startMinute ?? 540));
      setEnd(minuteText(first?.endMinute ?? 1020));
      setBreakMinutes(first?.breakMinutes ?? 0);
      setBreakStart("");
      setLabel("");
      setNote("");
    }
  }, [target, templates, timeZone, requestKey]);

  const pickTemplate = (id: string) => {
    setTemplateId(id);
    const template = templates.find((entry) => entry._id === id);
    if (!template) return;
    setStart(minuteText(template.startMinute));
    setEnd(minuteText(template.endMinute));
    setBreakMinutes(template.breakMinutes);
  };

  const startMinute = parseMinute(start);
  const endMinute = parseMinute(end);
  const problem = startMinute !== null && endMinute !== null ? shiftTimesProblem({ startMinute, endMinute, breakMinutes }) : "same_time";
  const nextDay = startMinute !== null && endMinute !== null && endMinute < startMinute;
  const breakStartMinute = breakMinutes > 0 && breakStart ? parseMinute(breakStart) : null;
  const breakOutside = problem === null && breakStartMinute !== null && startMinute !== null && endMinute !== null && typedLength(startMinute, breakStartMinute) + breakMinutes > typedLength(startMinute, endMinute);
  const published = target?.mode === "edit" && target.shift.status === "published";

  const save = async () => {
    if (!target || startMinute === null || endMinute === null || problem || breakOutside) return;
    setBusy("save");
    setRefusal(null);
    const fields = {
      day,
      startMinute,
      endMinute,
      breakMinutes,
      breakStartMinute,
      templateId: templateId === CUSTOM ? null : templateId,
      label: label.trim() || null,
      note: note.trim() || null,
    };
    try {
      const headers = { "Idempotency-Key": requestKey.current() };
      const result =
        target.mode === "new"
          ? await apiClient.post<{ issues: RosterCheck }>("/api/hr/roster/shifts", { ...fields, locationId, employeeId: target.employeeId }, { headers })
          : await apiClient.patch<{ issues: RosterCheck }>(`/api/hr/roster/shifts/${target.shift._id}`, { ...fields, version: target.shift.version }, { headers });
      requestKey.settle();
      toast.success(
        published ? tSafe("hr.roster.dialog.savedPublished", "Shift changed; {name} will be told", { name: target.employeeName }) : tSafe("hr.roster.dialog.saved", "Shift saved as a draft"),
      );
      onOpenChange(false);
      onSaved(result.issues);
    } catch (error) {
      requestKey.settle(error);
      const issues = error instanceof ApiClientError ? issuesOf(error.details) : null;
      if (issues) setRefusal(issues);
      else toast.error(describeApiError(error, tSafe("hr.roster.dialog.saveFailed", "The shift was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const cancelShift = async () => {
    if (target?.mode !== "edit") return;
    setBusy("cancel");
    try {
      await apiClient.delete(`/api/hr/roster/shifts/${target.shift._id}`, { query: { version: target.shift.version } });
      toast.success(
        published ? tSafe("hr.roster.dialog.cancelled", "Shift cancelled; {name} will be told", { name: target.employeeName }) : tSafe("hr.roster.dialog.deleted", "Draft shift removed"),
      );
      onOpenChange(false);
      onSaved();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.roster.dialog.cancelFailed", "The shift was not cancelled")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={(open) => (busy ? undefined : onOpenChange(open))}>
      <DialogContent className="sm:max-w-lg" data-testid="roster-shift-dialog">
        <DialogHeader>
          <DialogTitle>{target?.mode === "edit" ? tSafe("hr.roster.dialog.editTitle", "Shift") : tSafe("hr.roster.dialog.newTitle", "New shift")}</DialogTitle>
          <DialogDescription>
            {target ? `${target.employeeName} · ${day ? long(day) : ""}` : ""}
          </DialogDescription>
        </DialogHeader>

        {published ? (
          <p className="rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-sm text-sky-900 dark:border-sky-900 dark:bg-sky-950/40 dark:text-sky-100">
            {tSafe("hr.roster.dialog.publishedNotice", "This shift is published. If you change or cancel it, {name} will be told.", { name: target?.employeeName ?? "" })}
          </p>
        ) : null}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="roster-template">{tSafe("hr.roster.dialog.template", "Template")}</Label>
            <NativeSelect id="roster-template" value={templateId} onChange={(event) => pickTemplate(event.target.value)}>
              <option value={CUSTOM}>{tSafe("hr.roster.dialog.customTimes", "Own times")}</option>
              {templates.map((template) => (
                <option key={template._id} value={template._id}>
                  {`${template.name} · ${minuteText(template.startMinute)}–${minuteText(template.endMinute)}`}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="roster-day" required>{tSafe("hr.roster.dialog.day", "Day it starts")}</Label>
            <DateField id="roster-day" value={day} onChange={setDay} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="roster-start" required>{tSafe("hr.roster.dialog.start", "Starts")}</Label>
            <Input
              id="roster-start"
              type="time"
              step={300}
              value={start}
              onChange={(event) => {
                setStart(event.target.value);
                setTemplateId(CUSTOM);
              }}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="roster-end" required>{tSafe("hr.roster.dialog.end", "Ends")}</Label>
            <Input
              id="roster-end"
              type="time"
              step={300}
              value={end}
              onChange={(event) => {
                setEnd(event.target.value);
                setTemplateId(CUSTOM);
              }}
            />
            {nextDay ? <p className="text-muted-foreground text-xs">{tSafe("hr.roster.dialog.nextDay", "Ends the next day")}</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="roster-break">{tSafe("hr.roster.dialog.break", "Unpaid break (minutes)")}</Label>
            <NumberInput id="roster-break" min={0} max={MAX_BREAK_MINUTES} value={breakMinutes} whenEmpty={0} onValueChange={(next) => setBreakMinutes(next ?? 0)} />
          </div>
          {breakMinutes > 0 ? (
            <div className="space-y-1.5">
              <Label htmlFor="roster-break-start">{tSafe("hr.roster.dialog.breakStarts", "Break starts")}</Label>
              <Input id="roster-break-start" type="time" step={300} value={breakStart} onChange={(event) => setBreakStart(event.target.value)} />
              <p className="text-muted-foreground text-xs">{tSafe("hr.roster.dialog.breakStartsHint", "Set it and no appointment is booked in the break.")}</p>
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="roster-label">{tSafe("hr.roster.dialog.label", "Label")}</Label>
            <Input id="roster-label" maxLength={SHIFT_LABEL_MAX} value={label} placeholder={tSafe("hr.roster.dialog.labelHint", "e.g. Till 2")} onChange={(event) => setLabel(event.target.value)} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="roster-note">{tSafe("hr.roster.dialog.note", "Note")}</Label>
            <Textarea id="roster-note" rows={2} maxLength={SHIFT_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>

        {problem === "same_time" && startMinute !== null && endMinute !== null ? (
          <p className="text-destructive text-sm">{tSafe("hr.roster.dialog.sameTime", "The end must differ from the start.")}</p>
        ) : null}
        {problem === "break_too_long" ? <p className="text-destructive text-sm">{tSafe("hr.roster.dialog.breakTooLong", "The break is as long as the shift.")}</p> : null}
        {breakOutside ? <p className="text-destructive text-sm">{tSafe("hr.roster.dialog.breakOutside", "The break must fit inside the shift.")}</p> : null}
        {refusal ? <RosterIssues blocking={refusal.blocking} warnings={refusal.warnings} /> : null}

        <DialogFooter className="gap-2 sm:justify-between">
          {target?.mode === "edit" ? (
            <Button type="button" variant="ghost" className="text-destructive" disabled={busy !== null} onClick={() => void cancelShift()} data-testid="roster-shift-cancel">
              {busy === "cancel" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Trash2 className="me-1.5 h-4 w-4" />}
              {published ? tSafe("hr.roster.dialog.cancelShift", "Cancel shift") : tSafe("hr.roster.dialog.deleteDraft", "Remove draft")}
            </Button>
          ) : (
            <span />
          )}
          <div className="flex gap-2">
            <Button type="button" variant="outline" disabled={busy !== null} onClick={() => onOpenChange(false)}>
              {t("common.cancel")}
            </Button>
            <Button type="button" disabled={busy !== null || problem !== null || breakOutside || !day} onClick={() => void save()} data-testid="roster-shift-save">
              {busy === "save" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {t("common.save")}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
