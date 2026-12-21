"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { useMoney } from "@/components/accounting/accounting-ui";
import { StatStrip, StatStripCell, StatStripSkeleton } from "@/components/common/stat-strip";
import { TableFrame, TOTAL_ROW } from "@/components/common/table-frame";
import { useStatutoryText } from "@/components/hr/employee/statutory-ui";
import type { HrContentProps } from "@/components/hr/hr-tab-props";
import Link from "@/components/language/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useRequestKey } from "@/hooks/use-request-key";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { OpeningImportResult, OpeningImportRow, OpeningProblem, PfRegister } from "@/lib/hr/statutory";

/** A sample opening balance file: the columns and one row. */
const SAMPLE_CSV = "code,day,pf_employee,pf_employer,gratuity\nEMP-000001,2026-06-30,45000,45000,30000\n";

/**
 * HR → Payroll → Provident fund (docs/HRM2_PLAN.md §4.8, Q19): everyone with
 * their membership and both shares, and what gratuity's provision holds while
 * gratuity is on; opening balances from a CSV file (`hr.manage_statutory`).
 * Shown while the fund is switched on.
 */
export function PfTab(_props: HrContentProps): ReactNode {
  const text = useStatutoryText();
  const { tSafe } = text;
  const money = useMoney();
  const [register, setRegister] = useState<PfRegister | null>(null);
  const [failed, setFailed] = useState(false);
  const [importing, setImporting] = useState(false);

  const load = useCallback(() => {
    apiClient
      .get<{ register: PfRegister }>("/api/hr/pf")
      .then((answer) => {
        setRegister(answer.register);
        setFailed(false);
      })
      .catch(() => setFailed(true));
  }, []);
  useEffect(load, [load]);

  if (failed) return <p className="text-sm text-muted-foreground">{tSafe("hr.pf.failed", "The provident fund could not be loaded.")}</p>;
  if (!register) return <StatStripSkeleton items={4} />;
  const people = register.rows.filter((row) => row.memberFrom !== null || row.total !== 0 || (row.gratuityProvided ?? 0) !== 0);

  return (
    <div className="space-y-4" data-testid="hr-pf-tab">
      <StatStrip>
        <StatStripCell label={tSafe("hr.pf.members", "Members")} value={String(register.totals.members)} />
        <StatStripCell label={tSafe("hr.pf.ownShare", "Own share")} value={money(register.totals.employee)} />
        <StatStripCell label={tSafe("hr.pf.businessShare", "Business's share")} value={money(register.totals.employer)} />
        <StatStripCell
          label={register.heldBy === "business" ? tSafe("hr.pf.heldTotalBusiness", "Held by the business") : tSafe("hr.pf.heldTotalFund", "Held by the fund")}
          value={money(register.totals.total)}
          strong
        />
        {register.totals.gratuityProvided !== null ? (
          <StatStripCell label={tSafe("hr.gratuity.provisionTotal", "Gratuity provided")} value={money(register.totals.gratuityProvided)} />
        ) : null}
      </StatStrip>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {register.heldBy === "business"
            ? tSafe("hr.pf.heldByBusiness", "The business keeps the fund and pays it back on their final pay run.")
            : tSafe("hr.pf.heldByFund", "A separate fund holds the money; posify keeps the record.")}{" "}
          {tSafe("hr.pf.payOutHint", "Pay what is kept back on to the fund with Pay runs → Pay out deductions, from Provident fund payable.")}
        </p>
        {register.canManage ? (
          <Button type="button" variant="outline" size="sm" onClick={() => setImporting(true)}>
            <FileUp className="mr-1.5 h-4 w-4" />
            {tSafe("hr.pf.importOpenings", "Import opening balances")}
          </Button>
        ) : null}
      </div>

      {people.length === 0 ? (
        <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">
          {tSafe("hr.pf.empty", "Nobody is a member yet. Set the percents and who joins in Settings → HR → Provident fund.")}
        </p>
      ) : (
        <TableFrame>
          <TableHeader>
            <TableRow>
              <TableHead>{tSafe("hr.pf.employee", "Employee")}</TableHead>
              <TableHead>{tSafe("hr.pf.memberFrom", "Member from")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.pf.ownShare", "Own share")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.pf.businessShare", "Business's share")}</TableHead>
              <TableHead className="text-right">{tSafe("hr.pf.total", "Balance")}</TableHead>
              {register.gratuityOn ? <TableHead className="text-right">{tSafe("hr.gratuity.provided", "Provided")}</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {people.map((row) => (
              <TableRow key={row.employeeId}>
                <TableCell>
                  <Link href={`/hr/employees/${row.employeeId}?tab=pay`} className="font-medium hover:underline">
                    {row.name}
                  </Link>
                  <span className="ml-2 text-xs text-muted-foreground">{row.code}</span>
                  {row.status === "ended" ? (
                    <Badge variant="outline" className="ml-2">
                      {tSafe("hr.pf.left", "Left")}
                    </Badge>
                  ) : null}
                </TableCell>
                <TableCell className="whitespace-nowrap">{row.memberFrom ? text.day(row.memberFrom) : "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{money(row.employee)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(row.employer)}</TableCell>
                <TableCell className="text-right tabular-nums">{money(row.total)}</TableCell>
                {register.gratuityOn ? <TableCell className="text-right tabular-nums">{money(row.gratuityProvided)}</TableCell> : null}
              </TableRow>
            ))}
            <TableRow className={TOTAL_ROW}>
              <TableCell colSpan={2}>{tSafe("hr.pf.totalRow", "Total")}</TableCell>
              <TableCell className="text-right tabular-nums">{money(register.totals.employee)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(register.totals.employer)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(register.totals.total)}</TableCell>
              {register.gratuityOn ? <TableCell className="text-right tabular-nums">{money(register.totals.gratuityProvided)}</TableCell> : null}
            </TableRow>
          </TableBody>
        </TableFrame>
      )}

      <OpeningImportDialog open={importing} gratuityOn={register.gratuityOn} onOpenChange={setImporting} onSaved={load} />
    </div>
  );
}

function OpeningImportDialog({ open, gratuityOn, onOpenChange, onSaved }: { open: boolean; gratuityOn: boolean; onOpenChange: (open: boolean) => void; onSaved: () => void }) {
  const text = useStatutoryText();
  const { tSafe } = text;
  const money = useMoney();
  const requestKey = useRequestKey("pf-openings");
  const [csv, setCsv] = useState<string | null>(null);
  const [rows, setRows] = useState<OpeningImportRow[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setCsv(null);
    setRows(null);
    requestKey.reset();
  }, [open, requestKey]);

  const problems: Record<OpeningProblem, string> = {
    unknownCode: tSafe("hr.pf.problems.unknownCode", "No employee has this code"),
    notAllowed: tSafe("hr.pf.problems.notAllowed", "Not one of your branches' people"),
    badDay: tSafe("hr.pf.problems.badDay", "The day is not YYYY-MM-DD"),
    badAmount: tSafe("hr.pf.problems.badAmount", "An amount is not a number of 0 or more"),
    nothing: tSafe("hr.pf.problems.nothing", "No amount given"),
    repeated: tSafe("hr.pf.problems.repeated", "This employee is on the file twice"),
    gratuityOff: tSafe("hr.pf.problems.gratuityOff", "Gratuity is switched off"),
  };

  const readFile = async (file: File | undefined) => {
    if (!file) return;
    const content = await file.text();
    setCsv(content);
    try {
      const answer = await apiClient.post<OpeningImportResult>("/api/hr/pf/openings", { csv: content, dryRun: true });
      setRows(answer.rows);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.pf.importFailed", "The file could not be read")));
    }
  };

  const ready = rows?.filter((row) => !row.problem) ?? [];
  const save = async () => {
    if (csv === null || ready.length === 0) return;
    setBusy(true);
    try {
      const answer = await apiClient.post<OpeningImportResult>("/api/hr/pf/openings", { csv }, { headers: { "Idempotency-Key": requestKey.current() } });
      requestKey.settle();
      toast.success(tSafe("hr.pf.openingsSaved", "{count, plural, one {Opening balances recorded for # person} other {Opening balances recorded for # people}}", { count: answer.saved }));
      onOpenChange(false);
      onSaved();
    } catch (error) {
      requestKey.settle(error);
      toast.error(describeApiError(error, tSafe("hr.pf.importFailed", "The file could not be read")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl" data-testid="pf-openings-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.pf.importOpenings", "Import opening balances")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "hr.pf.importHint",
              "Columns: code, day (YYYY-MM-DD), pf_employee, pf_employer, gratuity. Leave a figure empty to skip it; importing again replaces it. This records the balances only: enter the matching opening balance in Accounting.",
            )}
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-wrap items-center gap-3">
          <Input type="file" accept=".csv,text/csv" className="max-w-xs" onChange={(event) => void readFile(event.target.files?.[0])} />
          <a href={`data:text/csv;charset=utf-8,${encodeURIComponent(SAMPLE_CSV)}`} download="opening-balances-sample.csv" className="text-sm text-action-ink hover:underline">
            {tSafe("hr.pf.sample", "Download a sample file")}
          </a>
        </div>
        {rows === null ? null : rows.length === 0 ? (
          <p className="rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground">{tSafe("hr.pf.nothingToImport", "Nothing to import.")}</p>
        ) : (
          <TableFrame className="max-h-80 overflow-y-auto">
            <TableHeader>
              <TableRow>
                <TableHead>{tSafe("hr.pf.employee", "Employee")}</TableHead>
                <TableHead>{tSafe("hr.pf.day", "Day")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.pf.ownShare", "Own share")}</TableHead>
                <TableHead className="text-right">{tSafe("hr.pf.businessShare", "Business's share")}</TableHead>
                {gratuityOn ? <TableHead className="text-right">{tSafe("hr.gratuity.cardTitle", "Gratuity")}</TableHead> : null}
                <TableHead>{tSafe("hr.pf.check", "Check")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.row} className={row.problem ? "opacity-60" : undefined}>
                  <TableCell>
                    {row.name ?? "—"} <span className="text-xs text-muted-foreground">{row.code}</span>
                  </TableCell>
                  <TableCell className="whitespace-nowrap">{/^\d{4}-\d{2}-\d{2}$/.test(row.day) ? text.day(row.day) : row.day}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(row.pfEmployee)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(row.pfEmployer)}</TableCell>
                  {gratuityOn ? <TableCell className="text-right tabular-nums">{money(row.gratuity)}</TableCell> : null}
                  <TableCell className={row.problem ? "text-rose-600 dark:text-rose-400" : "text-green-700 dark:text-green-400"}>
                    {row.problem ? problems[row.problem] : tSafe("hr.pf.ready", "Ready")}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </TableFrame>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {tSafe("hr.pf.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={ready.length === 0 || busy} onClick={() => void save()}>
            {busy ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.pf.recordCount", "{count, plural, one {Record # person} other {Record # people}}", { count: ready.length })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
