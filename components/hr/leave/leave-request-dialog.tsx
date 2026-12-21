"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import type { LeaveCheck } from "@/lib/hr/leave-requests";
import { ColourDot, useLeaveText, type LeaveSetup } from "./leave-ui";
import { LeaveCheckSummary, LeaveShiftList } from "./leave-check-summary";

/**
 * Leave entered for someone (§6.3 W1-C item 3): the person, the type, the
 * days and halves, and a reason. While it is filled in, the server says what
 * it would take (GET /api/hr/leave/preview): the working days, the balance
 * before and after, what refuses it, and the shifts in it. "Save and
 * approve" approves it at once and cancels the shifts ticked (P21).
 */
export function LeaveRequestDialog({
  open,
  onOpenChange,
  setup,
  employeeId: fixedEmployee,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  setup: LeaveSetup;
  /** Entered from an employee's file: the person is fixed. */
  employeeId?: string;
  onSaved: () => void;
}) {
  const text = useLeaveText();
  const { tSafe } = text;
  const requestKey = useRequestKey("leave-request");
  const activeTypes = setup.types.filter((type) => type.isActive);
  const [employeeId, setEmployeeId] = useState(fixedEmployee ?? "");
  const [typeId, setTypeId] = useState(activeTypes[0]?.id ?? "");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [startsHalf, setStartsHalf] = useState(false);
  const [endsHalf, setEndsHalf] = useState(false);
  const [reason, setReason] = useState("");
  const [check, setCheck] = useState<LeaveCheck | null>(null);
  const [checking, setChecking] = useState(false);
  const [cancelShifts, setCancelShifts] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<"save" | "approve" | null>(null);
  const oneDay = fromDay !== "" && fromDay === toDay;

  // A fresh form each time it opens.
  useEffect(() => {
    if (!open) return;
    setEmployeeId(fixedEmployee ?? "");
    setTypeId(setup.types.find((type) => type.isActive)?.id ?? "");
    setFromDay("");
    setToDay("");
    setStartsHalf(false);
    setEndsHalf(false);
    setReason("");
    setCheck(null);
    requestKey.reset();
  }, [open, fixedEmployee, setup.types, requestKey]);

  // The last day follows the first until it is set.
  useEffect(() => {
    if (fromDay && (!toDay || toDay < fromDay)) setToDay(fromDay);
  }, [fromDay, toDay]);

  const ready = Boolean(employeeId && typeId && fromDay && toDay && toDay >= fromDay);
  useEffect(() => {
    if (!open || !ready) {
      setCheck(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setChecking(true);
      apiClient
        .get<{ check: LeaveCheck }>("/api/hr/leave/preview", {
          query: { employeeId, leaveTypeId: typeId, fromDay, toDay, startsHalf: startsHalf ? "1" : "0", endsHalf: (oneDay ? startsHalf : endsHalf) ? "1" : "0" },
          signal: controller.signal,
        })
        .then((data) => {
          setCheck(data.check);
          setCancelShifts(new Set(data.check.shifts.map((shift) => shift.id)));
        })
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
  }, [open, ready, employeeId, typeId, fromDay, toDay, startsHalf, endsHalf, oneDay, text]);

  const blocked = !check || check.problems.some((problem) => problem.blocking);
  const employeeOptions = useMemo(
    () => setup.employees.map((person) => ({ value: person.id, label: person.name, keywords: person.code, description: person.code })),
    [setup.employees],
  );

  const save = async (approve: boolean) => {
    if (!ready || blocked) return;
    setBusy(approve ? "approve" : "save");
    try {
      await apiClient.post(
        "/api/hr/leave/requests",
        {
          employeeId,
          leaveTypeId: typeId,
          fromDay,
          toDay,
          startsHalf,
          endsHalf: oneDay ? false : endsHalf,
          reason: reason.trim() || null,
          ...(approve ? { approve: true, cancelShiftIds: [...cancelShifts] } : {}),
        },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(approve ? tSafe("hr.leave.request.approvedToast", "Leave approved") : tSafe("hr.leave.request.savedToast", "Leave request saved"));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="leave-request-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.leave.request.title", "Enter leave")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.leave.request.description", "Only their working days count; holidays are left out.")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {fixedEmployee ? null : (
            <div className="space-y-1.5">
              <Label htmlFor="leave-employee" required>{tSafe("hr.leave.request.employee", "Employee")}</Label>
              <SearchableSelect
                id="leave-employee"
                options={employeeOptions}
                value={employeeId}
                onValueChange={setEmployeeId}
                placeholder={tSafe("hr.leave.request.pickEmployee", "Choose someone")}
                searchPlaceholder={tSafe("hr.leave.request.searchEmployee", "Name or number")}
                emptyText={tSafe("hr.leave.request.noEmployee", "Nobody found")}
                className="w-full"
              />
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="leave-type" required>{tSafe("hr.leave.request.type", "Leave type")}</Label>
            <Select value={typeId} onValueChange={setTypeId}>
              <SelectTrigger id="leave-type" className="w-full">
                <SelectValue placeholder={tSafe("hr.leave.request.pickType", "Choose a leave type")} />
              </SelectTrigger>
              <SelectContent>
                {activeTypes.map((type) => (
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
              <Label htmlFor="leave-from" required>{tSafe("hr.leave.request.from", "First day")}</Label>
              <DateField id="leave-from" value={fromDay} onChange={setFromDay} className="w-full" />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="leave-to" required>{tSafe("hr.leave.request.to", "Last day")}</Label>
              <DateField id="leave-to" value={toDay} onChange={setToDay} className="w-full" disableBefore={fromDay ? new Date(`${fromDay}T00:00:00`) : undefined} />
            </div>
          </div>
          <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <Checkbox checked={startsHalf} onCheckedChange={(on) => setStartsHalf(on === true)} />
              {oneDay ? tSafe("hr.leave.request.halfDay", "Half a day") : tSafe("hr.leave.request.startsHalf", "First day from midday")}
            </label>
            {oneDay ? null : (
              <label className="flex items-center gap-2">
                <Checkbox checked={endsHalf} onCheckedChange={(on) => setEndsHalf(on === true)} />
                {tSafe("hr.leave.request.endsHalf", "Last day until midday")}
              </label>
            )}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="leave-reason">{tSafe("hr.leave.request.reason", "Reason (optional)")}</Label>
            <Textarea id="leave-reason" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
          </div>

          {checking && !check ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {tSafe("hr.leave.request.checking", "Checking…")}
            </p>
          ) : null}
          {check ? (
            <div className="space-y-3">
              <LeaveCheckSummary check={check} />
              <LeaveShiftList shifts={check.shifts} selected={cancelShifts} onSelectedChange={setCancelShifts} />
            </div>
          ) : null}
        </div>

        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" variant="secondary" disabled={!ready || blocked || busy !== null} onClick={() => void save(false)}>
            {busy === "save" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.leave.request.savePending", "Save as pending")}
          </Button>
          <Button type="button" disabled={!ready || blocked || busy !== null} onClick={() => void save(true)}>
            {busy === "approve" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.leave.request.saveApprove", "Save and approve")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
