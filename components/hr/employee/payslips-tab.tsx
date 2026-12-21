"use client";

import { useEffect, useState, type ReactNode } from "react";
import { FileText } from "@/components/icons/i/file-text";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { buildAdminCommerceTableHeader } from "@/components/common/admin-commerce-table-header";
import type { EmployeeTabProps } from "@/components/hr/hr-tab-props";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableColumn } from "@/components/ui/data-table";
import { toast } from "@/components/ui/toast-notification";
import { hasPermission } from "@/lib/access/permissions";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { EmployeePayslipRow } from "@/lib/hr/pay-runs";
import { BonusBadge } from "@/components/hr/payroll/bonus-ui";
import { LINE_STATUS_BADGE, useFileDownload, usePayRunLabels, usePeriodText } from "@/components/hr/payroll/pay-run-ui";

/**
 * An employee's payslips (docs/HRM_PLAN.md P29, hr.view_pay): their pay on
 * each approved pay run, newest first, each as a PDF; a row's number opens
 * its pay run.
 */
export function EmployeePayslipsTab({ employeeId, permissions }: EmployeeTabProps): ReactNode {
  const { tSafe, money, lineStatus } = usePayRunLabels();
  const periodText = usePeriodText();
  const files = useFileDownload();
  const [rows, setRows] = useState<EmployeePayslipRow[] | null>(null);
  const allowed = hasPermission(permissions, "hr.view_pay");

  useEffect(() => {
    if (!allowed) return;
    let live = true;
    apiClient
      .get<{ items: EmployeePayslipRow[] }>("/api/hr/pay-runs/payslips", { query: { employeeId } })
      .then((answer) => live && setRows(answer.items))
      .catch((error) => live && toast.error(describeApiError(error, tSafe("hr.payslip.loadFailed", "The payslips could not be loaded"))));
    return () => {
      live = false;
    };
  }, [employeeId, allowed, tSafe]);

  if (!allowed) return <p className="text-muted-foreground text-sm">{tSafe("hr.payslip.noAccess", "Payslips need the View pay permission.")}</p>;

  const header = buildAdminCommerceTableHeader({ title: tSafe("hr.common.tabs.payslips", "Payslips") });
  const columns: DataTableColumn<EmployeePayslipRow>[] = [
    {
      id: "period",
      header: tSafe("hr.payRuns.period", "Period"),
      cell: (row) => (
        <div data-testid={`payslip-${row.number}`}>
          {/* HRM2: a bonus payslip is named by its bonus, not a period. */}
          <span className="font-medium">{row.kind === "bonus" ? (row.title ?? row.number) : periodText(row.periodStart, row.periodEnd)}</span>
          <span className="text-muted-foreground flex flex-wrap items-center gap-1.5 text-xs">
            <Link href={`/hr/payroll/${row.runId}`} className="font-mono hover:underline" onClick={(event) => event.stopPropagation()}>
              {row.number}
            </Link>
            {row.kind === "bonus" ? <BonusBadge /> : null}
            <span>· {tSafe("hr.payRuns.payDayIs", "Pay day {day}", { day: row.payDay })}</span>
            {row.payslipSentAt ? <span>· {tSafe("hr.payslip.emailed", "emailed")}</span> : null}
          </span>
        </div>
      ),
    },
    { id: "gross", header: tSafe("hr.payRuns.gross", "Gross"), cell: (row) => money(row.gross), className: "hidden text-right tabular-nums sm:table-cell", headerClassName: "hidden text-right sm:table-cell" },
    { id: "net", header: tSafe("hr.payRuns.net", "Net pay"), cell: (row) => <span className="font-medium">{money(row.net)}</span>, className: "text-right tabular-nums", headerClassName: "text-right" },
    {
      id: "status",
      header: tSafe("hr.payRuns.paidColumn", "Paid"),
      cell: (row) => (
        <Badge variant="outline" className={LINE_STATUS_BADGE[row.lineStatus]}>
          {lineStatus(row.lineStatus)}
        </Badge>
      ),
      className: "hidden md:table-cell",
      headerClassName: "hidden md:table-cell",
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
            void files.download(`/api/hr/pay-runs/${row.runId}/payslips`, row.lineId, { lineId: row.lineId });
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
    <div data-testid="employee-payslips">
      <DataTable
        data={rows ?? []}
        columns={columns}
        keyField="lineId"
        isLoading={rows === null}
        toolbarLayout={header.toolbarLayout}
        appearance={header.appearance}
        emptyMessage={tSafe("hr.payslip.empty", "No payslips yet: they appear here once a pay run with this person is approved.")}
      />
    </div>
  );
}
