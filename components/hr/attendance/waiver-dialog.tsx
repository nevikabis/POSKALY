"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { AttendanceWaiverView } from "@/lib/hr/attendance-waivers";
import type { AttendanceWaiverKind } from "@/lib/hr/hr-values";

const KIND_FALLBACK: Record<AttendanceWaiverKind, string> = { late: "Coming late", early: "Leaving early", absent: "Being absent" };

/** A day to forgive on a timesheet (Q13): what it can be forgiven for. */
export interface WaiverTarget {
  employeeId: string;
  employeeName: string;
  day: string;
  dayText: string;
  kinds: AttendanceWaiverKind[];
}

function useWaiverText() {
  const tSafe = useFallbackTranslator(useTranslations());
  return { tSafe, kind: (kind: AttendanceWaiverKind) => tSafe(`hr.waivers.kinds.${kind}`, KIND_FALLBACK[kind]) };
}

/**
 * Forgive a day (docs/HRM2_PLAN.md Q13, §4.4): late, gone early or absent,
 * with a reason. The hours stay as they are; pay leaves the day out of the
 * late, early and absence deductions while the late rule is on.
 */
export function WaiverDialog({ target, onOpenChange, onSaved }: { target: WaiverTarget | null; onOpenChange: (open: boolean) => void; onSaved: () => void }): ReactNode {
  const { tSafe, kind: kindText } = useWaiverText();
  const requestKey = useRequestKey("hr-waiver");
  const [kind, setKind] = useState<AttendanceWaiverKind | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const chosen = kind && target?.kinds.includes(kind) ? kind : (target?.kinds[0] ?? null);

  const close = (open: boolean) => {
    if (saving) return;
    if (!open) {
      setKind(null);
      setReason("");
      requestKey.reset();
    }
    onOpenChange(open);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!target || !chosen || !reason.trim()) return;
    setSaving(true);
    try {
      await apiClient.post<{ waiver: AttendanceWaiverView }>(
        "/api/hr/attendance-waivers",
        { employeeId: target.employeeId, day: target.day, kind: chosen, reason: reason.trim() },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(tSafe("hr.waivers.saved", "The day was forgiven"));
      setSaving(false);
      close(false);
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.waivers.saveFailed", "The day was not forgiven")));
      setSaving(false);
    }
  };

  return (
    <Dialog open={target !== null} onOpenChange={close}>
      <DialogContent className="sm:max-w-md" data-testid="hr-waiver-dialog">
        {target ? (
          <form onSubmit={(event) => void submit(event)} className="space-y-4">
            <DialogHeader>
              <DialogTitle>{tSafe("hr.waivers.title", "Forgive {name}, {day}", { name: target.employeeName, day: target.dayText })}</DialogTitle>
              <DialogDescription>
                {tSafe("hr.waivers.hint", "The hours stay as they are and the day still shows as late or absent, marked forgiven. Pay leaves it out of the late, early and absence deductions.")}
              </DialogDescription>
            </DialogHeader>
            {target.kinds.length > 1 ? (
              <div className="space-y-1.5">
                <Label htmlFor="waiver-kind" required>{tSafe("hr.waivers.kind", "Forgive")}</Label>
                <Select value={chosen ?? undefined} onValueChange={(value) => setKind(value as AttendanceWaiverKind)} disabled={saving}>
                  <SelectTrigger id="waiver-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {target.kinds.map((value) => (
                      <SelectItem key={value} value={value}>
                        {kindText(value)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : (
              <p className="text-sm">{chosen ? kindText(chosen) : null}</p>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="waiver-reason" required>{tSafe("hr.waivers.reason", "Why")}</Label>
              <Textarea id="waiver-reason" value={reason} maxLength={500} rows={3} onChange={(event) => setReason(event.target.value)} disabled={saving} data-testid="hr-waiver-reason" />
            </div>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => close(false)} disabled={saving}>
                {tSafe("common.cancel", "Cancel")}
              </Button>
              <Button type="submit" disabled={saving || !chosen || !reason.trim()} data-testid="hr-waiver-save">
                {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.waivers.save", "Forgive")}
              </Button>
            </DialogFooter>
          </form>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** A forgiven day's mark on the timesheet, with its reason; "take back" for a manager while no approved run paid it. */
export function WaiverBadge({ waiver, canUndo, onChanged }: { waiver: AttendanceWaiverView; canUndo: boolean; onChanged: () => void }): ReactNode {
  const { tSafe, kind } = useWaiverText();
  const [busy, setBusy] = useState(false);
  const undo = async () => {
    setBusy(true);
    try {
      await apiClient.delete(`/api/hr/attendance-waivers/${waiver.id}`);
      toast.success(tSafe("hr.waivers.removed", "Forgiving the day was taken back"));
      onChanged();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.waivers.removeFailed", "It was not taken back")));
    } finally {
      setBusy(false);
    }
  };
  return (
    <span className="inline-flex items-center gap-1" data-testid="hr-waiver-badge">
      <Badge variant="outline" className="border-emerald-400 text-emerald-800 dark:text-emerald-200" title={tSafe("hr.waivers.by", "{reason} ({name})", { reason: waiver.reason, name: waiver.by ?? "—" })}>
        {tSafe("hr.waivers.badge", "{kind} forgiven", { kind: kind(waiver.kind) })}
      </Badge>
      {canUndo ? (
        <Button type="button" variant="ghost" size="icon" className="h-6 w-6" disabled={busy} aria-label={tSafe("hr.waivers.undo", "Take back")} onClick={() => void undo()}>
          {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Undo2 className="h-3.5 w-3.5" />}
        </Button>
      ) : null}
    </span>
  );
}
