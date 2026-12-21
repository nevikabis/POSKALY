"use client";

/**
 * Test Print (main-app §5.2): the template as it stands, saved or not, at real
 * size with clearly marked sample data, or with a real sale picked by number
 * (read only), then the browser's print dialog through `printTemplate`.
 * Nothing is saved and nothing about the sale changes.
 */
import { useCallback, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import type { RenderMeasure } from "@/components/invoice-templates/renderer/types";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { printTemplate, type PrintFailure } from "@/lib/invoice-templates/print";
import { sampleContext } from "@/lib/invoice-templates/sample-context";
import type { TemplateCategory, TemplateDesign } from "@/lib/invoice-templates/types";
import { measureReady, TemplatePreview } from "./template-preview";
import { usePrintWords } from "./use-print-words";
import { useSaleContext } from "./use-sale-context";

// i18n-prefix: invoiceTemplates.preview.printFailed.
// i18n-prefix: invoiceTemplates.preview.saleError.

/** Sample sizes on offer: one page, a few rows, a long sale that flows over pages. */
export const SAMPLE_ITEM_COUNTS = [3, 12, 60] as const;

export interface TestPrintDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The template as it stands in the editor; it need not be saved. */
  design: TemplateDesign;
  category: TemplateCategory;
  name?: string;
}

export function TestPrintDialog({ open, onOpenChange, design, category, name }: TestPrintDialogProps) {
  const t = useTranslations("invoiceTemplates.preview");
  const [source, setSource] = useState<"sample" | "sale">("sample");
  const [items, setItems] = useState<number>(SAMPLE_ITEM_COUNTS[0]);
  const [saleRef, setSaleRef] = useState("");
  const [measure, setMeasure] = useState<RenderMeasure | null>(null);
  const [printing, setPrinting] = useState(false);
  const sale = useSaleContext(category, design.locale);
  const { words, failed } = usePrintWords(design.locale);

  const sample = useMemo(() => (words ? sampleContext(category, words, { rows: items }) : null), [category, words, items]);
  const context = source === "sale" && sale.state.status === "loaded" ? sale.state.context : sample;
  const ready = context ? measureReady(design, context, measure) : false;

  const print = useCallback(async () => {
    if (!context) return;
    setPrinting(true);
    try {
      await printTemplate({
        design,
        context,
        measure,
        title: name,
        onFallback: (reason: PrintFailure) => toast.error(t(`printFailed.${reason}`)),
      });
    } finally {
      setPrinting(false);
    }
  }, [design, context, measure, name, t]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[92vh] flex-col gap-4 sm:max-w-5xl" data-test-print-dialog="">
        <DialogHeader>
          <DialogTitle>{name ? t("testPrint.titleNamed", { name }) : t("testPrint.title")}</DialogTitle>
          <DialogDescription>{t("testPrint.description")}</DialogDescription>
        </DialogHeader>

        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">{t("source")}</span>
            <Select value={source} onValueChange={(value) => setSource(value as "sample" | "sale")}>
              <SelectTrigger className="w-44" aria-label={t("source")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="sample">{t("sampleData")}</SelectItem>
                <SelectItem value="sale">{t("realSale")}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {source === "sample" ? (
            <div className="space-y-1">
              <span className="text-xs font-medium text-muted-foreground">{t("sampleSize")}</span>
              <Select value={String(items)} onValueChange={(value) => setItems(Number(value))}>
                <SelectTrigger className="w-36" aria-label={t("sampleSize")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SAMPLE_ITEM_COUNTS.map((count) => (
                    <SelectItem key={count} value={String(count)}>
                      {t("itemCount", { count })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          ) : (
            <SalePicker value={saleRef} onChange={setSaleRef} sale={sale} />
          )}
        </div>

        <p className="text-xs text-muted-foreground">{t("printHint")}</p>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1">
          {context ? (
            <TemplatePreview design={design} context={context} onMeasure={setMeasure} />
          ) : (
            <p className="py-10 text-center text-sm text-muted-foreground" role="status">
              {failed ? t("wordsFailed") : <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-label={t("loading")} />}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            {t("close")}
          </Button>
          <Button type="button" onClick={print} disabled={printing || !ready} data-action="print">
            {printing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Printer className="h-4 w-4" aria-hidden />}
            {printing ? t("printing") : t("print")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** "Sale number → Load"; shows what loaded or why it didn't. */
export function SalePicker({
  value,
  onChange,
  sale,
}: {
  value: string;
  onChange: (value: string) => void;
  sale: ReturnType<typeof useSaleContext>;
}) {
  const t = useTranslations("invoiceTemplates.preview");
  const { state } = sale;
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(event) => {
        // React bubbles a portal's submit to the editor's own form; keep it here.
        event.preventDefault();
        event.stopPropagation();
        void sale.load(value);
      }}
    >
      <label className="space-y-1">
        <span className="block text-xs font-medium text-muted-foreground">{t("saleNumber")}</span>
        <Input value={value} onChange={(event) => onChange(event.target.value)} placeholder={t("salePlaceholder")} className="w-48" autoComplete="off" />
      </label>
      <Button type="submit" variant="secondary" disabled={!value.trim() || state.status === "loading"}>
        {state.status === "loading" && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
        {t("load")}
      </Button>
      <span className="pb-2 text-xs" role="status">
        {state.status === "loaded" && <span className="text-muted-foreground">{t("saleLoaded", { number: state.context.sale.number })}</span>}
        {state.status === "error" && <span className="text-destructive">{t(`saleError.${state.error}`)}</span>}
      </span>
    </form>
  );
}
