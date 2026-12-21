"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import { ColourDot, useLeaveText, type LeaveTypeOption } from "./leave-ui";

/**
 * A balance changed by hand (§6.3 W1-C item 4): days added or taken away, in
 * half days, with the reason, written to the ledger as an `adjust` line in
 * the current leave year and kept in the activity log.
 */
export function LeaveAdjustDialog({
  employee,
  types,
  onOpenChange,
  onSaved,
}: {
  /** The person whose balance changes; null closes the dialog. */
  employee: { id: string; name: string } | null;
  types: LeaveTypeOption[];
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
}) {
  const text = useLeaveText();
  const { tSafe } = text;
  const requestKey = useRequestKey("leave-adjust");
  const limited = types.filter((type) => type.isActive && type.yearlyDays > 0);
  const [typeId, setTypeId] = useState("");
  const [days, setDays] = useState<number | undefined>(undefined);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!employee) return;
    setTypeId(types.find((type) => type.isActive && type.yearlyDays > 0)?.id ?? "");
    setDays(undefined);
    setReason("");
    requestKey.reset();
  }, [employee, types, requestKey]);

  const valid = Boolean(typeId && days && days !== 0 && Math.round(days * 2) === days * 2 && reason.trim());
  const save = async () => {
    if (!employee || !valid) return;
    setBusy(true);
    try {
      await apiClient.post(
        "/api/hr/leave/adjustments",
        { employeeId: employee.id, leaveTypeId: typeId, days, reason: reason.trim() },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("hr.leave.adjust.saved", "Balance changed"));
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
    <Dialog open={employee !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="leave-adjust-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.leave.adjust.title", "Change a balance")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.leave.adjust.description", "{name}: add days with a plus number, take them away with a minus. The reason is kept in the activity log.", {
              name: employee?.name ?? "",
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="leave-adjust-type" required>{tSafe("hr.leave.request.type", "Leave type")}</Label>
            <Select value={typeId} onValueChange={setTypeId}>
              <SelectTrigger id="leave-adjust-type" className="w-full">
                <SelectValue placeholder={tSafe("hr.leave.request.pickType", "Choose a leave type")} />
              </SelectTrigger>
              <SelectContent>
                {limited.map((type) => (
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
          <div className="space-y-1.5">
            <Label htmlFor="leave-adjust-days" required>{tSafe("hr.leave.adjust.days", "Days (+ or −, half days allowed)")}</Label>
            <NumberInput id="leave-adjust-days" className="w-32 tabular-nums" step={0.5} min={-366} max={366} value={days} onValueChange={setDays} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="leave-adjust-reason" required>{tSafe("hr.leave.adjust.reason", "Reason")}</Label>
            <Textarea id="leave-adjust-reason" rows={2} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} />
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={!valid || busy} onClick={() => void save()}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.leave.adjust.save", "Change balance")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
