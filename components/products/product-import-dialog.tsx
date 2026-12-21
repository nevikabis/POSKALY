"use client";

import { useId, useMemo, useState, type DragEvent } from "react";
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
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { csvLine } from "@/lib/catalog/csv";
import { MAX_IMPORT_FILE_BYTES, MAX_IMPORT_ROWS } from "@/lib/products/import-limits";
import { MAX_PRODUCT_MEDIA } from "@/lib/products/media-limits";
import { cn } from "@/lib/utils";

type ProductImportResult = {
  created: number;
  updated: number;
  failed: number;
  /** Row 0 is a problem with the file as a whole. */
  errors: { row: number; message: string }[];
  warnings?: string[];
};

interface ProductImportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The products import-export route; its sample file lives under `/sample`. */
  endpoint: string;
  /** Called once an import created or updated at least one product. */
  onImported: () => void;
  /** Posmic D-837: a pharmacy's file also takes the medicine columns, which the guide lists. */
  medicines?: boolean;
  /** Posmic D-835: an electronics shop's file also takes serials, warranty and the specification columns. */
  devices?: boolean;
  /** Posmic D-835: an auto parts shop's file also takes warranty and the auto parts specification columns. */
  parts?: boolean;
}

/** Errors listed in the dialog; the downloadable list carries all of them. */
const VISIBLE_ERRORS = 100;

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

/** Download the sample import file from `endpoint`. Throws when the request fails. */
export async function downloadProductImportSample(endpoint: string) {
  const response = await fetch(`${endpoint}/sample`);
  if (!response.ok) throw new Error("Sample download failed");
  saveBlob(await response.blob(), "product-import-sample.csv");
}

function formatFileSize(bytes: number) {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/**
 * The product file's import dialog: main-app's (sample, drop zone, rules,
 * column guide, result with per-row errors and a downloadable error list) for
 * this product file (lib/products/import-export.ts).
 */
export function ProductImportDialog({ open, onOpenChange, endpoint, onImported, medicines = false, devices = false, parts = false }: ProductImportDialogProps) {
  const t = useTranslations("admin.productsDataTable.importDialog");
  const tSafe = useFallbackTranslator(useTranslations());
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [requestError, setRequestError] = useState<string | null>(null);
  const [result, setResult] = useState<{ fileName: string; data: ProductImportResult } | null>(null);

  const columnGuide = useMemo(
    () => [
      { column: "name", required: true, help: tSafe("catalog.importDialog.columns.name", "The product's name. Required for a new product.") },
      { column: "price", required: true, help: tSafe("catalog.importDialog.columns.price", "A plain number such as 24.99, without currency symbols.") },
      { column: "sku", help: tSafe("catalog.importDialog.columns.sku", "Finds the product to update when there is no id. Must not be shared by two products.") },
      { column: "barcode", help: tSafe("catalog.importDialog.columns.barcode", "Must be unique. Empty on a new product makes an internal EAN-13.") },
      { column: "id", help: tSafe("catalog.importDialog.columns.id", "From an export: updates exactly that product.") },
      { column: "kind", help: tSafe("catalog.importDialog.columns.kind", "stock, service, gift_card or combo (default stock).") },
      { column: "status", help: tSafe("catalog.importDialog.columns.status", "active, draft or archived (default active).") },
      { column: "category", help: tSafe("catalog.importDialog.columns.category", "An existing category's name, slug or path such as Food > Snacks.") },
      { column: "brand", help: tSafe("catalog.importDialog.columns.brand", "An existing brand's name.") },
      { column: "unit", help: tSafe("catalog.importDialog.columns.unit", "An existing unit's symbol, such as kg.") },
      { column: "comparePrice", help: tSafe("catalog.importDialog.columns.comparePrice", "The was-price shown beside the price.") },
      { column: "cost", help: tSafe("catalog.importDialog.columns.cost", "Cost per unit. Empty keeps the stored cost; only read when you may see costs.") },
      { column: "chargeTax", help: tSafe("catalog.importDialog.columns.chargeTax", "true or false. false sells it tax-free.") },
      { column: "taxGroup", help: tSafe("catalog.importDialog.columns.taxGroup", "A tax group's code or name from Settings → Tax; empty inherits.") },
      { column: "trackStock", help: tSafe("catalog.importDialog.columns.trackStock", "true or false.") },
      { column: "allowNegative", help: tSafe("catalog.importDialog.columns.allowNegative", "true lets the POS sell below zero.") },
      { column: "trackBatches", help: tSafe("catalog.importDialog.columns.trackBatches", "true keeps units by batch, with an expiry date.") },
      {
        column: "shelfLifeDays",
        help: tSafe("catalog.importDialog.columns.shelfLifeDays", "Days a batch keeps from its manufacture date (only with trackBatches). Fills the expiry when only the manufacture date is given."),
      },
      {
        column: "expiryAlertDays",
        help: tSafe("catalog.importDialog.columns.expiryAlertDays", "Days before a batch's expiry its alert starts (only with trackBatches). Empty uses Settings → Notifications."),
      },
      { column: "reorderLevel", help: tSafe("catalog.importDialog.columns.reorderLevel", "Low-stock alert below this number.") },
      { column: "description", help: tSafe("catalog.importDialog.columns.description", "Plain text.") },
      { column: "tags", help: tSafe("catalog.importDialog.columns.tags", "Separated by | or commas.") },
      {
        column: "images",
        help: tSafe("catalog.importDialog.columns.images", "Public https:// links separated by |, at most {max}.", { max: MAX_PRODUCT_MEDIA }),
      },
      { column: "options / variants", help: tSafe("catalog.importDialog.columns.variants", "JSON, as an export writes them. Variants keep their ids and barcodes.") },
      {
        column: "comboPriceMode",
        help: tSafe(
          "catalog.importDialog.columns.comboPriceMode",
          "A combo only: fixed sells at the price column; percent_off sells at its parts' prices less comboPercentOff, and needs no price.",
        ),
      },
      { column: "comboPercentOff", help: tSafe("catalog.importDialog.columns.comboPercentOff", "A combo only: the percent off its parts' total, such as 15.") },
      {
        column: "comboItems",
        help: tSafe(
          "catalog.importDialog.columns.comboItems",
          "A combo only: its parts as JSON, each by its SKU and quantity, as an export writes them. A variant goes by its own SKU; a part can be a row above in the same file.",
        ),
      },
      // Posmic D-837: a pharmacy's medicine columns.
      ...(medicines
        ? [
            { column: "generic", help: tSafe("productProfile.importHelp.generic", "Each generic with its strength, joined by a plus: Amoxicillin 500 mg + Clavulanic acid 125 mg.") },
            { column: "dosageForm", help: tSafe("productProfile.importHelp.dosageForm", "tablet, capsule, syrup, injection, cream, …") },
            { column: "prescription", help: tSafe("productProfile.importHelp.prescription", "true marks it prescription only (an Rx badge).") },
            { column: "medicineStorage", help: tSafe("productProfile.importHelp.medicineStorage", "room, refrigerated or frozen.") },
          ]
        : []),
      // Posmic D-835: an electronics shop's device columns.
      ...(devices
        ? [
            { column: "serials", help: tSafe("productProfile.importHelp.serials", "true keeps each unit's serial number or IMEI (a stock item counted by the unit, without batches).") },
            { column: "warrantyMonths", help: tSafe("productProfile.importHelp.warrantyMonths", "Months of warranty from the day a unit is sold, 1 to 600; 0 for none.") },
            { column: "ram_gb, storage_gb, network, …", help: tSafe("productProfile.importHelp.specs", "One column per specification field, by its key (Products → Find and compare): a number for RAM and storage in GB, one of the field's choices, or true or false.") },
          ]
        : []),
      // Posmic D-835: an auto parts shop's part columns.
      ...(parts && !devices
        ? [
            { column: "warrantyMonths", help: tSafe("productProfile.importHelp.partWarrantyMonths", "Months of warranty from the day it is sold (a battery or a tyre), 1 to 600; 0 for none.") },
            { column: "viscosity, api_class, tyre_size, part_condition, …", help: tSafe("productProfile.importHelp.partSpecs", "One column per auto parts specification field, by its key (Products → Find and compare): one of the field's choices (10W-40, SN, Genuine, …), a number for load index, Ah and cranking amps, or text for a tyre size.") },
          ]
        : []),
    ],
    [devices, medicines, parts, tSafe],
  );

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

  const handleDownloadSample = async () => {
    setDownloading(true);
    try {
      await downloadProductImportSample(endpoint);
    } catch {
      toast.error(t("sampleFailed"));
    } finally {
      setDownloading(false);
    }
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
        data?: ProductImportResult;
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
  const nothingImported = Boolean(data && data.created === 0 && data.updated === 0);
  const fileRejected = Boolean(nothingImported && data?.errors.some((error) => error.row === 0));

  const downloadErrors = () => {
    if (!result) return;
    const lines = [
      "row,message",
      ...result.data.errors.map((error) => csvLine([error.row === 0 ? "file" : error.row, error.message])),
    ];
    const baseName = result.fileName.replace(/\.[^.]+$/, "");
    saveBlob(new Blob([`﻿${lines.join("\n")}`], { type: "text/csv;charset=utf-8" }), `${baseName}-import-errors.csv`);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" showCloseButton={!isImporting}>
        <DialogHeader>
          <DialogTitle>{!data ? t("title") : fileRejected ? t("resultFailedTitle") : t("resultTitle")}</DialogTitle>
          <DialogDescription className="break-words">
            {result ? result.fileName : tSafe("catalog.importDialog.description", "Add or update products from a CSV file.")}
          </DialogDescription>
        </DialogHeader>

        {data ? (
          <div className="min-w-0 space-y-4">
            {!fileRejected && (
              <div className="grid grid-cols-3 gap-3">
                {[
                  { label: t("created"), value: data.created, tone: "text-status-success-ink" },
                  { label: t("updated"), value: data.updated, tone: "text-status-info-ink" },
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
              <div className="flex gap-2 rounded-lg border border-status-warning-line/60 bg-status-warning-soft px-3 py-2.5 text-sm text-status-warning-ink">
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
              <div className="space-y-2">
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
                {!fileRejected && (
                  <p className="text-xs text-muted-foreground">
                    {tSafe("catalog.importDialog.errorsHint", "Fix these rows in your file and import it again. Rows with an id or SKU update the products this import already created instead of adding copies.")}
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
                  <div className="space-y-1">
                    <p className="text-sm font-medium">{t("sampleTitle")}</p>
                    <p className="text-sm text-muted-foreground">
                      {tSafe("catalog.importDialog.sampleDescription", "Start from the sample: its rows are filed under your own categories and units.")}
                    </p>
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={downloading} onClick={() => void handleDownloadSample()}>
                    {downloading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />}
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
                  {tSafe("catalog.importDialog.dropHint", "CSV · up to {rows} products · {size} MB", { rows: MAX_IMPORT_ROWS.toLocaleString(), size: MAX_FILE_MB })}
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
              <ul className="list-disc space-y-1 ps-5 text-sm text-muted-foreground">
                <li>{tSafe("catalog.importDialog.rules.match", "A row updates the product with its id, else its SKU, else its barcode; otherwise it creates one.")}</li>
                <li>{t("rules.blank")}</li>
                <li>
                  {tSafe(
                    "catalog.importDialog.rules.references",
                    "Categories, brands, units and tax groups must already exist; a row naming an unknown one fails and says so.",
                  )}
                </li>
                <li>{tSafe("catalog.importDialog.rules.stock", "Stock is never imported here: opening stock comes in through Inventory.")}</li>
              </ul>
            </div>

            <details className="group rounded-lg border">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-sm font-medium [&::-webkit-details-marker]:hidden">
                {t("columnsTitle")}
                <ChevronDown className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <dl className="divide-y border-t text-sm">
                {columnGuide.map((entry) => (
                  <div key={entry.column} className="grid gap-1 px-4 py-2.5 sm:grid-cols-[12rem_1fr] sm:gap-4">
                    <dt className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <code className="font-mono text-xs">{entry.column}</code>
                      {entry.required && (
                        <span className="rounded-control bg-status-info-soft px-1.5 py-0.5 text-micro font-medium text-status-info-ink">{t("required")}</span>
                      )}
                    </dt>
                    <dd className="text-muted-foreground">{entry.help}</dd>
                  </div>
                ))}
              </dl>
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
                {t("submit")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
