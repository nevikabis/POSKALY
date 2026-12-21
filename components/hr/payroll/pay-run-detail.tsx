"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { ArrowLeft } from "@/components/icons/i/arrow-left";
import { Banknote } from "@/components/icons/i/banknote";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Mail } from "@/components/icons/i/mail";
import { Plus } from "@/components/icons/i/plus";
import { RefreshCw } from "@/components/icons/i/refresh-cw";
import { Trash2 } from "@/components/icons/i/trash-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { Wallet } from "@/components/icons/i/wallet";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { Fact } from "@/components/accounting/accounting-ui";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { HrFeature } from "@/lib/hr/hr-features";
import type { PayItemSection, PayRunItemKind } from "@/lib/hr/hr-values";
import { isPercentLine } from "@/lib/hr/pay-calc";
import type { PayRunFormOptions, PayRunItemView, PayRunLineView, PayRunView } from "@/lib/hr/pay-runs";
import { cn } from "@/lib/utils";
import { PayRunReview } from "@/components/hr/approvals/pay-run-review";
import { BonusBadge, BonusLineActions, BulkLineDialog } from "./bonus-ui";
import { AddLineDialog, PayDialog } from "./pay-run-dialogs";
import { hoursText, LINE_STATUS_BADGE, RUN_STATUS_BADGE, useFileDownload, usePayRunLabels, usePeriodText } from "./pay-run-ui";
import { MUTED_BADGE } from "./pay-ui";

type Preset = { section: PayItemSection; kind: PayRunItemKind; name: string; amount: number; quantity?: number };

/**
 * One pay run (docs/HRM_PLAN.md P25, §4.7, /hr/payroll/[id]): each person's
 * pay, opened to every line it was worked out from; what to look at before
 * approving; the totals; and, once approved, the payments, the payslips and
 * the bank file.
 */
export function PayRunDetail({ id, permissions = [], features = [] }: { id: string; permissions?: readonly string[]; features?: readonly HrFeature[] }) {
  const labels = usePayRunLabels();
  const { tSafe, money, runStatus, lineStatus, frequency, warning, account } = labels;
  const periodText = usePeriodText();
  const files = useFileDownload();
  const [run, setRun] = useState<PayRunView | null>(null);
  const [missing, setMissing] = useState(false);
  const [options, setOptions] = useState<PayRunFormOptions | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  const [paying, setPaying] = useState<{ line: PayRunLineView | null } | null>(null);
  const [adding, setAdding] = useState<{ line: PayRunLineView; preset: Preset | null } | null>(null);
  const [approving, setApproving] = useState(false);
  const [voiding, setVoiding] = useState(false);
  const [reversing, setReversing] = useState<string | null>(null);
  // HRM2 (§4.5): the people chosen for one line at once, and the dialog that gives it.
  const [chosen, setChosen] = useState<PayRunLineView[]>([]);
  const [bulk, setBulk] = useState<PayRunLineView[] | null>(null);
  const givesBonus = features.includes("bonus") && hasPermission(permissions, "hr.give_bonus");

  const load = useCallback(async () => {
    try {
      const answer = await apiClient.get<{ payRun: PayRunView }>(`/api/hr/pay-runs/${id}`);
      setRun(answer.payRun);
    } catch (error) {
      const status = (error as { status?: number })?.status;
      if (status === 404) setMissing(true);
      else toast.error(describeApiError(error, tSafe("hr.payRuns.loadOneFailed", "The pay run could not be loaded")));
    }
  }, [id, tSafe]);

  useEffect(() => {
    void load();
    apiClient
      .get<PayRunFormOptions>("/api/hr/pay-runs/form-options")
      .then(setOptions)
      .catch(() => undefined);
  }, [load]);

  const act = async (key: string, send: () => Promise<{ payRun: PayRunView }>, done: string) => {
    setBusy(key);
    try {
      const answer = await send();
      setRun(answer.payRun);
      toast.success(done);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payRuns.saveFailed", "It was not saved")));
      void load();
    } finally {
      setBusy(null);
    }
  };

  const recalculate = () =>
    act("recalculate", () => apiClient.post(`/api/hr/pay-runs/${id}/recalculate`, { version: run?.version }, { headers: { "Idempotency-Key": `pay-run-recalc-${generateId()}` } }), tSafe("hr.payRuns.recalculated", "The pay run was worked out again"));
  const approve = () =>
    act("approve", () => apiClient.post(`/api/hr/pay-runs/${id}/approve`, { version: run?.version }, { headers: { "Idempotency-Key": `pay-run-approve-${generateId()}` } }), tSafe("hr.payRuns.approved", "The pay run was approved and posted to the books"));
  const removeItem = (line: PayRunLineView, item: PayRunItemView) =>
    act(`remove-${item.id}`, () => apiClient.delete(`/api/hr/pay-runs/${id}/lines/${line.id}/items/${item.id}`), tSafe("hr.payRuns.lineRemoved", "The line was taken off and the pay worked out again"));
  const emailPayslips = async () => {
    setBusy("email");
    try {
      const result = await apiClient.post<{ sent: number; queued: number; noEmail: number }>(`/api/hr/pay-runs/${id}/payslips/email`, {}, { headers: { "Idempotency-Key": `pay-run-email-${generateId()}` } });
      toast.success(tSafe("hr.payRuns.emailed", "Payslips: {sent} sent, {queued} waiting to go, {noEmail} without an email address", result));
      void load();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payRuns.emailFailed", "The payslips were not emailed")));
    } finally {
      setBusy(null);
    }
  };
  const voidRun = async (reason: string, requestKey: string) => {
    try {
      const answer = await apiClient.post<{ payRun: PayRunView }>(`/api/hr/pay-runs/${id}/void`, { reason, version: run?.version }, { headers: { "Idempotency-Key": requestKey } });
      setRun(answer.payRun);
      toast.success(tSafe("hr.payRuns.voided", "{number} was voided", { number: answer.payRun.number }));
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payRuns.voidFailed", "It was not voided")));
      return false;
    }
  };
  const reversePayment = async (reason: string, requestKey: string) => {
    if (!reversing) return false;
    try {
      const answer = await apiClient.post<{ payRun: PayRunView }>(`/api/hr/pay-runs/${id}/payments/${reversing}/reverse`, { reason }, { headers: { "Idempotency-Key": requestKey } });
      setRun(answer.payRun);
      toast.success(tSafe("hr.payRuns.paymentReversed", "The payment was reversed"));
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.payRuns.reverseFailed", "It was not reversed")));
      return false;
    }
  };

  if (missing) {
    return <p className="text-muted-foreground text-sm">{tSafe("hr.payRuns.notFound", "There is no such pay run, or it is another branch's.")}</p>;
  }
  if (!run) {
    return (
      <div className="space-y-4">
        <StatStripSkeleton items={5} />
        <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" aria-hidden />
      </div>
    );
  }

  const openedLine = run.lines.find((line) => line.id === opened) ?? null;
  const posted = run.status === "approved" || run.status === "part_paid" || run.status === "paid";
  const bonusRun = run.kind === "bonus";
  const bulkOn = !bonusRun && run.can.edit && givesBonus;
  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.payRuns.people", "People") });
  const columns: DataTableColumn<PayRunLineView>[] = [
    {
      id: "employee",
      header: tSafe("hr.payRuns.employee", "Employee"),
      cell: (line) => (
        <div data-testid={`pay-run-line-${line.employee.code}`}>
          <span className="font-medium">{line.employee.name}</span>
          <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-mono">{line.employee.code}</span>
            {line.jobTitle ? <span>· {line.jobTitle}</span> : null}
            {line.warnings.length ? (
              <span className="inline-flex items-center gap-0.5 text-status-warning-ink">
                <AlertTriangle className="h-3 w-3" aria-hidden /> {line.warnings.length}
              </span>
            ) : null}
          </span>
        </div>
      ),
    },
    {
      id: "pay",
      header: tSafe("hr.payRuns.payType", "Pay"),
      cell: (line) => (
        <span className="text-xs">
          {labels.payType(line.payType)} · {money(line.baseAmount)}
          {line.workedMinutes > 0 ? <span className="text-muted-foreground block">{tSafe("hr.payRuns.hoursWorked", "{hours} h worked", { hours: hoursText(line.workedMinutes) })}</span> : null}
        </span>
      ),
      className: "hidden md:table-cell",
      headerClassName: "hidden md:table-cell",
    },
    { id: "gross", header: tSafe("hr.payRuns.gross", "Gross"), cell: (line) => money(line.gross), className: "text-right tabular-nums", headerClassName: "text-right" },
    {
      id: "deductions",
      header: tSafe("hr.payRuns.deductions", "Deductions"),
      cell: (line) => money(line.deductions, { blankZero: true }),
      className: "hidden text-right tabular-nums sm:table-cell",
      headerClassName: "hidden text-right sm:table-cell",
    },
    { id: "net", header: tSafe("hr.payRuns.net", "Net pay"), cell: (line) => <span className="font-medium">{money(line.net)}</span>, className: "text-right tabular-nums", headerClassName: "text-right" },
    {
      id: "status",
      header: tSafe("hr.payRuns.paidColumn", "Paid"),
      cell: (line) =>
        posted ? (
          <Badge variant="outline" className={LINE_STATUS_BADGE[line.status]}>
            {lineStatus(line.status)}
          </Badge>
        ) : (
          "—"
        ),
      className: "hidden lg:table-cell",
      headerClassName: "hidden lg:table-cell",
    },
  ];

  return (
    <div className="space-y-4" data-testid="pay-run-detail">
      <div className="flex flex-wrap items-start gap-3">
        <Button asChild variant="ghost" size="sm" className="-ml-2">
          <Link href="/hr/payroll">
            <ArrowLeft className="mr-1 h-4 w-4" />
            {tSafe("hr.payRuns.back", "Pay runs")}
          </Link>
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{run.number}</h2>
        <Badge variant="outline" className={RUN_STATUS_BADGE[run.status]} data-testid="pay-run-status">
          {runStatus(run.status)}
        </Badge>
        {bonusRun ? <BonusBadge /> : null}
        <span className="text-muted-foreground text-sm">
          {bonusRun ? run.title : `${frequency(run.frequency)} · ${periodText(run.periodStart, run.periodEnd)}`} · {run.location?.name ?? tSafe("hr.payRuns.everyBranch", "Every branch")}
        </span>
      </div>

      <div className="flex flex-wrap gap-2">
        {run.can.recalculate ? (
          <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void recalculate()} data-testid="pay-run-recalculate">
            {busy === "recalculate" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.payRuns.recalculate", "Work it out again")}
          </Button>
        ) : null}
        {run.can.approve ? (
          <Button type="button" size="sm" disabled={busy !== null} onClick={() => setApproving(true)} data-testid="pay-run-approve">
            <CheckCircle2 className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.approve", "Approve")}
          </Button>
        ) : null}
        {run.can.pay && options ? (
          <Button type="button" size="sm" disabled={busy !== null} onClick={() => setPaying({ line: null })} data-testid="pay-run-pay-all">
            <Wallet className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.payAll", "Pay everyone")}
          </Button>
        ) : null}
        {posted ? (
          <Button type="button" size="sm" variant="outline" disabled={files.busy !== null} onClick={() => void files.download(`/api/hr/pay-runs/${id}/payslips`, "payslips")}>
            {files.busy === "payslips" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <FileText className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.payRuns.payslipsPdf", "Payslips (PDF)")}
          </Button>
        ) : null}
        {run.can.email ? (
          <Button type="button" size="sm" variant="outline" disabled={busy !== null} onClick={() => void emailPayslips()} data-testid="pay-run-email">
            {busy === "email" ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <Mail className="mr-1.5 h-4 w-4" />}
            {tSafe("hr.payRuns.emailPayslips", "Email payslips")}
          </Button>
        ) : null}
        {run.can.export ? (
          <Button type="button" size="sm" variant="outline" disabled={files.busy !== null} onClick={() => void files.download(`/api/hr/pay-runs/${id}/export`, "bank", { kind: "bank" })}>
            <Banknote className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.bankFile", "Bank file (CSV)")}
          </Button>
        ) : null}
        {run.can.export || run.can.edit ? (
          <Button type="button" size="sm" variant="outline" disabled={files.busy !== null} onClick={() => void files.download(`/api/hr/pay-runs/${id}/export`, "lines", { kind: "lines" })}>
            <Download className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.linesFile", "Pay run (CSV)")}
          </Button>
        ) : null}
        {run.can.void ? (
          <Button type="button" size="sm" variant="outline" className="sm:ml-auto" disabled={busy !== null} onClick={() => setVoiding(true)} data-testid="pay-run-void">
            <XCircle className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.void", "Void")}
          </Button>
        ) : null}
      </div>

      {/* HRM2 (Q8): send for review, and while in review approve or send back; nothing while pay runs need no second person. */}
      <PayRunReview run={run} busy={busy !== null} onChanged={() => void load()} />

      <StatStrip>
        <StatStripCell label={tSafe("hr.payRuns.people", "People")} value={String(run.people)} />
        <StatStripCell label={tSafe("hr.payRuns.gross", "Gross")} value={money(run.gross)} />
        <StatStripCell label={tSafe("hr.payRuns.deductions", "Deductions")} value={money(run.deductions)} />
        <StatStripCell label={tSafe("hr.payRuns.net", "Net pay")} value={money(run.net)} strong />
        {run.employerCost ? <StatStripCell label={tSafe("hr.payRuns.employerCost", "Paid by the business")} value={money(run.employerCost)} /> : null}
        {posted ? <StatStripCell label={tSafe("hr.payRuns.paidSoFar", "Paid")} value={money(run.paid)} hint={tSafe("hr.payRuns.dueHint", "{due} still to pay", { due: money(run.net - run.paid) })} /> : null}
      </StatStrip>

      <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs">
        <span>{tSafe("hr.payRuns.payDayIs", "Pay day {day}", { day: run.payDay })}</span>
        {run.createdBy ? <span>{tSafe("hr.payRuns.createdBy", "Started by {name}", { name: run.createdBy })}</span> : null}
        {run.approvedBy ? <span>{tSafe("hr.payRuns.approvedBy", "Approved by {name}", { name: run.approvedBy })}</span> : null}
        {run.status === "void" ? (
          <span className="text-status-danger-ink">{tSafe("hr.payRuns.voidedBy", "Voided by {name}: {reason}", { name: run.voidedBy ?? "—", reason: run.voidReason ?? "" })}</span>
        ) : null}
      </div>

      {run.allWarnings.length ? (
        <div className="space-y-1.5 rounded-md border border-status-warning-line bg-status-warning-soft p-3 text-sm" data-testid="pay-run-warnings">
          <p className="flex items-center gap-1.5 font-medium text-status-warning-ink">
            <AlertTriangle className="h-4 w-4" aria-hidden />
            {run.status === "draft" ? tSafe("hr.payRuns.warningsTitle", "Look at these before approving") : tSafe("hr.payRuns.warningsAfter", "Noted when it was worked out")}
          </p>
          <ul className="list-disc space-y-1 ps-5 text-status-warning-ink">
            {run.allWarnings.map((entry, index) => {
              const line = entry.employeeId ? run.lines.find((candidate) => candidate.employee.id === entry.employeeId) : undefined;
              const amount = Number(entry.params?.amount ?? 0);
              return (
                <li key={`${entry.kind}-${entry.employeeId ?? ""}-${index}`}>
                  {warning(entry)}
                  {entry.kind === "absent" && amount > 0 && line && run.can.edit ? (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto px-1.5 py-0"
                      onClick={() =>
                        setAdding({
                          line,
                          preset: {
                            section: "earning",
                            kind: "absence",
                            name: tSafe("hr.payRuns.absenceLine", "Absence {days} days", { days: Number(entry.params?.days ?? 0) }),
                            amount,
                            quantity: Number(entry.params?.days ?? 0),
                          },
                        })
                      }
                    >
                      {tSafe("hr.payRuns.takeOff", "Take {amount} off", { amount: money(amount) })}
                    </Button>
                  ) : null}
                  {(entry.kind === "late_deduction" || entry.kind === "early_deduction") && amount > 0 && line && run.can.edit ? (
                    <Button
                      type="button"
                      variant="link"
                      size="sm"
                      className="h-auto px-1.5 py-0"
                      data-testid={`pay-run-take-off-${entry.kind}`}
                      onClick={() => {
                        const late = entry.kind === "late_deduction";
                        const days = Number(entry.params?.days ?? 0);
                        setAdding({
                          line,
                          preset: {
                            section: "earning",
                            kind: late ? "late" : "early",
                            name: late ? tSafe("hr.lateRule.lineName.late", "Late ({days, plural, one {# day} other {# days}})", { days }) : tSafe("hr.lateRule.lineName.early", "Left early ({days, plural, one {# day} other {# days}})", { days }),
                            amount,
                            quantity: Number(entry.params?.quantity ?? days),
                          },
                        });
                      }}
                    >
                      {tSafe("hr.payRuns.takeOff", "Take {amount} off", { amount: money(amount) })}
                    </Button>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <DataTable
        data={run.lines}
        columns={columns}
        keyField="id"
        toolbarLayout={header.toolbarLayout}
        appearance={header.appearance}
        onRowClick={(line) => setOpened(line.id)}
        selectable={bulkOn}
        selectedItems={chosen}
        onSelectionChange={setChosen}
        bulkActions={
          bulkOn ? [{ id: "bulk-line", label: tSafe("hr.bonus.giveLine", "Give a line to the chosen"), icon: <Plus className="h-4 w-4" />, onClick: (lines) => setBulk(lines) }] : undefined
        }
        emptyMessage={
          bonusRun
            ? tSafe("hr.bonus.noPeople", "Nobody is left on this bonus run.")
            : tSafe("hr.payRuns.noPeople", "Nobody is on this pay run: nobody paid this often has a pay rate in the period.")
        }
      />

      {run.payments.length ? (
        <div className="space-y-2">
          <p className="text-muted-foreground text-xs font-medium uppercase">{tSafe("hr.payRuns.payments", "Payments")}</p>
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.payRuns.employee", "Employee")}</TableHead>
                <TableHead className="hidden sm:table-cell">{tSafe("hr.payRuns.paidFrom", "Paid from")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.payRuns.amount", "Amount")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {run.payments.map((payment) => {
                const reversed = payment.status === "reversed";
                return (
                  <TableRow key={payment.id} data-testid={`pay-run-payment-${payment.seq}`}>
                    <TableCell className="align-top whitespace-normal">
                      <span className={cn(reversed && "text-muted-foreground line-through")}>{payment.employeeName}</span>
                      <span className="text-muted-foreground block text-xs tabular-nums">
                        #{payment.seq} · {payment.day}
                        {payment.reference ? ` · ${payment.reference}` : ""}
                      </span>
                      {reversed ? (
                        <>
                          <Badge variant="outline" className={cn("mt-1", MUTED_BADGE)}>
                            {tSafe("hr.payRuns.reversed", "Reversed")}
                          </Badge>
                          <p className="text-xs text-status-danger-ink">
                            {tSafe("hr.payRuns.reversedBy", "Reversed by {name}: {reason}", { name: payment.reversedBy ?? "—", reason: payment.reversalReason ?? "" })}
                          </p>
                        </>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden align-top whitespace-normal sm:table-cell">{account(payment.account)}</TableCell>
                    <TableCell className={cn("text-right align-top tabular-nums", reversed && "text-muted-foreground line-through")}>{money(payment.amount)}</TableCell>
                    <TableCell className="align-top">
                      {payment.can.reverse ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => setReversing(payment.id)}
                          aria-label={tSafe("hr.payRuns.reversePayment", "Reverse payment {seq}", { seq: payment.seq })}
                          title={tSafe("hr.payRuns.reversePayment", "Reverse payment {seq}", { seq: payment.seq })}
                        >
                          <Undo2 className="h-4 w-4" />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </TableFrame>
        </div>
      ) : null}

      <Dialog open={openedLine !== null} onOpenChange={(open) => (open ? null : setOpened(null))}>
        <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
          {openedLine ? (
            <LineDetail
              run={run}
              line={openedLine}
              busy={busy}
              onPay={() => {
                setOpened(null);
                setPaying({ line: openedLine });
              }}
              onAdd={() => {
                setOpened(null);
                setAdding({ line: openedLine, preset: null });
              }}
              onRemove={(item) => void removeItem(openedLine, item)}
              onPayslip={() => void files.download(`/api/hr/pay-runs/${id}/payslips`, `payslip-${openedLine.id}`, { lineId: openedLine.id })}
              canPay={run.can.pay && Boolean(options)}
              extra={
                bonusRun && run.can.edit && givesBonus ? (
                  <BonusLineActions
                    run={run}
                    line={openedLine}
                    disabled={busy !== null}
                    onDone={(next) => {
                      setOpened(null);
                      setRun(next);
                    }}
                  />
                ) : null
              }
            />
          ) : null}
        </DialogContent>
      </Dialog>

      {paying && options ? <PayDialog run={run} line={paying.line} options={options} onOpenChange={(open) => (open ? null : setPaying(null))} onDone={setRun} /> : null}
      {adding ? <AddLineDialog run={run} line={adding.line} preset={adding.preset} onOpenChange={(open) => (open ? null : setAdding(null))} onDone={setRun} /> : null}
      {bulk ? (
        <BulkLineDialog
          run={run}
          lines={bulk}
          onOpenChange={(open) => (open ? null : setBulk(null))}
          onDone={(next) => {
            setChosen([]);
            setRun(next);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={approving}
        onOpenChange={setApproving}
        type="warning"
        title={tSafe("hr.payRuns.approveTitle", "Approve {number}?", { number: run.number })}
        description={
          bonusRun
            ? tSafe("hr.bonus.approveBody", "The bonus is posted to the books on {day}; no hours are locked. To undo it, void the pay run (before anyone is paid).", {
                day: options && options.today < run.periodEnd ? options.today : run.periodEnd,
              })
            : tSafe(
                "hr.payRuns.approveBody",
                "The pay is posted to the books on {day}, the hours it paid are locked, and its advances and one-off lines are taken. To undo it, void the pay run (before anyone is paid).",
                // Approved before the period ends, it posts today, never ahead of time.
                { day: options && options.today < run.periodEnd ? options.today : run.periodEnd },
              )
        }
        confirmText={tSafe("hr.payRuns.approve", "Approve")}
        cancelText={tSafe("hr.payRuns.cancel", "Cancel")}
        loading={busy === "approve"}
        onConfirm={() => {
          setApproving(false);
          void approve();
        }}
      />
      <ReverseReasonDialog
        open={voiding}
        onOpenChange={setVoiding}
        title={tSafe("hr.payRuns.voidTitle", "Void {number}?", { number: run.number })}
        description={
          run.status === "draft"
            ? tSafe("hr.payRuns.voidDraftBody", "The draft is set aside; nobody on it is paid by it. Its number stays, marked void.")
            : tSafe("hr.payRuns.voidBody", "Its journals are undone by mirror ones, dated now. Its hours are unlocked, its advances owed again and its one-off lines wait for the next pay run.")
        }
        reasonLabel={tSafe("hr.payRuns.voidReason", "Why is it voided?")}
        confirmLabel={tSafe("hr.payRuns.void", "Void")}
        onConfirm={voidRun}
      />
      <ReverseReasonDialog
        open={reversing !== null}
        onOpenChange={(open) => (open ? null : setReversing(null))}
        title={tSafe("hr.payRuns.reversePaymentTitle", "Reverse this payment?")}
        description={tSafe("hr.payRuns.reversePaymentBody", "Its journal is undone by a mirror one, dated now, and the pay is owed again.")}
        confirmLabel={tSafe("hr.payRuns.reverse", "Reverse")}
        onConfirm={reversePayment}
      />
    </div>
  );
}

/** One person's pay, every line it was worked out from. */
function LineDetail({
  run,
  line,
  busy,
  onPay,
  onAdd,
  onRemove,
  onPayslip,
  canPay,
  extra,
}: {
  run: PayRunView;
  line: PayRunLineView;
  busy: string | null;
  onPay: () => void;
  onAdd: () => void;
  onRemove: (item: PayRunItemView) => void;
  onPayslip: () => void;
  canPay: boolean;
  /** HRM2: more actions for this person (a bonus draft's "change bonus" and "take off"). */
  extra?: ReactNode;
}) {
  const { tSafe, money, itemLabel, warning, payType, account } = usePayRunLabels();
  const posted = run.status === "approved" || run.status === "part_paid" || run.status === "paid";
  const sections: Array<{ key: PayItemSection; title: string; total: number }> = [
    { key: "earning", title: tSafe("hr.payslip.earnings", "Earnings"), total: line.gross },
    { key: "deduction", title: tSafe("hr.payslip.deductions", "Deductions"), total: line.deductions },
    { key: "employer", title: tSafe("hr.payslip.employer", "Paid by the business"), total: line.employerCost },
  ];
  return (
    <div className="space-y-4" data-testid={`pay-run-line-detail-${line.employee.code}`}>
      <DialogHeader>
        <DialogTitle>{line.employee.name}</DialogTitle>
        <DialogDescription>{[line.employee.code, line.jobTitle, line.departmentName, line.location.name].filter(Boolean).join(" · ")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 text-sm sm:grid-cols-4">
        <Fact label={tSafe("hr.payRuns.payType", "Pay")} value={`${payType(line.payType)} · ${money(line.baseAmount)}`} />
        <Fact label={tSafe("hr.payRuns.daysPaid", "Days paid")} value={`${line.daysPaid} / ${line.daysInPeriod}`} />
        <Fact label={tSafe("hr.payRuns.hours", "Hours (overtime)")} value={`${hoursText(line.workedMinutes)} (${hoursText(line.overtimeMinutes)})`} />
        <Fact label={tSafe("hr.payRuns.leaveAbsent", "Unpaid leave · absent")} value={`${line.unpaidLeaveDays} · ${line.absentDays}`} />
      </div>
      {line.warnings.length ? (
        <ul className="list-disc space-y-0.5 ps-5 text-xs text-status-warning-ink">
          {line.warnings.map((entry, index) => (
            <li key={`${entry.kind}-${index}`}>{warning({ ...entry, name: line.employee.name })}</li>
          ))}
        </ul>
      ) : null}
      {sections.map((section) => {
        const items = line.items.filter((item) => item.section === section.key);
        if (items.length === 0 && section.key !== "earning") return null;
        return (
          <div key={section.key} className="space-y-1">
            <p className="text-muted-foreground text-xs font-medium uppercase">{section.title}</p>
            <TableFrame>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-normal">
                      {itemLabel(item)}
                      <span className="text-muted-foreground block text-xs">
                        {[
                          item.quantity !== null ? `${item.quantity}${item.rate !== null ? ` × ${money(item.rate)}` : ""}` : isPercentLine(item) ? `${item.rate}%` : "",
                          item.account ? account(item.account) : "",
                          item.source === "manual" ? tSafe("hr.payRuns.typedIn", "added by hand") : "",
                        ]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{money(item.amount)}</TableCell>
                    <TableCell className="w-[1%]">
                      {run.can.edit && item.source === "manual" ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          disabled={busy !== null}
                          onClick={() => onRemove(item)}
                          aria-label={tSafe("hr.payRuns.removeLine", "Take this line off")}
                          title={tSafe("hr.payRuns.removeLine", "Take this line off")}
                        >
                          <Trash2 className="h-4 w-4" />
                        </Button>
                      ) : null}
                    </TableCell>
                  </TableRow>
                ))}
                <TableRow className="font-medium">
                  <TableCell>{tSafe("hr.payRuns.total", "Total")}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(section.total)}</TableCell>
                  <TableCell />
                </TableRow>
              </TableBody>
            </TableFrame>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="font-semibold">{tSafe("hr.payRuns.netIs", "Net pay {amount}", { amount: money(line.net) })}</span>
        {posted ? <span className="text-muted-foreground">{tSafe("hr.payRuns.paidOf", "{paid} paid · {due} still owed", { paid: money(line.paid), due: money(line.due) })}</span> : null}
        {posted && !line.hasBank ? <span className="text-xs text-status-warning-ink">{tSafe("hr.payRuns.noBank", "No bank details: left out of the bank file")}</span> : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {run.can.edit ? (
          <Button type="button" size="sm" variant="outline" onClick={onAdd} disabled={busy !== null} data-testid="pay-run-add-line">
            <Plus className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.addLine", "Add line")}
          </Button>
        ) : null}
        {canPay && line.due > 0 ? (
          <Button type="button" size="sm" onClick={onPay} data-testid="pay-run-pay-one">
            <Wallet className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.payThem", "Pay")}
          </Button>
        ) : null}
        {posted ? (
          <Button type="button" size="sm" variant="outline" onClick={onPayslip}>
            <FileText className="mr-1.5 h-4 w-4" />
            {tSafe("hr.payRuns.payslip", "Payslip (PDF)")}
          </Button>
        ) : null}
        {extra}
      </div>
    </div>
  );
}
