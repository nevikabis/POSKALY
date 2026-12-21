"use client";

import { useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { FileText } from "@/components/icons/i/file-text";
import type { DataTableAction } from "@/components/ui/data-table";
import { useReportDownload } from "@/components/accounting/statements/statement-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";

/** The URL's query a list's file repeats: every filter, tab, search and sort, never the page. */
const NOT_IN_FILE = new Set(["page", "limit"]);

/**
 * A list's Export menu (2026-10-27): CSV and PDF of the list as filtered on
 * the screen, every page of it, in the screen's language, the same menu in
 * the same place on every list (`importExportAction` of
 * buildAdminCommerceTableHeader). `endpoint` answers `format=csv|pdf`; a
 * failed file says so in a toast instead of opening an error page.
 */
export function useListExportAction(endpoint: string): DataTableAction {
  const tSafe = useFallbackTranslator(useTranslations());
  const searchParams = useSearchParams();
  const params = useMemo(() => {
    const query: Record<string, string> = {};
    searchParams.forEach((value, key) => {
      if (!NOT_IN_FILE.has(key) && value && value !== "all") query[key] = value;
    });
    return query;
  }, [searchParams]);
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
