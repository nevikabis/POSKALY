"use client";

import { useId, useMemo, useRef, useState, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { Download } from "@/components/icons/i/download";
import { FileSpreadsheet } from "@/components/icons/i/file-spreadsheet";
import { Loader2 } from "@/components/icons/i/loader-2";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { UploadCloud } from "@/components/icons/i/upload-cloud";
import { X } from "@/components/icons/i/x";
import Link from "@/components/language/link";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, ApiClientError, describeApiError } from "@/lib/api/client";
import { csvLine } from "@/lib/catalog/csv";
import {
  GIFT_CARD_IMPORT_LIMITS,
  GIFT_CARD_IMPORT_PROBLEM_TEXT,
  GIFT_CARD_NOTE_MAX,
  giftCardImportBatches,
  readGiftCardImportFile,
  type GiftCardImportFileProblem,
  type GiftCardImportProblem,
  type GiftCardImportRow,
} from "@/lib/gift-cards/gift-card-issue";
import { maskGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import { MAX_IMPORT_FILE_BYTES } from "@/lib/products/import-limits";
import { cn } from "@/lib/utils";
import { useCurrencyFormatter } from "@/providers/currency-provider";

interface Preview {
  currency: string;
  rows: number;
  valid: number;
  invalid: number;
  amount: number;
  newCodes: number;
  problems: Array<{ row: number; problems: GiftCardImportProblem[] }>;
}

interface BatchAnswer {
  batchId: string;
  imported: number;
  amount: number;
  cards: Array<{ row: number; giftCardId: string; number: string; last4: string }>;
  newCodes: Array<{ row: number; number: string; code: string }>;
  problems: Array<{ row: number; problems: GiftCardImportProblem[] }>;
  replayed: boolean;
}

interface Run {
  /** One id per import run; a batch's id is `<runId>-<index>`, the same on every retry. */
  runId: string;
  batches: GiftCardImportRow[][];
  answers: BatchAnswer[];
  /** The batch that failed (the next to send), or null once all are in. */
  failedAt: number | null;
  error: string | null;
}

const MAX_FILE_MB = MAX_IMPORT_FILE_BYTES / (1024 * 1024);
const VISIBLE_PROBLEMS = 200;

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

const csvBlob = (lines: string[]) => new Blob([`﻿${lines.join("\n")}`], { type: "text/csv;charset=utf-8" });

/** A failure worth sending the same batch again for: the network, the server, a request still running. */
function retryable(error: unknown): boolean {
  if (!(error instanceof ApiClientError)) return true;
  return error.status >= 500 || error.status === 409 || error.status === 429 || error.status === 0;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Import the gift cards a business already owed before posify (R6,
 * `gift_cards.import`), from a CSV: code (optional — a new one is made),
 * balance, expires_at, customer (phone or email), note.
 *
 * 1. The file is read here (`readGiftCardImportFile`) and every row checked
 *    by the server — amount, expiry, customer, code (too short or long, twice
 *    in the file, already on a card). Problems name rows, never codes.
 * 2. The valid rows go in batches of `GIFT_CARD_IMPORT_LIMITS.batch`, each
 *    under its own id, sent again on a failure until it answers: a batch is
 *    written once. Each is one transaction and one journal (an opening
 *    balance).
 *
 * Codes the server made are shown only now: the page offers them as a file
 * to download, and forgets them when it is left.
 */
export function GiftCardImport({ currency }: { currency: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const fp = useCurrencyFormatter(currency);
  const inputId = useId();
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<GiftCardImportRow[]>([]);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [checking, setChecking] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const [importing, setImporting] = useState(false);
  const [progress, setProgress] = useState(0);
  const sending = useRef(false);

  // i18n-prefix: giftCards.import.problems.
  const problemText = (problem: GiftCardImportProblem) =>
    tSafe(`giftCards.import.problems.${problem}`, GIFT_CARD_IMPORT_PROBLEM_TEXT[problem], {
      min: GIFT_CARD_IMPORT_LIMITS.code.min,
      max: problem === "note_long" ? GIFT_CARD_NOTE_MAX : GIFT_CARD_IMPORT_LIMITS.code.max,
    });

  const fileProblemText = (problem: GiftCardImportFileProblem) =>
    problem === "empty"
      ? tSafe("giftCards.import.fileEmpty", "The file has no rows.")
      : problem === "no_balance_column"
        ? tSafe("giftCards.import.noBalanceColumn", "The file has no balance column.")
        : tSafe("giftCards.import.tooManyRows", "A file holds at most {max} gift cards. Split it into smaller files.", { max: GIFT_CARD_IMPORT_LIMITS.rows });

  const columns = useMemo(
    () => [
      { column: "code", help: tSafe("giftCards.import.columns.code", "The card's code as its holder has it. Empty: a new code is made, shown once after the import.") },
      { column: "balance", required: true, help: tSafe("giftCards.import.columns.balance", "What the card still holds, a plain number such as 25.50.") },
      { column: "expires_at", help: tSafe("giftCards.import.columns.expiresAt", "The last day it can be spent, as YYYY-MM-DD. Empty: it never expires.") },
      { column: "customer", help: tSafe("giftCards.import.columns.customer", "An existing customer's phone number or email address, to put the card on their account.") },
      { column: "note", help: tSafe("giftCards.import.columns.note", "Anything to keep with the card, up to {max} characters.", { max: GIFT_CARD_NOTE_MAX }) },
    ],
    [tSafe],
  );

  const reset = () => {
    setFile(null);
    setRows([]);
    setFileError(null);
    setPreview(null);
    setRun(null);
    setProgress(0);
  };

  const pickFile = async (candidate: File | undefined) => {
    if (!candidate || importing) return;
    reset();
    if (!/\.csv$/i.test(candidate.name)) return setFileError(tSafe("giftCards.import.wrongType", "Choose a .csv file."));
    if (candidate.size > MAX_IMPORT_FILE_BYTES) return setFileError(tSafe("giftCards.import.tooLarge", "This file is larger than {size} MB.", { size: MAX_FILE_MB }));
    setFile(candidate);
    const read = readGiftCardImportFile(await candidate.text());
    if (read.problem) return setFileError(fileProblemText(read.problem));
    setRows(read.rows);
    setChecking(true);
    try {
      setPreview(await apiClient.post<Preview>("/api/gift-cards/import/preview", { rows: read.rows }));
    } catch (error) {
      setFileError(describeApiError(error, tSafe("giftCards.import.checkFailed", "The file could not be checked. Try again.")));
    } finally {
      setChecking(false);
    }
  };

  const onDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    setDragging(false);
    void pickFile(event.dataTransfer.files?.[0]);
  };

  const downloadSample = () => {
    saveBlob(
      csvBlob([
        csvLine(["code", "balance", "expires_at", "customer", "note"]),
        csvLine(["OLDCARD-1001-7Q4M", "25.00", "2027-06-30", "+8801711223344", "Paper card 1001"]),
        csvLine(["", "50", "", "customer@example.com", "No code yet: a new one is made"]),
      ]),
      "gift-card-import-sample.csv",
    );
  };

  /** Sends the batches from `from` on; each is sent again on a passing failure, with the same id. */
  const send = async (current: Run, from: number) => {
    if (sending.current) return;
    sending.current = true;
    setImporting(true);
    let state: Run = { ...current, failedAt: null, error: null };
    try {
      for (let index = from; index < state.batches.length; index += 1) {
        let answer: BatchAnswer | null = null;
        let lastError: unknown = null;
        for (let attempt = 0; attempt < 3 && !answer; attempt += 1) {
          try {
            answer = await apiClient.post<BatchAnswer>("/api/gift-cards/import", { batchId: `${state.runId}-${index}`, rows: state.batches[index] });
          } catch (error) {
            lastError = error;
            if (!retryable(error)) break;
            await wait(1000 * (attempt + 1));
          }
        }
        if (!answer) {
          state = { ...state, failedAt: index, error: describeApiError(lastError, tSafe("giftCards.import.batchFailed", "A batch could not be imported.")) };
          break;
        }
        state = { ...state, answers: [...state.answers.slice(0, index), answer] };
        setProgress(index + 1);
        setRun(state);
      }
    } finally {
      setRun(state);
      setImporting(false);
      sending.current = false;
    }
  };

  const startImport = () => {
    if (!preview || importing) return;
    const blocked = new Set(preview.problems.map((entry) => entry.row));
    const valid = rows.filter((row) => !blocked.has(row.row));
    if (valid.length === 0) return;
    const next: Run = { runId: crypto.randomUUID().replace(/-/g, ""), batches: giftCardImportBatches(valid), answers: [], failedAt: null, error: null };
    setRun(next);
    setProgress(0);
    void send(next, 0);
  };

  const answers = run?.answers ?? [];
  const imported = answers.reduce((sum, answer) => sum + answer.imported, 0);
  const importedAmount = answers.reduce((sum, answer) => sum + answer.amount, 0);
  const leftOut = answers.flatMap((answer) => answer.problems);
  const newCodes = answers.flatMap((answer) => answer.newCodes);
  const shownRows = new Set(newCodes.map((entry) => entry.row));
  const codelessRows = new Set(rows.filter((row) => !row.code).map((row) => row.row));
  // Rows the file left without a code whose made code this page was not given (a late retry): shown again on the card.
  const codesWithheld = answers.flatMap((answer) => answer.cards).filter((card) => codelessRows.has(card.row) && !shownRows.has(card.row));
  const done = Boolean(run && run.failedAt === null && !importing && answers.length === run.batches.length);

  const downloadNewCodes = () => {
    saveBlob(
      csvBlob([csvLine(["row", "number", "code"]), ...newCodes.map((entry) => csvLine([entry.row, entry.number, entry.code]))]),
      `gift-card-codes-${new Date().toISOString().slice(0, 10)}.csv`,
    );
    toast.warning(tSafe("giftCards.import.codesWarning", "Keep this file safe: whoever has a code can spend the card."));
  };

  const problemsList = [...(preview?.problems ?? []), ...leftOut];
  const downloadProblems = () => {
    saveBlob(
      csvBlob([csvLine(["row", "problem"]), ...problemsList.map((entry) => csvLine([entry.row, entry.problems.map(problemText).join("; ")]))]),
      `${(file?.name ?? "gift-cards").replace(/\.[^.]+$/, "")}-problems.csv`,
    );
  };

  return (
    <div className="space-y-4" data-testid="gift-card-import">
      <AdminFormStickyHeader
        title={tSafe("giftCards.import.title", "Import gift cards")}
        description={tSafe("giftCards.import.description", "Bring in the gift cards your customers already hold, with what each still has on it.")}
        actions={
          <Button variant="outline" asChild>
            <Link href="/gift-cards">{tSafe("giftCards.detail.backToList", "All gift cards")}</Link>
          </Button>
        }
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="min-w-0 space-y-4 lg:col-span-2">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{tSafe("giftCards.import.fileTitle", "The file")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <input
                id={inputId}
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                disabled={importing || checking}
                onChange={(event) => {
                  void pickFile(event.target.files?.[0]);
                  event.target.value = "";
                }}
              />
              {file ? (
                <div className="flex items-center gap-3 rounded-lg border px-4 py-3">
                  <FileSpreadsheet className="h-5 w-5 shrink-0 text-muted-foreground" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{file.name}</p>
                    <p className="text-xs text-muted-foreground">{tSafe("giftCards.import.rowsRead", "{count, plural, one {# row} other {# rows}}", { count: rows.length })}</p>
                  </div>
                  <Button type="button" variant="quiet" size="icon-sm" disabled={importing} aria-label={tSafe("giftCards.import.removeFile", "Remove the file")} onClick={reset}>
                    <X className="h-4 w-4" />
                  </Button>
                </div>
              ) : (
                <label
                  htmlFor={inputId}
                  onDragOver={(event) => {
                    event.preventDefault();
                    setDragging(true);
                  }}
                  onDragLeave={() => setDragging(false)}
                  onDrop={onDrop}
                  className={cn(
                    "flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center transition-colors hover:bg-muted/40",
                    dragging && "border-primary bg-primary/5",
                  )}
                >
                  <UploadCloud className="h-7 w-7 text-muted-foreground" />
                  <span className="text-sm font-medium">{tSafe("giftCards.import.drop", "Drop a CSV file here, or choose one")}</span>
                  <span className="text-xs text-muted-foreground">
                    {tSafe("giftCards.import.dropHint", "CSV · up to {rows} cards · {size} MB", { rows: GIFT_CARD_IMPORT_LIMITS.rows, size: MAX_FILE_MB })}
                  </span>
                </label>
              )}

              {fileError ? (
                <div className="flex gap-2 rounded-lg border border-status-danger-line bg-status-danger-soft px-3 py-2.5 text-sm text-status-danger-ink">
                  <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                  <p className="min-w-0 break-words">{fileError}</p>
                </div>
              ) : null}

              {checking ? (
                <p className="flex items-center gap-2 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  {tSafe("giftCards.import.checking", "Checking every row…")}
                </p>
              ) : null}

              {preview && !run ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                    <Stat label={tSafe("giftCards.import.ready", "Ready")} value={preview.valid} tone="text-status-success-ink" />
                    <Stat label={tSafe("giftCards.import.withProblems", "With problems")} value={preview.invalid} tone={preview.invalid ? "text-status-danger-ink" : "text-muted-foreground"} />
                    <Stat label={tSafe("giftCards.import.total", "Total balance")} value={fp(preview.amount)} />
                    <Stat label={tSafe("giftCards.import.newCodes", "New codes")} value={preview.newCodes} />
                  </div>
                  <p className="text-sm text-muted-foreground">
                    {preview.invalid > 0
                      ? tSafe("giftCards.import.readyHint", "Rows with problems are left out. Fix them in the file and import it again later, or import the ready rows now.")
                      : tSafe("giftCards.import.allReady", "Every row is ready.")}
                  </p>
                  <Button type="button" disabled={preview.valid === 0 || importing} onClick={startImport}>
                    {tSafe("giftCards.import.submit", "{count, plural, one {Import # gift card} other {Import # gift cards}}", { count: preview.valid })}
                  </Button>
                </div>
              ) : null}

              {run ? (
                <div className="space-y-3">
                  {importing ? (
                    <div className="space-y-2">
                      <p className="flex items-center gap-2 text-sm text-muted-foreground">
                        <Loader2 className="h-4 w-4 animate-spin" />
                        {tSafe("giftCards.import.progress", "Importing: batch {done} of {total}", { done: Math.min(progress + 1, run.batches.length), total: run.batches.length })}
                      </p>
                      <div className="h-2 overflow-hidden rounded-full bg-muted">
                        <div className="h-full bg-primary transition-all" style={{ width: `${(progress / run.batches.length) * 100}%` }} />
                      </div>
                    </div>
                  ) : null}
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                    <Stat label={tSafe("giftCards.import.imported", "Imported")} value={imported} tone="text-status-success-ink" />
                    <Stat label={tSafe("giftCards.import.total", "Total balance")} value={fp(importedAmount)} />
                    <Stat label={tSafe("giftCards.import.leftOut", "Left out")} value={(preview?.invalid ?? 0) + leftOut.length} tone={leftOut.length ? "text-status-danger-ink" : "text-muted-foreground"} />
                  </div>
                  {run.failedAt !== null && !importing ? (
                    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-status-danger-line bg-status-danger-soft px-3 py-2.5 text-sm text-status-danger-ink">
                      <CircleAlert className="h-4 w-4 shrink-0" />
                      <p className="min-w-0 flex-1 break-words">
                        {tSafe("giftCards.import.stopped", "Stopped at batch {batch} of {total}: {error}", { batch: run.failedAt + 1, total: run.batches.length, error: run.error ?? "" })}
                      </p>
                      <Button type="button" size="sm" variant="secondary" onClick={() => void send(run, run.failedAt!)}>
                        {tSafe("giftCards.import.continue", "Continue")}
                      </Button>
                    </div>
                  ) : null}
                  {done ? <p className="text-sm text-status-success-ink">{tSafe("giftCards.import.done", "The import is complete.")}</p> : null}
                  {newCodes.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-status-warning-line/60 bg-status-warning-soft px-3 py-2.5 text-sm text-status-warning-ink">
                      <TriangleAlert className="h-4 w-4 shrink-0" />
                      <p className="min-w-0 flex-1">
                        {tSafe("giftCards.import.newCodesHint", "{count, plural, one {# new code was made. It is shown only now: download it before you leave this page.} other {# new codes were made. They are shown only now: download them before you leave this page.}}", { count: newCodes.length })}
                      </p>
                      <Button type="button" size="sm" variant="secondary" onClick={downloadNewCodes}>
                        <Download className="h-4 w-4" />
                        {tSafe("giftCards.import.downloadCodes", "Download the codes")}
                      </Button>
                    </div>
                  ) : null}
                  {codesWithheld.length > 0 ? (
                    <p role="status" className="rounded-lg border border-status-warning/40 bg-status-warning/10 px-3 py-2.5 text-sm text-status-warning-ink">
                      {tSafe("giftCards.import.codesWithheld", "The new codes of {cards} can no longer be shown here. Open each card and use {showCode}.", {
                        cards: codesWithheld.map((card) => `${card.number} ${maskGiftCardCode(card.last4)}`).join(", "),
                        showCode: tSafe("giftCards.reveal.action", "Show code"),
                      })}
                    </p>
                  ) : null}
                  {done ? (
                    <div className="flex flex-wrap gap-2">
                      <Button type="button" variant="secondary" onClick={reset}>
                        {tSafe("giftCards.import.another", "Import another file")}
                      </Button>
                      <Button asChild>
                        <Link href="/gift-cards">{tSafe("giftCards.detail.backToList", "All gift cards")}</Link>
                      </Button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </CardContent>
          </Card>

          {problemsList.length > 0 ? (
            <Card>
              <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
                <CardTitle className="text-base">{tSafe("giftCards.import.problemsTitle", "Rows with problems")}</CardTitle>
                <Button type="button" variant="quiet" size="sm" onClick={downloadProblems}>
                  <Download className="h-4 w-4" />
                  {tSafe("giftCards.import.downloadProblems", "Download the list")}
                </Button>
              </CardHeader>
              <CardContent className="overflow-x-auto p-0 sm:px-6 sm:pb-6">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-24">{tSafe("giftCards.import.row", "Row")}</TableHead>
                      <TableHead>{tSafe("giftCards.import.problem", "Problem")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {problemsList.slice(0, VISIBLE_PROBLEMS).map((entry) => (
                      <TableRow key={entry.row}>
                        <TableCell className="tabular-nums">{entry.row}</TableCell>
                        <TableCell className="text-sm">{entry.problems.map(problemText).join("; ")}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
                {problemsList.length > VISIBLE_PROBLEMS ? (
                  <p className="px-6 py-2 text-xs text-muted-foreground sm:px-0">
                    {tSafe("giftCards.import.moreProblems", "{count, plural, one {And # more row: download the list.} other {And # more rows: download the list.}}", { count: problemsList.length - VISIBLE_PROBLEMS })}
                  </p>
                ) : null}
              </CardContent>
            </Card>
          ) : null}
        </div>

        <Card className="min-w-0">
          <CardHeader>
            <CardTitle className="text-base">{tSafe("giftCards.import.howTitle", "How it works")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <Button type="button" variant="secondary" size="sm" onClick={downloadSample}>
              <Download className="h-4 w-4" />
              {tSafe("giftCards.import.sample", "Sample file")}
            </Button>
            <ul className="list-disc space-y-1 ps-5 text-muted-foreground">
              <li>{tSafe("giftCards.import.rules.check", "Every row is checked first; nothing is written until you import.")}</li>
              <li>{tSafe("giftCards.import.rules.codes", "A code may not be on two rows, nor on a card that already exists.")}</li>
              <li>{tSafe("giftCards.import.rules.books", "What the cards hold is booked as an opening balance, owed as gift card liability.")}</li>
              <li>{tSafe("giftCards.import.rules.pin", "Imported cards have no PIN; a manager can set one on the card.")}</li>
            </ul>
            <dl className="divide-y divide-border border-y border-border">
              {columns.map((entry) => (
                <div key={entry.column} className="grid gap-1 px-3 py-2.5">
                  <dt className="flex items-center gap-2">
                    <code className="font-mono text-xs">{entry.column}</code>
                    {entry.required ? (
                      <span className="rounded bg-primary/10 px-1.5 py-0.5 text-micro font-medium text-action-ink">{tSafe("giftCards.import.required", "Required")}</span>
                    ) : null}
                  </dt>
                  <dd className="text-muted-foreground">{entry.help}</dd>
                </div>
              ))}
            </dl>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number | string; tone?: string }) {
  return (
    <div className="rounded-lg border px-3 py-3 text-center">
      <p className={cn("text-xl font-semibold tabular-nums", tone)}>{value}</p>
      <p className="mt-0.5 text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
