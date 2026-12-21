"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import { Button } from "@/components/ui/button";
import type { DataTableAction } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/**
 * A report's Export menu: CSV and PDF of exactly what the screen shows, in
 * the same button, words and place as every list's (components/common/
 * list-export-action.tsx). A report names its own query — the period it
 * resolved, its branch and options — where a list repeats its URL.
 */
export function useReportExportAction(endpoint: string, params: Record<string, string>): DataTableAction {
  const tSafe = useFallbackTranslator(useTranslations());
  const { busy, download } = useReportDownload(endpoint, params);
  return useMemo(
    () => ({
      id: "export",
      label: busy ? tSafe("accounting.statements.downloading", "Preparing the file…") : tSafe("admin.productsDataTable.actions.export", "Export"),
      icon: <Download className="h-4 w-4" />,
      variant: "outline",
      disabled: busy !== null,
      items: [
        { id: "export-csv", label: tSafe("accounting.statements.downloadCsv", "CSV"), icon: <Download className="h-4 w-4" />, onClick: () => void download("csv") },
        { id: "export-pdf", label: tSafe("accounting.statements.downloadPdf", "PDF"), icon: <FileText className="h-4 w-4" />, onClick: () => void download("pdf") },
      ],
    }),
    [busy, download, tSafe],
  );
}

/** The Export menu on its own, as a button in the report toolbar: the action's own label, icon and items. */
export function ReportExportMenu({ action }: { action: DataTableAction }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="secondary" size="sm" disabled={action.disabled}>
          {action.icon}
          <span>{action.label}</span>
          <ChevronDown className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-44">
        {(action.items ?? []).map((item) => (
          <DropdownMenuItem key={item.id} onClick={item.onClick} disabled={item.disabled}>
            {item.icon}
            <span>{item.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
