"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { toast } from "@/components/ui/toast-notification";
import { useMoney } from "@/components/accounting/accounting-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { csvLine, parseCsv } from "@/lib/catalog/csv";
import {
  OPENING_DUE_IMPORT_CHUNK_ROWS,
  OPENING_DUE_IMPORT_MAX_FILE_BYTES,
  OPENING_DUE_IMPORT_MAX_ROWS,
  checkOpeningDueHeaders,
  openingDueSampleRows,
  type ImportMessage,
  type OpeningDueImportParty,
} from "@/lib/accounting/opening-due-import-format";

interface Problem {
  row: number;
  status: "create" | "error";
  key?: string;
  reason?: ImportMessage;
  warnings?: ImportMessage[];
}

interface ReadFile {
  name: string;
  headers: string[];
  rows: Array<{ row: number; cells: string[] }>;
  warnings: ImportMessage[];
  /** One per file read: the rows' opening dues are keyed by it, so a retry writes nothing twice. */
  importKey: string;
}

type Stage = "choose" | "previewing" | "preview" | "importing" | "done";

const MAX_PROBLEMS_SHOWN = 50;

/** A business day ("YYYY-MM-DD") as a local date, for the date field's limit. */
function dayToDate(day: string): Date | undefined {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year!, month! - 1, date!);
}

/**
 * Import opening dues from a CSV (owner, 2026-10-13): what many customers, or
 * suppliers, owed when the books started here, in one go. The file is read
 * here and sent a hundred rows at a time — first all of it as a preview that
 * writes nothing, then for real. A row with a problem is never written; the
 * others become opening dues as if entered one by one.
 */
export function OpeningDueImportDialog({
  open,
  onOpenChange,
  partyType,
  branches,
  today,
  onFinished,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  partyType: OpeningDueImportParty;
  branches: Array<{ _id: string; name: string }>;
  /** The business's today, "YYYY-MM-DD". */
  today: string;
  onFinished: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const money = useMoney();
  const [stage, setStage] = useState<Stage>("choose");
  const [file, setFile] = useState<ReadFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [day, setDay] = useState(today);
  const [locationId, setLocationId] = useState(branches[0]?._id ?? "");
  const [counts, setCounts] = useState({ create: 0, error: 0 });
  const [amount, setAmount] = useState(0);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [progress, setProgress] = useState(0);
  const customers = partyType === "customer";

  const message = (entry: ImportMessage | undefined): string => {
    const params = entry?.params ?? {};
    switch (entry?.code) {
      case "file_too_many_columns":
        return tSafe("openingDues.import.messages.file_too_many_columns", "The file has more than {max} columns.", params);
      case "file_no_amount_column":
        return tSafe("openingDues.import.messages.file_no_amount_column", "The file needs an Amount column. Its first columns are: {headers}", params);
      case "file_no_customer_column":
        return tSafe("openingDues.import.messages.file_no_customer_column", "The file needs a Name, Phone or Email column to find each customer. Its first columns are: {headers}", params);
      case "file_no_supplier_column":
        return tSafe("openingDues.import.messages.file_no_supplier_column", "The file needs a Code, Name, Phone or Email column to find each supplier. Its first columns are: {headers}", params);
      case "file_columns_unknown":
        return tSafe("openingDues.import.messages.file_columns_unknown", "Columns not recognised, left out: {columns}", params);
      case "amount_missing":
        return tSafe("openingDues.import.messages.amount_missing", "No amount");
      case "amount_invalid":
        return tSafe("openingDues.import.messages.amount_invalid", "The amount must be a plain number above zero, like 5000.50, not {value}", params);
      case "day_invalid":
        return tSafe("openingDues.import.messages.day_invalid", "As of must be a date like 2026-01-31, not {value}", params);
      case "due_day_invalid":
        return tSafe("openingDues.import.messages.due_day_invalid", "Due date must be a date like 2026-01-31, not {value}", params);
      case "day_future":
        return tSafe("openingDues.import.messages.day_future", "{day} is in the future", params);
      case "due_before_day":
        return tSafe("openingDues.import.messages.due_before_day", "Falls due {dueDay}, before the day it stood on ({day})", params);
      case "no_party_key":
        return tSafe("openingDues.import.messages.no_party_key", "Nothing to find the party by: no name, phone, email or code");
      case "email_invalid":
        return tSafe("openingDues.import.messages.email_invalid", "Not an email address: {email}", params);
      case "phone_invalid":
        return tSafe("openingDues.import.messages.phone_invalid", "Not a phone number we can read: {phone}", params);
      case "code_unknown":
        return tSafe("openingDues.import.messages.code_unknown", "No supplier has the code {code}", params);
      case "keys_two_parties":
        return tSafe("openingDues.import.messages.keys_two_parties", "Its email, phone or code belong to two different parties");
      case "party_not_found":
        return customers
          ? tSafe("openingDues.import.messages.customer_not_found", "No customer found for {key}: add them first", params)
          : tSafe("openingDues.import.messages.supplier_not_found", "No supplier found for {key}: add them first", params);
      case "name_ambiguous":
        return tSafe("openingDues.import.messages.name_ambiguous", "{count} parties are called {name}: add a phone, email or code", params);
      case "branch_unknown":
        return tSafe("openingDues.import.messages.branch_unknown", "No branch has the code or name {branch}", params);
      case "branch_off":
        return tSafe("openingDues.import.messages.branch_off", "{branch} is switched off", params);
      case "branch_not_yours":
        return tSafe("openingDues.import.messages.branch_not_yours", "You do not work at {branch}", params);
      case "reference_too_long":
        return tSafe("openingDues.import.messages.reference_too_long", "Reference cut to {max} characters", params);
      case "already_has_opening":
        return tSafe("openingDues.import.messages.already_has_opening", "Already has {numbers}: this adds another", params);
      default:
        return tSafe("openingDues.import.messages.write_failed", "This row could not be saved");
    }
  };

  const reset = () => {
    setStage("choose");
    setFile(null);
    setFileError(null);
    setCounts({ create: 0, error: 0 });
    setAmount(0);
    setProblems([]);
    setProgress(0);
  };

  const close = (next: boolean) => {
    if (stage === "importing" || stage === "previewing") return;
    if (!next) reset();
    onOpenChange(next);
  };

  const downloadSample = () => {
    const text = `﻿${openingDueSampleRows(partyType).map(csvLine).join("\n")}`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = customers ? "customer-opening-dues-sample.csv" : "supplier-opening-dues-sample.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const readFile = async (picked: File | undefined) => {
    setFileError(null);
    setFile(null);
    if (!picked) return;
    if (picked.size > OPENING_DUE_IMPORT_MAX_FILE_BYTES) {
      setFileError(tSafe("openingDues.import.tooLarge", "This file is larger than 5 MB. Split it and import the parts one at a time."));
      return;
    }
    const text = await picked.text();
    const parsed = parseCsv(text);
    const checked = checkOpeningDueHeaders(parsed.headers, partyType);
    if (!checked.ok) {
      setFileError(message(checked.error));
      return;
    }
    if (parsed.records.length === 0) {
      setFileError(tSafe("openingDues.import.empty", "The file has no rows in it."));
      return;
    }
    if (parsed.records.length > OPENING_DUE_IMPORT_MAX_ROWS) {
      setFileError(tSafe("openingDues.import.tooManyRows", "The file has more than {max} rows. Split it and import the parts one at a time.", { max: OPENING_DUE_IMPORT_MAX_ROWS }));
      return;
    }
    setFile({
      name: picked.name,
      headers: parsed.headers,
      rows: parsed.records.map((record) => ({ row: record.row, cells: parsed.headers.map((header) => record.values[header] ?? "") })),
      warnings: checked.warnings,
      // Keyed by what the file holds, not by this pick: the same file picked again (after a failure part
      // way, or by mistake) names the same rows, and the rows already entered are not entered twice.
      importKey: `od-${partyType}-${fileFingerprint(text)}`,
    });
  };

  const run = async (dryRun: boolean) => {
    if (!file || !locationId || !day) return;
    setStage(dryRun ? "previewing" : "importing");
    setProgress(0);
    let total = { create: 0, error: 0 };
    let sum = 0;
    const found: Problem[] = [];
    try {
      for (let start = 0; start < file.rows.length; start += OPENING_DUE_IMPORT_CHUNK_ROWS) {
        const rows = file.rows.slice(start, start + OPENING_DUE_IMPORT_CHUNK_ROWS);
        const result = await apiClient.post<{ counts: { create: number; error: number }; amount: number; problems: Problem[] }>("/api/accounting/opening-dues/import", {
          partyType,
          fileName: file.name,
          headers: file.headers,
          rows,
          options: { day, locationId },
          importKey: file.importKey,
          dryRun,
        });
        total = { create: total.create + result.counts.create, error: total.error + result.counts.error };
        sum += result.amount;
        found.push(...result.problems);
        setProgress(Math.round(((start + rows.length) / file.rows.length) * 100));
      }
      setCounts(total);
      setAmount(sum);
      setProblems(found.sort((a, b) => a.row - b.row));
      setStage(dryRun ? "preview" : "done");
      if (!dryRun) {
        toast.success(tSafe("openingDues.import.finished", "Import finished: {count, plural, one {# opening due} other {# opening dues}} entered", { count: total.create }));
        onFinished();
      }
    } catch (error) {
      toast.error(describeApiError(error, tSafe("openingDues.import.failed", "The import stopped. Rows sent before the error were saved.")));
      setCounts(total);
      setAmount(sum);
      setProblems(found);
      setStage(dryRun ? "choose" : "done");
      if (!dryRun) onFinished();
    }
  };

  const busy = stage === "previewing" || stage === "importing";

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] grid-cols-1 overflow-y-auto sm:max-w-2xl" data-testid="opening-due-import-dialog">
        <DialogHeader>
          <DialogTitle>
            {customers ? tSafe("openingDues.import.titleCustomers", "Import customers' opening dues") : tSafe("openingDues.import.titleSuppliers", "Import suppliers' opening dues")}
          </DialogTitle>
          <DialogDescription>
            {customers
              ? tSafe("openingDues.import.descriptionCustomers", "A CSV of what each customer owed when the books started here: a Name, Phone or Email column to find them, and an Amount. Each row becomes an opening due.")
              : tSafe("openingDues.import.descriptionSuppliers", "A CSV of what the business owed each supplier when the books started here: a Code, Name, Phone or Email column to find them, and an Amount. Each row becomes an opening due.")}
          </DialogDescription>
        </DialogHeader>

        {stage === "choose" || stage === "previewing" ? (
          <div className="grid gap-4">
            <div>
              <Button type="button" variant="secondary" size="sm" onClick={downloadSample}>
                <Download className="h-4 w-4" />
                {tSafe("openingDues.import.sample", "Download a sample")}
              </Button>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="opening-due-import-file" required>{tSafe("openingDues.import.file", "CSV file")}</Label>
              <Input id="opening-due-import-file" type="file" accept=".csv,text/csv" disabled={busy} onChange={(event) => void readFile(event.target.files?.[0])} />
              {fileError ? <p className="text-destructive text-sm">{fileError}</p> : null}
              {file ? (
                <p className="text-muted-foreground text-sm">{tSafe("openingDues.import.rowsRead", "{count} rows read from {name}", { count: file.rows.length, name: file.name })}</p>
              ) : null}
              {file?.warnings.map((warning) => (
                <p key={warning.code} className="text-muted-foreground text-xs">
                  {message(warning)}
                </p>
              ))}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="opening-due-import-day">{tSafe("openingDues.import.day", "As of, for rows without a date")}</Label>
                <DateField id="opening-due-import-day" value={day} onChange={setDay} disabled={busy} disableAfter={dayToDate(today)} yearPicker />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="opening-due-import-branch">{tSafe("openingDues.import.branch", "Branch, for rows without one")}</Label>
                <NativeSelect id="opening-due-import-branch" className="w-full" value={locationId} disabled={busy} onChange={(event) => setLocationId(event.target.value)}>
                  {branches.map((branch) => (
                    <option key={branch._id} value={branch._id}>
                      {branch.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>
          </div>
        ) : (
          <div className="grid gap-4">
            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-lg border px-3 py-2">
                <p className="text-muted-foreground text-xs">{stage === "done" ? tSafe("openingDues.import.entered", "Entered") : tSafe("openingDues.import.willEnter", "To enter")}</p>
                <p className="text-lg font-semibold tabular-nums" data-testid="opening-due-import-count">
                  {counts.create}
                </p>
              </div>
              <div className="rounded-lg border px-3 py-2">
                <p className="text-muted-foreground text-xs">{tSafe("openingDues.import.errors", "With errors (left out)")}</p>
                <p className="text-lg font-semibold tabular-nums">{counts.error}</p>
              </div>
              <div className="rounded-lg border px-3 py-2">
                <p className="text-muted-foreground text-xs">{tSafe("openingDues.import.total", "In all")}</p>
                <p className="text-lg font-semibold tabular-nums">{money(amount)}</p>
              </div>
            </div>
            {problems.length > 0 ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">{tSafe("openingDues.import.problems", "Rows worth a look")}</p>
                <ul className="max-h-60 divide-y overflow-y-auto rounded-md border text-sm" data-testid="opening-due-import-problems">
                  {problems.slice(0, MAX_PROBLEMS_SHOWN).map((problem) => (
                    <li key={`${problem.row}-${problem.status}`} className="px-3 py-2">
                      <span className="font-medium tabular-nums">{tSafe("openingDues.import.row", "Row {row}", { row: problem.row })}</span>
                      {problem.key ? <span className="text-muted-foreground"> · {problem.key}</span> : null}
                      <span className={problem.status === "error" ? "text-destructive block text-xs" : "text-muted-foreground block text-xs"}>
                        {[problem.reason, ...(problem.warnings ?? [])].filter(Boolean).map((entry) => message(entry)).join(" · ")}
                      </span>
                    </li>
                  ))}
                </ul>
                {problems.length > MAX_PROBLEMS_SHOWN ? (
                  <p className="text-muted-foreground text-xs">{tSafe("openingDues.import.moreProblems", "And {count} more", { count: problems.length - MAX_PROBLEMS_SHOWN })}</p>
                ) : null}
              </div>
            ) : null}
          </div>
        )}

        {busy ? (
          <div className="bg-muted h-2 overflow-hidden rounded-full" role="progressbar" aria-valuenow={progress} aria-valuemin={0} aria-valuemax={100}>
            <div className="bg-primary h-full transition-all" style={{ width: `${progress}%` }} />
          </div>
        ) : null}

        <DialogFooter>
          {stage === "choose" || stage === "previewing" ? (
            <>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => close(false)}>
                {tSafe("common.cancel", "Cancel")}
              </Button>
              <Button type="button" disabled={!file || !locationId || !day || busy} onClick={() => void run(true)} data-testid="opening-due-import-check">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
                {tSafe("openingDues.import.preview", "Check the file")}
              </Button>
            </>
          ) : stage === "preview" || stage === "importing" ? (
            <>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setStage("choose")}>
                {tSafe("openingDues.import.back", "Back")}
              </Button>
              <Button type="button" disabled={busy || counts.create === 0} onClick={() => void run(false)} data-testid="opening-due-import-run">
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {tSafe("openingDues.import.run", "Enter {count, plural, one {# opening due} other {# opening dues}}", { count: counts.create })}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => close(false)}>
              {tSafe("openingDues.import.close", "Done")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A short fingerprint of a file's text (53-bit cyrb53 and the length), safe on plain HTTP where crypto.subtle is missing. */
function fileFingerprint(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}-${text.length.toString(36)}`;
}
