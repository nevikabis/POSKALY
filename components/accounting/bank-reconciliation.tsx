"use client";

import { useMemo, useRef, useState } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { Info } from "@/components/icons/i/info";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Undo2 } from "@/components/icons/i/undo-2";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { TableFrame } from "@/components/common/table-frame";
import { Fact, useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { usePathname, useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { ReconcileAccountOption, ReconcileLine, ReconciliationView, ReconciliationWorkspace } from "@/lib/accounting/bank-reconciliation";
import { cn } from "@/lib/utils";

/** Amounts compared in millionths, whatever the currency's decimals. */
const units = (value: number) => Math.round(value * 1e6);

type Show = "all" | "open" | "ticked";

/**
 * Accounting → Bank reconciliation: one bank statement ticked against one
 * bank account. Pick the account, start with the statement's last day and
 * balance, tick each line the statement shows; finish when the difference is
 * 0. Every tick is saved as it is made, so the work can stop and carry on.
 */
export function BankReconciliationView({
  accounts,
  workspace,
}: {
  accounts: ReconcileAccountOption[];
  workspace: ReconciliationWorkspace | null;
}) {
  const { tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const pathname = usePathname();

  if (accounts.length === 0 || !workspace) {
    return (
      <PageShell data-testid="bank-reconciliation">
        <PageHeader title={tSafe("accounting.reconciliation.title", "Bank reconciliation")} />
        <Card>
          <CardContent className="text-small text-ink-2">
            {tSafe("accounting.reconciliation.noAccounts", "There is no bank account in the chart of accounts yet.")}{" "}
            <Link href="/accounting/accounts" className="text-action-ink hover:underline">
              {tSafe("accounting.reconciliation.openChart", "Open the chart of accounts")}
            </Link>
          </CardContent>
        </Card>
      </PageShell>
    );
  }

  const label = (account: ReconcileAccountOption) => `${account.code} · ${accountName(account)}`;

  return (
    <PageShell data-testid="bank-reconciliation">
      <PageHeader
        title={tSafe("accounting.reconciliation.title", "Bank reconciliation")}
        description={tSafe(
          "accounting.reconciliation.description",
          "Tick each line of the bank's statement against the books, until what the books say matches what the bank says.",
        )}
      />

      {/* P-B-13: the account, its book balance and the last statement in one row, not a card for one balance. */}
      <div className="flex flex-wrap items-end gap-x-10 gap-y-3">
        <div className="w-full space-y-1.5 sm:w-80">
          <Label htmlFor="reconcile-account">{tSafe("accounting.reconciliation.account", "Bank account")}</Label>
          <NativeSelect
            id="reconcile-account"
            value={workspace.account.id}
            onChange={(event) => router.push(`${pathname}?account=${event.target.value}`)}
          >
            {accounts.map((account) => (
              <option key={account.id} value={account.id}>
                {label(account)}
              </option>
            ))}
          </NativeSelect>
        </div>
        <Fact label={tSafe("accounting.reconciliation.bookBalance", "Balance in the books today")} value={money(workspace.bookBalance)} />
        <Fact
          label={tSafe("accounting.reconciliation.lastReconciled", "Last reconciled")}
          value={
            workspace.last
              ? tSafe("accounting.reconciliation.lastValue", "{day}: {amount}", { day: workspace.last.statementDay, amount: money(workspace.last.statementBalance) })
              : tSafe("accounting.reconciliation.never", "Never")
          }
        />
      </div>

      {workspace.draft ? (
        // Keyed by what the server holds: after a change of day or balance the ticks are read again.
        <DraftStatement
          key={`${workspace.draft.id}:${workspace.draft.statementDay}:${workspace.draft.statementBalance}:${workspace.draft.clearedCount}`}
          workspace={workspace}
          draft={workspace.draft}
        />
      ) : workspace.canEdit ? (
        <StartStatement workspace={workspace} />
      ) : null}

      <History workspace={workspace} />

      {!workspace.canEdit ? (
        <p className="text-xs text-muted-foreground">
          {tSafe("accounting.reconciliation.readOnly", "Reconciling needs the \"Post journal entries\" permission.")}
        </p>
      ) : null}
    </PageShell>
  );
}

function StartStatement({ workspace }: { workspace: ReconciliationWorkspace }) {
  const { tSafe } = useAccountingLabels();
  const router = useRouter();
  const [day, setDay] = useState(workspace.today);
  const [balance, setBalance] = useState<number | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const tooEarly = Boolean(workspace.last && day <= workspace.last.statementDay);

  const start = async () => {
    if (balance === undefined || tooEarly) return;
    setBusy(true);
    try {
      await apiClient.post("/api/accounting/bank-reconciliation", { accountId: workspace.account.id, statementDay: day, statementBalance: balance });
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.reconciliation.startFailed", "The statement was not started")));
      setBusy(false);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{tSafe("accounting.reconciliation.startTitle", "Start a statement")}</CardTitle>
        <CardDescription>
          {workspace.last
            ? tSafe("accounting.reconciliation.startHintNext", "The next statement after {day}: its last day and the balance printed on it.", { day: workspace.last.statementDay })
            : tSafe("accounting.reconciliation.startHint", "The statement's last day and the balance printed on it. The first one starts from nothing, so every line the books hold up to that day is offered.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-end gap-4">
        <div className="w-full space-y-1.5 sm:w-56">
          <Label htmlFor="statement-day">{tSafe("accounting.reconciliation.statementDay", "Statement date")}</Label>
          <DateField id="statement-day" value={day} onChange={setDay} disabled={busy} invalid={tooEarly} />
          {tooEarly ? (
            <p className="text-xs text-destructive">
              {tSafe("accounting.reconciliation.dayTooEarly", "Choose a day after {day}", { day: workspace.last?.statementDay ?? "" })}
            </p>
          ) : null}
        </div>
        <div className="w-full space-y-1.5 sm:w-56">
          <Label htmlFor="statement-balance" required>{tSafe("accounting.reconciliation.statementBalance", "Statement balance")}</Label>
          <NumberInput id="statement-balance" value={balance} min={-1e12} step={0.01} whenEmpty="keep" onValueChange={setBalance} disabled={busy} className="text-end" />
        </div>
        <Button type="button" disabled={busy || balance === undefined || tooEarly} onClick={() => void start()}>
          {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
          {tSafe("accounting.reconciliation.start", "Start ticking")}
        </Button>
      </CardContent>
    </Card>
  );
}

function DraftStatement({ workspace, draft }: { workspace: ReconciliationWorkspace; draft: ReconciliationView }) {
  const { t, tSafe, sourceLabel } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const [ticked, setTicked] = useState(() => new Set(workspace.lines.filter((line) => line.cleared).map((line) => line.lineId)));
  const [statementDay, setStatementDay] = useState(draft.statementDay);
  const [statementBalance, setStatementBalance] = useState<number | undefined>(draft.statementBalance);
  const [editing, setEditing] = useState(false);
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [saving, setSaving] = useState(0);
  const [busy, setBusy] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  // Saves go one after another: the server refuses a change made on a stale copy.
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const editable = workspace.canEdit;

  const byId = useMemo(() => new Map(workspace.lines.map((line) => [line.lineId, line])), [workspace.lines]);
  const totals = useMemo(() => {
    let into = 0;
    let out = 0;
    for (const id of ticked) {
      const line = byId.get(id);
      if (!line) continue;
      if (line.amount >= 0) into += line.amount;
      else out -= line.amount;
    }
    const cleared = draft.openingBalance + into - out;
    return { into, out, cleared, difference: (units(draft.statementBalance) - units(cleared)) / 1e6 };
  }, [byId, draft.openingBalance, draft.statementBalance, ticked]);
  const balanced = units(totals.difference) === 0;

  const shown = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return workspace.lines.filter((line) => {
      if (show === "open" && ticked.has(line.lineId)) return false;
      if (show === "ticked" && !ticked.has(line.lineId)) return false;
      if (!needle) return true;
      return [line.number, line.memo, line.lineMemo, line.source.ref ?? "", String(Math.abs(line.amount))].some((value) => value.toLowerCase().includes(needle));
    });
  }, [search, show, ticked, workspace.lines]);

  const save = (body: Record<string, unknown>, undo: () => void) => {
    setSaving((count) => count + 1);
    queue.current = queue.current
      .then(() => apiClient.patch(`/api/accounting/bank-reconciliation/${draft.id}`, body))
      .catch((error: unknown) => {
        undo();
        toast.error(describeApiError(error, tSafe("accounting.reconciliation.tickFailed", "The tick was not saved")));
        router.refresh();
      })
      .finally(() => setSaving((count) => count - 1));
  };

  const setLines = (ids: string[], on: boolean) => {
    const changing = ids.filter((id) => ticked.has(id) !== on);
    if (changing.length === 0) return;
    setTicked((current) => {
      const next = new Set(current);
      for (const id of changing) (on ? next.add(id) : next.delete(id));
      return next;
    });
    save(on ? { tick: changing } : { untick: changing }, () =>
      setTicked((current) => {
        const next = new Set(current);
        for (const id of changing) (on ? next.delete(id) : next.add(id));
        return next;
      }),
    );
  };

  const saveStatement = async () => {
    if (statementBalance === undefined) return;
    setBusy(true);
    try {
      await queue.current;
      await apiClient.patch(`/api/accounting/bank-reconciliation/${draft.id}`, { statementDay, statementBalance });
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.reconciliation.saveFailed", "The change was not saved")));
      setBusy(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    try {
      await queue.current;
      await apiClient.post(`/api/accounting/bank-reconciliation/${draft.id}/complete`, {});
      toast.success(tSafe("accounting.reconciliation.finished", "Reconciled to the statement of {day}", { day: draft.statementDay }));
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.reconciliation.finishFailed", "The statement was not finished")));
      setBusy(false);
    }
  };

  const discard = async () => {
    setBusy(true);
    try {
      await queue.current;
      await apiClient.delete(`/api/accounting/bank-reconciliation/${draft.id}`);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.reconciliation.discardFailed", "The statement was not discarded")));
      setBusy(false);
      setDiscarding(false);
    }
  };

  const allShownTicked = shown.length > 0 && shown.every((line) => ticked.has(line.lineId));

  return (
    <>
      <Card>
        <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-2 space-y-0">
          <div className="space-y-1.5">
            <CardTitle className="flex items-center gap-2">
              {tSafe("accounting.reconciliation.statementOf", "Statement of {day}", { day: draft.statementDay })}
              <Badge variant="info" dot>{tSafe("accounting.reconciliation.inProgress", "In progress")}</Badge>
            </CardTitle>
            <CardDescription>
              {draft.previousDay
                ? tSafe("accounting.reconciliation.fromPrevious", "Carries on from the statement of {day}.", { day: draft.previousDay })
                : tSafe("accounting.reconciliation.fromNothing", "The first statement of this account: it starts from 0.")}
            </CardDescription>
          </div>
          {editable ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setEditing((on) => !on)}>
                {tSafe("accounting.reconciliation.editStatement", "Change date or balance")}
              </Button>
              <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => setDiscarding(true)}>
                {tSafe("accounting.reconciliation.discard", "Discard")}
              </Button>
              <Button type="button" size="sm" disabled={busy || saving > 0 || !balanced} onClick={() => void finish()}>
                {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <CheckCircle2 className="me-1.5 h-4 w-4" />}
                {tSafe("accounting.reconciliation.finish", "Finish")}
              </Button>
            </div>
          ) : null}
        </CardHeader>
        <CardContent className="space-y-4">
          {editing ? (
            <div className="grid gap-3 rounded-control border border-border p-3 sm:grid-cols-[220px_220px_auto] sm:items-end">
              <div className="space-y-1.5">
                <Label htmlFor="edit-statement-day">{tSafe("accounting.reconciliation.statementDay", "Statement date")}</Label>
                <DateField id="edit-statement-day" value={statementDay} onChange={setStatementDay} disabled={busy} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-statement-balance" required>{tSafe("accounting.reconciliation.statementBalance", "Statement balance")}</Label>
                <NumberInput
                  id="edit-statement-balance"
                  value={statementBalance}
                  min={-1e12}
                  step={0.01}
                  whenEmpty="keep"
                  onValueChange={setStatementBalance}
                  disabled={busy}
                  className="text-end"
                />
              </div>
              <Button type="button" variant="secondary" disabled={busy || statementBalance === undefined} onClick={() => void saveStatement()}>
                {t("common.save")}
              </Button>
            </div>
          ) : null}

          <div className="grid gap-3 text-sm sm:grid-cols-3 lg:grid-cols-5" data-testid="reconciliation-totals">
            <Fact label={tSafe("accounting.reconciliation.statementBalance", "Statement balance")} value={money(draft.statementBalance)} />
            <Fact label={tSafe("accounting.reconciliation.opening", "Last statement's balance")} value={money(draft.openingBalance)} />
            <Fact label={tSafe("accounting.reconciliation.tickedIn", "Ticked money in")} value={money(totals.into)} />
            <Fact label={tSafe("accounting.reconciliation.tickedOut", "Ticked money out")} value={money(totals.out)} />
            <Fact
              label={tSafe("accounting.reconciliation.difference", "Difference")}
              value={
                balanced ? (
                  <span className="inline-flex items-center gap-1 text-status-success-ink">
                    <CheckCircle2 className="h-4 w-4" aria-hidden />
                    {money(0)}
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1 text-destructive">
                    <AlertTriangle className="h-4 w-4" aria-hidden />
                    {money(totals.difference)}
                  </span>
                )
              }
            />
          </div>

          <div className="flex items-start gap-2 rounded-md border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <p>
              {tSafe(
                "accounting.reconciliation.chargesHint",
                "A bank charge or interest on the statement that the books do not have yet: post it first, then tick it here.",
              )}{" "}
              <Link href="/accounting/journals/new" className="text-action-ink hover:underline">
                {tSafe("accounting.reconciliation.newJournal", "New journal")}
              </Link>
            </p>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="space-y-3">
          <CardTitle>{tSafe("accounting.reconciliation.lines", "Lines up to {day}", { day: draft.statementDay })}</CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={tSafe("accounting.reconciliation.search", "Search by number, memo or amount")}
              className="h-9 w-full sm:w-72"
              aria-label={tSafe("accounting.reconciliation.search", "Search by number, memo or amount")}
            />
            <NativeSelect value={show} onChange={(event) => setShow(event.target.value as Show)} className="h-9 w-auto" aria-label={tSafe("accounting.reconciliation.show", "Show")}>
              <option value="all">{tSafe("accounting.reconciliation.showAll", "All lines")}</option>
              <option value="open">{tSafe("accounting.reconciliation.showOpen", "Not ticked")}</option>
              <option value="ticked">{tSafe("accounting.reconciliation.showTicked", "Ticked")}</option>
            </NativeSelect>
            {saving > 0 ? (
              <span className="inline-flex items-center gap-1 text-caption text-ink-3" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                {tSafe("accounting.reconciliation.saving", "Saving…")}
              </span>
            ) : null}
          </div>
        </CardHeader>
        <CardContent>
          {workspace.lines.length === 0 ? (
            <p className="text-small text-ink-2">
              {tSafe("accounting.reconciliation.noLines", "The books have no open line on this account up to the statement date.")}
            </p>
          ) : (
            <TableFrame bare data-testid="reconciliation-lines">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    {editable ? (
                      <Checkbox
                        checked={allShownTicked}
                        onCheckedChange={(on) => setLines(shown.map((line) => line.lineId), on)}
                        aria-label={tSafe("accounting.reconciliation.tickShown", "Tick every line shown")}
                      />
                    ) : null}
                  </TableHead>
                  <TableHead>{tSafe("accounting.journals.date", "Date")}</TableHead>
                  <TableHead>{tSafe("accounting.journals.number", "Number")}</TableHead>
                  <TableHead className="hidden md:table-cell">{tSafe("accounting.journals.memo", "Memo")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.reconciliation.moneyIn", "Money in")}</TableHead>
                  <TableHead className="text-end">{tSafe("accounting.reconciliation.moneyOut", "Money out")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {shown.map((line) => (
                  <LineRow key={line.lineId} line={line} ticked={ticked.has(line.lineId)} editable={editable} onToggle={(on) => setLines([line.lineId], on)} sourceLabel={sourceLabel} />
                ))}
              </TableBody>
            </TableFrame>
          )}
          {workspace.truncated ? (
            <p className="pt-2 text-caption text-status-warning-ink">
              {tSafe("accounting.reconciliation.truncated", "Only the oldest {count} open lines are shown: finish this statement to see the rest.", { count: workspace.lines.length })}
            </p>
          ) : null}
        </CardContent>
      </Card>

      <ConfirmDialog
        open={discarding}
        onOpenChange={setDiscarding}
        onConfirm={() => void discard()}
        loading={busy}
        title={tSafe("accounting.reconciliation.discardTitle", "Discard this statement?")}
        description={tSafe("accounting.reconciliation.discardBody", "Its ticks are lost. The books do not change.")}
        confirmText={tSafe("accounting.reconciliation.discard", "Discard")}
        cancelText={t("common.cancel")}
      />
    </>
  );
}

function LineRow({
  line,
  ticked,
  editable,
  onToggle,
  sourceLabel,
}: {
  line: ReconcileLine;
  ticked: boolean;
  editable: boolean;
  onToggle: (on: boolean) => void;
  sourceLabel: (kind: ReconcileLine["source"]["kind"]) => string;
}) {
  const money = useMoney();
  const memo = line.lineMemo && line.lineMemo !== line.memo ? `${line.memo} · ${line.lineMemo}` : line.memo;
  return (
    <TableRow className={cn(ticked && "bg-status-success-soft/60 hover:bg-status-success-soft/80")} data-state={ticked ? "selected" : undefined}>
      <TableCell>
        <Checkbox checked={ticked} disabled={!editable} onCheckedChange={onToggle} aria-label={line.number} />
      </TableCell>
      <TableCell className="tabular-nums">{line.day}</TableCell>
      <TableCell>
        <Link href={`/accounting/journals/${line.journalId}`} className="font-mono text-xs text-action-ink hover:underline">
          {line.number}
        </Link>
        <div className="text-xs text-muted-foreground">
          {sourceLabel(line.source.kind)}
          {line.source.ref ? ` ${line.source.ref}` : ""}
        </div>
        <div className="whitespace-normal text-xs text-muted-foreground md:hidden">{memo}</div>
      </TableCell>
      <TableCell className="hidden max-w-md whitespace-normal text-muted-foreground md:table-cell">
        <span className="line-clamp-2">{memo}</span>
      </TableCell>
      <TableCell className="text-end tabular-nums">{line.amount > 0 ? money(line.amount) : ""}</TableCell>
      <TableCell className="text-end tabular-nums">{line.amount < 0 ? money(-line.amount) : ""}</TableCell>
    </TableRow>
  );
}

function History({ workspace }: { workspace: ReconciliationWorkspace }) {
  const { t, tSafe } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const [undoing, setUndoing] = useState<ReconciliationView | null>(null);
  const [busy, setBusy] = useState(false);
  if (workspace.history.length === 0) return null;
  const latest = workspace.history[0]!;

  const undo = async () => {
    if (!undoing) return;
    setBusy(true);
    try {
      await apiClient.post(`/api/accounting/bank-reconciliation/${undoing.id}/reopen`, {});
      setUndoing(null);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.reconciliation.undoFailed", "The statement was not undone")));
    } finally {
      setBusy(false);
    }
  };

  // The finished statements as every list is drawn (2026-10-27); only the latest can be undone.
  const header = buildAdminCommerceTableHeader({ title: tSafe("accounting.reconciliation.history", "Finished statements") });
  const columns: DataTableColumn<ReconciliationView>[] = [
    {
      id: "statementDay",
      header: tSafe("accounting.reconciliation.statementDay", "Statement date"),
      cell: (row) => <span className="tabular-nums">{row.statementDay}</span>,
    },
    {
      id: "statementBalance",
      header: tSafe("accounting.reconciliation.statementBalance", "Statement balance"),
      cell: (row) => money(row.statementBalance),
      className: "text-end tabular-nums",
      headerClassName: "text-end",
    },
    {
      id: "linesTicked",
      header: tSafe("accounting.reconciliation.linesTicked", "Lines ticked"),
      cell: (row) => row.clearedCount,
      className: "hidden text-end tabular-nums sm:table-cell",
      headerClassName: "hidden text-end sm:table-cell",
    },
    {
      id: "finishedBy",
      header: tSafe("accounting.reconciliation.finishedBy", "Finished by"),
      cell: (row) => <span className="text-muted-foreground">{[row.completedBy, row.completedAt?.slice(0, 10)].filter(Boolean).join(" · ")}</span>,
      className: "hidden md:table-cell",
      headerClassName: "hidden md:table-cell",
    },
    {
      id: "actions",
      header: <span className="sr-only">{t("common.actions")}</span>,
      cell: (row) =>
        workspace.canEdit && !workspace.draft && row.id === latest.id ? (
          <Button type="button" variant="ghost" size="sm" onClick={() => setUndoing(row)}>
            <Undo2 className="me-1.5 h-4 w-4" />
            {tSafe("accounting.reconciliation.undo", "Undo")}
          </Button>
        ) : null,
      className: "text-end",
    },
  ];

  return (
    <div data-testid="reconciliation-history">
      <DataTable data={workspace.history} columns={columns} keyField="id" title={header.title} toolbarLayout={header.toolbarLayout} appearance={header.appearance} />
      <ConfirmDialog
        open={undoing !== null}
        onOpenChange={(open) => (open ? null : setUndoing(null))}
        onConfirm={() => void undo()}
        loading={busy}
        title={tSafe("accounting.reconciliation.undoTitle", "Undo the statement of {day}?", { day: undoing?.statementDay ?? "" })}
        description={tSafe("accounting.reconciliation.undoBody", "It opens again with its ticks, to change and finish again. The books do not change.")}
        confirmText={tSafe("accounting.reconciliation.undo", "Undo")}
        cancelText={t("common.cancel")}
      />
    </div>
  );
}
