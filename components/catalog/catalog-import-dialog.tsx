"use client";

import { useId, useState, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { Download } from "@/components/icons/i/download";
import { FileSpreadsheet } from "@/components/icons/i/file-spreadsheet";
import { Loader2 } from "@/components/icons/i/loader-2";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { UploadCloud } from "@/components/icons/i/upload-cloud";
import { X } from "@/components/icons/i/x";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { csvLine } from "@/lib/catalog/csv";
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_ROWS } from "@/lib/products/import-limits";
import { cn } from "@/lib/utils";

/**
 * The import dialog of the category and brand lists: the product dialog's
 * flow (sample, drop zone, rules, result with per-row errors and a
 * downloadable error list) for the two flat catalog files. What differs is
 * handed in: the title, the rules, the columns and the sample.
 */

type CatalogImportResult = {
  created: number;
  updated: number;
  failed: number;
  /** Row 0 is a problem with the file as a whole. */
  errors: { row: number; message: string }[];
  warnings?: string[];
};

export interface CatalogCsvSample {
  filename: string;
  /** The header row, then the examples. */
  rows: readonly (readonly string[])[];
}

interface CatalogImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The list's import-export route. */
  endpoint: string;
  /** Called once an import created or updated at least one row. */
  onImported: () => void;
  /** "Import categories": the heading, and the button that starts the import. */
  title: string;
  description: string;
  /** How rows are matched and what they need, one line each. */
  rules: string[];
  /** The CSV's column names, as the importer reads them. */
  columns: readonly string[];
  sample: CatalogCsvSample;
}

/** Errors listed in the dialog; the downloadable list carries all of them. */
const VISIBLE_ERRORS = 100;

/** Without it Excel reads a UTF-8 file as Latin-1. */
const BYTE_ORDER_MARK = "\uFEFF";

const MAX_FILE_MB = MAX_IMPORT_FILE_BYTES / (1024 * 1024);

function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

/** The sample file, built here: the byte-order mark first, so Excel reads it as UTF-8. */
export function downloadCatalogSample(sample: CatalogCsvSample) {
  const text = `${BYTE_ORDER_MARK}${sample.rows.map((row) => csvLine(row)).join("\n")}`;
  saveBlob(new Blob([text], { type: "text/csv;charset=utf-8" }), sample.filename);
}

/** Download the list's CSV from `endpoint`. Throws when the request fails. */
export async function downloadCatalogExport(endpoint: string, params: URLSearchParams, filename: string) {
  const query = params.toString();
  const response = await fetch(query ? `${endpoint}?${query}` : endpoint);
  if (!response.ok) throw new Error("Export failed");
  saveBlob(await response.blob(), filename);
}

function formatFileSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function CatalogImportDialog({
  open,
  onOpenChange,
  endpoint,
  onImported,
  title,
  description,
  rules,
  columns,
  sample,
}: CatalogImportDialogProps) {
  const t = useTranslations("admin.productsDataTable.importDialog");
  const tSafe = useFallbackTranslator(useTranslations());
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [result, setResult] = useState<{ fileName: string; data: CatalogImportResult } | null>(null);

  const reset = () => {
    setFile(null);
    setFileError(null);
    setRequestError(null);
    setResult(null);
  };

  const handleOpenChange = (next: boolean) => {
    // Closing mid-import would hide the outcome of a request still writing.
    if (isImporting) return;
    onOpenChange(next);
    if (!next) reset();
  };

  const pickFile = (candidate: File | undefined) => {
    if (!candidate) return;
    setRequestError(null);
    if (!/\.csv$/i.test(candidate.name)) {
      setFile(null);
      setFileError(tSafe("catalog.importDialog.wrongType", "Choose a .csv file."));
      return;
    }
    if (candidate.size > MAX_IMPORT_FILE_BYTES) {
      setFile(null);
      setFileError(t("fileTooLarge", { size: MAX_FILE_MB }));
      return;
    }
    setFileError(null);
    setFile(candidate);
  };

  const handleDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setIsDragging(false);
    pickFile(event.dataTransfer.files?.[0]);
  };

  const handleImport = async () => {
    if (!file || isImporting) return;
    setIsImporting(true);
    setRequestError(null);
    try {
      const body = new FormData();
      body.append("file", file);
      const response = await fetch(endpoint, { method: "POST", body });
      const payload = (await response.json().catch(() => null)) as {
        success?: boolean;
        data?: CatalogImportResult;
        message?: string;
        error?: string;
      } | null;
      if (!response.ok || !payload?.success || !payload.data) {
        setRequestError(payload?.message || payload?.error || t("requestFailed"));
        return;
      }
      setResult({ fileName: file.name, data: payload.data });
      if (payload.data.created > 0 || payload.data.updated > 0) onImported();
    } catch {
      setRequestError(t("requestFailed"));
    } finally {
      setIsImporting(false);
    }
  };

  const data = result?.data;
  const rowLabel = (row: number) => (row === 0 ? t("fileLabel") : t("rowLabel", { row }));
  const fileRejected = Boolean(data && data.created === 0 && data.updated === 0 && data.errors.some((error) => error.row === 0));

  const downloadErrors = () => {
    if (!result) return;
    const lines = [
      "row,message",
      ...result.data.errors.map((error) => csvLine([error.row === 0 ? "file" : error.row, error.message])),
    ];
    const baseName = result.fileName.replace(/\.[^.]+$/, "");
    saveBlob(new Blob([`${BYTE_ORDER_MARK}${lines.join("\n")}`], { type: "text/csv;charset=utf-8" }), `${baseName}-import-errors.csv`);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" showCloseButton={!isImporting}>
        <DialogHeader>
          <DialogTitle>{!data ? title : fileRejected ? t("resultFailedTitle") : t("resultTitle")}</DialogTitle>
          <DialogDescription className="break-words">{result ? result.fileName : description}</DialogDescription>
        </DialogHeader>

        {data ? (
          <div className="min-w-0 space-y-4">
            {!fileRejected && (
              <div className="grid grid-cols-3 gap-3">
                {[
                  { label: t("created"), value: data.created, tone: "text-emerald-600 dark:text-emerald-400" },
                  { label: t("updated"), value: data.updated, tone: "text-sky-600 dark:text-sky-400" },
                  { label: t("failed"), value: data.failed, tone: data.failed > 0 ? "text-destructive" : "text-muted-foreground" },
                ].map((stat) => (
                  <div key={stat.label} className="rounded-lg border px-3 py-3 text-center">
                    <p className={cn("text-2xl font-semibold tabular-nums", stat.tone)}>{stat.value}</p>
                    <p className="mt-0.5 text-xs text-muted-foreground">{stat.label}</p>
                  </div>
                ))}
              </div>
            )}

            {data.warnings && data.warnings.length > 0 && (
              <div className="flex gap-2 rounded-lg border border-amber-300/60 bg-amber-50 px-3 py-2.5 text-sm text-amber-900 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <div className="min-w-0 space-y-1">
                  <p className="font-medium">{t("warnings")}</p>
                  {data.warnings.map((warning) => (
                    <p key={warning} className="break-words">
                      {warning}
                    </p>
                  ))}
                </div>
              </div>
            )}

            {data.errors.length > 0 && (
              <div className="overflow-hidden rounded-lg border">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/40 px-3 py-2">
                  <p className="text-sm font-medium">{t("errorsTitle")}</p>
                  <Button type="button" variant="ghost" size="sm" onClick={downloadErrors}>
                    <Download className="h-4 w-4" />
                    {t("downloadErrors")}
                  </Button>
                </div>
                <ul className="max-h-64 divide-y overflow-y-auto text-sm">
                  {data.errors.slice(0, VISIBLE_ERRORS).map((error, index) => (
                    <li key={`${error.row}-${index}`} className="flex gap-3 px-3 py-2">
                      <span className="w-20 shrink-0 font-medium tabular-nums text-muted-foreground">{rowLabel(error.row)}</span>
                      <span className="min-w-0 break-words">{error.message}</span>
                    </li>
                  ))}
                </ul>
                {data.errors.length > VISIBLE_ERRORS && (
                  <p className="border-t px-3 py-2 text-xs text-muted-foreground">
                    {t("moreErrors", { count: data.errors.length - VISIBLE_ERRORS })}
                  </p>
                )}
              </div>
            )}
          </div>
        ) : (
          <div className="min-w-0 space-y-4">
            <div className="rounded-lg border bg-muted/40 p-4">
              <div className="flex gap-3">
                <FileSpreadsheet className="mt-0.5 h-5 w-5 shrink-0 text-action-ink" />
                <div className="min-w-0 space-y-3">
                  <p className="text-sm font-medium">{t("sampleTitle")}</p>
                  <Button type="button" variant="outline" size="sm" onClick={() => downloadCatalogSample(sample)}>
                    <Download className="h-4 w-4" />
                    {t("sampleCsv")}
                  </Button>
                </div>
              </div>
            </div>

            <input
              id={inputId}
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              disabled={isImporting}
              onChange={(event) => {
                pickFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
            {file ? (
              <div className="flex items-center gap-3 rounded-lg border px-4 py-3">
                <FileSpreadsheet className="h-5 w-5 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium">{file.name}</p>
                  <p className="text-xs text-muted-foreground">{formatFileSize(file.size)}</p>
                </div>
                <Button type="button" variant="ghost" size="icon-sm" disabled={isImporting} aria-label={t("removeFile")} onClick={() => setFile(null)}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ) : (
              <label
                htmlFor={inputId}
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={cn(
                  "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors hover:bg-muted/40",
                  isDragging && "border-primary bg-primary/5",
                )}
              >
                <UploadCloud className="h-7 w-7 text-muted-foreground" />
                <span className="text-sm font-medium">{t("dropTitle")}</span>
                <span className="text-xs text-muted-foreground">
                  {tSafe("catalog.importDialog.dropHintRows", "CSV · up to {rows} rows · {size} MB", { rows: MAX_IMPORT_ROWS.toLocaleString(), size: MAX_FILE_MB })}
                </span>
              </label>
            )}

            {(fileError || requestError) && (
              <div className="flex gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2.5 text-sm text-destructive">
                <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                <p className="min-w-0 break-words">{fileError || requestError}</p>
              </div>
            )}

            <div className="space-y-2">
              <p className="text-sm font-medium">{t("rulesTitle")}</p>
              <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                {rules.map((rule) => (
                  <li key={rule}>{rule}</li>
                ))}
                <li>{tSafe("catalog.importDialog.ruleBlank", "An empty cell keeps the current value.")}</li>
              </ul>
            </div>

            <details className="group rounded-lg border">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
                {t("columnsTitle")}
                <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="flex flex-wrap gap-2 border-t px-4 py-3">
                {columns.map((column) => (
                  <code key={column} className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
                    {column}
                  </code>
                ))}
              </div>
            </details>

            {isImporting && (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" />
                {t("importing")}
              </p>
            )}
          </div>
        )}

        <DialogFooter>
          {data ? (
            <>
              <Button type="button" variant="outline" onClick={reset}>
                {t("importAnother")}
              </Button>
              <Button type="button" onClick={() => handleOpenChange(false)}>
                {t("done")}
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" disabled={isImporting} onClick={() => handleOpenChange(false)}>
                {t("cancel")}
              </Button>
              <Button type="button" disabled={!file || isImporting} onClick={() => void handleImport()}>
                {isImporting && <Loader2 className="h-4 w-4 animate-spin" />}
                {title}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
