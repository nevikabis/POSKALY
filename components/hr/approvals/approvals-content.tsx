"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { CornerUpRight } from "@/components/icons/i/corner-up-right";
import { ExternalLink } from "@/components/icons/i/external-link";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn, type DataTableTab } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient } from "@/lib/api/client";
import { hasPermission } from "@/lib/access/permissions";
import { APPROVAL_NOTE_MAX } from "@/lib/hr/approval-schemas";
import type { PendingApproval } from "@/lib/hr/approvals";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useApprovalText } from "./approval-ui";

type Decision = "approve" | "reject" | "return";

/**
 * HR → Approvals (docs/HRM2_PLAN.md §4.3, Q29): the approval steps waiting
 * for the viewer, oldest first, by kind. Each is approved, refused (leave) or
 * sent back (a pay run, with the reason) here, or opened where it lives. The
 * lone Owner approving a pay run they made says why (Q9). The dashboard's "My
 * approvals" reads the same list.
 */
export function ApprovalsContent({ permissions }: HrContentProps): ReactNode {
  const text = useApprovalText();
  const { tSafe } = text;
  const [items, setItems] = useState<PendingApproval[]>([]);
  const [loading, setLoading] = useState(true);
  const [kind, setKind] = useState("all");
  const [deciding, setDeciding] = useState<{ item: PendingApproval; decision: Decision } | null>(null);
  const seesPay = hasPermission(permissions, "hr.view_pay");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const answer = await apiClient.get<{ items: PendingApproval[] }>("/api/hr/approvals");
      setItems(answer.items);
    } catch (error) {
      toast.error(text.error(error));
    } finally {
      setLoading(false);
    }
  }, [text]);

  useEffect(() => {
    void load();
  }, [load]);

  const money = useMoney();

  const tabs = useMemo<DataTableTab[]>(() => {
    const count = (which: PendingApproval["subjectKind"]) => items.filter((item) => item.subjectKind === which).length;
    return [
      { id: "all", label: tSafe("hr.approvals.list.all", "All"), count: items.length },
      { id: "leave", label: tSafe("hr.approvals.list.leave", "Leave"), count: count("leave") },
      { id: "pay_run", label: tSafe("hr.approvals.list.payRuns", "Pay runs"), count: count("pay_run") },
      // W2-A (§4.11): pay changes, only when one waits.
      ...(count("pay_change") > 0 ? [{ id: "pay_change", label: tSafe("hr.common.tabs.payChanges", "Pay changes"), count: count("pay_change") }] : []),
      ...(count("expense_claim") ? [{ id: "expense_claim", label: tSafe("hr.claims.approvals.tab", "Expense claims"), count: count("expense_claim") }] : []),
    ];
  }, [items, tSafe]);

  const columns = useMemo<DataTableColumn<PendingApproval>[]>(
    () => [
      {
        id: "what",
        header: tSafe("hr.approvals.list.what", "Waiting"),
        cell: (item) =>
          item.leave ? (
            <div data-testid={`approval-item-${item.id}`}>
              <div className="font-medium">{tSafe("hr.approvals.list.leaveOf", "Leave: {name}", { name: item.leave.employeeName })}</div>
              <div className="text-muted-foreground text-xs">
                {item.leave.employeeCode} · {item.leave.leaveTypeName} · {text.range(item.leave.fromDay, item.leave.toDay)} ·{" "}
                {tSafe("hr.approvals.list.days", "{days, plural, one {# day} other {# days}}", { days: item.leave.days })}
              </div>
              {item.leave.reason ? <div className="text-muted-foreground line-clamp-2 text-xs italic">{item.leave.reason}</div> : null}
            </div>
          ) : item.payRun ? (
            <div data-testid={`approval-item-${item.id}`}>
              <div className="font-medium">{tSafe("hr.approvals.list.payRunOf", "Pay run {number}", { number: item.payRun.number })}</div>
              <div className="text-muted-foreground text-xs">
                {text.range(item.payRun.periodStart, item.payRun.periodEnd)} · {item.payRun.locationName ?? tSafe("hr.approvals.list.everyBranch", "Every branch")} ·{" "}
                {tSafe("hr.approvals.list.people", "{people, plural, one {# person} other {# people}}", { people: item.payRun.people })}
                {seesPay ? ` · ${tSafe("hr.approvals.list.net", "Net {amount}", { amount: money(item.payRun.net) })}` : ""}
              </div>
            </div>
          ) : item.payChange ? (
            <div data-testid={`approval-item-${item.id}`}>
              <div className="font-medium">{tSafe("hr.payChanges.approvals.of", "Pay change: {name}", { name: item.payChange.employeeName })}</div>
              <div className="text-muted-foreground text-xs">
                {item.payChange.employeeCode} · {tSafe("hr.payChanges.fromDay", "from {day}", { day: text.day(item.payChange.effectiveFrom) })}
                {seesPay ? ` · ${money(item.payChange.fromAmount)} → ${money(item.payChange.toAmount)}` : ""}
                {item.payChange.batchName ? ` · ${item.payChange.batchName}` : ""}
              </div>
              {item.payChange.reason ? <div className="text-muted-foreground line-clamp-2 text-xs italic">{item.payChange.reason}</div> : null}
            </div>
          ) : item.claim ? (
            <div data-testid={`approval-item-${item.id}`}>
              <div className="font-medium">{tSafe("hr.claims.approvals.claimOf", "Expense claim {number}: {name}", { number: item.claim.number, name: item.claim.employeeName })}</div>
              <div className="text-muted-foreground text-xs">
                {item.claim.employeeCode} · {item.claim.categoryName} · {text.range(item.claim.day, item.claim.day)} · {money(item.claim.amount)}
              </div>
              {item.claim.description ? <div className="text-muted-foreground line-clamp-2 text-xs italic">{item.claim.description}</div> : null}
            </div>
          ) : (
            <span>—</span>
          ),
      },
      {
        id: "step",
        header: tSafe("hr.approvals.list.step", "Step"),
        cell: (item) => (
          <div className="flex flex-col gap-1">
            <span className="text-xs tabular-nums">{text.stepOf(item.step, item.steps)}</span>
            {item.escalated ? (
              <Badge variant="outline" className="w-fit border-amber-300 text-amber-800 dark:border-amber-800 dark:text-amber-300">
                <CornerUpRight className="mr-1 h-3 w-3" aria-hidden />
                {tSafe("hr.approvals.trail.escalated", "Sent on")}
              </Badge>
            ) : null}
            {item.selfApproval ? (
              <Badge variant="outline" className="w-fit border-amber-300 text-amber-800 dark:border-amber-800 dark:text-amber-300">
                {tSafe("hr.approvals.list.selfApproval", "You made it: approve with a reason")}
              </Badge>
            ) : null}
          </div>
        ),
        className: "hidden sm:table-cell",
        headerClassName: "hidden sm:table-cell",
      },
      {
        id: "since",
        header: tSafe("hr.approvals.list.since", "Waiting since"),
        cell: (item) => <span className="text-muted-foreground text-xs whitespace-nowrap">{text.dateTime(item.since)}</span>,
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "actions",
        header: <span className="sr-only">{tSafe("common.actions", "Actions")}</span>,
        cell: (item) => (
          <div className="flex flex-wrap justify-end gap-1.5">
            {/* Outline Approve and ghost Refuse (S-C-5): the one blue button on the page is the header's, if it has one. */}
            <Button type="button" size="sm" variant="outline" onClick={() => setDeciding({ item, decision: "approve" })} data-testid={`approval-approve-${item.id}`}>
              <CheckCircle2 className="me-1 h-4 w-4" />
              {tSafe("hr.approvals.approve", "Approve")}
            </Button>
            {item.subjectKind === "pay_run" || item.subjectKind === "expense_claim" ? (
              <Button type="button" size="sm" variant="outline" onClick={() => setDeciding({ item, decision: "return" })}>
                <Undo2 className="mr-1 h-4 w-4" />
                {tSafe("hr.approvals.sendBack", "Send back")}
              </Button>
            ) : null}
            {item.subjectKind === "pay_run" ? null : (
              <Button type="button" size="sm" variant="ghost" onClick={() => setDeciding({ item, decision: "reject" })}>
                <XCircle className="me-1 h-4 w-4" />
                {tSafe("hr.approvals.refuse", "Refuse")}
              </Button>
            )}
            <Button asChild size="sm" variant="ghost">
              <Link href={item.link} aria-label={tSafe("hr.approvals.open", "Open")}>
                <ExternalLink className="h-4 w-4" />
              </Link>
            </Button>
          </div>
        ),
        className: "text-right",
        headerClassName: "text-right",
      },
    ],
    [money, seesPay, tSafe, text],
  );

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.approvals.list.title", "Waiting for you") });
  const shown = kind === "all" ? items : items.filter((item) => item.subjectKind === kind);

  return (
    <div className="space-y-4" data-testid="hr-approvals">
      <DataTable
        data={shown}
        columns={columns}
        keyField="id"
        isLoading={loading}
        loadingMode="rows"
        toolbarLayout={header.toolbarLayout}
        tabsVariant={header.tabsVariant}
        appearance={header.appearance}
        tabs={tabs}
        activeTab={kind}
        onTabChange={setKind}
        emptyMessage={tSafe("hr.approvals.list.empty", "Nothing waits for your approval.")}
      />
      <DecisionDialog
        target={deciding}
        onOpenChange={(open) => !open && setDeciding(null)}
        onDone={() => {
          setDeciding(null);
          void load();
        }}
      />
    </div>
  );
}

/** Approve, refuse or send back one step, with a note; a pay run sent back, or approved by its own maker, says why. */
function DecisionDialog({ target, onOpenChange, onDone }: { target: { item: PendingApproval; decision: Decision } | null; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const text = useApprovalText();
  const { tSafe } = text;
  const requestKey = useRequestKey("approval-decide");
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!target) return;
    setNote("");
    setReason("");
    requestKey.reset();
  }, [target, requestKey]);

  const decision = target?.decision;
  const selfApproval = Boolean(target?.item.selfApproval && decision === "approve");
  const noteRequired = decision === "return";
  const blocked = (noteRequired && !note.trim()) || (selfApproval && !reason.trim());

  const send = async () => {
    if (!target || blocked) return;
    setBusy(true);
    try {
      await apiClient.post(
        `/api/hr/approvals/${target.item.id}/decide`,
        { decision: target.decision, note: note.trim() || null, selfApprovalReason: selfApproval ? reason.trim() : null },
        { headers: { "Idempotency-Key": requestKey.current() } },
      );
      requestKey.settle();
      toast.success(
        target.decision === "approve"
          ? tSafe("hr.approvals.approvedToast", "Approved")
          : target.decision === "return"
            ? tSafe("hr.approvals.returnedToast", "Sent back")
            : tSafe("hr.approvals.refusedToast", "Refused"),
      );
      onDone();
    } catch (error) {
      requestKey.settle(error);
      toast.error(text.error(error));
    } finally {
      setBusy(false);
    }
  };

  const title =
    decision === "approve" ? tSafe("hr.approvals.approveTitle", "Approve") : decision === "return" ? tSafe("hr.approvals.returnTitle", "Send back") : tSafe("hr.approvals.refuseTitle", "Refuse");

  return (
    <Dialog open={target !== null} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" data-testid="approval-decision-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>
            {target?.item.leave
              ? tSafe("hr.approvals.list.leaveOf", "Leave: {name}", { name: target.item.leave.employeeName })
              : target?.item.payRun
                ? tSafe("hr.approvals.list.payRunOf", "Pay run {number}", { number: target.item.payRun.number })
                : target?.item.payChange
                  ? tSafe("hr.payChanges.approvals.of", "Pay change: {name}", { name: target.item.payChange.employeeName })
                  : target?.item.claim
                    ? tSafe("hr.claims.approvals.claimOf", "Expense claim {number}: {name}", { number: target.item.claim.number, name: target.item.claim.employeeName })
                    : ""}
            {target ? ` · ${text.stepOf(target.item.step, target.item.steps)}` : ""}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {selfApproval ? (
            <div className="space-y-1.5">
              <p className="rounded-md border border-amber-300 bg-amber-50 p-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
                {tSafe("hr.approvals.selfApprovalHint", "You made this pay run and nobody else may approve it. You may approve it yourself; the activity log keeps it as made and approved by the same person.")}
              </p>
              <Label htmlFor="approval-self-reason" required>{tSafe("hr.approvals.selfApprovalReason", "Why you approve it yourself")}</Label>
              <Textarea id="approval-self-reason" rows={2} maxLength={APPROVAL_NOTE_MAX} value={reason} onChange={(event) => setReason(event.target.value)} />
            </div>
          ) : null}
          <div className="space-y-1.5">
            <Label htmlFor="approval-note" required={noteRequired}>{noteRequired ? tSafe("hr.approvals.reason", "Why it goes back") : tSafe("hr.approvals.note", "Note (optional)")}</Label>
            <Textarea id="approval-note" rows={2} maxLength={APPROVAL_NOTE_MAX} value={note} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("hr.approvals.cancel", "Cancel")}
          </Button>
          <Button type="button" variant={decision === "approve" ? "default" : "destructive"} disabled={busy || blocked} onClick={() => void send()} data-testid="approval-decision-send">
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {title}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
