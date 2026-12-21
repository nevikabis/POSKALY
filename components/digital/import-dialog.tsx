"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Upload } from "@/components/icons/i/upload";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { useCurrency } from "@/providers/currency-provider";
import { importCodes, listSupplierChoices, type BatchCostBody, type ImportResult, type SupplierChoice } from "./digital-client";

/**
 * BT T4 Digital Goods (D-762): the batch's supplier, currency and unit cost as the import sends them (pure). A blank cost is
 * "unknown" (never 0); a currency other than the business's needs its rate. Null with a reason key when a figure is not a number.
 */
export function batchCostBody(input: { supplierId: string; currency: string; unitCost: string; exchangeRate: string }, businessCurrency: string): { body: BatchCostBody } | { problem: "cost" | "rate" | "currency" } {
  const supplierId = input.supplierId.trim() || null;
  const cost = input.unitCost.trim();
  if (!cost) return { body: { supplierId, currency: null, unitCost: null, exchangeRate: null } };
  if (!/^\d+(\.\d{1,6})?$/.test(cost)) return { problem: "cost" };
  const currency = (input.currency.trim() || businessCurrency).toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return { problem: "currency" };
  const foreign = currency !== businessCurrency.toUpperCase();
  const rate = input.exchangeRate.trim();
  if (foreign && !/^\d+(\.\d{1,6})?$/.test(rate)) return { problem: "rate" };
  if (foreign && Number(rate) <= 0) return { problem: "rate" };
  return { body: { supplierId, currency, unitCost: cost, exchangeRate: foreign ? rate : null } };
}

/**
 * DG4 Import codes (modal 720, opened from DG3's pool): a supplier's file of codes goes in without anyone reading them. The
 * file is read in the browser as text and sent to the server, which seals every code on arrival. Step 1: choose the file (CSV or
 * TXT: one code a line, or columns `code`, optional `expires` and `pin`). Step 2: the counts the server found ("1,000 codes
 * found, 12 duplicates skipped, 3 already in a pool"), the first five rows masked and any bad lines, a batch reference, then
 * "Import N codes". Nothing is written until that button. A dry run is the preview; the real import is one transaction.
 *
 * BT T4 Digital Goods (D-762): the batch's supplier, currency and the cost of one code (blank: unknown, never 0), with the rate
 * when the currency is not the business's.
 */
export function ImportCodesDialog({ open, onOpenChange, poolId, poolName, onDone }: { open: boolean; onOpenChange: (open: boolean) => void; poolId: string; poolName: string; onDone: () => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const businessCurrency = useCurrency().currency.code;
  const [fileName, setFileName] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [batchRef, setBatchRef] = useState("");
  // BT T4 (D-762): one supplier, currency and unit cost per batch.
  const [suppliers, setSuppliers] = useState<SupplierChoice[]>([]);
  const [supplierId, setSupplierId] = useState("");
  const [currency, setCurrency] = useState("");
  const [unitCost, setUnitCost] = useState("");
  const [exchangeRate, setExchangeRate] = useState("");
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [reading, setReading] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) {
      setFileName(null);
      setText("");
      setBatchRef("");
      setPreview(null);
      setError(null);
      setSupplierId("");
      setCurrency("");
      setUnitCost("");
      setExchangeRate("");
    }
  }, [open]);

  useEffect(() => {
    if (!open) return;
    listSupplierChoices()
      .then((page) => setSuppliers(page.items))
      .catch(() => setSuppliers([]));
  }, [open]);

  const foreign = Boolean(currency.trim()) && currency.trim().toUpperCase() !== businessCurrency.toUpperCase();

  const choose = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    setError(null);
    setPreview(null);
    try {
      const content = await file.text();
      setFileName(file.name);
      setText(content);
      setPreview(await importCodes(poolId, { text: content, fileName: file.name, dryRun: true }));
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Dg.import.readFailed", "That file could not be read")));
    } finally {
      setReading(false);
    }
  };

  const run = async () => {
    const cost = batchCostBody({ supplierId, currency, unitCost, exchangeRate }, businessCurrency);
    if ("problem" in cost) {
      setError(
        cost.problem === "rate"
          ? tSafe("btDg.import.rateInvalid", "Enter how much one {currency} is in {base}", { currency: currency.toUpperCase(), base: businessCurrency })
          : cost.problem === "currency"
            ? tSafe("btDg.import.currencyInvalid", "Use a three-letter currency code")
            : tSafe("btDg.import.costInvalid", "Enter a cost of 0 or more, or leave it blank"),
      );
      return;
    }
    setImporting(true);
    setError(null);
    try {
      const result = await importCodes(poolId, { text, fileName, batchRef: batchRef.trim() || null, ...cost.body });
      toast.success(tSafe("cg3Dg.import.done", "{n} codes imported", { n: result.added }));
      onDone();
      onOpenChange(false);
    } catch (cause) {
      setError(describeApiError(cause, tSafe("cg3Dg.import.failed", "The codes were not imported")));
    } finally {
      setImporting(false);
    }
  };

  const n = (value: number) => new Intl.NumberFormat().format(value);

  return (
    <Dialog open={open} onOpenChange={(next) => (importing ? undefined : onOpenChange(next))}>
      <DialogContent className="max-w-[720px]" data-testid="import-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("cg3Dg.import.title", "Import codes")}</DialogTitle>
          <DialogDescription>{tSafe("cg3Dg.import.into", "Into {pool}", { pool: poolName })}</DialogDescription>
        </DialogHeader>

        {importing ? (
          <div className="space-y-2 py-6 text-center" role="status">
            <Loader2 className="mx-auto size-6 animate-spin text-ink-2" aria-hidden />
            <p className="text-body">{tSafe("cg3Dg.import.sealing", "Sealing codes…")}</p>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="space-y-1.5">
              <Label>{tSafe("cg3Dg.import.file", "File")}</Label>
              <div className="flex flex-wrap items-center gap-3 rounded-card border border-dashed border-border p-4">
                <span className="min-w-0 flex-1 truncate text-body text-ink-2">{fileName ?? tSafe("cg3Dg.import.noFile", "A CSV or TXT file from your supplier")}</span>
                <input ref={picker} type="file" accept=".csv,.txt,text/csv,text/plain" className="sr-only" onChange={(event) => void choose(event.target.files?.[0])} data-testid="import-file" />
                <Button type="button" variant="outline" onClick={() => picker.current?.click()} disabled={reading}>
                  {reading ? <Loader2 className="me-1.5 size-4 animate-spin" aria-hidden /> : <Upload className="me-1.5 size-4" aria-hidden />}
                  {fileName ? tSafe("cg3Dg.import.another", "Choose another") : tSafe("cg3Dg.import.choose", "Choose a file")}
                </Button>
              </div>
              <p className="text-caption text-ink-3">{tSafe("cg3Dg.import.help", "One code a line, or columns named code, expires and pin.")}</p>
            </div>

            {preview ? (
              <div className="space-y-4" data-testid="import-preview">
                <p className="text-body" role="status">
                  {tSafe("cg3Dg.import.counts", "{found} codes found · {dup} duplicates skipped · {known} already in a pool", { found: n(preview.found), dup: n(preview.duplicatesInFile), known: n(preview.alreadyInPool) })}
                </p>
                {preview.sample.length > 0 ? (
                  <ul className="divide-y divide-border rounded-card border border-border font-mono text-small">
                    {preview.sample.map((mask, index) => (
                      <li key={`${mask}-${index}`} className="px-3 py-2">
                        {mask}
                      </li>
                    ))}
                  </ul>
                ) : null}
                <div className="space-y-1.5">
                  <Label htmlFor="batch-ref">{tSafe("cg3Dg.import.batch", "Batch reference")}</Label>
                  <Input id="batch-ref" value={batchRef} maxLength={80} onChange={(event) => setBatchRef(event.target.value)} placeholder={tSafe("cg3Dg.import.batchHelp", "Supplier invoice number")} />
                </div>
                <div className="grid gap-4 sm:grid-cols-2" data-testid="import-cost">
                  <div className="space-y-1.5">
                    <Label htmlFor="batch-supplier">{tSafe("btDg.import.supplier", "Supplier")}</Label>
                    <NativeSelect id="batch-supplier" value={supplierId} onChange={(event) => setSupplierId(event.target.value)}>
                      <option value="">{tSafe("btDg.import.noSupplier", "Not named")}</option>
                      {suppliers.map((supplier) => (
                        <option key={supplier.id} value={supplier.id}>
                          {supplier.name}
                        </option>
                      ))}
                    </NativeSelect>
                  </div>
                  <div className="grid grid-cols-[6rem_1fr] gap-2">
                    <div className="space-y-1.5">
                      <Label htmlFor="batch-currency">{tSafe("btDg.import.currency", "Currency")}</Label>
                      <Input id="batch-currency" value={currency} maxLength={3} placeholder={businessCurrency} onChange={(event) => setCurrency(event.target.value.toUpperCase())} />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="batch-cost">{tSafe("btDg.import.unitCost", "Cost of one code")}</Label>
                      <Input id="batch-cost" inputMode="decimal" value={unitCost} placeholder={tSafe("btDg.import.costUnknown", "Unknown")} onChange={(event) => setUnitCost(event.target.value)} />
                    </div>
                  </div>
                  {foreign ? (
                    <div className="space-y-1.5 sm:col-span-2">
                      <Label htmlFor="batch-rate">{tSafe("btDg.import.rate", "1 {currency} in {base}", { currency: currency.toUpperCase(), base: businessCurrency })}</Label>
                      <Input id="batch-rate" inputMode="decimal" value={exchangeRate} onChange={(event) => setExchangeRate(event.target.value)} />
                    </div>
                  ) : null}
                  <p className="text-caption text-ink-3 sm:col-span-2">{tSafe("btDg.import.costHelp", "Left blank, the codes' cost stays unknown: the margin report shows them apart.")}</p>
                </div>
                {preview.errors.length > 0 ? (
                  <ul className="space-y-1 text-small text-status-danger-ink" aria-label={tSafe("cg3Dg.import.errors", "Lines with problems")}>
                    {preview.errors.slice(0, 20).map((entry) => (
                      <li key={entry.line}>{tSafe("cg3Dg.import.lineError", "Line {line}: {message}", { line: entry.line, message: entry.message })}</li>
                    ))}
                    {preview.errors.length > 20 ? <li>{tSafe("cg3Dg.import.moreErrors", "and {n} more", { n: preview.errors.length - 20 })}</li> : null}
                  </ul>
                ) : null}
              </div>
            ) : null}
            {error ? (
              <p className="text-small text-status-danger-ink" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        )}

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={importing}>
            {tSafe("cg3Dg.cancel", "Cancel")}
          </Button>
          <Button onClick={() => void run()} disabled={importing || !preview || preview.toAdd === 0} data-testid="import-run">
            {tSafe("cg3Dg.import.run", "Import {n} codes", { n: n(preview?.toAdd ?? 0) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
