"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { Ban } from "@/components/icons/i/ban";
import { CalendarPlus } from "@/components/icons/i/calendar-plus";
import { Loader2 } from "@/components/icons/i/loader-2";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { ColourDot, LeaveStatusBadge, useLeaveText, type LeaveText } from "@/components/hr/leave/leave-ui";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import type { LeaveCheck, LeaveRequestView } from "@/lib/hr/leave-requests";
import type { LeaveProblem } from "@/lib/hr/leave-rules";
import type { MyLeave } from "@/lib/hr/my-work";

/** A problem of one's own request, in the second person (the manager's screens say "they"). */
function problemText(problem: LeaveProblem, text: LeaveText): string {
  const { tSafe } = text;
  const params = problem.params ?? {};
  switch (problem.kind) {
    case "noWorkingDays":
      return tSafe("myWork.leave.problems.noWorkingDays", "None of those days is a working day for you.");
    case "overlap":
      return tSafe("myWork.leave.problems.overlap", "You already have leave on one of those days.");
    case "notEnough":
      return tSafe("myWork.leave.problems.notEnough", "You have {available} left; this takes {days}.", { available: params.available ?? 0, days: params.days ?? 0 });
    case "belowZero":
      return tSafe("myWork.leave.problems.belowZero", "This takes your balance below zero ({available} left, {days} asked for).", {
        available: params.available ?? 0,
        days: params.days ?? 0,
      });
    case "documentNeeded":
      return tSafe("myWork.leave.problems.documentNeeded", "Leave longer than {days} days asks for a document: give it to your manager.", { days: params.days ?? 0 });
    case "notEmployed":
      return tSafe("myWork.leave.problems.notEmployed", "You are not employed on all of those days.");
    case "crossesYear":
      return tSafe("myWork.leave.problems.crossesYear", "The days fall in two leave years. Ask once for each year.");
    case "payRunLocked":
      return tSafe("myWork.leave.problems.payRunLocked", "Those days are already paid (pay run {number}).", { number: String(params.number ?? "") });
    case "inactiveType":
      return tSafe("myWork.leave.problems.inactiveType", "That kind of leave is not offered any more.");
  }
}

/**
 * Asking for one's own leave (§4.6, P32): the type, the days and halves and a
 * reason, with what it would take while it is filled in. Always sent as
 * pending: the branch's managers decide.
 */
function MyLeaveRequestDialog({
  open,
  onOpenChange,
  types,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  types: MyLeave["types"];
  onSaved: () => void;
}) {
  const text = useLeaveText();
  const { tSafe } = text;
  const requestKey = useRequestKey("my-leave-request");
  const [typeId, setTypeId] = useState("");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [startsHalf, setStartsHalf] = useState(false);
  const [endsHalf, setEndsHalf] = useState(false);
  const [reason, setReason] = useState("");
  const [check, setCheck] = useState<LeaveCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [busy, setBusy] = useState(false);
  const oneDay = fromDay !== "" && fromDay === toDay;

  useEffect(() => {
    if (!open) return;
    setTypeId(types[0]?.id ?? "");
    setFromDay("");
    setToDay("");
    setStartsHalf(false);
    setEndsHalf(false);
    setReason("");
    setCheck(null);
    requestKey.reset();
  }, [open, types, requestKey]);

  useEffect(() => {
    if (fromDay && (!toDay || toDay < fromDay)) setToDay(fromDay);
  }, [fromDay, toDay]);

  const ready = Boolean(typeId && fromDay && toDay && toDay >= fromDay);
  useEffect(() => {
    if (!open || !ready) {
      setCheck(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setChecking(true);
      apiClient
        .get<{ check: LeaveCheck }>("/api/my-work/leave/preview", {
          query: { leaveTypeId: typeId, fromDay, toDay, startsHalf: startsHalf ? "1" : "0", endsHalf: (oneDay ? startsHalf : endsHalf) ? "1" : "0" },
          signal: controller.signal,
        })
        .then((data) => setCheck(data.check))
        .catch((error: unknown) => {
          if (!controller.signal.aborted) toast.error(text.error(error));
        })
        .finally(() => {
          if (!controller.signal.aborted) setChecking(false);
        });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [open, ready, typeId, fromDay, toDay, startsHalf, endsHalf, oneDay, text]);

  const blocked = !check || check.problems.some((problem) => problem.blocking);

  const send = async () => {
    if (!ready || blocked) return;
    setBusy(true);
    try {
      await apiClient.post(
        "/api/my-work/leave/requests",
        { leaveTypeId: typeId, fromDay, toDay, startsHalf, endsHalf: oneDay ? false : endsHalf, reason: reason.trim() || null },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("myWork.leave.sent", "Leave request sent. You will hear when it is decided."));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="my-leave-request-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("myWork.leave.ask", "Ask for leave")}</DialogTitle>
          <DialogDescription>{tSafe("myWork.leave.askDescription", "Only your working days count; holidays are left out. Your manager approves it.")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="my-leave-type" required>{tSafe("myWork.leave.type", "Leave type")}</Label>
            <Select value={typeId} onValueChange={setTypeId}>
              <SelectTrigger id="my-leave-type" className="w-full">
                <SelectValue placeholder={tSafe("myWork.leave.pickType", "Choose a leave type")} />
              </SelectTrigger>
              <SelectContent>
                {types.map((type) => (
                  <SelectItem key={type.id} value={type.id}>
                    <span className="flex items-center gap-2">
                      <ColourDot colour={type.colour} />
                      {type.name}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="my-leave-from" required>{tSafe("myWork.leave.from", "First day")}</Label>
              <DateField id="my-leave-from" value={fromDay} onChange={setFromDay} className="w-full" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="my-leave-to" required>{tSafe("myWork.leave.to", "Last day")}</Label>
              <DateField id="my-leave-to" value={toDay} onChange={setToDay} className="w-full" disableBefore={fromDay ? new Date(`${fromDay}T00:00:00`) : undefined} />
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <Checkbox checked={startsHalf} onCheckedChange={(on) => setStartsHalf(on === true)} />
              {oneDay ? tSafe("myWork.leave.halfDay", "Half a day") : tSafe("myWork.leave.startsHalf", "First day from midday")}
            </label>
            {oneDay ? null : (
              <label className="flex items-center gap-2">
                <Checkbox checked={endsHalf} onCheckedChange={(on) => setEndsHalf(on === true)} />
                {tSafe("myWork.leave.endsHalf", "Last day until midday")}
              </label>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="my-leave-reason">{tSafe("myWork.leave.reason", "Reason (optional)")}</Label>
            <Textarea id="my-leave-reason" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
          </div>

          {checking && !check ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {tSafe("myWork.leave.checking", "Checking…")}
            </p>
          ) : null}
          {check ? (
            <div className="space-y-2" data-testid="my-leave-check">
              <StatStrip>
                <StatStripCell label={tSafe("myWork.leave.takes", "Takes")} value={text.days(check.days)} strong />
                {check.balance === null ? (
                  <StatStripCell label={tSafe("myWork.leave.balanceNow", "Balance now")} value={tSafe("myWork.leave.noLimit", "No limit")} />
                ) : (
                  <>
                    <StatStripCell
                      label={tSafe("myWork.leave.balanceNow", "Balance now")}
                      value={text.days(check.balance)}
                      hint={check.toAccrue > 0 ? tSafe("myWork.leave.toAccrue", "+{days} still to come by then", { days: check.toAccrue }) : undefined}
                    />
                    <StatStripCell label={tSafe("myWork.leave.leftAfter", "Left after")} value={text.days(check.after ?? 0)} tone={(check.after ?? 0) < 0 ? "rose" : undefined} />
                  </>
                )}
              </StatStrip>
              {check.problems.length > 0 ? (
                <ul className="space-y-1 text-sm">
                  {check.problems.map((problem) => (
                    <li
                      key={problem.kind}
                      className={problem.blocking ? "flex items-start gap-2 text-rose-700 dark:text-rose-400" : "flex items-start gap-2 text-amber-700 dark:text-amber-400"}
                    >
                      {problem.blocking ? <Ban className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
                      <span>{problemText(problem, text)}</span>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={!ready || blocked || busy} onClick={() => void send()}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("myWork.leave.send", "Send request")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * My work → Leave (P32): the signed-in person's balance of each leave type
 * this leave year, every request of theirs, a new request, and cancelling one
 * still pending (an approved one is their manager's to cancel).
 */
export function MyLeaveTab(): ReactNode {
  const text = useLeaveText();
  const { tSafe } = text;
  const [data, setData] = useState<MyLeave | null>(null);
  const [asking, setAsking] = useState(false);
  const [cancelling, setCancelling] = useState<LeaveRequestView | null>(null);
  const [busy, setBusy] = useState(false);
  const cancelKey = useRequestKey("my-leave-cancel");

  const load = useCallback(async () => {
    try {
      setData(await apiClient.get<MyLeave>("/api/my-work/leave"));
    } catch (error) {
      toast.error(text.error(error));
    }
  }, [text]);

  useEffect(() => {
    void load();
  }, [load]);

  const cancel = async () => {
    if (!cancelling) return;
    setBusy(true);
    try {
      await apiClient.post(`/api/my-work/leave/requests/${cancelling.id}/cancel`, { version: cancelling.version }, { headers: { "Idempotency-Key": cancelKey.current() } });
      cancelKey.settle();
      toast.success(tSafe("myWork.leave.cancelled", "Leave request cancelled"));
      setCancelling(null);
      void load();
    } catch (error) {
      cancelKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(false);
    }
  };

  const balances = data?.balances;

  return (
    <div className="space-y-4" data-testid="my-work-leave">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {balances ? tSafe("myWork.leave.year", "Leave year {range}", { range: text.range(balances.year.start, balances.year.end) }) : null}
        </p>
        <Button type="button" size="sm" disabled={!data || data.types.length === 0} onClick={() => setAsking(true)}>
          <CalendarPlus className="mr-1.5 h-4 w-4" />
          {tSafe("myWork.leave.ask", "Ask for leave")}
        </Button>
      </div>

      {!data ? (
        <StatStripSkeleton items={3} />
      ) : data.types.length === 0 ? (
        <p className="rounded-md border border-dashed p-4 text-center text-sm text-muted-foreground">
          {tSafe("myWork.leave.noTypes", "No kinds of leave are set up yet. Ask your manager.")}
        </p>
      ) : (
        <StatStrip>
          {data.types.map((type) => {
            const cell = balances?.types.find((entry) => entry.leaveTypeId === type.id);
            return (
              <StatStripCell
                key={type.id}
                label={type.name}
                value={cell?.limited ? text.days(cell.balance) : tSafe("myWork.leave.noLimit", "No limit")}
                tone={cell?.limited && cell.balance < 0 ? "rose" : undefined}
                hint={
                  cell
                    ? `${tSafe("myWork.leave.taken", "{days} taken", { days: cell.taken })}${cell.pending > 0 ? ` · ${tSafe("myWork.leave.pending", "{days} waiting", { days: cell.pending })}` : ""}`
                    : undefined
                }
              />
            );
          })}
        </StatStrip>
      )}

      {data ? (
        data.requests.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{tSafe("myWork.leave.none", "You have not asked for leave yet.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("myWork.leave.when", "When")}</TableHead>
                <TableHead>{tSafe("myWork.leave.type", "Leave type")}</TableHead>
                <TableHead className="text-right">{tSafe("myWork.leave.days", "Days")}</TableHead>
                <TableHead>{tSafe("myWork.leave.status", "Status")}</TableHead>
                <TableHead>{tSafe("myWork.leave.decisionNote", "Note")}</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{tSafe("myWork.leave.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.requests.map((request) => (
                <TableRow key={request.id}>
                  <TableCell className="whitespace-nowrap">{text.range(request.fromDay, request.toDay)}</TableCell>
                  <TableCell>
                    <span className="flex items-center gap-2">
                      <ColourDot colour={request.colour} />
                      {request.leaveTypeName}
                    </span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{request.days}</TableCell>
                  <TableCell>
                    <LeaveStatusBadge status={request.status} />
                  </TableCell>
                  <TableCell className="max-w-64 truncate text-muted-foreground" title={request.decisionNote ?? undefined}>
                    {request.decisionNote ?? ""}
                  </TableCell>
                  <TableCell className="text-right">
                    {request.status === "pending" ? (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          cancelKey.reset();
                          setCancelling(request);
                        }}
                      >
                        {tSafe("myWork.leave.cancel", "Cancel request")}
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )
      ) : null}

      {data ? <MyLeaveRequestDialog open={asking} onOpenChange={setAsking} types={data.types} onSaved={() => void load()} /> : null}
      <ConfirmDialog
        open={cancelling !== null}
        onOpenChange={(open) => !open && setCancelling(null)}
        onConfirm={() => void cancel()}
        type="warning"
        loading={busy}
        title={tSafe("myWork.leave.cancelTitle", "Cancel this leave request?")}
        description={cancelling ? `${cancelling.leaveTypeName}, ${text.range(cancelling.fromDay, cancelling.toDay)}` : ""}
        confirmText={tSafe("myWork.leave.cancel", "Cancel request")}
        cancelText={tSafe("myWork.leave.keep", "Keep it")}
      />
    </div>
  );
}
