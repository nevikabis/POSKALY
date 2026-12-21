"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ExternalLink } from "@/components/icons/i/external-link";
import { FileSignature } from "@/components/icons/i/file-signature";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Printer } from "@/components/icons/i/printer";
import { generateId } from "@/components/catalog/option-helpers";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { LetterKind } from "@/lib/hr/hr-values";
import { LETTER_BODY_MAX, LETTER_TITLE_MAX } from "@/lib/hr/letter-rules";
import type { IssuedLetter, LetterTemplateView, LetterView } from "@/lib/hr/letters";
import { appendPrintFrame, printFrameDocument } from "@/lib/printing/print-frame";

/**
 * The pieces of HR letters the screens share (docs/HRM2_PLAN.md §4.12): the
 * kinds' names, a letter list with "Open PDF" and "Print", the browser's
 * print of a letter (the fallback when the server has no Chromium), and the
 * dialog that issues one from a template.
 */

type Translate = ReturnType<typeof useFallbackTranslator>;

const KIND_FALLBACK: Record<LetterKind, string> = {
  offer: "Offer",
  appointment: "Appointment",
  confirmation: "Confirmation",
  increment: "Increment",
  experience: "Experience",
  salary: "Salary certificate",
  warning: "Warning",
  relieving: "Relieving",
  other: "Other",
};

// i18n-prefix: hr.letters.kinds.
export function letterKindLabel(tSafe: Translate, kind: LetterKind): string {
  return tSafe(`hr.letters.kinds.${kind}`, KIND_FALLBACK[kind]);
}

/**
 * Prints a letter's page from a hidden, sandboxed frame (lib/printing/print-frame.ts):
 * the browser's own print dialog, then the frame goes.
 */
export function printLetterPage(html: string, title: string): void {
  if (typeof document === "undefined" || !document.body) return;
  const iframe = appendPrintFrame(html, { title });
  const cleanup = () => iframe.parentNode?.removeChild(iframe);
  void printFrameDocument(iframe, { settleMs: 350 }).then((doc) => {
    const handle = iframe.contentWindow;
    if (!doc || !handle) return cleanup();
    try {
      handle.focus();
      handle.print();
    } catch (error) {
      console.error("Print failed", error);
    }
    const safety = window.setTimeout(cleanup, 60_000);
    handle.addEventListener("afterprint", () => {
      window.clearTimeout(safety);
      cleanup();
    });
  });
}

/** Letters, newest first: number, title, date, who issued it, and the PDF or the print. `base` is the letters' API path. */
export function LetterList({ letters, base, testId }: { letters: LetterView[] | null; base: string; testId: string }): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [printing, setPrinting] = useState<string | null>(null);
  const dateTime = (iso: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(new Date(iso));

  const print = async (letter: LetterView) => {
    setPrinting(letter.id);
    try {
      const { html } = await apiClient.get<{ html: string }>(`${base}/${letter.id}/print`);
      printLetterPage(html, `${letter.title} ${letter.number}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.letters.printFailed", "The letter could not be printed")));
    } finally {
      setPrinting(null);
    }
  };

  if (letters === null) return <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" />;
  if (letters.length === 0) return <p className="text-muted-foreground py-8 text-center text-sm">{tSafe("hr.letters.empty", "No letters yet.")}</p>;
  return (
    <ul className="divide-y rounded-lg border" data-testid={testId}>
      {letters.map((letter) => (
        <li key={letter.id} className="flex flex-wrap items-center justify-between gap-2 p-3">
          <div className="min-w-0">
            <p className="flex items-center gap-2 text-sm font-medium">
              <FileSignature className="h-4 w-4 shrink-0" />
              <span className="truncate">{letter.title}</span>
              {letter.needsPay ? <Badge variant="secondary">{tSafe("hr.letters.showsPay", "Shows pay")}</Badge> : null}
            </p>
            <p className="text-muted-foreground text-xs">
              {letter.number} · {dateTime(letter.createdAt)}
              {letter.issuedBy ? ` · ${letter.issuedBy}` : ""}
            </p>
          </div>
          <div className="flex gap-1">
            {letter.hasPdf ? (
              <Button asChild variant="ghost" size="sm">
                <a href={`${base}/${letter.id}`} target="_blank" rel="noopener noreferrer">
                  <ExternalLink className="me-2 h-4 w-4" />
                  {tSafe("hr.letters.openPdf", "Open PDF")}
                </a>
              </Button>
            ) : null}
            <Button type="button" variant="ghost" size="sm" disabled={printing !== null} onClick={() => void print(letter)}>
              {printing === letter.id ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <Printer className="me-2 h-4 w-4" />}
              {tSafe("common.print", "Print")}
            </Button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * Issues a letter: pick a template switched on, read it filled in for them,
 * change the title or the words for this letter if need be, issue. Opened
 * from the Letters tab, and from probation's confirm with `kind` picking the
 * first template of that kind.
 */
export function IssueLetterDialog({
  employeeId,
  open,
  onOpenChange,
  onIssued,
  kind,
}: {
  employeeId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onIssued?: (issued: IssuedLetter) => void;
  kind?: LetterKind;
}): ReactNode {
  const tSafe = useFallbackTranslator(useTranslations());
  const [templates, setTemplates] = useState<LetterTemplateView[] | null>(null);
  const [templateId, setTemplateId] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [needsPay, setNeedsPay] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [requestKey, setRequestKey] = useState(() => generateId());

  const preview = useCallback(
    async (id: string) => {
      setTemplateId(id);
      if (!id) return;
      setLoading(true);
      try {
        const { preview: filled } = await apiClient.get<{ preview: { title: string; body: string; needsPay: boolean } }>(`/api/hr/employees/${employeeId}/letters/preview`, {
          query: { templateId: id },
        });
        setTitle(filled.title);
        setBody(filled.body);
        setNeedsPay(filled.needsPay);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.letters.previewFailed", "The letter could not be filled in")));
        setTemplateId("");
      } finally {
        setLoading(false);
      }
    },
    [employeeId, tSafe],
  );

  useEffect(() => {
    if (!open) return;
    setRequestKey(generateId());
    setTemplateId("");
    setTitle("");
    setBody("");
    setTemplates(null);
    void (async () => {
      try {
        const { templates: list } = await apiClient.get<{ templates: LetterTemplateView[] }>("/api/hr/letter-templates", { query: { active: 1 } });
        setTemplates(list);
        const first = kind ? list.find((template) => template.kind === kind) : undefined;
        if (first) await preview(first.id);
      } catch (error) {
        toast.error(describeApiError(error, tSafe("hr.letters.templatesFailed", "The templates could not be loaded")));
        setTemplates([]);
      }
    })();
  }, [open, kind, preview, tSafe]);

  const issue = async () => {
    setBusy(true);
    try {
      const issued = await apiClient.post<IssuedLetter>(
        `/api/hr/employees/${employeeId}/letters`,
        { templateId, title: title.trim(), body: body.trim() },
        { headers: { "Idempotency-Key": `letter-${requestKey}` } },
      );
      toast.success(tSafe("hr.letters.issued", "Letter {number} issued", { number: issued.letter.number }));
      if (!issued.pdf) {
        toast.info(tSafe("hr.letters.noPdf", "This server cannot make PDFs, so the letter is kept without one: print it from the list."));
      }
      onIssued?.(issued);
      onOpenChange(false);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("hr.letters.issueFailed", "The letter was not issued")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="hr-issue-letter-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("hr.letters.issueTitle", "New letter")}</DialogTitle>
          <DialogDescription>
            {tSafe("hr.letters.issueDescription", "Pick a template and read it filled in. You can change the words for this letter; the template stays as it is.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="hr-letter-template" required>{tSafe("hr.letters.template", "Template")}</Label>
            {templates !== null && templates.length === 0 ? (
              <p className="text-muted-foreground text-sm">
                {tSafe("hr.letters.noTemplates", "No template is switched on. Switch one on, or write your own, in Settings → HR → Employee lifecycle → Letters.")}
              </p>
            ) : (
              <Select value={templateId} onValueChange={(value) => void preview(value)} disabled={templates === null || busy}>
                <SelectTrigger id="hr-letter-template" className="w-full">
                  <SelectValue placeholder={tSafe("hr.letters.pickTemplate", "Pick a template")} />
                </SelectTrigger>
                <SelectContent>
                  {(templates ?? []).map((template) => (
                    <SelectItem key={template.id} value={template.id}>
                      {template.name} · {letterKindLabel(tSafe, template.kind)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          {loading ? <Loader2 className="text-muted-foreground h-4 w-4 animate-spin" /> : null}
          {templateId && !loading ? (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="hr-letter-title" required>{tSafe("hr.letters.title", "Title")}</Label>
                <Input id="hr-letter-title" value={title} maxLength={LETTER_TITLE_MAX} disabled={busy} onChange={(event) => setTitle(event.target.value)} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="hr-letter-body" required>{tSafe("hr.letters.body", "Letter")}</Label>
                <Textarea id="hr-letter-body" rows={14} value={body} maxLength={LETTER_BODY_MAX} disabled={busy} onChange={(event) => setBody(event.target.value)} />
                {needsPay ? <p className="text-muted-foreground text-xs">{tSafe("hr.letters.payNote", "This letter shows pay: only people who may see pay can open it.")}</p> : null}
              </div>
            </>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void issue()} disabled={busy || loading || !templateId || !title.trim() || !body.trim()} data-testid="hr-issue-letter">
            {busy ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("hr.letters.issue", "Issue the letter")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
