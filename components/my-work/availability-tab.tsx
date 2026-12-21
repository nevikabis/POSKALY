"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CalendarX } from "@/components/icons/i/calendar-x";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { useLocale, useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import { isMissingHrFile, MyWorkLoadError } from "./load-error";
import type { AvailabilityView, MyAvailability } from "@/lib/hr/availability";
import { AVAILABILITY_NOTE_MAX, availabilityProblem } from "@/lib/hr/availability-rules";
import type { AvailabilityKind, AvailabilityStatus } from "@/lib/hr/hr-values";
import { minuteText, parseMinute } from "@/lib/hr/roster-rules";

/**
 * My work → Availability (docs/HRM2_PLAN.md §4.16, Q30): when the person
 * cannot work, or would rather. Every week on a weekday or one date, all day
 * or between two times, from and until a day. With approval needed it waits
 * for a manager; the roster then warns when a shift lands on it.
 *
 * The words and the form are shared with the roster's availability layer,
 * where a manager enters it for someone without a login.
 */

// i18n-prefix: hr.availability.kinds.
const KIND_FALLBACK: Record<AvailabilityKind, string> = { unavailable: "Cannot work", prefer: "Would rather" };
// i18n-prefix: hr.availability.status.
const STATUS_FALLBACK: Record<AvailabilityStatus, string> = { pending: "Waiting for a manager", approved: "In force", rejected: "Not approved" };
const STATUS_CLASS: Record<AvailabilityStatus, string> = {
  pending: "border-transparent bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  approved: "border-transparent bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  rejected: "border-transparent bg-muted text-muted-foreground",
};

/** The availability screens' words: a kind, a status, a window in a sentence. */
export function useAvailabilityText() {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const tag = `${locale}-u-nu-latn`;
  const weekdayName = useCallback(
    (weekday: number) => new Intl.DateTimeFormat(tag, { weekday: "long", timeZone: "UTC" }).format(new Date(Date.UTC(2023, 0, 1 + weekday))),
    [tag],
  );
  const date = useCallback((day: string) => new Intl.DateTimeFormat(tag, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${day}T00:00:00Z`)), [tag]);
  const kind = (value: AvailabilityKind) => tSafe(`hr.availability.kinds.${value}`, KIND_FALLBACK[value]);
  const status = (value: AvailabilityStatus) => tSafe(`hr.availability.status.${value}`, STATUS_FALLBACK[value]);
  const when = (entry: Pick<AvailabilityView, "weekday" | "day" | "fromMinute" | "toMinute" | "fromDay" | "toDay">) => {
    const on =
      entry.day !== null
        ? date(entry.day)
        : tSafe("hr.availability.everyWeekday", "Every {weekday}", { weekday: weekdayName(entry.weekday ?? 0) });
    const time =
      entry.fromMinute === null || entry.toMinute === null
        ? tSafe("hr.availability.allDay", "all day")
        : `${minuteText(entry.fromMinute)}–${minuteText(entry.toMinute)}`;
    const span =
      entry.day === null && (entry.fromDay || entry.toDay)
        ? entry.fromDay && entry.toDay
          ? tSafe("hr.availability.between", "from {from} until {to}", { from: date(entry.fromDay), to: date(entry.toDay) })
          : entry.fromDay
            ? tSafe("hr.availability.fromOnly", "from {from}", { from: date(entry.fromDay) })
            : tSafe("hr.availability.untilOnly", "until {to}", { to: date(entry.toDay!) })
        : "";
    return [on, time, span].filter(Boolean).join(" · ");
  };
  return { tSafe, kind, status, when, weekdayName };
}

export function AvailabilityStatusBadge({ status }: { status: AvailabilityStatus }) {
  const text = useAvailabilityText();
  return (
    <Badge variant="outline" className={STATUS_CLASS[status]}>
      {text.status(status)}
    </Badge>
  );
}

/** What the form sends. */
export interface AvailabilityDraft {
  weekday: number | null;
  day: string | null;
  fromMinute: number | null;
  toMinute: number | null;
  kind: AvailabilityKind;
  fromDay: string | null;
  toDay: string | null;
  note: string | null;
}

/**
 * The form of one window: weekly or one date, all day or two times, cannot
 * or would rather, from and until. `onSubmit` sends it; the form clears
 * after a success.
 */
export function AvailabilityForm({ busy, onSubmit, children }: { busy: boolean; onSubmit: (draft: AvailabilityDraft) => Promise<boolean>; children?: ReactNode }): ReactNode {
  const text = useAvailabilityText();
  const { tSafe } = text;
  const [repeat, setRepeat] = useState<"weekly" | "date">("weekly");
  const [weekday, setWeekday] = useState(5);
  const [day, setDay] = useState("");
  const [allDay, setAllDay] = useState(true);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("17:00");
  const [kind, setKind] = useState<AvailabilityKind>("unavailable");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [note, setNote] = useState("");

  const fromMinute = allDay ? null : parseMinute(start);
  const toMinute = allDay ? null : parseMinute(end);
  const draft: AvailabilityDraft = {
    weekday: repeat === "weekly" ? weekday : null,
    day: repeat === "date" ? day || null : null,
    fromMinute,
    toMinute,
    kind,
    fromDay: repeat === "weekly" ? fromDay || null : null,
    toDay: repeat === "weekly" ? toDay || null : null,
    note: note.trim() || null,
  };
  const timesTyped = allDay || (fromMinute !== null && toMinute !== null);
  const problem = timesTyped ? availabilityProblem(draft) : "minutes";

  const submit = async () => {
    if (problem) return;
    if (await onSubmit(draft)) {
      setDay("");
      setFromDay("");
      setToDay("");
      setNote("");
    }
  };

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {children}
        <div className="space-y-1.5">
          <Label htmlFor="availability-kind">{tSafe("hr.availability.form.kind", "What")}</Label>
          <NativeSelect id="availability-kind" value={kind} onChange={(event) => setKind(event.target.value as AvailabilityKind)}>
            <option value="unavailable">{text.kind("unavailable")}</option>
            <option value="prefer">{text.kind("prefer")}</option>
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="availability-repeat">{tSafe("hr.availability.form.when", "When")}</Label>
          <NativeSelect id="availability-repeat" value={repeat} onChange={(event) => setRepeat(event.target.value as "weekly" | "date")}>
            <option value="weekly">{tSafe("hr.availability.form.weekly", "Every week")}</option>
            <option value="date">{tSafe("hr.availability.form.oneDate", "One date")}</option>
          </NativeSelect>
        </div>
        {repeat === "weekly" ? (
          <div className="space-y-1.5">
            <Label htmlFor="availability-weekday">{tSafe("hr.availability.form.weekday", "Day of the week")}</Label>
            <NativeSelect id="availability-weekday" value={String(weekday)} onChange={(event) => setWeekday(Number(event.target.value))}>
              {[0, 1, 2, 3, 4, 5, 6].map((value) => (
                <option key={value} value={value}>
                  {text.weekdayName(value)}
                </option>
              ))}
            </NativeSelect>
          </div>
        ) : (
          <div className="space-y-1.5">
            <Label htmlFor="availability-day" required>{tSafe("hr.availability.form.date", "Date")}</Label>
            <DateField id="availability-day" value={day} onChange={(value) => setDay(value ?? "")} />
          </div>
        )}
        <div className="flex items-end gap-2 pb-2">
          <Checkbox id="availability-all-day" checked={allDay} onCheckedChange={(value) => setAllDay(value === true)} />
          <Label htmlFor="availability-all-day">{tSafe("hr.availability.form.allDay", "All day")}</Label>
        </div>
        {!allDay ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="availability-from" required>{tSafe("hr.availability.form.from", "From")}</Label>
              <Input id="availability-from" type="time" step={300} value={start} onChange={(event) => setStart(event.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="availability-to" required>{tSafe("hr.availability.form.to", "To")}</Label>
              <Input id="availability-to" type="time" step={300} value={end} onChange={(event) => setEnd(event.target.value)} />
            </div>
          </>
        ) : null}
        {repeat === "weekly" ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="availability-from-day">{tSafe("hr.availability.form.fromDay", "Starting (optional)")}</Label>
              <DateField id="availability-from-day" value={fromDay} onChange={(value) => setFromDay(value ?? "")} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="availability-to-day">{tSafe("hr.availability.form.toDay", "Until (optional)")}</Label>
              <DateField id="availability-to-day" value={toDay} onChange={(value) => setToDay(value ?? "")} />
            </div>
          </>
        ) : null}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="availability-note">{tSafe("hr.availability.form.note", "Note (optional)")}</Label>
        <Textarea id="availability-note" rows={2} maxLength={AVAILABILITY_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
      </div>
      {problem === "same_time" ? <p className="text-destructive text-sm">{tSafe("hr.availability.form.sameTime", "The end must differ from the start.")}</p> : null}
      {problem === "days" ? <p className="text-destructive text-sm">{tSafe("hr.availability.form.badDays", "The last day must not be before the first.")}</p> : null}
      <div className="flex justify-end">
        <Button type="button" disabled={busy || problem !== null} onClick={() => void submit()} data-testid="availability-add">
          {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Plus className="me-2 h-4 w-4" />}
          {tSafe("hr.availability.form.add", "Add")}
        </Button>
      </div>
    </div>
  );
}

export function MyAvailabilityTab(): ReactNode {
  const text = useAvailabilityText();
  const { tSafe } = text;
  const requestKey = useRequestKey("my-availability");
  const [data, setData] = useState<MyAvailability | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noFile, setNoFile] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<MyAvailability>("/api/my-work/availability"));
      setError(null);
    } catch (failure) {
      setNoFile(isMissingHrFile(failure));
      setError(describeApiError(failure, tSafe("myWork.availability.loadFailed", "Your availability could not be loaded")));
    }
  }, [tSafe]);

  useEffect(() => {
    void load();
  }, [load]);

  const add = async (draft: AvailabilityDraft): Promise<boolean> => {
    setBusy("add");
    try {
      await apiClient.post("/api/my-work/availability", draft, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      requestKey.reset();
      toast.success(
        data?.needsApproval
          ? tSafe("myWork.availability.addedPending", "Saved: a manager approves it next")
          : tSafe("myWork.availability.added", "Saved: the roster shows it"),
      );
      await load();
      return true;
    } catch (failure) {
      requestKey.settle(failure);
      toast.error(describeApiError(failure, tSafe("myWork.availability.addFailed", "Your availability was not saved")));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const remove = async (entry: AvailabilityView) => {
    setBusy(entry.id);
    try {
      await apiClient.post(`/api/my-work/availability/${entry.id}/remove`, {}, { headers: { "Idempotency-Key": `my-availability-remove-${entry.id}` } });
      toast.success(tSafe("myWork.availability.removed", "Removed"));
      await load();
    } catch (failure) {
      toast.error(describeApiError(failure, tSafe("myWork.availability.removeFailed", "It was not removed")));
    } finally {
      setBusy(null);
    }
  };

  if (error && !data) return <MyWorkLoadError message={error} noFile={noFile} />;
  if (!data) {
    return (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-4" data-testid="my-work-availability">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CalendarX className="h-4 w-4" />
            {tSafe("myWork.availability.title", "When you can work")}
          </CardTitle>
          <CardDescription>
            {data.needsApproval
              ? tSafe("myWork.availability.descriptionApproval", "Say when you cannot work, or would rather. A manager approves it, then the roster warns whoever plans a shift for you then.")
              : tSafe("myWork.availability.description", "Say when you cannot work, or would rather. The roster warns whoever plans a shift for you then.")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AvailabilityForm busy={busy === "add"} onSubmit={add} />
        </CardContent>
      </Card>

      {data.entries.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("myWork.availability.empty", "Nothing entered yet.")}</p>
      ) : (
        <ul className="divide-y rounded-md border">
          {data.entries.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-start justify-between gap-3 p-3" data-testid={`my-availability-${entry.id}`}>
              <div className="space-y-0.5 text-sm">
                <p className="font-medium">{`${text.kind(entry.kind)} · ${text.when(entry)}`}</p>
                {entry.note ? <p className="text-muted-foreground italic">{entry.note}</p> : null}
                {entry.decidedByName && entry.status !== "pending" ? (
                  <p className="text-muted-foreground text-xs">{tSafe("myWork.availability.decidedBy", "By {name}", { name: entry.decidedByName })}</p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <AvailabilityStatusBadge status={entry.status} />
                <Button
                  type="button"
                  size="icon"
                  variant="ghost"
                  disabled={busy !== null}
                  aria-label={tSafe("myWork.availability.remove", "Remove")}
                  onClick={() => void remove(entry)}
                >
                  {busy === entry.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
