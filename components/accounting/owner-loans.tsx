"use client";

import { useMemo, useState, type FormEvent } from "react";
import { ArrowDownToLine } from "@/components/icons/i/arrow-down-to-line";
import { ArrowUpFromLine } from "@/components/icons/i/arrow-up-from-line";
import { Download } from "@/components/icons/i/download";
import { Landmark } from "@/components/icons/i/landmark";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/common/status-badge";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Tabs, TabsContent } from "@/components/ui/tabs";
import { UnderlineTabsList, UnderlineTabsTrigger } from "@/components/common/underline-tabs";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { dashboardDayPresets, PERIOD_FIELD_TRIGGER, PeriodPicker, presetOfDays, type DayRange } from "@/components/common/period-picker";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { LoanDialog, LoansPanel } from "@/components/accounting/loans-panel";
import { dayToDate, downloadCsv, useCashGuardedPost } from "@/components/accounting/owner-loans-shared";
import { ReverseReasonDialog } from "@/components/banking/fund-transfers-list";
import { generateId } from "@/components/catalog/option-helpers";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { LoanList, OwnerLoansFormOptions, OwnerMoneyList, OwnerMoneyView } from "@/lib/accounting/owner-loans";
import { cn } from "@/lib/utils";

type Tab = "owner" | "loans";
type Kind = OwnerMoneyView["kind"];


/**
 * Money in and out → Owner's money and loans (Money review gap 16): what the
 * owner put in and took out, and the loans the business received and is
 * paying back — each recorded with its journal, never edited, reversed with
 * a reason when wrong.
 */
export function OwnerLoansView({
  tab,
  period,
  ownerMoney,
  loans,
  options,
  focusLoanId,
  search: initialSearch,
}: {
  tab: Tab;
  period: DayRange;
  ownerMoney: OwnerMoneyList;
  loans: LoanList;
  options: OwnerLoansFormOptions;
  focusLoanId: string | null;
  search: string;
}) {
  const { tSafe } = useAccountingLabels();
  const router = useRouter();
  const pathname = usePathname();
  const [entering, setEntering] = useState<Kind | null>(null);
  const [kindOpen, setKindOpen] = useState(false);
  const [loanOpen, setLoanOpen] = useState(false);
  const [search, setSearch] = useState(initialSearch);

  // "All time" is the default: a loan taken years ago is still owed.
  const presets = useMemo(() => dashboardDayPresets(options.today, tSafe), [options.today, tSafe]);
  const activePreset = presetOfDays(presets, period)?.id ?? (period.from || period.to ? undefined : "all");

  const go = (next: { tab?: Tab; range?: DayRange }) => {
    const params = new URLSearchParams();
    const nextTab = next.tab ?? tab;
    const range = next.range ?? period;
    if (nextTab === "loans") params.set("tab", "loans");
    if (range.from) params.set("from", range.from);
    if (range.to) params.set("to", range.to);
    const qs = params.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  };

  const openEntry = (kind: Kind) => {
    setEntering(kind);
    setKindOpen(true);
  };

  return (
    <PageShell data-testid="owner-loans">
      <PageHeader
        title={tSafe("accounting.ownerLoans.title", "Owner's money and loans")}
        description={tSafe(
          "accounting.ownerLoans.description",
          "Money the owner put into the business or took out, and loans the business received and is paying back. Each one writes its own journal.",
        )}
        secondary={[
          tab === "owner" && ownerMoney.canCreate ? (
            <Button key="drawing" type="button" variant="secondary" onClick={() => openEntry("drawing")} data-testid="owner-drawing-new">
              <ArrowUpFromLine className="me-1.5 h-4 w-4" />
              {tSafe("accounting.ownerLoans.newDrawing", "Owner took money out")}
            </Button>
          ) : undefined,
        ]}
        primary={
          tab === "owner" && ownerMoney.canCreate ? (
            <Button type="button" onClick={() => openEntry("capital")} data-testid="owner-capital-new">
              <ArrowDownToLine className="me-1.5 h-4 w-4" />
              {tSafe("accounting.ownerLoans.newCapital", "Owner put money in")}
            </Button>
          ) : tab === "loans" && loans.canCreate ? (
            <Button type="button" onClick={() => setLoanOpen(true)} data-testid="loan-new">
              <Landmark className="me-1.5 h-4 w-4" />
              {tSafe("accounting.ownerLoans.newLoan", "Record a loan")}
            </Button>
          ) : undefined
        }
      />

      <Tabs value={tab} onValueChange={(value) => go({ tab: value === "loans" ? "loans" : "owner" })}>
        <UnderlineTabsList>
          <UnderlineTabsTrigger value="owner">{tSafe("accounting.ownerLoans.tabOwner", "Owner's money")}</UnderlineTabsTrigger>
          <UnderlineTabsTrigger value="loans">{tSafe("accounting.ownerLoans.tabLoans", "Loans")}</UnderlineTabsTrigger>
        </UnderlineTabsList>
        <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            <div className="min-w-[12rem] flex-1 sm:flex-none">
              <PeriodPicker
                presets={presets}
                activePresetId={activePreset}
                value={period}
                today={options.today}
                align="end"
                triggerClassName={PERIOD_FIELD_TRIGGER}
                onSelectPreset={(preset) => go({ range: { from: preset.from, to: preset.to } })}
                onApplyRange={(range) => go({ range })}
              />
            </div>
            <Input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tSafe("accounting.ownerLoans.search", "Search number, name or note")}
              className="h-9 min-w-[12rem] flex-1 sm:w-56 sm:flex-none"
              aria-label={tSafe("accounting.ownerLoans.search", "Search number, name or note")}
            />
          </div>
        </div>
        <TabsContent value="owner" className="mt-4">
          <OwnerMoneyPanel list={ownerMoney} search={search} />
        </TabsContent>
        <TabsContent value="loans" className="mt-4">
          <LoansPanel list={loans} options={options} search={search} focusLoanId={focusLoanId} />
        </TabsContent>
      </Tabs>

      {ownerMoney.canCreate && entering ? <OwnerMoneyDialog open={kindOpen} onOpenChange={setKindOpen} kind={entering} options={options} /> : null}
      {loans.canCreate ? <LoanDialog open={loanOpen} onOpenChange={setLoanOpen} options={options} /> : null}
    </PageShell>
  );
}

function matches(search: string, ...values: Array<string | null | undefined>): boolean {
  const needle = search.trim().toLowerCase();
  if (!needle) return true;
  return values.some((value) => value?.toLowerCase().includes(needle));
}

function OwnerMoneyPanel({ list, search }: { list: OwnerMoneyList; search: string }) {
  const { tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const [reversing, setReversing] = useState<OwnerMoneyView | null>(null);
  const [reverseOpen, setReverseOpen] = useState(false);
  const rows = list.items.filter((row) => matches(search, row.number, row.ownerName, row.reference, row.note));
  const kindLabel = (kind: Kind) =>
    kind === "capital" ? tSafe("accounting.ownerLoans.kindCapital", "Put in") : tSafe("accounting.ownerLoans.kindDrawing", "Taken out");

  const reverse = async (reason: string, requestKey: string) => {
    if (!reversing) return false;
    try {
      const { entry } = await apiClient.post<{ entry: OwnerMoneyView }>(
        `/api/accounting/owner-money/${reversing.id}/reverse`,
        { reason },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("accounting.ownerLoans.reversed", "{number} was reversed", { number: entry.number }));
      router.refresh();
      return true;
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.ownerLoans.reverseFailed", "It was not reversed")));
      return false;
    }
  };

  const exportCsv = () =>
    downloadCsv(
      "owner-money.csv",
      [
        tSafe("accounting.ownerLoans.number", "Number"),
        tSafe("accounting.ownerLoans.date", "Date"),
        tSafe("accounting.ownerLoans.kind", "Put in or taken out"),
        tSafe("accounting.ownerLoans.ownerName", "Owner or partner"),
        tSafe("accounting.ownerLoans.account", "Cash or bank account"),
        tSafe("accounting.ownerLoans.branch", "Branch"),
        tSafe("accounting.ownerLoans.amount", "Amount"),
        tSafe("accounting.ownerLoans.reference", "Reference"),
        tSafe("accounting.ownerLoans.note", "Note"),
        tSafe("accounting.ownerLoans.status", "Status"),
      ],
      rows.map((row) => [
        row.number,
        row.day,
        kindLabel(row.kind),
        row.ownerName ?? "",
        `${row.account.code} ${accountName(row.account)}`,
        row.location?.name ?? tSafe("accounting.ownerLoans.wholeBusiness", "The whole business"),
        row.kind === "capital" ? row.amount : -row.amount,
        row.reference ?? "",
        row.note ?? "",
        row.status === "reversed" ? tSafe("banking.status.reversed", "Reversed") : "",
      ]),
    );

  // The entries as every list is drawn (2026-10-27); the period and the search sit over both tabs.
  const header = buildAdminCommerceTableHeader({ title: tSafe("accounting.ownerLoans.tabOwner", "Owner's money") });
  const columns: DataTableColumn<OwnerMoneyView>[] = [
    {
      id: "entry",
      header: tSafe("accounting.ownerLoans.entry", "Entry"),
      cell: (row) => {
        const reversed = row.status === "reversed";
        return (
          <div data-testid={`owner-money-${row.number}`}>
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={cn("font-mono font-medium", reversed && "text-muted-foreground line-through")}>{row.number}</span>
              <Badge variant={row.kind === "capital" ? "success" : "warning"}>
                {kindLabel(row.kind)}
              </Badge>
              {reversed ? (
                <StatusBadge domain="receipt" state="reversed" label={tSafe("banking.status.reversed", "Reversed")} />
              ) : null}
            </div>
            <p className="text-xs text-muted-foreground">
              <span className="tabular-nums">{row.day}</span>
              {row.ownerName ? ` · ${row.ownerName}` : ""}
              {row.reference ? ` · ${row.reference}` : ""}
            </p>
            <p className="text-xs text-muted-foreground md:hidden">{`${row.account.code} ${accountName(row.account)}`}</p>
            {row.note ? <p className="text-xs text-muted-foreground">{row.note}</p> : null}
            {reversed ? (
              <p className="text-xs text-status-danger-ink">
                {tSafe("banking.transfers.reversedBy", "Reversed by {name}: {reason}", { name: row.reversedBy ?? "—", reason: row.reversalReason ?? "" })}
              </p>
            ) : null}
          </div>
        );
      },
    },
    {
      id: "account",
      header: tSafe("accounting.ownerLoans.account", "Cash or bank account"),
      cell: (row) => `${row.account.code} ${accountName(row.account)}`,
      className: "hidden md:table-cell",
      headerClassName: "hidden md:table-cell",
    },
    {
      id: "branch",
      header: tSafe("accounting.ownerLoans.branch", "Branch"),
      cell: (row) => <span className="text-muted-foreground">{row.location?.name ?? tSafe("accounting.ownerLoans.wholeBusiness", "The whole business")}</span>,
      className: "hidden lg:table-cell",
      headerClassName: "hidden lg:table-cell",
    },
    {
      id: "amount",
      header: tSafe("accounting.ownerLoans.amount", "Amount"),
      cell: (row) => (
        <span className={cn("font-medium", row.status === "reversed" && "text-muted-foreground line-through")}>{money(row.kind === "capital" ? row.amount : -row.amount)}</span>
      ),
      className: "text-end tabular-nums",
      headerClassName: "text-end",
    },
    {
      id: "actions",
      header: <span className="sr-only">{tSafe("common.actions", "Actions")}</span>,
      cell: (row) =>
        row.can.reverse ? (
          <Button
            variant="ghost"
            size="icon"
            onClick={() => {
              setReversing(row);
              setReverseOpen(true);
            }}
            aria-label={tSafe("accounting.ownerLoans.reverse", "Reverse {number}", { number: row.number })}
            title={tSafe("accounting.ownerLoans.reverse", "Reverse {number}", { number: row.number })}
          >
            <Undo2 className="h-4 w-4" />
          </Button>
        ) : null,
      className: "w-[1%] text-end",
    },
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <StatStrip className="min-w-0 flex-1">
          <StatStripCell label={tSafe("accounting.ownerLoans.totalPutIn", "Put in")} value={money(list.totals.putIn)} />
          <StatStripCell label={tSafe("accounting.ownerLoans.totalTakenOut", "Taken out")} value={money(list.totals.takenOut)} />
          <StatStripCell label={tSafe("accounting.ownerLoans.totalNet", "Net put in")} value={money(list.totals.net)} strong />
        </StatStrip>
        <Button type="button" variant="secondary" size="sm" disabled={rows.length === 0} onClick={exportCsv}>
          <Download className="me-1.5 h-4 w-4" />
          {tSafe("accounting.ownerLoans.exportCsv", "Export CSV")}
        </Button>
      </div>

      <div data-testid="owner-money-list">
        <DataTable
          data={rows}
          columns={columns}
          keyField="id"
          toolbarLayout={header.toolbarLayout}
          appearance={header.appearance}
          emptyMessage={tSafe("accounting.ownerLoans.ownerEmpty", "Nothing yet: money the owner puts into the business or takes out for themselves goes here.")}
        />
        {list.truncated ? (
          <p className="px-1 pt-2 text-xs text-muted-foreground">
            {tSafe("accounting.ownerLoans.truncated", "Only the latest {count} are shown: choose a shorter period to see the rest.", { count: list.items.length })}
          </p>
        ) : null}
      </div>

      <ReverseReasonDialog
        open={reverseOpen}
        onOpenChange={setReverseOpen}
        title={tSafe("accounting.ownerLoans.reverseTitle", "Reverse {number}?", { number: reversing?.number ?? "" })}
        description={tSafe(
          "accounting.ownerLoans.reverseOwnerBody",
          "Its journal is undone by a mirror one, dated now. The entry stays, marked reversed; enter it again if it was only wrong.",
        )}
        confirmLabel={tSafe("accounting.ownerLoans.reverseConfirm", "Reverse")}
        onConfirm={reverse}
      />
    </div>
  );
}

function OwnerMoneyDialog({ open, onOpenChange, kind, options }: { open: boolean; onOpenChange: (open: boolean) => void; kind: Kind; options: OwnerLoansFormOptions }) {
  const [saving, setSaving] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => (saving ? undefined : onOpenChange(next))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="owner-money-dialog">
        {/* The content unmounts when the dialog closes: each opening starts a fresh form. */}
        <OwnerMoneyForm kind={kind} options={options} saving={saving} setSaving={setSaving} onClose={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  );
}

function OwnerMoneyForm({
  kind,
  options,
  saving,
  setSaving,
  onClose,
}: {
  kind: Kind;
  options: OwnerLoansFormOptions;
  saving: boolean;
  setSaving: (saving: boolean) => void;
  onClose: () => void;
}) {
  const { t, tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const guardedPost = useCashGuardedPost();
  const [amount, setAmount] = useState(0);
  const [day, setDay] = useState(options.today);
  const [accountId, setAccountId] = useState(options.moneyAccounts[0]?.id ?? "");
  const [locationId, setLocationId] = useState(options.branchRequired ? (options.branches[0]?.id ?? "") : "");
  const [ownerName, setOwnerName] = useState("");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [requestKey, setRequestKey] = useState(() => `owner-money-${generateId()}`);
  const inClosed = Boolean(options.closedThrough && day <= options.closedThrough);
  const ready = amount > 0 && Boolean(accountId) && Boolean(day) && !inClosed && (!options.branchRequired || Boolean(locationId));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const result = await guardedPost(
        (key, allowOverdraw) =>
          apiClient.post<{ entry: OwnerMoneyView }>(
            "/api/accounting/owner-money",
            {
              kind,
              amount,
              // Today is "now": the server stamps the moment.
              day: day && day !== options.today ? day : null,
              accountId,
              locationId: locationId || null,
              ownerName: ownerName.trim() || null,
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
      toast.success(tSafe("accounting.ownerLoans.recorded", "{number} was recorded", { number: result.entry.number }));
      onClose();
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.ownerLoans.recordFailed", "It was not recorded")));
      setSaving(false);
    }
  };

  const capital = kind === "capital";
  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4">
      <DialogHeader>
        <DialogTitle>{capital ? tSafe("accounting.ownerLoans.newCapital", "Owner put money in") : tSafe("accounting.ownerLoans.newDrawing", "Owner took money out")}</DialogTitle>
        <DialogDescription>
          {capital
            ? tSafe("accounting.ownerLoans.capitalHint", "Money the owner or a partner added to the business. It raises the owner's equity; it is not income.")
            : tSafe("accounting.ownerLoans.drawingHint", "Money the owner or a partner took for themselves. It lowers the owner's equity; it is not an expense.")}
        </DialogDescription>
      </DialogHeader>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="owner-amount" required>{tSafe("accounting.ownerLoans.amount", "Amount")}</Label>
          <NumberInput id="owner-amount" inputMode="decimal" value={amount} min={0} step={0.01} whenEmpty={0} disabled={saving} onValueChange={(next) => setAmount(next ?? 0)} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="owner-day">{tSafe("accounting.ownerLoans.date", "Date")}</Label>
          <DateField id="owner-day" value={day} onChange={setDay} disabled={saving} disableAfter={dayToDate(options.today)} invalid={inClosed} yearPicker />
          {inClosed ? (
            <p className="text-xs text-destructive">
              {tSafe("accounting.manual.closedPeriod", "The books are closed through {day}: choose a later date.", { day: options.closedThrough ?? "" })}
            </p>
          ) : null}
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="owner-account">
            {capital ? tSafe("accounting.ownerLoans.landedIn", "Into which cash or bank account") : tSafe("accounting.ownerLoans.paidFrom", "From which cash or bank account")}
          </Label>
          <NativeSelect id="owner-account" value={accountId} disabled={saving} onChange={(event) => setAccountId(event.target.value)}>
            {options.moneyAccounts.map((account) => (
              <option key={account.id} value={account.id}>
                {account.code} · {accountName(account)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="owner-branch">{tSafe("accounting.ownerLoans.branch", "Branch")}</Label>
          <NativeSelect id="owner-branch" value={locationId} disabled={saving} onChange={(event) => setLocationId(event.target.value)}>
            {options.branchRequired ? null : <option value="">{tSafe("accounting.ownerLoans.wholeBusiness", "The whole business")}</option>}
            {options.branches.map((branch) => (
              <option key={branch.id} value={branch.id}>
                {branch.name}
              </option>
            ))}
          </NativeSelect>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="owner-name">{tSafe("accounting.ownerLoans.ownerNameOptional", "Owner or partner (optional)")}</Label>
          <Input id="owner-name" value={ownerName} maxLength={120} disabled={saving} onChange={(event) => setOwnerName(event.target.value)} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="owner-reference">{tSafe("accounting.ownerLoans.reference", "Reference")}</Label>
          <Input id="owner-reference" value={reference} maxLength={120} disabled={saving} onChange={(event) => setReference(event.target.value)} />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="owner-note">{tSafe("accounting.ownerLoans.note", "Note")}</Label>
          <Textarea id="owner-note" rows={2} maxLength={1000} value={note} disabled={saving} onChange={(event) => setNote(event.target.value)} />
        </div>
      </div>
      <DialogFooter>
        <Button type="button" variant="secondary" disabled={saving} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button type="submit" disabled={saving || !ready}>
          {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
          {amount > 0
            ? tSafe("accounting.ownerLoans.recordAmount", "Record {amount}", { amount: money(amount) })
            : tSafe("accounting.ownerLoans.record", "Record")}
        </Button>
      </DialogFooter>
    </form>
  );
}
