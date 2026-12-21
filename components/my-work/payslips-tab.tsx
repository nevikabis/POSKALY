"use client";

import { useEffect, useState, type ReactNode } from "react";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import { BonusBadge } from "@/components/hr/payroll/bonus-ui";
import { LINE_STATUS_BADGE, useFileDownload, usePayRunLabels, usePeriodText } from "@/components/hr/payroll/pay-run-ui";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { apiClient, describeApiError } from "@/lib/api/client";
import { isMissingHrFile, MyWorkLoadError } from "./load-error";
import type { MyPayslips } from "@/lib/hr/my-payslips";
import type { EmployeePayslipRow } from "@/lib/hr/pay-runs";

/**
 * My work → Payslips (docs/HRM_PLAN.md P29, P32): the signed-in person's own
 * payslips, one per approved pay run they were on, newest first, each as a
 * PDF. No permission: the server finds them by their session.
 */
export function MyPayslipsTab(): ReactNode {
  const { tSafe, money, lineStatus } = usePayRunLabels();
  const periodText = usePeriodText();
  const files = useFileDownload();
  const [rows, setRows] = useState<EmployeePayslipRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [noFile, setNoFile] = useState(false);

  useEffect(() => {
    let live = true;
    apiClient
      .get<MyPayslips>("/api/my-work/payslips")
      .then((answer) => live && setRows(answer.items))
      .catch((failure) => {
        if (!live) return;
        setNoFile(isMissingHrFile(failure));
        setError(describeApiError(failure, tSafe("hr.payslip.loadFailed", "The payslips could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [tSafe]);

  if (error) return <MyWorkLoadError message={error} noFile={noFile} />;

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.common.tabs.payslips", "Payslips") });
  const columns: DataTableColumn<EmployeePayslipRow>[] = [
    {
      id: "period",
      header: tSafe("hr.payRuns.period", "Period"),
      cell: (row) => (
        <div data-testid={`my-payslip-${row.number}`}>
          {/* HRM2: a bonus payslip is named by its bonus, not a period. */}
          <span className="font-medium">{row.kind === "bonus" ? (row.title ?? row.number) : periodText(row.periodStart, row.periodEnd)}</span>
          <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
            {row.kind === "bonus" ? <BonusBadge /> : null}
            {tSafe("hr.payRuns.payDayIs", "Pay day {day}", { day: row.payDay })}
          </span>
        </div>
      ),
    },
    { id: "gross", header: tSafe("hr.payRuns.gross", "Gross"), cell: (row) => money(row.gross), className: "hidden text-right tabular-nums sm:table-cell", headerClassName: "hidden text-right sm:table-cell" },
    {
      id: "deductions",
      header: tSafe("hr.payRuns.deductions", "Deductions"),
      cell: (row) => money(row.deductions),
      className: "hidden text-right tabular-nums md:table-cell",
      headerClassName: "hidden text-right md:table-cell",
    },
    { id: "net", header: tSafe("hr.payRuns.net", "Net pay"), cell: (row) => <span className="font-medium">{money(row.net)}</span>, className: "text-right tabular-nums", headerClassName: "text-right" },
    {
      id: "status",
      header: tSafe("hr.payRuns.paidColumn", "Paid"),
      cell: (row) => (
        <Badge variant="outline" className={LINE_STATUS_BADGE[row.lineStatus]}>
          {lineStatus(row.lineStatus)}
        </Badge>
      ),
      className: "hidden sm:table-cell",
      headerClassName: "hidden sm:table-cell",
    },
    {
      id: "pdf",
      header: <span className="sr-only">{tSafe("hr.payRuns.payslip", "Payslip (PDF)")}</span>,
      cell: (row) => (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          disabled={files.busy !== null}
          onClick={(event) => {
            event.stopPropagation();
            void files.download(`/api/my-work/payslips/${row.lineId}`, row.lineId);
          }}
          aria-label={tSafe("hr.payRuns.payslip", "Payslip (PDF)")}
          title={tSafe("hr.payRuns.payslip", "Payslip (PDF)")}
        >
          {files.busy === row.lineId ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileText className="h-4 w-4" />}
        </Button>
      ),
      className: "w-[1%]",
    },
  ];

  return (
    <div data-testid="my-work-payslips">
      <DataTable
        data={rows ?? []}
        columns={columns}
        keyField="lineId"
        isLoading={rows === null}
        toolbarLayout={header.toolbarLayout}
        appearance={header.appearance}
        emptyMessage={tSafe("hr.myPayslips.empty", "No payslips yet: yours appear here once a pay run with you on it is approved.")}
      />
    </div>
  );
}
