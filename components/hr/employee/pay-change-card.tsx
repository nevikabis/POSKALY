"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { FileSignature } from "@/components/icons/i/file-signature";
import { TrendingUp } from "@/components/icons/i/trending-up";
import { Undo2 } from "@/components/icons/i/undo-2";
import { XCircle } from "@/components/icons/i/x-circle";
import { TableFrame } from "@/components/common/table-frame";
import { IssueLetterDialog } from "@/components/hr/employee/letter-ui";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { DecidePayChangeDialog, PayChangeStatusBadge, ProposePayChangeDialog, usePayChangeLabels } from "@/components/hr/payroll/pay-change-ui";
import { ApprovalTrail } from "@/components/hr/approvals/approval-trail";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeePayChanges, PayChangeView } from "@/lib/hr/pay-changes";

/**
 * On the Pay tab: pay changes proposed and their state (docs/HRM2_PLAN.md
 * §4.11, Q21), while Settings → HR switches pay changes on. "Propose a pay
 * change" (`hr.propose_pay_change`); a change waiting is approved or refused
 * here by someone else who approves pay changes, or withdrawn; an applied one
 * says from when the new rate holds and the back pay it put on the next pay
 * run, with the increment letter one press away while letters are on.
 * `onChanged` tells the Pay tab a rate was written.
 */
export function EmployeePayChangeCard({ employeeId, permissions, features = [], onChanged }: EmployeeTabProps & { onChanged?: () => void }): ReactNode {
  const labels = usePayChangeLabels();
  const { tSafe, money } = labels;
  const [data, setData] = useState<EmployeePayChanges | null>(null);
  const [proposing, setProposing] = useState(false);
  const [deciding, setDeciding] = useState<{ change: PayChangeView; decision: "approve" | "reject" } | null>(null);
  const [withdrawing, setWithdrawing] = useState<PayChangeView | null>(null);
  const [letter, setLetter] = useState(false);
  const [reload, setReload] = useState(0);
  const withdrawKey = useRequestKey("pay-change-cancel");
  const lettersOn = features.includes("letters") && hasPermission(permissions, "hr.manage_letters");

  useEffect(() => {
    let live = true;
    apiClient
      .get<EmployeePayChanges>(`/api/hr/employees/${employeeId}/pay-changes`)
      .then((answer) => live && setData(answer))
      .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.payChanges.loadFailed", "The pay changes could not be loaded"))));
    return () => {
      live = false;
    };
  }, [employeeId, reload, tSafe]);

  const refresh = useCallback(() => setReload((value) => value + 1), []);

  const withdraw = async () => {
    if (!withdrawing) return;
    try {
      await apiClient.post(`/api/hr/pay-changes/${withdrawing.id}/cancel`, {}, { headers: { "Idempotency-Key": withdrawKey.current() } });
      withdrawKey.settle();
      toast.success(tSafe("hr.payChanges.withdrawn", "The pay change was withdrawn"));
      refresh();
    } catch (error) {
      withdrawKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.pay.saveFailed", "It was not saved")));
    } finally {
      setWithdrawing(null);
    }
  };

  if (!data) return null;
  const waiting = data.changes.find((change) => change.status === "pending");
  const latestApplied = data.changes.find((change) => change.status === "applied");

  return (
    <Card data-testid="hr-pay-change-card">
      <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle className="flex items-center gap-2">
            <TrendingUp className="h-4 w-4" />
            {tSafe("hr.common.tabs.payChanges", "Pay changes")}
          </CardTitle>
          <CardDescription>
            {data.approvalsOn
              ? tSafe("hr.payChanges.cardDescriptionChain", "A new rate is proposed, then approved in HR → Approvals by someone else. Pay runs already approved never change: the difference is paid back on the next one.")
              : tSafe("hr.payChanges.cardDescription", "A new rate is proposed, then approved by someone else who approves pay changes. Pay runs already approved never change: the difference is paid back on the next one.")}
          </CardDescription>
        </div>
        <div className="flex flex-wrap gap-2">
          {lettersOn && latestApplied ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setLetter(true)}>
              <FileSignature className="mr-1.5 h-4 w-4" />
              {tSafe("hr.payChanges.letter", "Issue the increment letter")}
            </Button>
          ) : null}
          {data.can.propose && data.current ? (
            <Button type="button" size="sm" onClick={() => setProposing(true)} disabled={Boolean(waiting)} data-testid="pay-change-propose">
              <TrendingUp className="mr-1.5 h-4 w-4" />
              {tSafe("hr.payChanges.proposeButton", "Propose a pay change")}
            </Button>
          ) : null}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {!data.current ? <p className="text-muted-foreground text-sm">{tSafe("hr.payChanges.noRate", "Set the first rate above; a later one is a pay change.")}</p> : null}
        {waiting ? <p className="text-sm text-amber-700 dark:text-amber-400">{tSafe("hr.payChanges.oneWaiting", "A pay change waits for approval: decide or withdraw it before proposing another.")}</p> : null}
        {data.changes.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.payChanges.none", "No pay changes yet.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.pay.from", "From")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.payChanges.change", "Change")}</TableHead>
                <TableHead className="hidden md:table-cell">{tSafe("hr.variablePay.state", "State")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.changes.map((change) => (
                <TableRow key={change.id} data-testid={`pay-change-${change.id}`}>
                  <TableCell className="align-top tabular-nums whitespace-normal">
                    {change.effectiveFrom}
                    {change.reason ? <p className="text-muted-foreground text-xs">{change.reason}</p> : null}
                    {change.batch ? <p className="text-muted-foreground text-xs">{tSafe("hr.payChanges.inBatch", "Batch: {name}", { name: change.batch.name })}</p> : null}
                  </TableCell>
                  <TableCell className="text-right align-top tabular-nums">
                    <span className="text-muted-foreground">{money(change.fromAmount)}</span> → <span className="font-medium">{money(change.toAmount)}</span>
                    {change.percent !== null ? <p className="text-muted-foreground text-xs">{labels.percent(change.percent)}</p> : null}
                  </TableCell>
                  <TableCell className="hidden align-top md:table-cell">
                    <div className="flex flex-col items-start gap-1">
                      <PayChangeStatusBadge status={change.status} />
                      {change.status === "applied" && change.rateFrom && change.rateFrom !== change.effectiveFrom ? (
                        <span className="text-muted-foreground text-xs">{tSafe("hr.payChanges.rateFrom", "New rate on pay runs from {day}", { day: change.rateFrom })}</span>
                      ) : null}
                      {change.arrears ? (
                        <span className="text-muted-foreground text-xs">
                          {change.arrears.paid
                            ? tSafe("hr.payChanges.arrearsPaid", "Back pay {amount}, paid", { amount: money(change.arrears.amount) })
                            : tSafe("hr.payChanges.arrearsNext", "Back pay {amount} on the next pay run", { amount: money(change.arrears.amount) })}
                        </span>
                      ) : null}
                      {change.proposedBy ? <span className="text-muted-foreground text-xs">{tSafe("hr.payChanges.proposedBy", "Proposed by {name}", { name: change.proposedBy })}</span> : null}
                      {change.decidedBy && change.status !== "pending" ? <span className="text-muted-foreground text-xs">{tSafe("hr.payChanges.decidedBy", "Decided by {name}", { name: change.decidedBy })}</span> : null}
                    </div>
                  </TableCell>
                  <TableCell className="align-top whitespace-nowrap">
                    {change.can.decide ? (
                      <>
                        <Button variant="ghost" size="icon" onClick={() => setDeciding({ change, decision: "approve" })} aria-label={tSafe("hr.approvals.approve", "Approve")} title={tSafe("hr.approvals.approve", "Approve")} data-testid={`pay-change-approve-${change.id}`}>
                          <CheckCircle2 className="h-4 w-4" />
                        </Button>
                        <Button variant="ghost" size="icon" onClick={() => setDeciding({ change, decision: "reject" })} aria-label={tSafe("hr.approvals.refuse", "Refuse")} title={tSafe("hr.approvals.refuse", "Refuse")}>
                          <XCircle className="h-4 w-4" />
                        </Button>
                      </>
                    ) : null}
                    {change.can.cancel ? (
                      <Button variant="ghost" size="icon" onClick={() => setWithdrawing(change)} aria-label={tSafe("hr.payChanges.withdraw", "Withdraw")} title={tSafe("hr.payChanges.withdraw", "Withdraw")}>
                        <Undo2 className="h-4 w-4" />
                      </Button>
                    ) : null}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
        {waiting && data.approvalsOn ? <ApprovalTrail subjectKind="pay_change" subjectId={waiting.id} refreshKey={reload} /> : null}
      </CardContent>

      {proposing ? (
        <ProposePayChangeDialog
          employeeId={employeeId}
          employeeName={data.employee.name}
          current={data.current}
          currency={data.currency}
          today={data.today}
          lockedThrough={data.lockedThrough}
          open={proposing}
          onOpenChange={setProposing}
          onDone={refresh}
        />
      ) : null}
      <DecidePayChangeDialog
        target={deciding}
        onOpenChange={(open) => (open ? null : setDeciding(null))}
        onDone={(change) => {
          refresh();
          if (change.status === "applied") onChanged?.();
        }}
      />
      <ConfirmDialog
        open={withdrawing !== null}
        onOpenChange={(open) => (open ? null : setWithdrawing(null))}
        title={tSafe("hr.payChanges.withdrawTitle", "Withdraw this pay change?")}
        description={tSafe("hr.payChanges.withdrawBody", "It no longer waits for approval. Nothing about the pay changes.")}
        confirmText={tSafe("hr.payChanges.withdraw", "Withdraw")}
        cancelText={tSafe("common.cancel", "Cancel")}
        type="danger"
        onConfirm={() => void withdraw()}
      />
      {lettersOn ? <IssueLetterDialog employeeId={employeeId} open={letter} onOpenChange={setLetter} kind="increment" /> : null}
    </Card>
  );
}
