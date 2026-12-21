"use client";

import * as React from "react";
import { useFormatter, useTranslations } from "next-intl";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { Coffee } from "@/components/icons/i/coffee";
import { Delete } from "@/components/icons/i/delete";
import { Loader2 } from "@/components/icons/i/loader-2";
import { LogIn } from "@/components/icons/i/log-in";
import { LogOut } from "@/components/icons/i/log-out";
import { Search } from "@/components/icons/i/search";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { PinInput, pinDigits } from "@/components/staff/pin-fields";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import {
  actionsFor,
  stateAfter,
  type ClockAction,
  type ClockEventResult,
  type ClockList,
  type ClockListPerson,
  type ClockState,
  type UnconfirmedEntry,
} from "@/lib/hr/time-clock-rules";
import { cn } from "@/lib/utils";
import { noteOfflineEvent, queueClockEvent, readClockList, saveClockList } from "./clock-offline";

/**
 * The till's time clock (docs/HRM_PLAN.md §4.3): the people of this branch
 * and where each stands; a name, then the PIN and the action their state
 * allows (clock in; start a break or clock out; end the break or clock out).
 * The answer is said in a line: "Salma clocked in at 09:25 · 25 min late".
 *
 * Offline (P11) the list is the one last seen online, no PIN is asked, and the
 * event is queued in the till's outbox to land unconfirmed. Back online, a
 * person who types their PIN is offered to confirm their own offline entries.
 *
 * Times show on the branch's clock (the list says which).
 */

interface TimeClockPanelProps {
  open: boolean;
  onClose: () => void;
  registerId: string;
  isOffline: boolean;
  /** Open at this person (the reminders). */
  initialEmployeeId?: string | null;
  /** Who works the till, stamped on an offline entry for the review list. */
  cashierId?: string;
}

type View =
  | { kind: "list" }
  | { kind: "person"; personId: string }
  | { kind: "done"; lines: string[]; confirm: { personId: string; pin: string; entries: UnconfirmedEntry[] } | null };

const ACTION_ICONS: Record<ClockAction, React.ComponentType<{ className?: string }>> = {
  clock_in: LogIn,
  break_start: Coffee,
  break_end: Coffee,
  clock_out: LogOut,
};

export function TimeClockPanel({ open, onClose, registerId, isOffline, initialEmployeeId, cashierId }: TimeClockPanelProps) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const requestKey = useRequestKey("clock");
  const [list, setList] = React.useState<ClockList | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [query, setQuery] = React.useState("");
  const [view, setView] = React.useState<View>({ kind: "list" });
  const [pin, setPin] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    setLoadError(null);
    if (isOffline) {
      const cached = await readClockList(registerId);
      setList(cached);
      if (!cached) setLoadError(tSafe("pos.timeClock.noCache", "Offline, and this POS has no list of people yet. Clock in once the connection is back."));
      return;
    }
    try {
      const fresh = await apiClient.get<ClockList>("/api/hr/clock", { query: { registerId } });
      setList(fresh);
      void saveClockList(registerId, fresh);
    } catch (error) {
      // The connection may have dropped between the check and the call: the kept list still serves.
      const cached = await readClockList(registerId);
      setList(cached);
      setLoadError(cached ? null : describeApiError(error, tSafe("pos.timeClock.loadFailed", "The list could not be loaded.")));
    }
  }, [isOffline, registerId, tSafe]);

  // Each opening starts at the list (or at the person a reminder named), with a fresh list.
  const [wasOpen, setWasOpen] = React.useState(false);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery("");
      setPin("");
      setView(initialEmployeeId ? { kind: "person", personId: initialEmployeeId } : { kind: "list" });
    }
  }
  React.useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const zone = list?.timeZone;
  const time = (iso: string) => format.dateTime(new Date(iso), { hour: "2-digit", minute: "2-digit", ...(zone ? { timeZone: zone } : {}) });
  const dayAndTime = (iso: string) =>
    format.dateTime(new Date(iso), { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", ...(zone ? { timeZone: zone } : {}) });
  const actionLabel = (action: ClockAction) =>
    ({
      clock_in: tSafe("pos.timeClock.actions.clock_in", "Clock in"),
      break_start: tSafe("pos.timeClock.actions.break_start", "Start break"),
      break_end: tSafe("pos.timeClock.actions.break_end", "End break"),
      clock_out: tSafe("pos.timeClock.actions.clock_out", "Clock out"),
    })[action];
  const stateLabel = (person: Pick<ClockListPerson, "state" | "since">) => {
    if (person.state === "in") {
      return person.since ? tSafe("pos.timeClock.state.inSince", "At work since {time}", { time: time(person.since) }) : tSafe("pos.timeClock.state.in", "At work");
    }
    if (person.state === "break") {
      return person.since ? tSafe("pos.timeClock.state.breakSince", "On a break since {time}", { time: time(person.since) }) : tSafe("pos.timeClock.state.break", "On a break");
    }
    return tSafe("pos.timeClock.state.out", "Not at work");
  };

  const people = list?.people ?? [];
  const needle = query.trim().toLowerCase();
  const shown = needle ? people.filter((person) => person.name.toLowerCase().includes(needle) || person.code.toLowerCase().includes(needle)) : people;
  const chosen = view.kind === "person" ? people.find((person) => person.id === view.personId) ?? null : null;

  const doneLines = (result: ClockEventResult): string[] => {
    const name = result.employee.name;
    const at = time(result.at);
    const lines: string[] = [];
    if (result.action === "clock_in") {
      lines.push(tSafe("pos.timeClock.done.clockedIn", "{name} clocked in at {time}", { name, time: at }));
      if (result.lateMinutes) lines.push(tSafe("pos.timeClock.done.late", "{minutes} min late", { minutes: result.lateMinutes }));
      else if (result.shift) lines.push(tSafe("pos.timeClock.done.onTime", "On time for the {start}–{end} shift", { start: time(result.shift.startsAt), end: time(result.shift.endsAt) }));
    } else if (result.action === "break_start") {
      lines.push(tSafe("pos.timeClock.done.breakStarted", "{name} started a break at {time}", { name, time: at }));
    } else if (result.action === "break_end") {
      lines.push(tSafe("pos.timeClock.done.breakEnded", "{name} is back from the break at {time}", { name, time: at }));
    } else {
      lines.push(tSafe("pos.timeClock.done.clockedOut", "{name} clocked out at {time}", { name, time: at }));
      if (result.workedMinutes !== undefined) {
        lines.push(
          tSafe("pos.timeClock.done.worked", "Worked {hours} h {minutes} min", {
            hours: Math.floor(result.workedMinutes / 60),
            minutes: result.workedMinutes % 60,
          }),
        );
      }
      if (result.earlyMinutes) lines.push(tSafe("pos.timeClock.done.early", "{minutes} min before the shift's end", { minutes: result.earlyMinutes }));
    }
    if (result.unconfirmed) lines.push(tSafe("pos.timeClock.done.unconfirmed", "Taken offline: to be confirmed"));
    return lines;
  };

  const refusal = (error: unknown): string => {
    if (error instanceof ApiClientError && error.code === "CLOCK_WRONG_BRANCH" && error.details) {
      return tSafe("pos.timeClock.wrongBranch", "{name} works at {branch}, not here", {
        name: String(error.details.name ?? ""),
        branch: String(error.details.branch ?? ""),
      });
    }
    if (error instanceof ApiClientError && error.code === "CLOCK_STATE" && error.details) {
      return tSafe("pos.timeClock.wrongState", "{name} cannot do that now: the list was out of date", { name: String(error.details.name ?? "") });
    }
    return describeApiError(error, tSafe("pos.timeClock.failed", "That did not work. Try again."));
  };

  const act = async (person: ClockListPerson, action: ClockAction) => {
    setBusy(true);
    try {
      if (isOffline) {
        const at = new Date();
        await queueClockEvent({ registerId, person, action, at, cashierId });
        const next = await noteOfflineEvent(registerId, person.id, stateAfter(action), at);
        if (next) setList(next);
        setView({
          kind: "done",
          lines: [
            tSafe("pos.timeClock.done.queued", "{name}: {action} at {time}", { name: person.name, action: actionLabel(action), time: time(at.toISOString()) }),
            tSafe("pos.timeClock.done.queuedNote", "Offline: to be confirmed later with the PIN, or by a manager."),
          ],
          confirm: null,
        });
        return;
      }
      const key = requestKey.current();
      let result: ClockEventResult;
      try {
        result = await apiClient.post<ClockEventResult>("/api/hr/clock", { employeeId: person.id, action, registerId, clientRequestId: key, pin });
        requestKey.settle();
      } catch (error) {
        requestKey.settle(error);
        throw error;
      }
      setList((current) =>
        current
          ? {
              ...current,
              people: current.people.map((row) =>
                row.id === person.id ? { ...row, state: result.state, since: result.state === "out" ? null : result.at } : row,
              ),
            }
          : current,
      );
      setView({
        kind: "done",
        lines: doneLines(result),
        confirm: result.toConfirm.length > 0 ? { personId: person.id, pin, entries: result.toConfirm } : null,
      });
      setPin("");
    } catch (error) {
      setPin("");
      toast.error(refusal(error));
    } finally {
      setBusy(false);
    }
  };

  const confirmOffline = async (confirm: { personId: string; pin: string; entries: UnconfirmedEntry[] }) => {
    setBusy(true);
    try {
      const result = await apiClient.post<{ confirmed: number }>("/api/hr/clock/confirm", {
        employeeId: confirm.personId,
        pin: confirm.pin,
        registerId,
        entryIds: confirm.entries.map((entry) => entry.id),
      });
      toast.success(tSafe("pos.timeClock.confirm.done", "{count, plural, one {# entry confirmed} other {# entries confirmed}}", { count: result.confirmed }));
      setView((current) => (current.kind === "done" ? { ...current, confirm: null } : current));
    } catch (error) {
      toast.error(refusal(error));
    } finally {
      setBusy(false);
    }
  };

  const stateDot = (state: ClockState) =>
    cn(
      "inline-block h-2.5 w-2.5 shrink-0 rounded-full border",
      state === "in" && "border-status-success bg-status-success",
      state === "break" && "border-status-warning bg-gradient-to-r from-amber-500 from-50% to-transparent to-50%",
      state === "out" && "border-muted-foreground/50 bg-transparent",
    );

  let body: React.ReactNode;
  if (!list && !loadError) {
    body = (
      <div className="flex justify-center p-10">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    );
  } else if (!list) {
    body = <p className="p-2 text-sm text-status-danger-ink">{loadError}</p>;
  } else if (view.kind === "done") {
    const confirm = view.confirm;
    body = (
      <div className="space-y-4" data-testid="time-clock-done">
        <div className="space-y-1 rounded-xl bg-muted/50 px-4 py-3">
          {view.lines.map((line, index) => (
            <p key={index} className={index === 0 ? "text-sm font-semibold" : "text-sm text-muted-foreground"}>
              {line}
            </p>
          ))}
        </div>
        {confirm ? (
          <div className="space-y-2 rounded-xl border border-status-warning/40 bg-status-warning/5 px-4 py-3" data-testid="time-clock-confirm">
            <p className="text-sm font-medium">
              {tSafe("pos.timeClock.confirm.title", "{count, plural, one {You have # offline clock entry to confirm} other {You have # offline clock entries to confirm}}", {
                count: confirm.entries.length,
              })}
            </p>
            <ul className="space-y-0.5 text-xs text-muted-foreground">
              {confirm.entries.map((entry) => (
                <li key={entry.id} className="tabular-nums">
                  {entry.clockOutAt ? `${dayAndTime(entry.clockInAt)} – ${time(entry.clockOutAt)}` : dayAndTime(entry.clockInAt)}
                </li>
              ))}
            </ul>
            <div className="flex gap-2 pt-1">
              <Button variant="strong" type="button" size="sm" disabled={busy} onClick={() => void confirmOffline(confirm)}>
                {busy ? <Loader2 className="me-1.5 h-3.5 w-3.5 animate-spin" /> : null}
                {tSafe("pos.timeClock.confirm.yes", "Confirm")}
              </Button>
              <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setView({ ...view, confirm: null })}>
                {tSafe("pos.timeClock.confirm.notNow", "Not now")}
              </Button>
            </div>
          </div>
        ) : null}
        <div className="flex gap-2">
          <Button type="button" variant="outline" className="h-11 flex-1 rounded-xl" onClick={() => setView({ kind: "list" })}>
            {tSafe("pos.timeClock.next", "Next person")}
          </Button>
          <Button variant="strong" type="button" className="h-11 flex-1 rounded-xl" onClick={onClose}>
            {tSafe("pos.timeClock.close", "Close")}
          </Button>
        </div>
      </div>
    );
  } else if (chosen) {
    const actions = actionsFor(chosen.state);
    const needsPin = !isOffline;
    const canAct = isOffline || (chosen.hasPin && pin.length >= 4);
    const press = (digit: string) => setPin((current) => pinDigits(current + digit));
    body = (
      <div className="space-y-4" data-testid="time-clock-person">
        <div className="flex items-center gap-3 rounded-xl bg-muted/50 px-3 py-2.5">
          <span className={stateDot(chosen.state)} aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold">
              {chosen.name} <span className="font-normal text-muted-foreground">· {chosen.code}</span>
            </p>
            <p className="text-xs text-muted-foreground">
              {stateLabel(chosen)}
              {chosen.shift ? ` · ${tSafe("pos.timeClock.shift", "Shift {start}–{end}", { start: time(chosen.shift.startsAt), end: time(chosen.shift.endsAt) })}` : ""}
            </p>
          </div>
        </div>
        {isOffline ? (
          <p className="flex items-start gap-2 rounded-lg bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink" data-testid="time-clock-offline-note">
            <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {tSafe("pos.timeClock.offlineNote", "Offline: no PIN is asked. This entry will need confirming later.")}
          </p>
        ) : !chosen.hasPin ? (
          <p className="rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
            {tSafe("pos.timeClock.noPin", "No PIN yet. A manager sets one on the HR file, or set your own on your profile.")}
          </p>
        ) : null}
        {needsPin && chosen.hasPin ? (
          <div className="space-y-2">
            <PinInput value={pin} onChange={setPin} label={tSafe("pos.timeClock.pin", "PIN")} autoFocus className="h-11 rounded-xl text-lg" />
            <div className="grid grid-cols-3 gap-1.5" aria-hidden>
              {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((digit) => (
                <Button key={digit} type="button" variant="outline" tabIndex={-1} className="h-10 rounded-lg text-base tabular-nums" onClick={() => press(digit)}>
                  {digit}
                </Button>
              ))}
              <Button type="button" variant="ghost" tabIndex={-1} className="h-10 rounded-lg text-xs" onClick={() => setPin("")}>
                {tSafe("pos.timeClock.clearPin", "Clear")}
              </Button>
              <Button type="button" variant="outline" tabIndex={-1} className="h-10 rounded-lg text-base tabular-nums" onClick={() => press("0")}>
                0
              </Button>
              <Button type="button" variant="ghost" tabIndex={-1} className="h-10 rounded-lg" onClick={() => setPin((current) => current.slice(0, -1))}>
                <Delete className="h-4 w-4" />
              </Button>
            </div>
          </div>
        ) : null}
        <div className={cn("grid gap-2", actions.length > 1 ? "grid-cols-2" : "grid-cols-1")}>
          {actions.map((action) => {
            const Icon = ACTION_ICONS[action];
            return (
              <Button
                key={action}
                type="button"
                variant={action === "clock_out" || action === "break_start" ? "outline" : "strong"}
                className="h-11 rounded-xl"
                disabled={busy || !canAct}
                onClick={() => void act(chosen, action)}
              >
                {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Icon className="me-2 h-4 w-4" />}
                {actionLabel(action)}
              </Button>
            );
          })}
        </div>
        <button type="button" className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground" onClick={() => { setPin(""); setView({ kind: "list" }); }}>
          <ArrowLeft className="h-3.5 w-3.5" />
          {tSafe("pos.timeClock.back", "Back to the list")}
        </button>
      </div>
    );
  } else {
    body = (
      <div className="space-y-3" data-testid="time-clock-list">
        {isOffline ? (
          <p className="flex items-start gap-2 rounded-lg bg-status-warning/10 px-3 py-2 text-xs text-status-warning-ink">
            <WifiOff className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            {tSafe("pos.timeClock.offlineList", "Offline: the list as this POS last saw it.")}
          </p>
        ) : null}
        <div className="relative">
          <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={tSafe("pos.timeClock.search", "Search by name or number")} aria-label={tSafe("pos.timeClock.search", "Search by name or number")} className="h-10 ps-9" />
        </div>
        {shown.length === 0 ? (
          <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            {people.length === 0 ? tSafe("pos.timeClock.empty", "Nobody works at this branch yet.") : tSafe("pos.timeClock.noMatch", "No one matches that search.")}
          </p>
        ) : (
          <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-xl border">
            {shown.map((person) => (
              <li key={person.id}>
                <button
                  type="button"
                  className="flex w-full items-center gap-3 px-3 py-2.5 text-start hover:bg-muted/60"
                  onClick={() => {
                    setPin("");
                    setView({ kind: "person", personId: person.id });
                  }}
                >
                  <span className={stateDot(person.state)} aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {person.name} <span className="font-normal text-muted-foreground">· {person.code}</span>
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">{stateLabel(person)}</span>
                  </span>
                  {person.shift ? (
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {tSafe("pos.timeClock.shift", "Shift {start}–{end}", { start: time(person.shift.startsAt), end: time(person.shift.endsAt) })}
                    </span>
                  ) : null}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (!next && !busy ? onClose() : undefined)}>
      <DialogContent className="sm:max-w-md" data-testid="time-clock-panel">
        <DialogHeader>
          <DialogTitle>{tSafe("pos.timeClock.title", "Time clock")}</DialogTitle>
          <DialogDescription>{tSafe("pos.timeClock.description", "Pick your name, type your PIN, then clock in or out.")}</DialogDescription>
        </DialogHeader>
        {body}
      </DialogContent>
    </Dialog>
  );
}
