"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { useFormatQuantity } from "@/components/inventory/inventory-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import type { OpeningPreview } from "@/lib/inventory/opening-stock";
import { useCurrency } from "@/providers/currency-provider";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { TableFrame } from "@/components/common/table-frame";

interface Envelope<T> {
  success?: boolean;
  data?: T;
  message?: string;
  error?: string;
  errors?: Record<string, string[]>;
}

/**
 * Inventory → Opening stock: the units already on the shelves when the
 * business starts selling here, from a CSV (SKU or barcode, branch, quantity,
 * unit cost). The file is checked first and every row says what it will do;
 * the import is all or nothing. An item that already has stock history at a
 * branch is refused there.
 */
export function OpeningStockImport({ canViewCost }: { canViewCost: boolean }) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const formatQuantity = useFormatQuantity();
  const { formatPrice } = useCurrency();
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<OpeningPreview | null>(null);
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [key, setKey] = useState("");
  const [done, setDone] = useState<number | null>(null);

  const send = async <T,>(endpoint: string, chosen: File, headers: Record<string, string> = {}): Promise<T> => {
    const body = new FormData();
    body.append("file", chosen);
    const response = await fetch(endpoint, { method: "POST", body, headers });
    const payload = (await response.json().catch(() => null)) as Envelope<T> | null;
    if (!response.ok || !payload?.success || !payload.data) {
      const detail = payload?.errors ? Object.entries(payload.errors).slice(0, 3).map(([field, messages]) => `${field}: ${messages[0]}`).join("; ") : "";
      throw new Error(detail || payload?.message || payload?.error || tSafe("inventory.opening.failed", "The file could not be read"));
    }
    return payload.data;
  };

  const choose = async (chosen: File | null) => {
    setFile(chosen);
    setPreview(null);
    setDone(null);
    if (!chosen) return;
    setKey(`opening-${crypto.randomUUID()}`);
    setBusy("preview");
    try {
      setPreview(await send<OpeningPreview>("/api/inventory/opening/preview", chosen));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tSafe("inventory.opening.failed", "The file could not be read"));
    } finally {
      setBusy(null);
    }
  };

  const importFile = async () => {
    if (!file || !preview || preview.invalid > 0) return;
    setBusy("import");
    try {
      const result = await send<{ imported: number; replayed: boolean }>("/api/inventory/opening", file, { "Idempotency-Key": key });
      setDone(result.imported);
      toast.success(tSafe("inventory.opening.imported", "{count, plural, one {# row} other {# rows}} of opening stock imported", { count: result.imported }));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : tSafe("inventory.opening.importFailed", "The opening stock was not imported"));
    } finally {
      setBusy(null);
    }
  };

  const rows = preview ? preview.rows.filter((row) => !problemsOnly || row.error) : [];

  return (
    <PageShell width="wide" data-testid="opening-stock">
      <PageHeader
        title={tSafe("inventory.opening.title", "Opening stock")}
        description={tSafe("inventory.opening.subtitle", "What is already on the shelves, branch by branch, when you start. Checked row by row; imported all at once.")}
      />

      <Card>
        <CardHeader>
          <CardTitle>{tSafe("inventory.opening.fileTitle", "The file")}</CardTitle>
          <CardDescription>
            {tSafe(
              "inventory.opening.fileHint",
              "Columns: sku or barcode (a variant's own for a product with variants), location (a branch's code or name), qty, unit_cost (optional: the item's own cost otherwise).",
            )}
          </CardDescription>
          <CardDescription>
            {tSafe(
              "inventory.opening.historyHint",
              "Only for items with no stock history at that branch yet. Stock that has already moved is changed with an adjustment or a stock count.",
            )}
          </CardDescription>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-3">
          <label className="inline-flex h-9 min-w-0 max-w-full cursor-pointer items-center gap-2 rounded-full border border-border-strong bg-card px-4 text-sm font-medium shadow-e1 hover:bg-subtle focus-within:ring-[3px] focus-within:ring-ring-soft">
            <FileUp className="h-4 w-4" aria-hidden />
            <span className="min-w-0 truncate">{file ? file.name : tSafe("inventory.opening.choose", "Choose a CSV file")}</span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="sr-only"
              disabled={busy !== null}
              onChange={(event) => {
                const chosen = event.target.files?.[0] ?? null;
                // Cleared, so choosing the same file again after fixing it is a change too.
                event.target.value = "";
                void choose(chosen);
              }}
              data-testid="opening-file"
            />
          </label>
          <Button variant="outline" asChild>
            <a href="/api/inventory/opening/sample" download>
              <Download className="me-1.5 h-4 w-4" />
              {tSafe("inventory.opening.sample", "Download a sample")}
            </a>
          </Button>
          {busy === "preview" ? (
            <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" />
              {tSafe("inventory.opening.checking", "Checking the file…")}
            </span>
          ) : null}
        </CardContent>
      </Card>

      {preview ? (
        <Card>
          <CardHeader className="gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <CardTitle>{tSafe("inventory.opening.previewTitle", "What will be imported")}</CardTitle>
              <CardDescription data-testid="opening-summary">
                {tSafe("inventory.opening.summary", "{valid} rows ready, {invalid} with a problem · {units} units", {
                  valid: preview.valid,
                  invalid: preview.invalid,
                  units: formatQuantity(preview.units),
                })}
                {canViewCost ? ` · ${formatPrice(preview.value ?? 0)}` : ""}
                {preview.unknownCost > 0
                  ? ` · ${tSafe("inventory.opening.unknownCost", "{count} without a known cost", { count: preview.unknownCost })}`
                  : ""}
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" checked={problemsOnly} onChange={(event) => setProblemsOnly(event.target.checked)} className="h-4 w-4" />
                {tSafe("inventory.opening.problemsOnly", "Only rows with a problem")}
              </label>
              {done !== null ? (
                <Button variant="outline" asChild>
                  <Link href="/inventory/movements?kind=opening">{tSafe("inventory.opening.viewMovements", "See the movements")}</Link>
                </Button>
              ) : (
                <Button disabled={busy !== null || preview.invalid > 0 || preview.valid === 0} onClick={() => void importFile()}>
                  {busy === "import" ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
                  {tSafe("inventory.opening.import", "Import {count} rows", { count: preview.valid })}
                </Button>
              )}
            </div>
          </CardHeader>
          <CardContent className="overflow-x-auto">
            {preview.invalid > 0 ? (
              <p className="mb-3 rounded-control border border-status-danger-line bg-status-danger-soft px-3 py-2 text-small text-status-danger-ink">
                {tSafe("inventory.opening.fixFirst", "Fix the rows with a problem in the file and choose it again: nothing is imported while any row cannot be.")}
              </p>
            ) : null}
            <TableFrame bare tableClassName="min-w-[640px]" data-testid="opening-rows">
              <TableHeader>
                <TableRow>
                  <TableHead>{tSafe("inventory.opening.row", "Row")}</TableHead>
                  <TableHead>{tSafe("inventory.list.product", "Product")}</TableHead>
                  <TableHead>{tSafe("inventory.list.branch", "Branch")}</TableHead>
                  <TableHead className="text-end">{tSafe("inventory.opening.qty", "Quantity")}</TableHead>
                  {canViewCost ? <TableHead className="text-end">{tSafe("inventory.movements.unitCost", "Unit cost")}</TableHead> : null}
                  <TableHead className="text-end">{tSafe("inventory.opening.onHandNow", "On hand now")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((row) => (
                  <TableRow key={row.row} className={row.error ? "bg-status-danger-soft/60" : undefined}>
                    <TableCell className="text-muted-foreground">{row.row}</TableCell>
                    <TableCell>
                      <div className="font-medium">{row.name ?? row.code}</div>
                      {row.error ? <div className="text-xs text-status-danger-ink">{row.error}</div> : <div className="font-mono text-xs text-muted-foreground">{row.code}</div>}
                    </TableCell>
                    <TableCell>{row.locationName ?? row.location}</TableCell>
                    <TableCell className="text-end">{row.qty !== undefined ? formatQuantity(row.qty) : "—"}</TableCell>
                    {canViewCost ? (
                      <TableCell className="text-end tabular-nums">
                        {row.unitCost !== undefined ? (
                          <>
                            {formatPrice(row.unitCost)}
                            {row.costSource === "item" ? <span className="ms-1 text-xs text-muted-foreground">({tSafe("inventory.opening.itemCost", "item cost")})</span> : null}
                          </>
                        ) : row.error ? (
                          "—"
                        ) : (
                          <span className="text-xs text-muted-foreground">{tSafe("inventory.opening.costUnknown", "unknown")}</span>
                        )}
                      </TableCell>
                    ) : null}
                    <TableCell className="text-end text-muted-foreground">{row.onHandNow !== undefined ? formatQuantity(row.onHandNow) : "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </TableFrame>
          </CardContent>
        </Card>
      ) : null}
    </PageShell>
  );
}
