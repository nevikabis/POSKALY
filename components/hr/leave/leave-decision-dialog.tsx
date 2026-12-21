"use client";

import { useEffect, useState } from "react";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import { ApprovalTrail } from "@/components/hr/approvals/approval-trail";
import { useApprovalText } from "@/components/hr/approvals/approval-ui";
import type { ApprovalState } from "@/lib/hr/approvals";
import type { LeaveCheck, LeaveRequestView, LeaveShift } from "@/lib/hr/leave-requests";
import { LeaveCheckSummary, LeaveShiftList } from "./leave-check-summary";
import { ColourDot, LeaveStatusBadge, useLeaveText } from "./leave-ui";

type Action = "approve" | "reject" | "cancel";

/**
 * One leave request (P21): who, which leave, which days, and who decided.
 * Someone holding `hr.manage_leave` approves a pending one (checked again,
 * with its shifts to cancel), refuses it, or cancels an approved one, which
 * gives the days back.
 */
export function LeaveDecisionDialog({
  requestId,
  onOpenChange,
  canManage,
  onDone,
}: {
  /** The request shown; null closes the dialog. */
  requestId: string | null;
  onOpenChange: (open: boolean) => void;
  canManage: boolean;
  onDone: () => void;
}) {
  const text = useLeaveText();
  const { tSafe } = text;
  const requestKey = useRequestKey("leave-decision");
  const [data, setData] = useState<{ request: LeaveRequestView; check: LeaveCheck | null; shifts: LeaveShift[]; approval?: ApprovalState | null } | null>(null);
  const [note, setNote] = useState("");
  const [cancelShifts, setCancelShifts] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState<Action | null>(null);

  useEffect(() => {
    if (!requestId) return;
    setData(null);
    setNote("");
    requestKey.reset();
    let live = true;
    apiClient
      .get<{ request: LeaveRequestView; check: LeaveCheck | null; shifts: LeaveShift[]; approval?: ApprovalState | null }>(`/api/hr/leave/requests/${requestId}`)
      .then((loaded) => {
        if (!live) return;
        setData(loaded);
        setCancelShifts(new Set(loaded.shifts.map((shift) => shift.id)));
      })
      .catch((error: unknown) => toast.error(text.error(error)));
    return () => {
      live = false;
    };
  }, [requestId, requestKey, text]);

  const request = data?.request;
  const act = async (action: Action) => {
    if (!request) return;
    setBusy(action);
    try {
      await apiClient.post(
        `/api/hr/leave/requests/${request.id}/${action}`,
        { version: request.version, note: note.trim() || null, ...(action === "approve" ? { cancelShiftIds: [...cancelShifts] } : {}) },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(
        action === "approve"
          ? tSafe("hr.leave.request.approvedToast", "Leave approved")
          : action === "reject"
            ? tSafe("hr.leave.decision.rejectedToast", "Leave refused")
            : tSafe("hr.leave.decision.cancelledToast", "Leave cancelled"),
      );
      onOpenChange(false);
      onDone();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(null);
    }
  };

  const blocked = Boolean(data?.check?.problems.some((problem) => problem.blocking));
  // HRM2 (§4.3): a request in its chain is decided by whoever may decide the step it waits at.
  const approvalText = useApprovalText();
  const waitingFor = data?.approval?.current && !data.approval.canDecide ? data.approval.current : null;
  const open = requestId !== null;
  const pending = request?.status === "pending";
  const approved = request?.status === "approved";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="leave-decision-dialog">
        <DialogHeader>
          <DialogTitle>{request ? request.employeeName : tSafe("hr.leave.decision.title", "Leave request")}</DialogTitle>
          <DialogDescription>{request ? `${request.employeeCode} · ${request.locationName ?? ""}` : ""}</DialogDescription>
        </DialogHeader>
        {!request ? (
          <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground">
            <Loader2 className="h-4 w-4 animate-spin" />
            {tSafe("hr.leave.loading", "Loading…")}
          </p>
        ) : (
          <div className="space-y-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
              <dt className="text-muted-foreground">{tSafe("hr.leave.request.type", "Leave type")}</dt>
              <dd className="flex items-center gap-2">
                <ColourDot colour={request.colour} />
                {request.leaveTypeName}
                {request.paid ? null : <span className="text-muted-foreground">({tSafe("hr.leave.types.unpaid", "unpaid")})</span>}
              </dd>
              <dt className="text-muted-foreground">{tSafe("hr.leave.decision.when", "When")}</dt>
              <dd>
                {text.range(request.fromDay, request.toDay)} · {text.days(request.days)}
              </dd>
              <dt className="text-muted-foreground">{tSafe("hr.leave.decision.status", "Status")}</dt>
              <dd>
                <LeaveStatusBadge status={request.status} />
              </dd>
              {request.reason ? (
                <>
                  <dt className="text-muted-foreground">{tSafe("hr.leave.decision.reason", "Reason")}</dt>
                  <dd className="whitespace-pre-wrap">{request.reason}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">{tSafe("hr.leave.decision.enteredBy", "Entered by")}</dt>
              <dd>{request.requestedByName ?? "—"}</dd>
              {request.decidedByName ? (
                <>
                  <dt className="text-muted-foreground">{tSafe("hr.leave.decision.decidedBy", "Decided by")}</dt>
                  <dd>
                    {request.decidedByName}
                    {request.decisionNote ? ` · ${request.decisionNote}` : ""}
                  </dd>
                </>
              ) : null}
            </dl>

            {pending && data?.check ? <LeaveCheckSummary check={data.check} /> : null}
            {request.approvalSteps ? <ApprovalTrail subjectKind="leave" subjectId={request.id} refreshKey={request.version} /> : null}
            {pending && waitingFor ? (
              <p className="text-sm text-amber-800 dark:text-amber-300" data-testid="leave-waiting-for">
                {approvalText.tSafe("hr.approvals.leave.waitingFor", "Waits for {who} ({step}).", {
                  who: approvalText.who(waitingFor.rule, waitingFor.permission, waitingFor.assigneeName),
                  step: approvalText.stepOf(waitingFor.step, waitingFor.steps),
                })}
              </p>
            ) : null}
            {pending && canManage ? (
              <LeaveShiftList shifts={data?.shifts ?? []} selected={cancelShifts} onSelectedChange={setCancelShifts} />
            ) : (
              <LeaveShiftList shifts={approved || pending ? (data?.shifts ?? []) : []} />
            )}

            {canManage && (pending || approved) ? (
              <div className="space-y-1.5">
                <Label htmlFor="leave-decision-note">{tSafe("hr.leave.decision.note", "Note (optional)")}</Label>
                <Textarea id="leave-decision-note" rows={2} maxLength={500} value={note} onChange={(event) => setNote(event.target.value)} />
              </div>
            ) : null}
          </div>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("hr.leave.close", "Close")}
          </Button>
          {canManage && pending ? (
            <>
              <Button type="button" variant="destructive" disabled={busy !== null || waitingFor !== null} onClick={() => void act("reject")}>
                {busy === "reject" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.leave.decision.reject", "Refuse")}
              </Button>
              <Button type="button" disabled={busy !== null || blocked || waitingFor !== null} onClick={() => void act("approve")}>
                {busy === "approve" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
                {tSafe("hr.leave.decision.approve", "Approve")}
              </Button>
            </>
          ) : null}
          {canManage && approved ? (
            <Button type="button" variant="destructive" disabled={busy !== null} onClick={() => void act("cancel")}>
              {busy === "cancel" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("hr.leave.decision.cancel", "Cancel the leave")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
