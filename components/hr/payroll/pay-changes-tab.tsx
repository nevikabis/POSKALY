"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { ExternalLink } from "@/components/icons/i/external-link";
import { Layers } from "@/components/icons/i/layers";
import { Undo2 } from "@/components/icons/i/undo-2";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn, type DataTableTab } from "@/components/ui/data-table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { PayChangeStatus } from "@/lib/hr/hr-values";
import type { PayChangeBatchCreated, PayChangeBatchSummary, PayChangeView } from "@/lib/hr/pay-changes";
import { NewPayChangeBatchDialog, PayChangeBatchDialog } from "./pay-change-batch-dialogs";
import { DecidePayChangeDialog, PayChangeStatusBadge, usePayChangeLabels } from "./pay-change-ui";

type Shown = "pending" | "applied" | "rejected" | "all";

/**
 * HR → Payroll → Pay changes (docs/HRM2_PLAN.md §4.11, Q21): every pay
 * change of the viewer's branches, waiting ones first, approved or refused
 * here by someone other than whoever proposed it; and the batches, a raise
 * for many at once, drafted, changed line by line and sent for approval. A
 * change reaching back into pay runs already approved leaves them as they
 * are and puts the back pay on the next run. Shown only while Settings → HR
 * switches pay changes on.
 */
export function PayChangesTab({ permissions }: HrContentProps): ReactNode {
  const labels = usePayChangeLabels();
  const { tSafe, money } = labels;
  const [shown, setShown] = useState<Shown>("pending");
  const [changes, setChanges] = useState<PayChangeView[] | null>(null);
  const [batches, setBatches] = useState<PayChangeBatchSummary[] | null>(null);
  const [today, setToday] = useState("");
  const [reload, setReload] = useState(0);
  const [deciding, setDeciding] = useState<{ change: PayChangeView; decision: "approve" | "reject" } | null>(null);
  const [withdrawing, setWithdrawing] = useState<PayChangeView | null>(null);
  const [creating, setCreating] = useState(false);
  const [opened, setOpened] = useState<{ id: string; skipped?: PayChangeBatchCreated["skipped"] } | null>(null);
  const withdrawKey = useRequestKey("pay-change-cancel");
  const canPropose = hasPermission(permissions, "hr.propose_pay_change");
  const canApprove = hasPermission(permissions, "hr.approve_pay_change");
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    setChanges(null);
    Promise.all([
      apiClient.get<{ changes: PayChangeView[]; today: string }>("/api/hr/pay-changes", { query: shown === "all" ? {} : { status: shown satisfies PayChangeStatus } }),
      apiClient.get<{ batches: PayChangeBatchSummary[] }>("/api/hr/pay-changes/batches"),
    ])
      .then(([list, batchList]) => {
        if (!live) return;
        setChanges(list.changes);
        setToday(list.today);
        setBatches(batchList.batches);
      })
      .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.payChanges.loadFailed", "The pay changes could not be loaded"))));
    return () => {
      live = false;
    };
  }, [shown, reload, tSafe]);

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

  const tabs = useMemo<DataTableTab[]>(
    () => [
      { id: "pending", label: tSafe("hr.payChanges.list.waiting", "Waiting") },
      { id: "applied", label: tSafe("hr.payChanges.list.applied", "Applied") },
      { id: "rejected", label: tSafe("hr.payChanges.list.refused", "Refused") },
      { id: "all", label: tSafe("common.all", "All") },
    ],
    [tSafe],
  );

  const columns = useMemo<DataTableColumn<PayChangeView>[]>(
    () => [
      {
        id: "who",
        header: tSafe("hr.advances.employee", "Employee"),
        cell: (change) => (
          <div data-testid={`pay-change-row-${change.employee.code}`}>
            <Link href={`/hr/employees/${change.employee.id}?tab=pay`} className="font-medium hover:underline">
              {change.employee.name}
            </Link>
            <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
              <span>{change.employee.code}</span>
              {change.batch ? <span>· {change.batch.name}</span> : null}
              {change.reason && !change.batch ? <span className="line-clamp-1">· {change.reason}</span> : null}
            </span>
          </div>
        ),
      },
      {
        id: "change",
        header: tSafe("hr.payChanges.change", "Change"),
        cell: (change) => (
          <span className="tabular-nums">
            <span className="text-muted-foreground">{money(change.fromAmount)}</span> → <span className="font-medium">{money(change.toAmount)}</span>
            {change.percent !== null ? <span className="text-muted-foreground block text-xs">{labels.percent(change.percent)}</span> : null}
          </span>
        ),
        className: "text-right",
        headerClassName: "text-right",
      },
      { id: "from", header: tSafe("hr.pay.from", "From"), cell: (change) => <span className="tabular-nums">{change.effectiveFrom}</span>, className: "hidden sm:table-cell", headerClassName: "hidden sm:table-cell" },
      {
        id: "state",
        header: tSafe("hr.variablePay.state", "State"),
        cell: (change) => (
          <div className="flex flex-col items-start gap-1">
            <PayChangeStatusBadge status={change.status} />
            {change.arrears ? (
              <span className="text-muted-foreground text-xs">
                {change.arrears.paid
                  ? tSafe("hr.payChanges.arrearsPaid", "Back pay {amount}, paid", { amount: money(change.arrears.amount) })
                  : tSafe("hr.payChanges.arrearsNext", "Back pay {amount} on the next pay run", { amount: money(change.arrears.amount) })}
              </span>
            ) : null}
            {change.proposedBy ? <span className="text-muted-foreground text-xs">{tSafe("hr.payChanges.proposedBy", "Proposed by {name}", { name: change.proposedBy })}</span> : null}
          </div>
        ),
        className: "hidden md:table-cell",
        headerClassName: "hidden md:table-cell",
      },
      {
        id: "actions",
        header: <span className="sr-only">{tSafe("common.actions", "Actions")}</span>,
        cell: (change) => (
          <div className="flex flex-wrap justify-end gap-1.5">
            {change.can.decide ? (
              <>
                <Button type="button" size="sm" onClick={() => setDeciding({ change, decision: "approve" })} data-testid={`pay-change-approve-${change.id}`}>
                  <CheckCircle2 className="mr-1 h-4 w-4" />
                  {tSafe("hr.approvals.approve", "Approve")}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setDeciding({ change, decision: "reject" })}>
                  <XCircle className="mr-1 h-4 w-4" />
                  {tSafe("hr.approvals.refuse", "Refuse")}
                </Button>
              </>
            ) : null}
            {change.can.cancel ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setWithdrawing(change)} aria-label={tSafe("hr.payChanges.withdraw", "Withdraw")} title={tSafe("hr.payChanges.withdraw", "Withdraw")}>
                <Undo2 className="h-4 w-4" />
              </Button>
            ) : null}
            <Button asChild size="sm" variant="ghost">
              <Link href={`/hr/employees/${change.employee.id}?tab=pay`} aria-label={tSafe("hr.probation.notice.action", "Open the HR file")}>
                <ExternalLink className="h-4 w-4" />
              </Link>
            </Button>
          </div>
        ),
        className: "text-right",
        headerClassName: "text-right",
      },
    ],
    [labels, money, tSafe],
  );

  const batchColumns = useMemo<DataTableColumn<PayChangeBatchSummary>[]>(
    () => [
      {
        id: "name",
        header: tSafe("common.name", "Name"),
        cell: (batch) => (
          <div data-testid={`pay-change-batch-${batch.id}`}>
            <span className="font-medium">{batch.name}</span>
            <span className="text-muted-foreground block text-xs">
              {batch.fromAppraisal ? tSafe("hr.payChanges.batch.byAppraisal", "by appraisal band") : batch.basis === "percent" ? labels.percent(batch.value) : `+${money(batch.value)}`} ·{" "}
              {tSafe("hr.payChanges.fromDay", "from {day}", { day: batch.effectiveFrom })}
            </span>
          </div>
        ),
      },
      { id: "people", header: tSafe("hr.payRuns.people", "People"), cell: (batch) => batch.people, className: "text-right tabular-nums", headerClassName: "text-right" },
      {
        id: "state",
        header: tSafe("hr.variablePay.state", "State"),
        cell: (batch) => (
          <div className="flex flex-col items-start gap-1">
            <PayChangeStatusBadge status={batch.status} />
            {batch.waiting > 0 && batch.status !== "pending" ? <span className="text-muted-foreground text-xs">{tSafe("hr.payChanges.batch.waiting", "{count} waiting", { count: batch.waiting })}</span> : null}
          </div>
        ),
        className: "hidden sm:table-cell",
        headerClassName: "hidden sm:table-cell",
      },
    ],
    [labels, money, tSafe],
  );

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.common.tabs.payChanges", "Pay changes") });
  const batchHeader = buildAdminCommerceTableHeader({ title: tSafe("hr.payChanges.batch.listTitle", "Batches") });

  return (
    <div className="space-y-6" data-testid="hr-pay-changes">
      <p className="text-muted-foreground text-sm">
        {tSafe("hr.payChanges.intro", "A new rate for someone is proposed on their Pay tab, or for many at once in a batch, and holds once someone else approves it. Pay runs already approved never change: what they paid at the old rate since the change's day is paid back on the next pay run.")}
      </p>
      <DataTable
        data={changes ?? []}
        columns={columns}
        keyField="id"
        isLoading={!changes}
        loadingMode="rows"
        toolbarLayout={header.toolbarLayout}
        tabsVariant={header.tabsVariant}
        appearance={header.appearance}
        tabs={tabs}
        activeTab={shown}
        onTabChange={(next) => setShown(next as Shown)}
        emptyMessage={shown === "pending" ? tSafe("hr.payChanges.list.emptyWaiting", "No pay change waits for approval.") : tSafe("hr.payChanges.list.empty", "No pay changes here.")}
      />

      <div className="space-y-2">
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-muted-foreground text-sm">{tSafe("hr.payChanges.batch.intro", "A batch gives many people the same raise from one day: a percent of each rate, or an amount added.")}</p>
          {canPropose && today ? (
            <Button type="button" size="sm" className="sm:ml-auto" onClick={() => setCreating(true)} data-testid="pay-change-batch-new-button">
              <Layers className="mr-1.5 h-4 w-4" />
              {tSafe("hr.payChanges.batch.new", "New batch")}
            </Button>
          ) : null}
        </div>
        <DataTable
          data={batches ?? []}
          columns={batchColumns}
          keyField="id"
          isLoading={!batches}
          title={batchHeader.title}
          toolbarLayout={batchHeader.toolbarLayout}
          appearance={batchHeader.appearance}
          onRowClick={(batch) => setOpened({ id: batch.id })}
          emptyMessage={tSafe("hr.payChanges.batch.empty", "No batches yet.")}
        />
      </div>

      <DecidePayChangeDialog target={deciding} onOpenChange={(open) => (open ? null : setDeciding(null))} onDone={refresh} />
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
      <NewPayChangeBatchDialog
        open={creating}
        onOpenChange={setCreating}
        today={today}
        onCreated={(created) => {
          refresh();
          setOpened({ id: created.batch.id, skipped: created.skipped });
        }}
      />
      <PayChangeBatchDialog batchId={opened?.id ?? null} skipped={opened?.skipped} canPropose={canPropose} canApprove={canApprove} onOpenChange={(open) => (open ? null : setOpened(null))} onChanged={refresh} />
    </div>
  );
}
