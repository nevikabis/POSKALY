"use client";

import { useState, type ReactNode } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Send } from "@/components/icons/i/send";
import { Undo2 } from "@/components/icons/i/undo-2";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import type { PayRunView } from "@/lib/hr/pay-runs";
import { ApprovalTrail } from "./approval-trail";
import { useApprovalText } from "./approval-ui";

/**
 * A pay run's review (docs/HRM2_PLAN.md Q8–Q11), on its page: "Send for
 * review" on a draft; while in review, who it waits for, and the step's
 * decider approves it (the lone Owner with a reason, Q9) or sends it back
 * with the reason, while its maker may take it back; then the trail of who
 * decided what. Nothing of it shows while pay runs need no second person.
 */
export function PayRunReview({ run, busy, onChanged }: { run: PayRunView; busy: boolean; onChanged: () => void }): ReactNode {
  const text = useApprovalText();
  const { tSafe } = text;
  const [working, setWorking] = useState<string | null>(null);
  const [dialog, setDialog] = useState<"submit" | "approve" | "self" | "return" | "withdraw" | null>(null);
  const review = run.review;
  const step = review?.current ?? null;
  const decide = review?.canDecide ?? false;

  const post = async (key: string, url: string, body: Record<string, unknown>, done: string, requestKey = `${key}-${generateId()}`) => {
    setWorking(key);
    try {
      await apiClient.post(url, body, { headers: { "Idempotency-Key": requestKey } });
      toast.success(done);
      onChanged();
      return true;
    } catch (error) {
      toast.error(text.error(error));
      onChanged();
      return false;
    } finally {
      setWorking(null);
    }
  };

  const submit = () => post("submit", `/api/hr/pay-runs/${run.id}/submit`, { version: run.version }, tSafe("hr.approvals.payRun.submitted", "Sent for review"));
  const approve = (reason?: string, requestKey?: string) =>
    step
      ? post("approve", `/api/hr/approvals/${step.id}/decide`, { decision: "approve", selfApprovalReason: reason ?? null }, tSafe("hr.approvals.payRun.approved", "The pay run was approved and posted to the books"), requestKey)
      : Promise.resolve(false);
  const sendBack = (note: string, requestKey: string) =>
    step ? post("return", `/api/hr/approvals/${step.id}/decide`, { decision: "return", note }, tSafe("hr.approvals.payRun.returned", "Sent back to draft"), requestKey) : Promise.resolve(false);
  const withdraw = (note: string, requestKey: string) =>
    post("withdraw", `/api/hr/pay-runs/${run.id}/return`, { note, version: run.version }, tSafe("hr.approvals.payRun.withdrawn", "Taken back to draft"), requestKey);

  const showTrail = run.status === "in_review" || run.submittedAt !== null;
  const disabled = busy || working !== null;

  return (
    <>
      {run.can.submit || run.status === "in_review" ? (
        <div className="flex flex-wrap items-center gap-2" data-testid="pay-run-review">
          {run.can.submit ? (
            <Button type="button" size="sm" disabled={disabled} onClick={() => setDialog("submit")} data-testid="pay-run-submit">
              <Send className="mr-1.5 h-4 w-4" />
              {tSafe("hr.approvals.payRun.submit", "Send for review")}
            </Button>
          ) : null}
          {run.status === "in_review" ? (
            <>
              <p className="text-sm text-amber-900 dark:text-amber-200" data-testid="pay-run-review-waiting">
                {step
                  ? tSafe("hr.approvals.payRun.waitingFor", "In review since {when}: waits for {who} ({step}).", {
                      when: run.submittedAt ? text.dateTime(run.submittedAt) : "—",
                      who: text.who(step.rule, step.permission, step.assigneeName),
                      step: text.stepOf(step.step, step.steps),
                    })
                  : tSafe("hr.approvals.payRun.reviewOff", "In review; approvals are off now, so it is approved in one step.")}
              </p>
              {decide && step ? (
                <>
                  <Button type="button" size="sm" disabled={disabled} onClick={() => setDialog(review?.selfApproval ? "self" : "approve")} data-testid="pay-run-review-approve">
                    <CheckCircle2 className="mr-1.5 h-4 w-4" />
                    {tSafe("hr.approvals.approve", "Approve")}
                  </Button>
                  {review?.selfApproval ? null : (
                    <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setDialog("return")} data-testid="pay-run-review-return">
                      <Undo2 className="mr-1.5 h-4 w-4" />
                      {tSafe("hr.approvals.sendBack", "Send back")}
                    </Button>
                  )}
                </>
              ) : null}
              {run.can.return && !(decide && !review?.selfApproval) ? (
                <Button type="button" size="sm" variant="outline" disabled={disabled} onClick={() => setDialog("withdraw")} data-testid="pay-run-review-withdraw">
                  <Undo2 className="mr-1.5 h-4 w-4" />
                  {tSafe("hr.approvals.payRun.withdraw", "Take back to draft")}
                </Button>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}

      {run.selfApprovedReason ? (
        <p className="text-xs text-amber-800 dark:text-amber-300">{tSafe("hr.approvals.payRun.selfApproved", "Made and approved by the same person: {reason}", { reason: run.selfApprovedReason })}</p>
      ) : null}
      {showTrail ? <ApprovalTrail subjectKind="pay_run" subjectId={run.id} refreshKey={run.version} /> : null}

      <ConfirmDialog
        open={dialog === "submit"}
        onOpenChange={(open) => setDialog(open ? "submit" : null)}
        type="warning"
        title={tSafe("hr.approvals.payRun.submitTitle", "Send {number} for review?", { number: run.number })}
        description={tSafe("hr.approvals.payRun.submitBody", "It is locked while in review: nothing is worked out again or typed in. Someone else approves it or sends it back.")}
        confirmText={tSafe("hr.approvals.payRun.submit", "Send for review")}
        cancelText={tSafe("hr.approvals.cancel", "Cancel")}
        loading={working === "submit"}
        onConfirm={() => {
          setDialog(null);
          void submit();
        }}
      />
      <ConfirmDialog
        open={dialog === "approve"}
        onOpenChange={(open) => setDialog(open ? "approve" : null)}
        type="warning"
        title={tSafe("hr.approvals.payRun.approveTitle", "Approve {number}?", { number: run.number })}
        description={tSafe("hr.approvals.payRun.approveBody", "When this is the last step, the pay is posted to the books, the hours it paid are locked, and its advances and one-off lines are taken.")}
        confirmText={tSafe("hr.approvals.approve", "Approve")}
        cancelText={tSafe("hr.approvals.cancel", "Cancel")}
        loading={working === "approve"}
        onConfirm={() => {
          setDialog(null);
          void approve();
        }}
      />
      <ReverseReasonDialog
        open={dialog === "self"}
        onOpenChange={(open) => setDialog(open ? "self" : null)}
        title={tSafe("hr.approvals.payRun.selfTitle", "Approve the pay run you made?")}
        description={tSafe("hr.approvals.selfApprovalHint", "You made this pay run and nobody else may approve it. You may approve it yourself; the activity log keeps it as made and approved by the same person.")}
        reasonLabel={tSafe("hr.approvals.selfApprovalReason", "Why you approve it yourself")}
        confirmLabel={tSafe("hr.approvals.approve", "Approve")}
        onConfirm={(reason, requestKey) => approve(reason, requestKey)}
      />
      <ReverseReasonDialog
        open={dialog === "return"}
        onOpenChange={(open) => setDialog(open ? "return" : null)}
        title={tSafe("hr.approvals.payRun.returnTitle", "Send {number} back?", { number: run.number })}
        description={tSafe("hr.approvals.payRun.returnBody", "It goes back to draft and whoever made it hears why. Sent again, its review starts from the first step.")}
        reasonLabel={tSafe("hr.approvals.reason", "Why it goes back")}
        confirmLabel={tSafe("hr.approvals.sendBack", "Send back")}
        onConfirm={sendBack}
      />
      <ReverseReasonDialog
        open={dialog === "withdraw"}
        onOpenChange={(open) => setDialog(open ? "withdraw" : null)}
        title={tSafe("hr.approvals.payRun.withdrawTitle", "Take {number} back to draft?", { number: run.number })}
        description={tSafe("hr.approvals.payRun.withdrawBody", "Its review stops; send it again when it is ready, and the review starts from the first step.")}
        reasonLabel={tSafe("hr.approvals.payRun.withdrawReason", "Why it is taken back")}
        confirmLabel={tSafe("hr.approvals.payRun.withdraw", "Take back to draft")}
        onConfirm={withdraw}
      />
    </>
  );
}
