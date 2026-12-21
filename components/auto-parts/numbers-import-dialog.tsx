"use client";

import { useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { FormDialog, FormField, FormSection } from "@/components/common/form-dialog";
import { DialogProblem } from "@/components/gym/gym-ui";
import { FileUp } from "@/components/icons/i/file-up";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { describeApiError } from "@/lib/api/client";
import { apPost } from "@/lib/auto-parts/auto-parts-api";

/**
 * POS-107 3C (design 4.7): "Import numbers": a file or pasted lines, a preview that checks them without writing anything, then Import.
 * Import stays off until the lines shown in the preview are the lines in the box: a changed box needs a new preview.
 */

export interface ImportResult {
  dryRun: boolean;
  lines: number;
  numbers: number;
  supersessions: number;
  alternates: number;
  unchanged: number;
  problems: Array<{ line: number; message: string }>;
}

/** The biggest file read into the box: lines of text, not a catalogue. */
const MOST_BYTES = 1_000_000;
const EXAMPLE = "SKU,kind,value,maker\nBP-FZ-22,oem,04465-KWB-901,Yamaha\nBP-FZ-22,chain,BP-FZ-14 > BP-FZ-18\nBP-FZ-22,alternate,BP-FZ-22-BOSCH";

export function NumbersImportDialog({ onClose }: { onClose: () => void }) {
  const t = useTranslations("autoParts.numbers");
  const [text, setText] = useState("");
  const [checked, setChecked] = useState<{ text: string; result: ImportResult } | null>(null);
  const [busy, setBusy] = useState<"preview" | "import" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const result = checked && checked.text === text ? checked.result : null;

  const run = async (dryRun: boolean) => {
    if (!text.trim()) return;
    setBusy(dryRun ? "preview" : "import");
    setProblem(null);
    try {
      const answer = await apPost<ImportResult>("/numbers/import", { text, dryRun });
      if (dryRun) {
        setChecked({ text, result: answer });
      } else {
        toast.success(t("imported", { numbers: answer.numbers, supersessions: answer.supersessions, alternates: answer.alternates }));
        onClose();
        return;
      }
    } catch (error) {
      setProblem(describeApiError(error, t(dryRun ? "previewFailed" : "importFailed")));
    }
    setBusy(null);
  };

  const readFile = async (chosen: File | undefined) => {
    if (!chosen) return;
    if (chosen.size > MOST_BYTES) {
      setProblem(t("fileTooBig"));
      return;
    }
    setProblem(null);
    setText(await chosen.text());
  };

  return (
    <FormDialog
      testId="auto-parts-numbers-import-dialog"
      title={t("importTitle")}
      description={t("importText")}
      onClose={onClose}
      foot={
        <>
          <Button type="button" variant="secondary" onClick={onClose} disabled={busy !== null}>{t("cancel")}</Button>
          <Button type="button" variant="secondary" onClick={() => void run(true)} loading={busy === "preview"} disabled={busy !== null || !text.trim()}>{t("preview")}</Button>
          <Button type="button" onClick={() => void run(false)} loading={busy === "import"} disabled={busy !== null || !result || result.numbers + result.supersessions + result.alternates === 0} data-testid="auto-parts-numbers-import">{t("import")}</Button>
        </>
      }
    >
      <FormSection>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 text-small text-ink-2">{t("importHelp")}</p>
          <input ref={file} type="file" accept=".csv,.txt,text/csv,text/plain" className="sr-only" tabIndex={-1} aria-label={t("chooseFile")} onChange={(event) => { void readFile(event.target.files?.[0]); event.target.value = ""; }} />
          <Button type="button" variant="secondary" onClick={() => file.current?.click()}><FileUp aria-hidden />{t("chooseFile")}</Button>
        </div>
        <FormField id="auto-parts-numbers-text" label={t("linesLabel")} help={t("kindsHelp")}>
          <Textarea id="auto-parts-numbers-text" rows={9} value={text} placeholder={EXAMPLE} onChange={(event) => setText(event.target.value)} className="font-mono text-caption" />
        </FormField>
      </FormSection>
      {result ? (
        <FormSection title={t("previewTitle")} testId="auto-parts-numbers-result">
          <p className="text-body text-ink">{t("previewSummary", { lines: result.lines, numbers: result.numbers, supersessions: result.supersessions, alternates: result.alternates, unchanged: result.unchanged, problems: result.problems.length })}</p>
          {result.problems.length ? (
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-field border border-status-danger-line bg-status-danger-soft text-status-danger-ink">
              {result.problems.map((each, index) => <li key={`${each.line}-${index}`} className="px-3 py-1.5">{t("lineProblem", { line: each.line, message: each.message })}</li>)}
            </ul>
          ) : null}
        </FormSection>
      ) : null}
      <DialogProblem>{problem}</DialogProblem>
    </FormDialog>
  );
}
