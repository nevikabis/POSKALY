"use client";

import { useCallback, useEffect, useState, type ChangeEvent, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { XCircle } from "@/components/icons/i/x-circle";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { TableFrame } from "@/components/common/table-frame";
import { useMoney } from "@/components/accounting/accounting-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { VariablePayEntryStatus } from "@/lib/hr/hr-values";
import type { VariablePayEntryList, VariablePayEntryView, VariablePayImportResult, VariablePayImportRow, VariablePayTypeView } from "@/lib/hr/variable-pay";
import { DONE_BADGE, MUTED_BADGE, WARN_BADGE } from "./pay-ui";

const STATUS_FALLBACK: Record<VariablePayEntryStatus, string> = { pending: "Waiting", applied: "Paid", cancelled: "Cancelled" };
const STATUS_BADGE: Record<VariablePayEntryStatus, string> = { pending: WARN_BADGE, applied: DONE_BADGE, cancelled: MUTED_BADGE };
const PROBLEM_FALLBACK: Record<NonNullable<VariablePayImportRow["problem"]>["kind"], string> = {
  missing: "{field} is empty",
  unknown: "{field} is not known",
  not_manual: "This type is worked out by the pay run, not given by hand",
  invalid: "{field} is not right",
  not_employed: "They did not work here that day",
};
const FIELD_FALLBACK: Record<NonNullable<VariablePayImportRow["problem"]>["field"], string> = {
  code: "The employee number",
  type: "The type",
  day: "The day",
  quantity: "How many",
  amount: "The amount",
  note: "The note",
};

type StatusFilter = VariablePayEntryStatus | "all";

/**
 * The entries of hand-given variable pay (docs/HRM2_PLAN.md §4.6): waiting for
 * the next pay run, paid by one (with its number), or cancelled; a waiting one
 * is cancelled here. "Import CSV" checks a file first and shows every row's
 * problem, then brings them all in at once.
 */
export function VariablePayEntries({
  canManage,
  types,
  people,
  onChanged,
}: {
  canManage: boolean;
  types: readonly VariablePayTypeView[];
  people: ReadonlyArray<{ id: string; code: string; name: string }>;
  onChanged: () => void;
}): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const [status, setStatus] = useState<StatusFilter>("pending");
  const [list, setList] = useState<VariablePayEntryList | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);

  const load = useCallback(
    async (next: StatusFilter) => {
      try {
        setList(await apiClient.get<VariablePayEntryList>("/api/hr/variable-pay/entries", { query: { status: next } }));
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.variablePay.loadFailed", "Variable pay could not be loaded")));
      }
    },
    [tSafe],
  );

  useEffect(() => {
    void load(status);
  }, [load, status]);

  const cancel = async (entry: VariablePayEntryView) => {
    setBusy(entry.id);
    try {
      await apiClient.delete(`/api/hr/variable-pay/entries/${entry.id}`);
      toast.success(tSafe("hr.variablePay.cancelled", "The entry was cancelled"));
      onChanged();
      void load(status);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.variablePay.saveFailed", "It was not saved")));
    } finally {
      setBusy(null);
    }
  };

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.variablePay.entries", "Entries") });
  const columns: DataTableColumn<VariablePayEntryView>[] = [
    {
      id: "employee",
      header: tSafe("hr.payRuns.employee", "Employee"),
      cell: (entry) => (
        <div>
          <span className="font-medium">{entry.employee.name}</span>
          <span className="text-muted-foreground block font-mono text-xs">{entry.employee.code}</span>
        </div>
      ),
    },
    {
      id: "type",
      header: tSafe("hr.variablePay.type", "Type"),
      cell: (entry) => (
        <span>
          {entry.type.name}
          {entry.note ? <span className="text-muted-foreground block text-xs">{entry.note}</span> : null}
        </span>
      ),
    },
    { id: "day", header: tSafe("hr.variablePay.gridDay", "Day"), cell: (entry) => entry.day, className: "hidden whitespace-nowrap sm:table-cell", headerClassName: "hidden sm:table-cell" },
    {
      id: "amount",
      header: tSafe("hr.payRuns.amount", "Amount"),
      cell: (entry) => (
        <span className="tabular-nums">
          {entry.quantity !== null ? <span className="text-muted-foreground me-1 text-xs">{entry.quantity} ×</span> : null}
          {money(entry.type.section === "deduction" ? -entry.amount : entry.amount)}
        </span>
      ),
      className: "text-right",
      headerClassName: "text-right",
    },
    {
      id: "status",
      header: tSafe("hr.variablePay.state", "State"),
      cell: (entry) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge variant="outline" className={STATUS_BADGE[entry.status]}>
            {tSafe(`hr.variablePay.status.${entry.status}`, STATUS_FALLBACK[entry.status])}
          </Badge>
          {entry.payRun ? <span className="text-muted-foreground text-xs">{entry.payRun.number}</span> : null}
          {entry.source === "csv" ? <span className="text-muted-foreground text-xs">CSV</span> : null}
        </span>
      ),
    },
    {
      id: "actions",
      header: <span className="sr-only">{tSafe("common.actions", "Actions")}</span>,
      cell: (entry) =>
        canManage && entry.status === "pending" ? (
          <Button type="button" variant="ghost" size="sm" disabled={busy !== null} onClick={() => void cancel(entry)} aria-label={tSafe("hr.variablePay.cancelEntry", "Cancel this entry")}>
            {busy === entry.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <XCircle className="h-4 w-4" />}
          </Button>
        ) : null,
      className: "w-[1%]",
      hideable: false,
    },
  ];

  return (
    <div className="space-y-3" data-testid="variable-pay-entries">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={status} onValueChange={(value) => setStatus(value as StatusFilter)}>
          <SelectTrigger className="w-44" aria-label={tSafe("hr.variablePay.state", "State")}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(["pending", "applied", "cancelled"] as const).map((value) => (
              <SelectItem key={value} value={value}>
                {tSafe(`hr.variablePay.status.${value}`, STATUS_FALLBACK[value])}
              </SelectItem>
            ))}
            <SelectItem value="all">{tSafe("common.all", "All")}</SelectItem>
          </SelectContent>
        </Select>
        {canManage ? (
          <Button type="button" variant="outline" className="ms-auto" onClick={() => setImporting(true)} data-testid="variable-pay-import">
            <FileUp className="me-1.5 h-4 w-4" />
            {tSafe("hr.variablePay.import", "Import CSV")}
          </Button>
        ) : null}
      </div>
      {list ? (
        <DataTable
          data={list.items}
          columns={columns}
          keyField="id"
          toolbarLayout={header.toolbarLayout}
          appearance={header.appearance}
          emptyMessage={tSafe("hr.variablePay.noEntries", "Nothing here.")}
        />
      ) : (
        <Loader2 className="text-muted-foreground h-5 w-5 animate-spin" aria-hidden />
      )}
      {list?.truncated ? <p className="text-muted-foreground text-xs">{tSafe("hr.variablePay.entriesTruncated", "Only the latest 500 are shown.")}</p> : null}
      {importing ? (
        <ImportDialog
          example={{ code: people[0]?.code ?? "EMP-000001", type: types.find((type) => type.basis === "manual")?.name ?? "Service charge" }}
          onOpenChange={setImporting}
          onDone={() => {
            setImporting(false);
            onChanged();
            void load(status);
          }}
        />
      ) : null}
    </div>
  );
}

function ImportDialog({ example, onOpenChange, onDone }: { example: { code: string; type: string }; onOpenChange: (open: boolean) => void; onDone: () => void }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const requestKey = useRequestKey("hr-variable-pay-import");
  const [csv, setCsv] = useState("");
  const [checked, setChecked] = useState<VariablePayImportResult | null>(null);
  const [busy, setBusy] = useState(false);

  const readFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setCsv(await file.text());
    setChecked(null);
  };

  const send = async (dryRun: boolean) => {
    setBusy(true);
    try {
      const result = await apiClient.post<VariablePayImportResult>(
        "/api/hr/variable-pay/import",
        { csv, dryRun },
        { headers: { "Idempotency-Key": dryRun ? `hr-variable-pay-check-${crypto.randomUUID()}` : requestKey.current() } },
      );
      if (dryRun) {
        setChecked(result);
      } else {
        requestKey.settle();
        toast.success(tSafe("hr.variablePay.imported", "{count, plural, one {# entry was} other {# entries were}} brought in", { count: result.imported }));
        onDone();
      }
    } catch (error) {
      if (!dryRun) requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.variablePay.importFailed", "The file was not brought in")));
    } finally {
      setBusy(false);
    }
  };

  const problem = (row: VariablePayImportRow) =>
    row.problem
      ? tSafe(`hr.variablePay.problems.${row.problem.kind}`, PROBLEM_FALLBACK[row.problem.kind], {
          field: tSafe(`hr.variablePay.fields.${row.problem.field}`, FIELD_FALLBACK[row.problem.field]),
        })
      : null;

  return (
    <Dialog open onOpenChange={(open) => (busy ? undefined : onOpenChange(open))}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="variable-pay-import-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.variablePay.importTitle", "Import variable pay")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.variablePay.importHint", "Columns: code, type, day, quantity, amount (and a note). The type is a type given by hand; give how many when it has an amount each, else the amount. Every row comes in, or none does.")}
          </DialogDescription>
        </DialogHeader>
        <pre className="bg-muted overflow-x-auto rounded-md p-2 text-xs">{`code,type,day,quantity,amount\n${example.code},${example.type},2027-06-30,,1500`}</pre>
        <input type="file" accept=".csv,text/csv" onChange={(event) => void readFile(event)} disabled={busy} className="text-sm" />
        <Textarea
          value={csv}
          rows={5}
          onChange={(event) => {
            setCsv(event.target.value);
            setChecked(null);
          }}
          placeholder={tSafe("hr.variablePay.pasteHint", "Or paste the rows here")}
          disabled={busy}
          data-testid="variable-pay-import-text"
        />
        {checked ? (
          <div className="space-y-2">
            <p className="text-sm">
              {checked.problems
                ? tSafe("hr.variablePay.checkProblems", "{count, plural, one {# row needs} other {# rows need}} fixing before anything comes in.", { count: checked.problems })
                : tSafe("hr.variablePay.checkReady", "{count, plural, one {# row is} other {# rows are}} ready to come in.", { count: checked.rows.length })}
            </p>
            <TableFrame>
              <TableHeader>
                <TableRow>
                  <TableHead>#</TableHead>
                  <TableHead>{tSafe("hr.payRuns.employee", "Employee")}</TableHead>
                  <TableHead>{tSafe("hr.variablePay.type", "Type")}</TableHead>
                  <TableHead>{tSafe("hr.variablePay.gridDay", "Day")}</TableHead>
                  <TableHead className="text-right">{tSafe("hr.payRuns.amount", "Amount")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {checked.rows.slice(0, 200).map((row) => (
                  <TableRow key={row.row} className={row.problem ? "bg-red-50/50 dark:bg-red-950/20" : undefined}>
                    <TableCell className="tabular-nums">{row.row}</TableCell>
                    <TableCell>
                      {row.employeeName ?? row.code}
                      {row.problem ? <span className="text-destructive block text-xs">{problem(row)}</span> : null}
                    </TableCell>
                    <TableCell>{row.type}</TableCell>
                    <TableCell className="whitespace-nowrap">{row.day}</TableCell>
                    <TableCell className="text-right tabular-nums">{row.amount !== null ? money(row.amount) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          </div>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          {checked && checked.problems === 0 ? (
            <Button type="button" onClick={() => void send(false)} disabled={busy} data-testid="variable-pay-import-confirm">
              {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("hr.variablePay.importConfirm", "Bring {count, plural, one {# row} other {# rows}} in", { count: checked.rows.length })}
            </Button>
          ) : (
            <Button type="button" onClick={() => void send(true)} disabled={busy || !csv.trim()} data-testid="variable-pay-import-check">
              {busy ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("hr.variablePay.check", "Check the file")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
