"use client";

import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Download } from "@/components/icons/i/download";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Undo2 } from "@/components/icons/i/undo-2";
import { Wallet } from "@/components/icons/i/wallet";
import { XCircle } from "@/components/icons/i/x-circle";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { dashboardDayPresets, PeriodPicker, presetOfDays, type DayRange } from "@/components/common/period-picker";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { TableFrame } from "@/components/common/table-frame";
import { Fact, useMoney } from "@/components/accounting/accounting-ui";
import { dayToDate, downloadCsv, useCashGuardedPost } from "@/components/accounting/owner-loans-shared";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { NumberInput } from "@/components/ui/number-input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import type { AdvanceFormOptions, AdvanceList, AdvanceRecoveryView, AdvanceView } from "@/lib/hr/advances";
import { ADVANCE_RECOVERY_MODES, ADVANCE_STATUSES, type AdvanceRecoveryMode, type AdvanceStatus } from "@/lib/hr/hr-values";
import { cn } from "@/lib/utils";
import { DONE_BADGE, MUTED_BADGE, OPEN_BADGE, usePayLabels, WARN_BADGE } from "./pay-ui";

const STATUS_BADGE: Record<AdvanceStatus, string> = { open: OPEN_BADGE, recovered: DONE_BADGE, written_off: WARN_BADGE, reversed: MUTED_BADGE };

type Reversing = { kind: "advance"; advance: AdvanceView } | { kind: "recovery"; advance: AdvanceView; recovery: AdvanceRecoveryView };

/**
 * HR → Payroll → Advances (docs/HRM_PLAN.md P27, §4.8): money given to an
 * employee ahead of pay, from cash, a bank or Cash in transit (a till's cash
 * out), and how it comes back: from the pay runs, paid back in cash, or
 * written off. A row opens the advance with what was taken back on it.
 */
export function AdvancesTab({ permissions }: HrContentProps) {
  const { tSafe, advanceStatus, recovery: recoveryLabel } = usePayLabels();
  const money = useMoney();
  const [options, setOptions] = useState<AdvanceFormOptions | null>(null);
  const [list, setList] = useState<AdvanceList | null>(null);
  const [loading, setLoading] = useState(true);
  const [period, setPeriod] = useState<DayRange>({ from: "", to: "" });
  const [status, setStatus] = useState<AdvanceStatus | "all">("all");
  const [reload, setReload] = useState(0);
  const [giving, setGiving] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  const [repaying, setRepaying] = useState<AdvanceView | null>(null);
  const [writingOff, setWritingOff] = useState<AdvanceView | null>(null);
  const [reversing, setReversing] = useState<Reversing | null>(null);
  const refresh = useCallback(() => setReload((value) => value + 1), []);

  useEffect(() => {
    let live = true;
    apiClient
      .get<AdvanceFormOptions>("/api/hr/advances/form-options")
      .then((answer) => live && setOptions(answer))
      .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.advances.loadFailed", "The advances could not be loaded"))));
    return () => {
      live = false;
    };
  }, [tSafe]);

  useEffect(() => {
    let live = true;
    setLoading(true);
    apiClient
      .get<AdvanceList>("/api/hr/advances", { query: { from: period.from || undefined, to: period.to || undefined, status } })
      .then((answer) => live && setList(answer))
      .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.advances.loadFailed", "The advances could not be loaded"))))
      .finally(() => live && setLoading(false));
    return () => {
      live = false;
    };
  }, [period, status, reload, tSafe]);

  const presets = useMemo(() => (options ? dashboardDayPresets(options.today, tSafe) : []), [options, tSafe]);
  const openedAdvance = list?.items.find((advance) => advance.id === opened) ?? null;
  const rows = list?.items ?? [];

  const reverse = async (reason: string, requestKey: string) => {
    if (!reversing) return false;
    const url =
      reversing.kind === "advance"
        ? `/api/hr/advances/${reversing.advance.id}/reverse`
        : `/api/hr/advances/${reversing.advance.id}/recoveries/${reversing.recovery.id}/reverse`;
    try {
      await apiClient.post<{ advance: AdvanceView }>(url, { reason }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(
        reversing.kind === "advance"
          ? tSafe("hr.advances.reversed", "{number} was reversed", { number: reversing.advance.number })
          : tSafe("hr.advances.recoveryReversed", "{what} {seq} of {number} was reversed", {
              what: reversing.recovery.source === "cash" ? tSafe("hr.advances.repayment", "Repayment") : tSafe("hr.advances.writeOff", "Write-off"),
              seq: reversing.recovery.seq,
              number: reversing.advance.number,
            }),
      );
      refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.advances.reverseFailed", "It was not reversed")));
      return false;
    }
  };

  const exportCsv = () =>
    downloadCsv(
      "advances.csv",
      [
        tSafe("hr.advances.number", "Number"),
        tSafe("hr.advances.date", "Date"),
        tSafe("hr.advances.employeeCode", "Employee number"),
        tSafe("hr.advances.employee", "Employee"),
        tSafe("hr.advances.amount", "Given"),
        tSafe("hr.advances.recovered", "Taken back"),
        tSafe("hr.advances.writtenOff", "Written off"),
        tSafe("hr.advances.balance", "Still owed"),
        tSafe("hr.advances.recoveryLabel", "How it is taken back"),
        tSafe("hr.advances.statusLabel", "Status"),
      ],
      rows.map((row) => [
        row.number,
        row.day,
        row.employee.code,
        row.employee.name,
        row.amount,
        row.recovered,
        row.writtenOff,
        row.balance,
        recoveryLabel(row.recovery),
        advanceStatus(row.status),
      ]),
    );

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.advances.title", "Advances") });
  const columns: DataTableColumn<AdvanceView>[] = [
    {
      id: "advance",
      header: tSafe("hr.advances.employee", "Employee"),
      cell: (advance) => (
        <div data-testid={`advance-${advance.number}`}>
          <span className={cn("font-medium", advance.status === "reversed" && "text-muted-foreground line-through")}>{advance.employee.name}</span>
          <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
            <span className="font-mono">{advance.number}</span>
            <span className="tabular-nums">· {advance.day}</span>
            <span>· {recoveryLabel(advance.recovery)}</span>
            <Badge variant="outline" className={STATUS_BADGE[advance.status]}>
              {advanceStatus(advance.status)}
            </Badge>
          </span>
        </div>
      ),
    },
    {
      id: "amount",
      header: tSafe("hr.advances.amount", "Given"),
      cell: (advance) => <span className={cn(advance.status === "reversed" && "text-muted-foreground line-through")}>{money(advance.amount)}</span>,
      className: "text-right tabular-nums",
      headerClassName: "text-right",
    },
    {
      id: "recovered",
      header: tSafe("hr.advances.recovered", "Taken back"),
      cell: (advance) => money(advance.recovered),
      className: "hidden text-right tabular-nums md:table-cell",
      headerClassName: "hidden text-right md:table-cell",
    },
    {
      id: "writtenOff",
      header: tSafe("hr.advances.writtenOff", "Written off"),
      cell: (advance) => money(advance.writtenOff, { blankZero: true }),
      className: "hidden text-right tabular-nums lg:table-cell",
      headerClassName: "hidden text-right lg:table-cell",
    },
    {
      id: "balance",
      header: tSafe("hr.advances.balance", "Still owed"),
      cell: (advance) => <span className="font-medium">{advance.status === "reversed" ? "—" : money(advance.balance)}</span>,
      className: "text-right tabular-nums",
      headerClassName: "text-right",
    },
  ];

  return (
    <div className="space-y-4" data-testid="hr-advances">
      <div className="flex flex-wrap items-center gap-2">
        {options ? (
          <PeriodPicker
            presets={presets}
            activePresetId={presetOfDays(presets, period)?.id}
            value={period}
            today={options.today}
            align="start"
            onSelectPreset={(preset) => setPeriod({ from: preset.from, to: preset.to })}
            onApplyRange={setPeriod}
            triggerClassName="h-9 text-sm sm:w-56"
          />
        ) : null}
        <Select value={status} onValueChange={(value) => setStatus(value as AdvanceStatus | "all")}>
          <SelectTrigger className="h-9 w-48" aria-label={tSafe("hr.advances.statusLabel", "Status")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{tSafe("hr.advances.allStatuses", "Every status")}</SelectItem>
            {ADVANCE_STATUSES.map((value) => (
              <SelectItem key={value} value={value}>
                {advanceStatus(value)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {loading && list ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" aria-hidden /> : null}
        <div className="flex gap-2 sm:ml-auto">
          <Button type="button" variant="outline" size="sm" disabled={rows.length === 0} onClick={exportCsv}>
            <Download className="mr-1.5 h-4 w-4" />
            {tSafe("hr.advances.exportCsv", "Export CSV")}
          </Button>
          {list?.canCreate && options ? (
            <Button type="button" size="sm" onClick={() => setGiving(true)} data-testid="advance-give">
              <Plus className="mr-1.5 h-4 w-4" />
              {tSafe("hr.advances.give", "Give an advance")}
            </Button>
          ) : null}
        </div>
      </div>

      {list ? (
        <StatStrip>
          <StatStripCell label={tSafe("hr.advances.amount", "Given")} value={money(list.totals.given)} />
          <StatStripCell label={tSafe("hr.advances.recovered", "Taken back")} value={money(list.totals.recovered)} />
          <StatStripCell label={tSafe("hr.advances.writtenOff", "Written off")} value={money(list.totals.writtenOff)} />
          <StatStripCell
            label={tSafe("hr.advances.balance", "Still owed")}
            value={money(list.totals.balance)}
            hint={tSafe("hr.advances.openCount", "{count} being taken back", { count: list.totals.open })}
            strong
          />
        </StatStrip>
      ) : (
        <StatStripSkeleton items={4} />
      )}

      <div data-testid="advance-list">
        <DataTable
          data={rows}
          columns={columns}
          keyField="id"
          isLoading={!list}
          toolbarLayout={header.toolbarLayout}
          appearance={header.appearance}
          onRowClick={(advance) => setOpened(advance.id)}
          emptyMessage={tSafe(
            "hr.advances.empty",
            "No advances yet. Money given to an employee ahead of pay goes here, and the pay runs take it back.",
          )}
        />
        {list?.truncated ? (
          <p className="text-muted-foreground px-1 pt-2 text-xs">
            {tSafe("hr.advances.truncated", "Only the latest {count} are shown: choose a shorter period to see the rest.", { count: list.items.length })}
          </p>
        ) : null}
      </div>

      <Dialog open={openedAdvance !== null} onOpenChange={(open) => (open ? null : setOpened(null))}>
        <DialogContent className="sm:max-w-2xl">
          {openedAdvance ? (
            <AdvanceDetail
              advance={openedAdvance}
              onRepay={() => {
                setOpened(null);
                setRepaying(openedAdvance);
              }}
              onWriteOff={() => {
                setOpened(null);
                setWritingOff(openedAdvance);
              }}
              onReverse={() => {
                setOpened(null);
                setReversing({ kind: "advance", advance: openedAdvance });
              }}
              onReverseRecovery={(recovery) => {
                setOpened(null);
                setReversing({ kind: "recovery", advance: openedAdvance, recovery });
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      {options ? <GiveAdvanceDialog open={giving} onOpenChange={setGiving} options={options} onDone={refresh} /> : null}
      {options && repaying ? (
        <RepayDialog advance={repaying} options={options} onOpenChange={(open) => (open ? null : setRepaying(null))} onDone={refresh} />
      ) : null}
      {options && writingOff ? (
        <WriteOffDialog advance={writingOff} options={options} onOpenChange={(open) => (open ? null : setWritingOff(null))} onDone={refresh} />
      ) : null}
      <ReverseReasonDialog
        open={reversing !== null}
        onOpenChange={(open) => (open ? null : setReversing(null))}
        title={
          reversing?.kind === "recovery"
            ? tSafe("hr.advances.reverseRecoveryTitle", "Reverse {what} {seq} of {number}?", {
                what: reversing.recovery.source === "cash" ? tSafe("hr.advances.repayment", "Repayment") : tSafe("hr.advances.writeOff", "Write-off"),
                seq: reversing.recovery.seq,
                number: reversing.advance.number,
              })
            : tSafe("hr.advances.reverseTitle", "Reverse {number}?", { number: reversing?.advance.number ?? "" })
        }
        description={
          reversing?.kind === "recovery"
            ? tSafe("hr.advances.reverseRecoveryBody", "Its journal is undone by a mirror one, dated now, and the amount is owed again.")
            : tSafe("hr.advances.reverseBody", "Its journal is undone by a mirror one, dated now. The advance stays, marked reversed; give it again if it was only wrong.")
        }
        confirmLabel={tSafe("hr.advances.reverseConfirm", "Reverse")}
        onConfirm={reverse}
      />
      {!hasPermission(permissions, "hr.run_payroll") ? (
        <p className="text-muted-foreground text-xs">{tSafe("hr.advances.viewOnly", "You can see advances; giving or taking them back needs the Run payroll permission.")}</p>
      ) : null}
    </div>
  );
}

function AdvanceDetail({
  advance,
  onRepay,
  onWriteOff,
  onReverse,
  onReverseRecovery,
}: {
  advance: AdvanceView;
  onRepay: () => void;
  onWriteOff: () => void;
  onReverse: () => void;
  onReverseRecovery: (recovery: AdvanceRecoveryView) => void;
}) {
  const { tSafe, advanceStatus, recovery: recoveryLabel, account } = usePayLabels();
  const money = useMoney();
  const sourceLabel = (recovery: AdvanceRecoveryView) =>
    recovery.source === "pay_run"
      ? tSafe("hr.advances.fromPayRun", "Taken from a pay run")
      : recovery.source === "cash"
        ? tSafe("hr.advances.repaidInCash", "Paid back")
        : tSafe("hr.advances.writeOff", "Write-off");
  return (
    <div className="space-y-4" data-testid={`advance-detail-${advance.number}`}>
      <DialogHeader>
        <DialogTitle>{advance.employee.name}</DialogTitle>
        <DialogDescription>{[advance.number, advance.employee.code, advance.day, advanceStatus(advance.status)].join(" · ")}</DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 text-sm sm:grid-cols-3">
        <Fact label={tSafe("hr.advances.amount", "Given")} value={money(advance.amount)} />
        <Fact label={tSafe("hr.advances.balance", "Still owed")} value={advance.status === "reversed" ? "—" : money(advance.balance)} />
        <Fact label={tSafe("hr.advances.paidFrom", "Paid from")} value={account(advance.account)} />
        <Fact
          label={tSafe("hr.advances.recoveryLabel", "How it is taken back")}
          value={
            advance.recovery === "per_run" && advance.perRunAmount !== null
              ? tSafe("hr.advances.perRunEach", "{amount} each pay run", { amount: money(advance.perRunAmount) })
              : recoveryLabel(advance.recovery)
          }
        />
        <Fact label={tSafe("hr.advances.givenBy", "Given by")} value={advance.createdBy ?? "—"} />
        {advance.note ? <Fact label={tSafe("hr.advances.note", "Note")} value={advance.note} wide /> : null}
        {advance.status === "reversed" ? (
          <p className="text-xs text-rose-700 sm:col-span-3 dark:text-rose-300">
            {tSafe("hr.advances.reversedBy", "Reversed by {name}: {reason}", { name: advance.reversedBy ?? "—", reason: advance.reversalReason ?? "" })}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {advance.can.repay ? (
          <Button type="button" size="sm" onClick={onRepay} data-testid={`advance-repay-${advance.number}`}>
            <Wallet className="mr-1.5 h-4 w-4" />
            {tSafe("hr.advances.repay", "Paid back in cash")}
          </Button>
        ) : null}
        {advance.can.writeOff ? (
          <Button type="button" size="sm" variant="outline" onClick={onWriteOff}>
            <XCircle className="mr-1.5 h-4 w-4" />
            {tSafe("hr.advances.writeOffAction", "Write off")}
          </Button>
        ) : null}
        {advance.can.reverse ? (
          <Button type="button" size="sm" variant="outline" onClick={onReverse}>
            <Undo2 className="mr-1.5 h-4 w-4" />
            {tSafe("hr.advances.reverseAction", "Reverse advance")}
          </Button>
        ) : null}
      </div>
      <div>
        <p className="text-muted-foreground mb-1 text-xs font-medium uppercase">{tSafe("hr.advances.recoveries", "Taken back")}</p>
        {advance.recoveries.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tSafe("hr.advances.noRecoveries", "Nothing taken back yet.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.advances.date", "Date")}</TableHead>
                <TableHead className="hidden sm:table-cell">{tSafe("hr.advances.how", "How")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.advances.amountColumn", "Amount")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {advance.recoveries.map((recovery) => {
                const reversed = recovery.status === "reversed";
                return (
                  <TableRow key={recovery.id}>
                    <TableCell className="align-top whitespace-normal">
                      <span className={cn("tabular-nums", reversed && "text-muted-foreground line-through")}>
                        #{recovery.seq} · {recovery.day}
                      </span>
                      {reversed ? (
                        <>
                          <Badge variant="outline" className={cn("ml-1.5", MUTED_BADGE)}>
                            {tSafe("hr.advances.status.reversed", "Reversed")}
                          </Badge>
                          <p className="text-xs text-rose-700 dark:text-rose-300">
                            {tSafe("hr.advances.reversedBy", "Reversed by {name}: {reason}", { name: recovery.reversedBy ?? "—", reason: recovery.reversalReason ?? "" })}
                          </p>
                        </>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden align-top whitespace-normal sm:table-cell">
                      {sourceLabel(recovery)}
                      {recovery.account ? <span className="text-muted-foreground block text-xs">{account(recovery.account)}</span> : null}
                    </TableCell>
                    <TableCell className={cn("text-right align-top tabular-nums", reversed && "text-muted-foreground line-through")}>{money(recovery.amount)}</TableCell>
                    <TableCell className="align-top">
                      {recovery.can.reverse ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => onReverseRecovery(recovery)}
                          aria-label={tSafe("hr.advances.reverseRecovery", "Reverse {seq}", { seq: recovery.seq })}
                          title={tSafe("hr.advances.reverseRecovery", "Reverse {seq}", { seq: recovery.seq })}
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
        )}
      </div>
    </div>
  );
}

/** A form dialog that cannot be closed while it saves. */
function FormDialog({ open, onOpenChange, saving, testId, children }: { open: boolean; onOpenChange: (open: boolean) => void; saving: boolean; testId: string; children: ReactNode }) {
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid={testId}>
        {children}
      </DialogContent>
    </Dialog>
  );
}

function ClosedNote({ day, closedThrough }: { day: string; closedThrough: string | null }) {
  const { tSafe } = usePayLabels();
  if (!closedThrough || !day || day > closedThrough) return null;
  return <p className="text-destructive text-xs">{tSafe("hr.advances.closedPeriod", "The books are closed through {day}: choose a later date.", { day: closedThrough })}</p>;
}

/** "Give an advance": who, how much, from which account, and how it comes back. */
function GiveAdvanceDialog({ open, onOpenChange, options, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; options: AdvanceFormOptions; onDone: () => void }) {
  const [saving, setSaving] = useState(false);
  return (
    <FormDialog open={open} onOpenChange={onOpenChange} saving={saving} testId="advance-give-dialog">
      {open ? <GiveAdvanceForm options={options} saving={saving} setSaving={setSaving} onClose={() => onOpenChange(false)} onDone={onDone} /> : null}
    </FormDialog>
  );
}

function GiveAdvanceForm({
  options,
  saving,
  setSaving,
  onClose,
  onDone,
}: {
  options: AdvanceFormOptions;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
  onDone: () => void;
}) {
  const { t, tSafe, recovery: recoveryLabel, account } = usePayLabels();
  const money = useMoney();
  const guardedPost = useCashGuardedPost();
  const transit = options.moneyAccounts.find((entry) => entry.systemKey === "cash_in_transit");
  const [employeeId, setEmployeeId] = useState(options.employees[0]?.id ?? "");
  const [amount, setAmount] = useState(0);
  const [day, setDay] = useState(options.today);
  const [accountId, setAccountId] = useState(options.moneyAccounts.find((entry) => entry.subtype === "cash")?.id ?? options.moneyAccounts[0]?.id ?? "");
  const [recovery, setRecovery] = useState<AdvanceRecoveryMode>("next_run");
  const [perRunAmount, setPerRunAmount] = useState(0);
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(() => `advance-${generateId()}`);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const perRunBad = recovery === "per_run" && !(perRunAmount > 0 && perRunAmount <= amount);
  const ready = Boolean(employeeId) && amount > 0 && Boolean(accountId) && Boolean(day) && !inClosed && !perRunBad;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const result = await guardedPost(
        (key, allowOverdraw) =>
          apiClient.post<{ advance: AdvanceView }>(
            "/api/hr/advances",
            {
              employeeId,
              amount,
              day: day && day !== options.today ? day : null,
              accountId,
              recovery,
              perRunAmount: recovery === "per_run" ? perRunAmount : null,
              note: note.trim() || null,
              ...(allowOverdraw ? { allowOverdraw: true } : {}),
            },
            { headers: { "Idempotency-Key": key } },
          ),
        { key: requestKey, renewKey: setRequestKey, onRefused: (message) => toast.error(message) },
      );
      setSaving(false);
      if (!result) return;
      toast.success(tSafe("hr.advances.given", "{number} was given to {name}", { number: result.advance.number, name: result.advance.employee.name }));
      onClose();
      onDone();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`advance-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.advances.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{tSafe("hr.advances.give", "Give an advance")}</DialogTitle>
        <DialogDescription>
          {tSafe(
            "hr.advances.giveHint",
            "Money given ahead of pay. It is owed by the employee until a pay run takes it back, they pay it back, or it is written off.",
          )}
        </DialogDescription>
      </DialogHeader>
      {options.employees.length === 0 ? (
        <p className="text-muted-foreground text-sm">{tSafe("hr.advances.noEmployees", "There is no employee you can give an advance to.")}</p>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="advance-employee" required>{tSafe("hr.advances.employee", "Employee")}</Label>
            <Select value={employeeId} onValueChange={setEmployeeId} disabled={saving}>
              <SelectTrigger id="advance-employee">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.employees.map((employee) => (
                  <SelectItem key={employee.id} value={employee.id}>
                    {employee.name} · {employee.code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="advance-amount" required>{tSafe("hr.advances.amountColumn", "Amount")}</Label>
            <NumberInput id="advance-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="advance-day" required>{tSafe("hr.advances.date", "Date")}</Label>
            <DateField id="advance-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(options.today)} invalid={inClosed} yearPicker />
            <ClosedNote day={day} closedThrough={options.closedThrough} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="advance-account" required>{tSafe("hr.advances.paidFrom", "Paid from")}</Label>
            <Select value={accountId} onValueChange={setAccountId} disabled={saving}>
              <SelectTrigger id="advance-account">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.moneyAccounts.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {account(entry)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {transit ? (
              <p className="text-muted-foreground text-xs">
                {tSafe("hr.advances.transitHint", "Paid out of a till drawer? The till's cash out already moved it to {account}: choose that here.", {
                  account: account(transit),
                })}
              </p>
            ) : null}
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="advance-recovery">{tSafe("hr.advances.recoveryLabel", "How it is taken back")}</Label>
            <Select value={recovery} onValueChange={(value) => setRecovery(value as AdvanceRecoveryMode)} disabled={saving}>
              <SelectTrigger id="advance-recovery">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {ADVANCE_RECOVERY_MODES.map((mode) => (
                  <SelectItem key={mode} value={mode}>
                    {recoveryLabel(mode)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-muted-foreground text-xs">
              {tSafe("hr.advances.recoveryHint", "A pay run never takes someone's pay below zero: what it cannot take, the next one does.")}
            </p>
          </div>
          {recovery === "per_run" ? (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="advance-per-run">{tSafe("hr.advances.perRun", "Each pay run takes back")}</Label>
              <NumberInput
                id="advance-per-run"
                inputMode="decimal"
                value={perRunAmount}
                min={0}
                step={0.01}
                whenEmpty={0}
                disabled={saving}
                onValueChange={(next) => setPerRunAmount(next ?? 0)}
              />
              {perRunBad && perRunAmount > amount ? <p className="text-destructive text-xs">{tSafe("hr.advances.perRunTooMuch", "More than the advance itself")}</p> : null}
            </div>
          ) : null}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="advance-note">{tSafe("hr.advances.note", "Note")}</Label>
            <Textarea id="advance-note" rows={2} maxLength={1000} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
          </div>
        </div>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={saving || !ready}>
          {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : <HandCoins className="mr-1.5 h-4 w-4" />}
          {amount > 0 ? tSafe("hr.advances.giveAmount", "Give {amount}", { amount: money(amount) }) : tSafe("hr.advances.give", "Give an advance")}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** "Paid back in cash": how much came back, when, and into which account. */
function RepayDialog({ advance, options, onOpenChange, onDone }: { advance: AdvanceView; options: AdvanceFormOptions; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const { t, tSafe, account } = usePayLabels();
  const money = useMoney();
  const accounts = options.moneyAccounts.filter((entry) => entry.systemKey !== "cash_in_transit");
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState(advance.balance);
  const [day, setDay] = useState(options.today);
  const [accountId, setAccountId] = useState(accounts.find((entry) => entry.subtype === "cash")?.id ?? accounts[0]?.id ?? "");
  const [requestKey, setRequestKey] = useState(() => `advance-repay-${generateId()}`);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const tooMuch = amount > advance.balance + 1e-9;
  const beforeAdvance = day < advance.day;
  const ready = amount > 0 && !tooMuch && !beforeAdvance && !inClosed && Boolean(accountId);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      await apiClient.post<{ advance: AdvanceView }>(
        `/api/hr/advances/${advance.id}/repay`,
        { amount, day: day !== options.today ? day : null, accountId },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("hr.advances.repaid", "Repayment recorded on {number}", { number: advance.number }));
      setSaving(false);
      onOpenChange(false);
      onDone();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`advance-repay-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.advances.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={onOpenChange} saving={saving} testId="advance-repay-dialog">
      <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.advances.repayTitle", "{name} paid back part of {number}", { name: advance.employee.name, number: advance.number })}</DialogTitle>
          <DialogDescription>{tSafe("hr.advances.repayHint", "{balance} is still owed. The money goes into a cash or bank account.", { balance: money(advance.balance) })}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="repay-amount" required>{tSafe("hr.advances.amountColumn", "Amount")}</Label>
            <NumberInput id="repay-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
            {tooMuch ? <p className="text-destructive text-xs">{tSafe("hr.advances.tooMuch", "Only {balance} is still owed", { balance: money(advance.balance) })}</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="repay-day">{tSafe("hr.advances.date", "Date")}</Label>
            <DateField
              id="repay-day"
              value={day}
              onChange={setDay}
              disabled={saving}
              disableAfter={dayToDate(options.today)}
              disableBefore={dayToDate(advance.day)}
              invalid={inClosed || beforeAdvance}
              yearPicker
            />
            <ClosedNote day={day} closedThrough={options.closedThrough} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="repay-account" required>{tSafe("hr.advances.paidInto", "Paid into")}</Label>
            <Select value={accountId} onValueChange={setAccountId} disabled={saving}>
              <SelectTrigger id="repay-account">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {accounts.map((entry) => (
                  <SelectItem key={entry.id} value={entry.id}>
                    {account(entry)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={saving || !ready}>
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.advances.recordAmount", "Record {amount}", { amount: money(amount) })}
          </Button>
        </DialogFooter>
      </form>
    </FormDialog>
  );
}

/** "Write off": what is given up (all that is left by default), and why. */
function WriteOffDialog({ advance, options, onOpenChange, onDone }: { advance: AdvanceView; options: AdvanceFormOptions; onOpenChange: (open: boolean) => void; onDone: () => void }) {
  const { t, tSafe } = usePayLabels();
  const money = useMoney();
  const [saving, setSaving] = useState(false);
  const [amount, setAmount] = useState(advance.balance);
  const [reason, setReason] = useState("");
  const [requestKey, setRequestKey] = useState(() => `advance-write-off-${generateId()}`);
  const tooMuch = amount > advance.balance + 1e-9;
  const inClosed = Boolean(options.closedThrough && options.today <= options.closedThrough);
  const ready = amount > 0 && !tooMuch && reason.trim().length > 0 && !inClosed;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      await apiClient.post<{ advance: AdvanceView }>(
        `/api/hr/advances/${advance.id}/write-off`,
        { amount: Math.abs(amount - advance.balance) < 1e-9 ? null : amount, reason: reason.trim() },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("hr.advances.writtenOffDone", "{amount} of {number} was written off", { amount: money(amount), number: advance.number }));
      setSaving(false);
      onOpenChange(false);
      onDone();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`advance-write-off-${generateId()}`);
      toast.error(describeApiError(error, tSafe("hr.advances.saveFailed", "It was not saved")));
      setSaving(false);
    }
  };

  return (
    <FormDialog open onOpenChange={onOpenChange} saving={saving} testId="advance-write-off-dialog">
      <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.advances.writeOffTitle", "Write off {number}?", { number: advance.number })}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.advances.writeOffHint", "What {name} will not pay back becomes a cost (Bad debts). {balance} is still owed.", {
              name: advance.employee.name,
              balance: money(advance.balance),
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1.5">
            <Label htmlFor="write-off-amount" required>{tSafe("hr.advances.amountColumn", "Amount")}</Label>
            <NumberInput id="write-off-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
            {tooMuch ? <p className="text-destructive text-xs">{tSafe("hr.advances.tooMuch", "Only {balance} is still owed", { balance: money(advance.balance) })}</p> : null}
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="write-off-reason" required>{tSafe("hr.advances.reason", "Why")}</Label>
            <Textarea id="write-off-reason" rows={2} maxLength={500} value={reason} disabled={saving} onChange={(event) => setReason(event.target.value)} />
          </div>
          <ClosedNote day={options.today} closedThrough={options.closedThrough} />
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" variant="destructive" disabled={saving || !ready}>
            {saving ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.advances.writeOffAmount", "Write off {amount}", { amount: money(amount) })}
          </Button>
        </DialogFooter>
      </form>
    </FormDialog>
  );
}
