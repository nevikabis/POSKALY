"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { CloudOff } from "@/components/icons/i/cloud-off";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { PERIOD_FIELD_TRIGGER, PeriodPicker, presetOfDays, type DayPreset, type DayRange } from "@/components/common/period-picker";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { useDayFormat, useHoursFormat } from "@/components/hr/roster/roster-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { isMissingHrFile, MyWorkLoadError } from "./load-error";
import { addDays } from "@/lib/dates/business-time";
import type { MyHours, MyTimeEntryRow } from "@/lib/hr/my-work";
import type { UnconfirmedEntry } from "@/lib/hr/time-clock-rules";
import { cn } from "@/lib/utils";

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string;

function hourPresets(answer: MyHours, label: Translate): DayPreset[] {
  return [
    { id: "thisPeriod", label: label("myWork.hours.thisPeriod", "This pay period"), ...answer.thisPeriod },
    { id: "lastPeriod", label: label("myWork.hours.lastPeriod", "Last pay period"), ...answer.lastPeriod },
    { id: "thisWeek", label: label("myWork.hours.thisWeek", "This week"), from: answer.weekStart, to: addDays(answer.weekStart, 6) },
    { id: "last30", label: label("myWork.hours.last30", "Last 30 days"), from: addDays(answer.today, -29), to: answer.today },
  ];
}

/** "08:41" on the entry's branch clock. */
function useClockTime() {
  const locale = useLocale();
  return useCallback(
    (iso: string, timeZone: string) => new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone }).format(new Date(iso)),
    [locale],
  );
}

function EntryBadges({ entry, tSafe }: { entry: MyTimeEntryRow; tSafe: Translate }) {
  return (
    <span className="flex flex-wrap gap-1">
      {entry.status === "open" ? <Badge variant="secondary">{tSafe("myWork.hours.status.open", "On the clock")}</Badge> : null}
      {entry.status === "missing_out" ? (
        <Badge variant="outline" className="border-transparent bg-status-danger-soft text-status-danger-ink">
          {tSafe("myWork.hours.status.missingOut", "Clock out missing")}
        </Badge>
      ) : null}
      {entry.unconfirmed ? (
        <Badge variant="outline" className="border-transparent bg-status-warning-soft text-status-warning-ink">
          {tSafe("myWork.hours.status.unconfirmed", "Offline, to confirm")}
        </Badge>
      ) : null}
      {entry.locked ? (
        <Badge variant="outline">{tSafe("myWork.hours.status.paid", "Paid")}</Badge>
      ) : entry.approved ? (
        <Badge variant="outline" className="border-transparent bg-status-success-soft text-status-success-ink">
          {tSafe("myWork.hours.status.approved", "Approved")}
        </Badge>
      ) : null}
    </span>
  );
}

/**
 * Confirming one's own offline clock-ins (P11): the entries ticked, then the
 * clock PIN, checked and locked as at the till. Without a PIN the person is
 * sent to their profile to set one.
 */
function ConfirmOfflineDialog({
  open,
  onOpenChange,
  entries,
  hasPin,
  onConfirmed,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  entries: UnconfirmedEntry[];
  hasPin: boolean;
  onConfirmed: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { long } = useDayFormat();
  const locale = useLocale();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSelected(new Set(entries.map((entry) => entry.id)));
    setPin("");
  }, [open, entries]);

  // The till's own clock is not known here: the reader's, as the till showed it to them.
  const time = (iso: string) => new Intl.DateTimeFormat(`${locale}-u-nu-latn`, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

  const confirm = async () => {
    if (selected.size === 0 || !pin) return;
    setBusy(true);
    try {
      const result = await apiClient.post<{ confirmed: number }>("/api/my-work/hours/confirm", { pin, entryIds: [...selected] });
      toast.success(tSafe("myWork.hours.confirm.done", "{count, plural, one {# clock-in confirmed} other {# clock-ins confirmed}}", { count: result.confirmed }));
      onOpenChange(false);
      onConfirmed();
    } catch (error) {
      setPin("");
      toast.error(describeApiError(error, tSafe("myWork.hours.confirm.failed", "They could not be confirmed. Try again.")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="my-work-confirm-offline">
        <DialogHeader>
          <DialogTitle>{tSafe("myWork.hours.confirm.title", "Confirm offline clock-ins")}</DialogTitle>
          <DialogDescription>
            {tSafe("myWork.hours.confirm.description", "These were taken while the till was offline, without your PIN. They are paid once confirmed.")}
          </DialogDescription>
        </DialogHeader>
        <ul className="space-y-2">
          {entries.map((entry) => (
            <li key={entry.id}>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox
                  checked={selected.has(entry.id)}
                  onCheckedChange={(on) =>
                    setSelected((current) => {
                      const next = new Set(current);
                      if (on === true) next.add(entry.id);
                      else next.delete(entry.id);
                      return next;
                    })
                  }
                />
                <span className="tabular-nums">
                  {long(entry.day)} · {time(entry.clockInAt)}
                  {entry.clockOutAt ? `–${time(entry.clockOutAt)}` : ""}
                </span>
              </label>
            </li>
          ))}
        </ul>
        {hasPin ? (
          <div className="space-y-1.5">
            <Label htmlFor="my-work-pin" required>{tSafe("myWork.hours.confirm.pin", "Your clock PIN")}</Label>
            <Input
              id="my-work-pin"
              type="password"
              inputMode="numeric"
              autoComplete="off"
              maxLength={8}
              value={pin}
              onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
              onKeyDown={(event) => {
                if (event.key === "Enter") void confirm();
              }}
              className="w-40 tracking-widest"
            />
          </div>
        ) : (
          <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
            {tSafe("myWork.hours.confirm.noPin", "You have no clock PIN yet. Set one on your profile, then come back.")}{" "}
            <Link href="/profile" className="text-action-ink hover:underline">
              {tSafe("myWork.hours.confirm.openProfile", "Open my profile")}
            </Link>
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={!hasPin || !pin || selected.size === 0 || busy} onClick={() => void confirm()}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("myWork.hours.confirm.submit", "Confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * My work → Hours (P32): every time entry of the signed-in person in a
 * period, this pay period unless another is picked: in, out, breaks and the
 * time worked on the clock's count, with what still waits (a clock out
 * missing, an offline clock-in to confirm) and what is approved or paid.
 * Their offline clock-ins are confirmed here with their PIN.
 */
export function MyHoursTab(): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations()) as Translate;
  const { long } = useDayFormat();
  const hours = useHoursFormat();
  const clock = useClockTime();
  const [answer, setAnswer] = useState<MyHours | null>(null);
  const [range, setRange] = useState<DayRange | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noFile, setNoFile] = useState(false);
  const [loading, setLoading] = useState(true);
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(
    async (next: DayRange | null) => {
      setLoading(true);
      try {
        const result = await apiClient.get<MyHours>("/api/my-work/hours", { query: next ? { from: next.from, to: next.to } : undefined });
        setAnswer(result);
        setRange({ from: result.from, to: result.to });
        setError(null);
      } catch (failure) {
        setNoFile(isMissingHrFile(failure));
        setError(describeApiError(failure, tSafe("myWork.loadFailed", "This could not be loaded. Try again.")));
      } finally {
        setLoading(false);
      }
    },
    [tSafe],
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  const presets = useMemo(() => (answer ? hourPresets(answer, tSafe) : []), [answer, tSafe]);

  if (!answer || !range) {
    return error ? (
      <MyWorkLoadError message={error} noFile={noFile} />
    ) : (
      <div className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
        <Loader2 className="h-4 w-4 animate-spin" />
      </div>
    );
  }

  const worked = answer.entries.reduce((sum, entry) => sum + entry.workedMinutes, 0);
  const days = new Set(answer.entries.map((entry) => entry.day)).size;

  return (
    <div className="space-y-4" data-testid="my-work-hours">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-full sm:w-72">
          <PeriodPicker
            presets={presets}
            activePresetId={presetOfDays(presets, range)?.id}
            value={range}
            today={answer.today}
            onSelectPreset={(preset) => void load({ from: preset.from, to: preset.to })}
            onApplyRange={(picked) => void load(picked)}
            triggerClassName={PERIOD_FIELD_TRIGGER}
            showDays
          />
        </div>
        {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
      </div>

      {answer.toConfirm.length > 0 ? (
        <div
          className="flex flex-wrap items-center gap-3 rounded-lg border border-status-warning-line bg-status-warning-soft p-3 text-sm text-status-warning-ink"
          data-testid="my-work-to-confirm"
        >
          <CloudOff className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            {tSafe(
              "myWork.hours.toConfirm",
              "{count, plural, one {# clock-in was} other {# clock-ins were}} taken while the till was offline. Confirm them with your PIN so they are paid.",
              { count: answer.toConfirm.length },
            )}
          </span>
          <Button type="button" size="sm" onClick={() => setConfirming(true)}>
            {tSafe("myWork.hours.confirm.open", "Confirm with my PIN")}
          </Button>
        </div>
      ) : null}

      <StatStrip>
        <StatStripCell label={tSafe("myWork.hours.days", "Days worked")} value={String(days)} />
        <StatStripCell label={tSafe("myWork.hours.worked", "Hours worked")} value={hours(worked)} strong />
        <StatStripCell
          label={tSafe("myWork.hours.waiting", "To confirm")}
          value={String(answer.toConfirm.length)}
          tone={answer.toConfirm.length > 0 ? "rose" : undefined}
        />
      </StatStrip>

      {answer.entries.length === 0 ? (
        <p className="text-muted-foreground rounded-md border p-6 text-sm">{tSafe("myWork.hours.empty", "No time on the clock in this period.")}</p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("myWork.shifts.day", "Day")}</TableHead>
              <TableHead>{tSafe("myWork.shifts.branch", "Branch")}</TableHead>
              <TableHead>{tSafe("myWork.hours.in", "In")}</TableHead>
              <TableHead>{tSafe("myWork.hours.out", "Out")}</TableHead>
              <TableHead className="text-right">{tSafe("myWork.shifts.break", "Break")}</TableHead>
              <TableHead className="text-right">{tSafe("myWork.hours.total", "Worked")}</TableHead>
              <TableHead>{tSafe("myWork.hours.state", "State")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {answer.entries.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="whitespace-nowrap">{long(entry.day)}</TableCell>
                <TableCell>{entry.branchName}</TableCell>
                <TableCell className="tabular-nums">{clock(entry.clockInAt, entry.timeZone)}</TableCell>
                <TableCell className={cn("tabular-nums", !entry.clockOutAt && "text-muted-foreground")}>
                  {entry.clockOutAt ? clock(entry.clockOutAt, entry.timeZone) : "—"}
                </TableCell>
                <TableCell className="text-right tabular-nums">{tSafe("myWork.minutes", "{count} min", { count: entry.breakMinutes })}</TableCell>
                <TableCell className="text-right tabular-nums">{hours(entry.workedMinutes)}</TableCell>
                <TableCell>
                  <EntryBadges entry={entry} tSafe={tSafe} />
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </TableFrame>
      )}
      <p className="text-xs text-muted-foreground">
        {tSafe("myWork.hours.note", "Hours as the clock counts them. Your manager approves the timesheet; the pay run counts approved, confirmed hours.")}
      </p>

      <ConfirmOfflineDialog
        open={confirming}
        onOpenChange={setConfirming}
        entries={answer.toConfirm}
        hasPin={answer.hasPin}
        onConfirmed={() => void load(range)}
      />
    </div>
  );
}
