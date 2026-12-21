"use client";

import { useState, type FormEvent } from "react";
import { Download } from "@/components/icons/i/download";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Plus } from "@/components/icons/i/plus";
import { Undo2 } from "@/components/icons/i/undo-2";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { TableFrame } from "@/components/common/table-frame";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Fact, useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { dayToDate, downloadCsv, useCashGuardedPost } from "@/components/accounting/owner-loans-shared";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import type { LoanList, LoanRepaymentView, LoanView, OwnerLoansFormOptions } from "@/lib/accounting/owner-loans";
import { cn } from "@/lib/utils";


type Reversing = { kind: "loan"; loan: LoanView } | { kind: "repayment"; loan: LoanView; repayment: LoanRepaymentView };

function matches(search: string, ...values: Array<string | null | undefined>): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return values.some((value) => value?.toLowerCase().includes(needle));
}

/**
 * The Loans tab (Money review gap 16): each loan the business received, what
 * it lent, the principal and interest repaid, what is left, and its
 * repayments (a row opens them in a dialog). A repayment never takes more
 * principal than is left; a loan is reversed once every repayment on it is.
 */
export function LoansPanel({ list, options, search, focusLoanId }: { list: LoanList; options: OwnerLoansFormOptions; search: string; focusLoanId: string | null }) {
  const { tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  // The loan open in its dialog: the one a link pointed at, else none.
  const [opened, setOpened] = useState<string | null>(focusLoanId);
  const [repaying, setRepaying] = useState<LoanView | null>(null);
  const [repayOpen, setRepayOpen] = useState(false);
  const [reversing, setReversing] = useState<Reversing | null>(null);
  const [reverseOpen, setReverseOpen] = useState(false);
  const rows = list.items.filter((row) => matches(search, row.number, row.lenderName, row.reference, row.note));

  const stateLabel = (loan: LoanView) =>
    loan.state === "open"
      ? tSafe("accounting.ownerLoans.stateOpen", "Being repaid")
      : loan.state === "repaid"
        ? tSafe("accounting.ownerLoans.stateRepaid", "Repaid")
        : tSafe("banking.status.reversed", "Reversed");
  const openedLoan = list.items.find((loan) => loan.id === opened) ?? null;

  const reverse = async (reason: string, requestKey: string) => {
    if (!reversing) return false;
    const url =
      reversing.kind === "loan"
        ? `/api/accounting/loans/${reversing.loan.id}/reverse`
        : `/api/accounting/loans/${reversing.loan.id}/repayments/${reversing.repayment.id}/reverse`;
    try {
      await apiClient.post<{ loan: LoanView }>(url, { reason }, { headers: { "Idempotency-Key": requestKey } });
      toast.success(
        reversing.kind === "loan"
          ? tSafe("accounting.ownerLoans.reversed", "{number} was reversed", { number: reversing.loan.number })
          : tSafe("accounting.ownerLoans.repaymentReversed", "Repayment {seq} of {number} was reversed", { seq: reversing.repayment.seq, number: reversing.loan.number }),
      );
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.ownerLoans.reverseFailed", "It was not reversed")));
      return false;
    }
  };

  const exportCsv = () =>
    downloadCsv(
      "loans.csv",
      [
        tSafe("accounting.ownerLoans.number", "Number"),
        tSafe("accounting.ownerLoans.date", "Date"),
        tSafe("accounting.ownerLoans.lender", "Lender"),
        tSafe("accounting.ownerLoans.interestRate", "Interest rate (% a year)"),
        tSafe("accounting.ownerLoans.borrowed", "Borrowed"),
        tSafe("accounting.ownerLoans.repaid", "Principal repaid"),
        tSafe("accounting.ownerLoans.interestPaid", "Interest paid"),
        tSafe("accounting.ownerLoans.balance", "Left to repay"),
        tSafe("accounting.ownerLoans.branch", "Branch"),
        tSafe("accounting.ownerLoans.status", "Status"),
      ],
      rows.map((row) => [
        row.number,
        row.day,
        row.lenderName,
        row.interestRate ?? "",
        row.amount,
        row.repaidPrincipal,
        row.interestPaid,
        row.balance,
        row.location?.name ?? tSafe("accounting.ownerLoans.wholeBusiness", "The whole business"),
        stateLabel(row),
      ]),
    );

  // The loans as every list is drawn (2026-10-27); a row opens the loan and its repayments.
  const header = buildAdminCommerceTableHeader({ title: tSafe("accounting.ownerLoans.tabLoans", "Loans") });
  const columns: DataTableColumn<LoanView>[] = [
    {
      id: "loan",
      header: tSafe("accounting.ownerLoans.loan", "Loan"),
      cell: (loan) => (
        <div data-testid={`loan-${loan.number}`}>
          <span className={cn("font-medium", loan.status === "reversed" && "text-muted-foreground line-through")}>{loan.lenderName}</span>
          <span className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            <span className="font-mono">{loan.number}</span>
            <span className="tabular-nums">· {loan.day}</span>
            {loan.interestRate !== null ? <span>· {tSafe("accounting.ownerLoans.ratePerYear", "{rate}% a year", { rate: loan.interestRate })}</span> : null}
            <Badge variant={loan.state === "open" ? "info" : loan.state === "repaid" ? "success" : "danger"} dot>
              {stateLabel(loan)}
            </Badge>
          </span>
        </div>
      ),
    },
    {
      id: "borrowed",
      header: tSafe("accounting.ownerLoans.borrowed", "Borrowed"),
      cell: (loan) => <span className={cn(loan.status === "reversed" && "text-muted-foreground line-through")}>{money(loan.amount)}</span>,
      className: "text-end tabular-nums",
      headerClassName: "text-end",
    },
    {
      id: "repaid",
      header: tSafe("accounting.ownerLoans.repaid", "Principal repaid"),
      cell: (loan) => money(loan.repaidPrincipal),
      className: "hidden text-end tabular-nums md:table-cell",
      headerClassName: "hidden text-end md:table-cell",
    },
    {
      id: "interest",
      header: tSafe("accounting.ownerLoans.interestPaid", "Interest paid"),
      cell: (loan) => money(loan.interestPaid),
      className: "hidden text-end tabular-nums lg:table-cell",
      headerClassName: "hidden text-end lg:table-cell",
    },
    {
      id: "balance",
      header: tSafe("accounting.ownerLoans.balance", "Left to repay"),
      cell: (loan) => <span className="font-medium">{loan.status === "reversed" ? "—" : money(loan.balance)}</span>,
      className: "text-end tabular-nums",
      headerClassName: "text-end",
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <StatStrip className="min-w-0 flex-1">
          <StatStripCell label={tSafe("accounting.ownerLoans.borrowed", "Borrowed")} value={money(list.totals.borrowed)} />
          <StatStripCell label={tSafe("accounting.ownerLoans.repaid", "Principal repaid")} value={money(list.totals.repaid)} />
          <StatStripCell label={tSafe("accounting.ownerLoans.interestPaid", "Interest paid")} value={money(list.totals.interest)} />
          <StatStripCell label={tSafe("accounting.ownerLoans.balance", "Left to repay")} value={money(list.totals.balance)} strong />
        </StatStrip>
        <Button type="button" variant="secondary" size="sm" disabled={rows.length === 0} onClick={exportCsv}>
          <Download className="me-1.5 h-4 w-4" />
          {tSafe("accounting.ownerLoans.exportCsv", "Export CSV")}
        </Button>
      </div>

      <div data-testid="loan-list">
        <DataTable
          data={rows}
          columns={columns}
          keyField="id"
          toolbarLayout={header.toolbarLayout}
          appearance={header.appearance}
          onRowClick={(loan) => setOpened(loan.id)}
          emptyMessage={tSafe("accounting.ownerLoans.loansEmpty", "No loans yet: money the business borrowed from a bank, a person or a partner goes here, with each repayment.")}
        />
        {list.truncated ? (
          <p className="px-1 pt-2 text-xs text-muted-foreground">
            {tSafe("accounting.ownerLoans.truncated", "Only the latest {count} are shown: choose a shorter period to see the rest.", { count: list.items.length })}
          </p>
        ) : null}
      </div>

      <Dialog open={openedLoan !== null} onOpenChange={(open) => (open ? null : setOpened(null))}>
        <DialogContent className="sm:max-w-2xl">
          {openedLoan ? (
            <>
              <DialogHeader>
                <DialogTitle>{openedLoan.lenderName}</DialogTitle>
                <DialogDescription>
                  {[openedLoan.number, openedLoan.day, stateLabel(openedLoan)].join(" · ")}
                </DialogDescription>
              </DialogHeader>
              <LoanDetail
                loan={openedLoan}
                accountLabel={(account) => `${account.code} ${accountName(account)}`}
                onRepay={() => {
                  setOpened(null);
                  setRepaying(openedLoan);
                  setRepayOpen(true);
                }}
                onReverseLoan={() => {
                  setOpened(null);
                  setReversing({ kind: "loan", loan: openedLoan });
                  setReverseOpen(true);
                }}
                onReverseRepayment={(repayment) => {
                  setOpened(null);
                  setReversing({ kind: "repayment", loan: openedLoan, repayment });
                  setReverseOpen(true);
                }}
              />
            </>
          ) : null}
        </DialogContent>
      </Dialog>

      {repaying ? <RepaymentDialog open={repayOpen} onOpenChange={setRepayOpen} loan={repaying} options={options} /> : null}
      <ReverseReasonDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title={
          reversing?.kind === "repayment"
            ? tSafe("accounting.ownerLoans.reverseRepaymentTitle", "Reverse repayment {seq} of {number}?", { seq: reversing.repayment.seq, number: reversing.loan.number })
            : tSafe("accounting.ownerLoans.reverseTitle", "Reverse {number}?", { number: reversing?.loan.number ?? "" })
        }
        description={
          reversing?.kind === "repayment"
            ? tSafe("accounting.ownerLoans.reverseRepaymentBody", "Its journal is undone by a mirror one, dated now, and what it repaid is owed again. The repayment stays, marked reversed.")
            : tSafe("accounting.ownerLoans.reverseLoanBody", "Its journal is undone by a mirror one, dated now. The loan stays, marked reversed; enter it again if it was only wrong.")
        }
        confirmLabel={tSafe("accounting.ownerLoans.reverseConfirm", "Reverse")}
        onConfirm={reverse}
      />
    </div>
  );
}

function LoanDetail({
  loan,
  accountLabel,
  onRepay,
  onReverseLoan,
  onReverseRepayment,
}: {
  loan: LoanView;
  accountLabel: (account: LoanView["account"]) => string;
  onRepay: () => void;
  onReverseLoan: () => void;
  onReverseRepayment: (repayment: LoanRepaymentView) => void;
}) {
  const { tSafe } = useAccountingLabels();
  const money = useMoney();
  return (
    <div className="space-y-3" data-testid={`loan-detail-${loan.number}`}>
      <div className="grid gap-3 text-sm sm:grid-cols-3">
        <Fact label={tSafe("accounting.ownerLoans.landedIn", "Into which cash or bank account")} value={accountLabel(loan.account)} />
        <Fact label={tSafe("accounting.ownerLoans.branch", "Branch")} value={loan.location?.name ?? tSafe("accounting.ownerLoans.wholeBusiness", "The whole business")} />
        <Fact label={tSafe("accounting.ownerLoans.reference", "Reference")} value={loan.reference ?? "—"} />
        {loan.note ? <Fact label={tSafe("accounting.ownerLoans.note", "Note")} value={loan.note} wide /> : null}
        {loan.status === "reversed" ? (
          <p className="text-xs text-status-danger-ink sm:col-span-3">
            {tSafe("banking.transfers.reversedBy", "Reversed by {name}: {reason}", { name: loan.reversedBy ?? "—", reason: loan.reversalReason ?? "" })}
          </p>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        {loan.can.repay ? (
          <Button type="button" size="sm" onClick={onRepay} data-testid={`loan-repay-${loan.number}`}>
            <Plus className="me-1.5 h-4 w-4" />
            {tSafe("accounting.ownerLoans.recordRepayment", "Record a repayment")}
          </Button>
        ) : null}
        {loan.can.reverse ? (
          <Button type="button" size="sm" variant="secondary" onClick={onReverseLoan}>
            <Undo2 className="me-1.5 h-4 w-4" />
            {tSafe("accounting.ownerLoans.reverseLoan", "Reverse loan")}
          </Button>
        ) : null}
      </div>
      <div>
        <p className="mb-1 text-xs font-medium uppercase text-muted-foreground">{tSafe("accounting.ownerLoans.repayments", "Repayments")}</p>
        {loan.repayments.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tSafe("accounting.ownerLoans.noRepayments", "Nothing repaid yet.")}</p>
        ) : (
          <TableFrame>
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("accounting.ownerLoans.date", "Date")}</TableHead>
                <TableHead className="hidden sm:table-cell">{tSafe("accounting.ownerLoans.paidFrom", "From which cash or bank account")}</TableHead>
                <TableHead className="text-end">{tSafe("accounting.ownerLoans.principal", "Principal")}</TableHead>
                <TableHead className="text-end">{tSafe("accounting.ownerLoans.interest", "Interest")}</TableHead>
                <TableHead className="w-[1%]">
                  <span className="sr-only">{tSafe("common.actions", "Actions")}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {loan.repayments.map((repayment) => {
                const reversed = repayment.status === "reversed";
                return (
                  <TableRow key={repayment.id}>
                    <TableCell className="whitespace-normal align-top">
                      <span className={cn("tabular-nums", reversed && "text-muted-foreground line-through")}>
                        #{repayment.seq} · {repayment.day}
                      </span>
                      {reversed ? (
                        <StatusBadge domain="receipt" state="reversed" className="ms-1.5" label={tSafe("banking.status.reversed", "Reversed")} />
                      ) : null}
                      {repayment.reference || repayment.note ? (
                        <p className="text-xs text-muted-foreground">{[repayment.reference, repayment.note].filter(Boolean).join(" · ")}</p>
                      ) : null}
                      {reversed ? (
                        <p className="text-xs text-status-danger-ink">
                          {tSafe("banking.transfers.reversedBy", "Reversed by {name}: {reason}", { name: repayment.reversedBy ?? "—", reason: repayment.reversalReason ?? "" })}
                        </p>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden whitespace-normal align-top sm:table-cell">{accountLabel(repayment.account)}</TableCell>
                    <TableCell className={cn("text-end align-top tabular-nums", reversed && "text-muted-foreground line-through")}>{money(repayment.principal)}</TableCell>
                    <TableCell className={cn("text-end align-top tabular-nums", reversed && "text-muted-foreground line-through")}>{money(repayment.interest)}</TableCell>
                    <TableCell className="align-top">
                      {repayment.can.reverse ? (
                        <Button
                          variant="ghost"
                          size="icon"
                          onClick={() => onReverseRepayment(repayment)}
                          aria-label={tSafe("accounting.ownerLoans.reverseRepayment", "Reverse repayment {seq}", { seq: repayment.seq })}
                          title={tSafe("accounting.ownerLoans.reverseRepayment", "Reverse repayment {seq}", { seq: repayment.seq })}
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

/** "Record a loan": the lender, what was lent, the account it landed in, the yearly rate for the record. */
export function LoanDialog({ open, onOpenChange, options }: { open: boolean; onOpenChange: (open: boolean) => void; options: OwnerLoansFormOptions }) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="loan-dialog">
        <LoanForm options={options} saving={saving} setSaving={setSaving} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function LoanForm({ options, saving, setSaving, onClose }: { options: OwnerLoansFormOptions; saving: boolean; setSaving: (saving: boolean) => void; onClose: () => void }) {
  const { t, tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const [lenderName, setLenderName] = useState("");
  const [amount, setAmount] = useState(0);
  const [day, setDay] = useState(options.today);
  const [accountId, setAccountId] = useState(options.moneyAccounts.find((account) => account.subtype === "bank")?.id ?? options.moneyAccounts[0]?.id ?? "");
  const [locationId, setLocationId] = useState(options.branchRequired ? (options.branches[0]?.id ?? "") : "");
  const [interestRate, setInterestRate] = useState<number | undefined>(undefined);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(() => `loan-${generateId()}`);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const ready = lenderName.trim().length > 0 && amount > 0 && Boolean(accountId) && Boolean(day) && !inClosed && (!options.branchRequired || Boolean(locationId));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const { loan } = await apiClient.post<{ loan: LoanView }>(
        "/api/accounting/loans",
        {
          lenderName: lenderName.trim(),
          amount,
          day: day && day !== options.today ? day : null,
          accountId,
          locationId: locationId || null,
          interestRate: interestRate ?? null,
          reference: reference.trim() || null,
          note: note.trim() || null,
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("accounting.ownerLoans.recorded", "{number} was recorded", { number: loan.number }));
      setSaving(false);
      onClose();
      router.refresh();
    } catch (error) {
      if (isKeptRefusal(error)) setRequestKey(`loan-${generateId()}`);
      toast.error(describeApiError(error, tSafe("accounting.ownerLoans.recordFailed", "It was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{tSafe("accounting.ownerLoans.newLoan", "Record a loan")}</DialogTitle>
        <DialogDescription>
          {tSafe("accounting.ownerLoans.loanHint", "Money the business borrowed. It is owed until repaid: it is not income. Record each repayment against it later.")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="loan-lender" required>{tSafe("accounting.ownerLoans.lender", "Lender")}</Label>
          <Input
            id="loan-lender"
            value={lenderName}
            maxLength={120}
            disabled={saving}
            placeholder={tSafe("accounting.ownerLoans.lenderPlaceholder", "A bank, a person, a partner…")}
            onChange={(event) => setLenderName(event.target.value)}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="loan-amount" required>{tSafe("accounting.ownerLoans.amount", "Amount")}</Label>
          <NumberInput id="loan-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="loan-day">{tSafe("accounting.ownerLoans.date", "Date")}</Label>
          <DateField id="loan-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(options.today)} invalid={inClosed} yearPicker />
          {inClosed ? (
            <p className="text-xs text-destructive">
              {tSafe("accounting.manual.closedPeriod", "The books are closed through {day}: choose a later date.", { day: options.closedThrough ?? "" })}
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="loan-account">{tSafe("accounting.ownerLoans.landedIn", "Into which cash or bank account")}</Label>
          <NativeSelect id="loan-account" value={accountId} disabled={saving} onChange={(event) => setAccountId(event.target.value)}>
            {options.moneyAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.code} · {accountName(account)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="loan-branch">{tSafe("accounting.ownerLoans.branch", "Branch")}</Label>
          <NativeSelect id="loan-branch" value={locationId} disabled={saving} onChange={(event) => setLocationId(event.target.value)}>
            {options.branchRequired ? null : <option value="">{tSafe("accounting.ownerLoans.wholeBusiness", "The whole business")}</option>}
            {options.branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="loan-rate">{tSafe("accounting.ownerLoans.interestRateOptional", "Interest rate, % a year (optional)")}</Label>
          <NumberInput id="loan-rate" value={interestRate} min={0} max={1000} step={0.01} whenEmpty="keep" disabled={saving} onValueChange={setInterestRate} />
          <p className="text-xs text-muted-foreground">{tSafe("accounting.ownerLoans.interestRateHint", "For the record: the interest is entered with each repayment.")}</p>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="loan-reference">{tSafe("accounting.ownerLoans.reference", "Reference")}</Label>
          <Input id="loan-reference" value={reference} maxLength={120} disabled={saving} onChange={(event) => setReference(event.target.value)} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="loan-note">{tSafe("accounting.ownerLoans.note", "Note")}</Label>
          <Textarea id="loan-note" rows={2} maxLength={1000} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={saving || !ready}>
          {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
          {amount > 0 ? tSafe("accounting.ownerLoans.recordAmount", "Record {amount}", { amount: money(amount) }) : tSafe("accounting.ownerLoans.record", "Record")}
        </Button>
      </DialogFooter>
    </form>
  );
}

function RepaymentDialog({ open, onOpenChange, loan, options }: { open: boolean; onOpenChange: (open: boolean) => void; loan: LoanView; options: OwnerLoansFormOptions }) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-lg" data-testid="loan-repayment-dialog">
        <RepaymentForm key={loan.id} loan={loan} options={options} saving={saving} setSaving={setSaving} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function RepaymentForm({
  loan,
  options,
  saving,
  setSaving,
  onClose,
}: {
  loan: LoanView;
  options: OwnerLoansFormOptions;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
}) {
  const { t, tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const guardedPost = useCashGuardedPost();
  const [principal, setPrincipal] = useState(0);
  const [interest, setInterest] = useState(0);
  const [day, setDay] = useState(options.today);
  const [accountId, setAccountId] = useState(loan.account.id && options.moneyAccounts.some((account) => account.id === loan.account.id) ? loan.account.id : (options.moneyAccounts[0]?.id ?? ""));
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(() => `loan-repayment-${generateId()}`);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const tooMuch = principal > loan.balance + 1e-9;
  const beforeLoan = day < loan.day;
  const total = principal + interest;
  const ready = total > 0 && !tooMuch && !beforeLoan && !inClosed && Boolean(accountId) && Boolean(day);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const result = await guardedPost(
        (key, allowOverdraw) =>
          apiClient.post<{ loan: LoanView }>(
            `/api/accounting/loans/${loan.id}/repayments`,
            {
              principal,
              interest,
              day: day && day !== options.today ? day : null,
              accountId,
              reference: reference.trim() || null,
              note: note.trim() || null,
              ...(allowOverdraw ? { allowOverdraw: true } : {}),
            },
            { headers: { "Idempotency-Key": key } },
          ),
        { key: requestKey, renewKey: setRequestKey, onRefused: (message) => toast.error(message) },
      );
      setSaving(false);
      if (!result) return;
      toast.success(tSafe("accounting.ownerLoans.repaymentRecorded", "Repayment recorded on {number}", { number: loan.number }));
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.ownerLoans.recordFailed", "It was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{tSafe("accounting.ownerLoans.repaymentTitle", "Repayment of {number}", { number: loan.number })}</DialogTitle>
        <DialogDescription>
          {tSafe("accounting.ownerLoans.repaymentHint", "{lender}: {balance} left to repay. The principal lowers what is owed; the interest is an expense.", {
            lender: loan.lenderName,
            balance: money(loan.balance),
          })}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="repay-principal">{tSafe("accounting.ownerLoans.principal", "Principal")}</Label>
          <NumberInput id="repay-principal" inputMode="decimal" value={principal} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setPrincipal(next ?? 0)} />
          {tooMuch ? (
            <p className="text-xs text-destructive">{tSafe("accounting.ownerLoans.principalTooMuch", "Only {balance} is left to repay", { balance: money(loan.balance) })}</p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="repay-interest">{tSafe("accounting.ownerLoans.interest", "Interest")}</Label>
          <NumberInput id="repay-interest" inputMode="decimal" value={interest} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setInterest(next ?? 0)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="repay-day">{tSafe("accounting.ownerLoans.date", "Date")}</Label>
          <DateField
            id="repay-day"
            value={day}
            onChange={setDay}
            disabled={saving}
            disableAfter={dayToDate(options.today)}
            disableBefore={dayToDate(loan.day)}
            invalid={inClosed || beforeLoan}
            yearPicker
          />
          {inClosed ? (
            <p className="text-xs text-destructive">
              {tSafe("accounting.manual.closedPeriod", "The books are closed through {day}: choose a later date.", { day: options.closedThrough ?? "" })}
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="repay-account">{tSafe("accounting.ownerLoans.paidFrom", "From which cash or bank account")}</Label>
          <NativeSelect id="repay-account" value={accountId} disabled={saving} onChange={(event) => setAccountId(event.target.value)}>
            {options.moneyAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.code} · {accountName(account)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="repay-reference">{tSafe("accounting.ownerLoans.reference", "Reference")}</Label>
          <Input id="repay-reference" value={reference} maxLength={120} disabled={saving} onChange={(event) => setReference(event.target.value)} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="repay-note">{tSafe("accounting.ownerLoans.note", "Note")}</Label>
          <Textarea id="repay-note" rows={2} maxLength={1000} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={saving || !ready}>
          {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
          {total > 0 ? tSafe("accounting.ownerLoans.payAmount", "Pay {amount}", { amount: money(total) }) : tSafe("accounting.ownerLoans.record", "Record")}
        </Button>
      </DialogFooter>
    </form>
  );
}
