"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toast-notification";
import { StatStrip, StatStripCell } from "@/components/common/stat-strip";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { csvLine, parseCsv } from "@/lib/catalog/csv";
import {
  EMPLOYEE_IMPORT_CHUNK_ROWS,
  EMPLOYEE_IMPORT_MAX_FILE_BYTES,
  EMPLOYEE_IMPORT_MAX_ROWS,
  employeeCsvColumns,
  employeeImportSampleRows,
} from "@/lib/hr/employee-csv-columns";
import type { EmployeeImportProblem, EmployeeImportResult } from "@/lib/hr/employee-import";

type Stage = "choose" | "working" | "preview" | "done";

interface ReadFile {
  name: string;
  headers: string[];
  rows: Array<{ row: number; cells: string[] }>;
}

const EMPTY: EmployeeImportResult = { counts: { create: 0, update: 0, error: 0 }, problems: [], newDepartments: [] };

function merge(a: EmployeeImportResult, b: EmployeeImportResult): EmployeeImportResult {
  return {
    counts: { create: a.counts.create + b.counts.create, update: a.counts.update + b.counts.update, error: a.counts.error + b.counts.error },
    problems: [...a.problems, ...b.problems],
    newDepartments: [...new Set([...a.newDepartments, ...b.newDepartments])],
  };
}

/**
 * Employees → Import (docs/HRM_PLAN.md P39): a CSV read here, then sent a few
 * hundred rows at a time, first all of it as a preview that writes nothing,
 * then for real. A row with an existing number updates that file (its blank
 * cells keep what is there); any other row adds someone without a login.
 */
export function EmployeeImportDialog({
  open,
  onOpenChange,
  tiers,
  onFinished,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The importer's tiers: the sample file carries only the columns they may write. */
  tiers: { private: boolean; pay: boolean };
  onFinished: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [stage, setStage] = useState<Stage>("choose");
  const [file, setFile] = useState<ReadFile | null>(null);
  const [result, setResult] = useState<EmployeeImportResult>(EMPTY);

  const reset = () => {
    setStage("choose");
    setFile(null);
    setResult(EMPTY);
  };
  const close = (next: boolean) => {
    if (stage === "working") return;
    if (!next) {
      if (stage === "done") onFinished();
      reset();
    }
    onOpenChange(next);
  };

  const downloadSample = () => {
    const columns = employeeCsvColumns(tiers);
    const samples = employeeImportSampleRows().map((row) => columns.map((_, index) => row[index] ?? ""));
    const text = `﻿${[csvLine(columns.map((column) => column.header)), ...samples.map(csvLine)].join("\n")}`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "employees-sample.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const send = async (read: ReadFile, dryRun: boolean): Promise<EmployeeImportResult> => {
    let total = EMPTY;
    for (let start = 0; start < read.rows.length; start += EMPLOYEE_IMPORT_CHUNK_ROWS) {
      const chunk = await apiClient.post<EmployeeImportResult>("/api/hr/employees/import", {
        fileName: read.name,
        headers: read.headers,
        rows: read.rows.slice(start, start + EMPLOYEE_IMPORT_CHUNK_ROWS),
        dryRun,
      });
      total = merge(total, chunk);
    }
    return total;
  };

  const choose = async (picked: File | undefined) => {
    if (!picked) return;
    if (picked.size > EMPLOYEE_IMPORT_MAX_FILE_BYTES) {
      toast.error(tSafe("hr.employees.import.tooLarge", "That file is too large"));
      return;
    }
    const parsed = parseCsv(await picked.text());
    const rows = parsed.records.map((record) => ({ row: record.row, cells: parsed.headers.map((header) => record.values[header] ?? "") }));
    if (rows.length === 0) {
      toast.error(tSafe("hr.employees.import.noRows", "The file has no rows"));
      return;
    }
    if (rows.length > EMPLOYEE_IMPORT_MAX_ROWS) {
      toast.error(tSafe("hr.employees.import.tooMany", "At most {count} rows in one file", { count: EMPLOYEE_IMPORT_MAX_ROWS }));
      return;
    }
    const read = { name: picked.name, headers: parsed.headers, rows };
    setFile(read);
    setStage("working");
    try {
      setResult(await send(read, true));
      setStage("preview");
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.employees.import.failed", "The file could not be read")));
      reset();
    }
  };

  const run = async () => {
    if (!file) return;
    setStage("working");
    try {
      const done = await send(file, false);
      setResult(done);
      setStage("done");
      toast.success(
        tSafe("hr.employees.import.done", "{added} added, {updated} updated", { added: done.counts.create, updated: done.counts.update }),
      );
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.employees.import.failed", "The file could not be read")));
      setStage("preview");
    }
  };

  const problems = result.problems.filter((problem: EmployeeImportProblem) => problem.status === "error").slice(0, 50);

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-xl" data-testid="hr-employee-import">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.employees.import.title", "Import employees")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "hr.employees.import.hint",
              "A row with an existing employee number updates that file; blank cells keep what is there. Any other row adds someone without a login, and needs a name, a home branch code and a start date.",
            )}
          </DialogDescription>
        </DialogHeader>

        {stage === "choose" ? (
          <div className="space-y-3">
            <Button type="button" variant="outline" size="sm" onClick={downloadSample}>
              <Download className="me-2 h-4 w-4" />
              {tSafe("hr.employees.import.sample", "Download a sample file")}
            </Button>
            <div className="grid gap-1.5">
              <Label htmlFor="hr-import-file" required>{tSafe("hr.employees.import.file", "CSV file")}</Label>
              <Input id="hr-import-file" type="file" accept=".csv,text/csv" onChange={(event) => void choose(event.target.files?.[0])} />
            </div>
          </div>
        ) : null}

        {stage === "working" ? (
          <p className="text-muted-foreground flex items-center gap-2 py-6 text-sm">
            <Loader2 className="h-4 w-4 animate-spin" />
            {tSafe("hr.employees.import.working", "Reading the file…")}
          </p>
        ) : null}

        {stage === "preview" || stage === "done" ? (
          <div className="space-y-3">
            <StatStrip>
              <StatStripCell label={tSafe("hr.employees.import.toAdd", "New")} value={String(result.counts.create)} />
              <StatStripCell label={tSafe("hr.employees.import.toUpdate", "Updated")} value={String(result.counts.update)} />
              <StatStripCell label={tSafe("hr.employees.import.leftOut", "Left out")} value={String(result.counts.error)} tone={result.counts.error ? "rose" : undefined} />
            </StatStrip>
            {result.newDepartments.length > 0 ? (
              <p className="text-sm">
                {tSafe("hr.employees.import.newDepartments", "New departments: {names}", { names: result.newDepartments.join(", ") })}
              </p>
            ) : null}
            {problems.length > 0 ? (
              <ul className="max-h-60 space-y-1 overflow-y-auto rounded-lg border p-3 text-sm">
                {problems.map((problem) => (
                  <li key={`${problem.row}-${problem.message}`}>
                    <span className="font-medium">{tSafe("hr.employees.import.row", "Row {row}", { row: problem.row })}</span>: {problem.message}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          {stage === "preview" ? (
            <>
              <Button type="button" variant="outline" onClick={reset}>
                {tSafe("hr.employees.import.another", "Choose another file")}
              </Button>
              <Button type="button" disabled={result.counts.create + result.counts.update === 0} onClick={() => void run()}>
                <FileUp className="me-2 h-4 w-4" />
                {tSafe("hr.employees.import.run", "Import {count, plural, one {# row} other {# rows}}", {
                  count: result.counts.create + result.counts.update,
                })}
              </Button>
            </>
          ) : (
            <Button type="button" variant="outline" disabled={stage === "working"} onClick={() => close(false)}>
              {tSafe("hr.employees.import.close", "Close")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
