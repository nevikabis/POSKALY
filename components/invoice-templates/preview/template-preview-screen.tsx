"use client";

/**
 * The preview route's screen (`/invoice-templates/preview`): a saved template
 * (`?id=`) or a built-in preset in a language (`?preset=&lang=`), at real
 * size, with sample data of any length (`?items=`) or a real sale
 * (`?sale=`), plus Print and Test Print. The choices are mirrored into the URL
 * so a preview can be linked to. Read-only: nothing here saves or changes data.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { ScanSearch } from "@/components/icons/i/scan-search";
import type { RenderMeasure } from "@/components/invoice-templates/renderer/types";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/common/page-header";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { localeConfig } from "@/config/i18n.config";
import { printTemplate, type PrintFailure } from "@/lib/invoice-templates/print";
import { buildPresetDesign, PRESET_KEYS, TEMPLATE_PRESETS, type PresetKey, type PresetOptions } from "@/lib/invoice-templates/presets";
import { sampleContext } from "@/lib/invoice-templates/sample-context";
import { TEMPLATE_LOCALES, type TemplateCategory, type TemplateDesign, type TemplateLocale } from "@/lib/invoice-templates/types";
import type { PrintWords } from "@/lib/invoice-templates/words";
import { measureReady, TemplatePreview } from "./template-preview";
import { SAMPLE_ITEM_COUNTS, SalePicker, TestPrintDialog } from "./test-print-dialog";
import { usePrintWords } from "./use-print-words";
import { useSaleContext } from "./use-sale-context";

// i18n-prefix: invoiceTemplates.preview.printFailed.
// i18n-prefix: invoiceTemplates.preview.categories.
// i18n-prefix: invoiceTemplates.presets.

export type PreviewSource =
  | { kind: "template"; design: TemplateDesign; category: TemplateCategory; name: string; id: string }
  | { kind: "preset"; preset: PresetKey; lang: TemplateLocale };

export interface TemplatePreviewScreenProps {
  source: PreviewSource;
  items: number;
  sale: string | null;
  /** The words of the first design's language, so the first draw needs no request. */
  words: PrintWords;
  /** What the business's presets are built for, so a preset's preview is the template it makes. */
  presetOptions?: PresetOptions;
}

export function TemplatePreviewScreen({ source: initialSource, items: initialItems, sale: initialSale, words: initialWords, presetOptions }: TemplatePreviewScreenProps) {
  const t = useTranslations("invoiceTemplates.preview");
  const tp = useTranslations("invoiceTemplates.presets");
  const [source, setSource] = useState(initialSource);
  const [items, setItems] = useState(initialItems);
  const [saleRef, setSaleRef] = useState(initialSale ?? "");
  const [measure, setMeasure] = useState<RenderMeasure | null>(null);
  const [printing, setPrinting] = useState(false);
  const [testOpen, setTestOpen] = useState(false);

  const locale = source.kind === "template" ? source.design.locale : source.lang;
  const { words, failed } = usePrintWords(locale, initialWords);
  const design = useMemo(
    () => (source.kind === "template" ? source.design : words ? buildPresetDesign(source.preset, words, presetOptions) : null),
    [source, words, presetOptions],
  );
  const category = source.kind === "template" ? source.category : TEMPLATE_PRESETS[source.preset].category;
  const name = source.kind === "template" ? source.name : tp(source.preset);

  // The sale asked for; it is fetched again when the category or language changes.
  const [requested, setRequested] = useState({ ref: initialSale?.trim() ?? "", attempt: 0 });
  const sale = useSaleContext(category, locale);
  const { load: loadSale, clear: clearSale } = sale;
  useEffect(() => {
    if (requested.ref) void loadSale(requested.ref);
    else clearSale();
  }, [requested, loadSale, clearSale]);
  const picker = useMemo(
    () => ({ ...sale, load: async (ref: string) => setRequested((previous) => ({ ref: ref.trim(), attempt: previous.attempt + 1 })) }),
    [sale],
  );

  const sample = useMemo(() => (words ? sampleContext(category, words, { rows: items }) : null), [category, words, items]);
  const context = sale.state.status === "loaded" ? sale.state.context : sample;
  const ready = design && context ? measureReady(design, context, measure) : false;

  // Mirror the choices into the URL (no navigation; Next keeps its router in step with replaceState).
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.delete("id");
    params.delete("preset");
    params.delete("lang");
    if (source.kind === "template") params.set("id", source.id);
    else {
      params.set("preset", source.preset);
      params.set("lang", source.lang);
    }
    params.set("items", String(items));
    if (sale.state.status === "loaded") params.set("sale", sale.state.ref);
    else if (sale.state.status === "idle") params.delete("sale");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}`);
  }, [source, items, sale.state]);

  const print = useCallback(async () => {
    if (!design || !context) return;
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
    <div className="mx-auto max-w-6xl space-y-6" data-template-preview-screen="">
      <PageHeader
        title={t("title")}
        description={t("description")}
        actions={
          <Button type="button" variant="secondary" onClick={() => setTestOpen(true)} disabled={!design}>
            <ScanSearch className="h-4 w-4" aria-hidden />
            {t("testPrint.button")}
          </Button>
        }
        primary={
          <Button type="button" variant="primary" onClick={print} disabled={printing || !ready} data-action="print-page">
            {printing ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Printer className="h-4 w-4" aria-hidden />}
            {printing ? t("printing") : t("print")}
          </Button>
        }
      />

      <div className="flex flex-wrap items-end gap-3 border-y border-border py-4">
        {source.kind === "preset" ? (
          <>
            <div className="space-y-1">
              <span className="text-xs font-medium text-muted-foreground">{t("preset")}</span>
              <Select value={source.preset} onValueChange={(value) => setSource({ ...source, preset: value as PresetKey })}>
                <SelectTrigger className="w-64" aria-label={t("preset")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PRESET_KEYS.map((key) => (
                    <SelectItem key={key} value={key}>
                      {t(`categories.${TEMPLATE_PRESETS[key].category}`)} · {tp(key)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1">
              <span className="text-caption font-medium text-ink-3">{t("language")}</span>
              <Select value={source.lang} onValueChange={(value) => setSource({ ...source, lang: value as TemplateLocale })}>
                <SelectTrigger className="w-44" aria-label={t("language")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {TEMPLATE_LOCALES.map((lang) => (
                    <SelectItem key={lang} value={lang}>
                      {localeConfig[lang].nativeName}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </>
        ) : (
          <div className="space-y-1">
            <span className="text-xs font-medium text-muted-foreground">{t(`categories.${category}`)}</span>
            <p className="flex h-9 items-center font-medium">{name}</p>
          </div>
        )}

        <div className="space-y-1">
          <span className="text-caption font-medium text-ink-3">{t("sampleSize")}</span>
          <Select value={String(items)} onValueChange={(value) => setItems(Number(value))}>
            <SelectTrigger className="w-36" aria-label={t("sampleSize")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Array.from(new Set([...SAMPLE_ITEM_COUNTS, items]))
                .sort((a, b) => a - b)
                .map((count) => (
                  <SelectItem key={count} value={String(count)}>
                    {t("itemCount", { count })}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
        </div>

        <SalePicker
          value={saleRef}
          onChange={(value) => {
            setSaleRef(value);
            if (!value.trim()) setRequested((previous) => ({ ref: "", attempt: previous.attempt + 1 }));
          }}
          sale={picker}
        />
      </div>

      <p className="text-caption text-ink-3">{t("printHint")}</p>

      {design && context ? (
        <TemplatePreview design={design} context={context} onMeasure={setMeasure} />
      ) : (
        <p className="py-10 text-center text-small text-ink-3" role="status">
          {failed ? t("wordsFailed") : <Loader2 className="mx-auto h-5 w-5 animate-spin" aria-label={t("loading")} />}
        </p>
      )}

      {testOpen && design && <TestPrintDialog open={testOpen} onOpenChange={setTestOpen} design={design} category={category} name={name} />}
    </div>
  );
}
