"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Download } from "@/components/icons/i/download";
import { FileUp } from "@/components/icons/i/file-up";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/components/ui/toast-notification";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import { csvLine, parseCsv } from "@/lib/catalog/csv";
import {
  CUSTOMER_IMPORT_CHUNK_ROWS,
  CUSTOMER_IMPORT_MAX_FILE_BYTES,
  CUSTOMER_IMPORT_MAX_ROWS,
  checkCustomerHeaders,
  consentColumnsOf,
  customerImportSampleRows,
  customerRowKey,
  defaultImportTag,
  normalizeImportTag,
  readCustomerCells,
  type ImportMessage,
} from "@/lib/customers/customer-import-format";

interface Counts {
  create: number;
  update: number;
  skip: number;
  error: number;
}

interface Problem {
  row: number;
  status: "create" | "update" | "skip" | "error";
  key?: string;
  reason?: ImportMessage;
  warnings?: ImportMessage[];
}

interface ReadFile {
  name: string;
  headers: string[];
  rows: Array<{ row: number; cells: string[] }>;
  /** Earlier rows of a customer a later row replaces (the last row wins). */
  heldBack: Problem[];
  /** P4: its marketing consent columns, read only with the "they really agreed" tick. */
  consentColumns: string[];
}

type Stage = "choose" | "previewing" | "preview" | "importing" | "done";

const ZERO: Counts = { create: 0, update: 0, skip: 0, error: 0 };
const MAX_PROBLEMS_SHOWN = 50;

function add(a: Counts, b: Counts): Counts {
  return { create: a.create + b.create, update: a.update + b.update, skip: a.skip + b.skip, error: a.error + b.error };
}

/**
 * Import customers from a CSV (main-app's customer import dialog): the file
 * is read here, then sent a few hundred rows at a time — first all of it as
 * a preview that writes nothing, then for real. Shopify and WooCommerce
 * exports are read as they come. Blank cells keep what a customer has.
 * A file with marketing consent columns asks for a tick that these customers
 * really agreed (docs/CRM_PLAN.md P4); without it those columns are left out.
 */
export function CustomerImportDialog({
  open,
  onOpenChange,
  canUpdateExisting,
  canSetCredit,
  onFinished,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  canUpdateExisting: boolean;
  canSetCredit: boolean;
  onFinished: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [stage, setStage] = useState<Stage>("choose");
  const [file, setFile] = useState<ReadFile | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [updateExisting, setUpdateExisting] = useState(false);
  const [consentAgreed, setConsentAgreed] = useState(false);
  const [tag, setTag] = useState(() => defaultImportTag());
  const [counts, setCounts] = useState<Counts>(ZERO);
  const [problems, setProblems] = useState<Problem[]>([]);
  const [progress, setProgress] = useState(0);

  const message = (entry: ImportMessage | undefined): string => {
    const params = entry?.params ?? {};
    switch (entry?.code) {
      case "file_no_key_column":
        return tSafe("customers.import.messages.file_no_key_column", "The file needs an Email or a Phone column. Its first columns are: {headers}", params);
      case "file_too_many_columns":
        return tSafe("customers.import.messages.file_too_many_columns", "The file has more than {max} columns.", params);
      case "file_columns_not_imported":
        return tSafe("customers.import.messages.file_columns_not_imported", "Left out on purpose: {columns}", params);
      case "file_columns_unknown":
        return tSafe("customers.import.messages.file_columns_unknown", "Columns not recognised, left out: {columns}", params);
      case "exists":
        return tSafe("customers.import.messages.exists", "Already a customer");
      case "duplicate_in_file":
        return tSafe("customers.import.messages.duplicate_in_file", "Row {row} describes the same customer and wins", params);
      case "email_invalid":
        return tSafe("customers.import.messages.email_invalid", "Not an email address: {email}", params);
      case "phone_invalid":
        return tSafe("customers.import.messages.phone_invalid", "Phone left out, not a number we can read: {phone}", params);
      case "phone_invalid_no_email":
        return tSafe("customers.import.messages.phone_invalid_no_email", "Not a phone number we can read, and no email: {phone}", params);
      case "no_email_or_phone":
        return tSafe("customers.import.messages.no_email_or_phone", "No email and no phone: the row cannot be matched to a customer");
      case "name_too_long":
        return tSafe("customers.import.messages.name_too_long", "Name cut to {max} characters", params);
      case "tax_exempt_invalid":
        return tSafe("customers.import.messages.tax_exempt_invalid", "Tax Exempt must be yes or no, not {value}", params);
      case "credit_limit_invalid":
        return tSafe("customers.import.messages.credit_limit_invalid", "Credit Limit must be a plain number like 5000.50, not {value}", params);
      case "credit_terms_not_allowed":
        return tSafe("customers.import.messages.credit_terms_not_allowed", "Credit limit and tax exemption left out: you may not set them");
      case "note_too_long":
        return tSafe("customers.import.messages.note_too_long", "Note cut to {max} characters", params);
      case "tags_too_long":
        return tSafe("customers.import.messages.tags_too_long", "{count} tags longer than {max} characters left out", params);
      case "tags_too_many":
        return tSafe("customers.import.messages.tags_too_many", "Only the first {max} tags kept", params);
      case "address_unsafe":
        return tSafe("customers.import.messages.address_unsafe", "Address left out: it holds characters it cannot");
      case "address_country_unknown":
        return tSafe("customers.import.messages.address_country_unknown", "Address left out: unknown country {country}", params);
      case "email_phone_two_customers":
        return tSafe("customers.import.messages.email_phone_two_customers", "The email and the phone belong to two different customers");
      case "group_new":
        return tSafe("customers.import.messages.group_new", "The group {group} is new and will be made", params);
      case "email_taken":
        return tSafe("customers.import.messages.email_taken", "Email kept as it was: another customer has it");
      case "phone_taken":
        return tSafe("customers.import.messages.phone_taken", "Phone kept as it was: another customer has it");
      case "consent_value_invalid":
        return tSafe("customers.import.consentMessages.valueInvalid", "{column} must be yes or no, not {value}: left out", params);
      case "consent_no_phone":
        return tSafe("customers.import.consentMessages.noPhone", "Agreed to SMS offers, but no phone number: left out");
      case "consent_no_email":
        return tSafe("customers.import.consentMessages.noEmail", "Agreed to email offers, but no email address: left out");
      case "consent_kept":
        return params.channel === "email"
          ? tSafe("customers.import.consentMessages.keptEmail", "Email offers kept off: they asked for no more offers, and a file cannot change that")
          : tSafe("customers.import.consentMessages.keptSms", "SMS offers kept off: they asked for no more offers, and a file cannot change that");
      case "birthday_invalid":
        return tSafe("customers.marketing.import.birthdayInvalid", "Birthday left out, write it as 1990-04-12 or 04-12: {value}", params);
      case "language_unknown":
        return tSafe("customers.marketing.import.languageUnknown", "Language left out, not one of the business's languages: {value}", params);
      case "same_name":
        return tSafe(
          "customers.import.messages.same_name",
          "A customer named {name} already exists and this row matches neither their phone nor their email: it adds a second one. Merge them afterwards if they are the same person.",
          params,
        );
      default:
        return tSafe("customers.import.messages.write_failed", "This row could not be saved");
    }
  };

  const reset = () => {
    setStage("choose");
    setFile(null);
    setFileError(null);
    setConsentAgreed(false);
    setCounts(ZERO);
    setProblems([]);
    setProgress(0);
  };

  const close = (next: boolean) => {
    if (stage === "importing" || stage === "previewing") return;
    if (!next) reset();
    onOpenChange(next);
  };

  const downloadSample = () => {
    const text = `﻿${customerImportSampleRows().map(csvLine).join("\n")}`;
    const url = URL.createObjectURL(new Blob([text], { type: "text/csv;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = "customers-sample.csv";
    link.click();
    URL.revokeObjectURL(url);
  };

  const readFile = async (picked: File | undefined) => {
    setFileError(null);
    setFile(null);
    if (!picked) return;
    if (picked.size > CUSTOMER_IMPORT_MAX_FILE_BYTES) {
      setFileError(tSafe("customers.import.tooLarge", "This file is larger than 15 MB. Split it and import the parts one at a time."));
      return;
    }
    const parsed = parseCsv(await picked.text());
    const checked = checkCustomerHeaders(parsed.headers);
    if (!checked.ok) {
      setFileError(message(checked.error));
      return;
    }
    if (parsed.records.length === 0) {
      setFileError(tSafe("customers.import.empty", "The file has no customers in it."));
      return;
    }
    if (parsed.records.length > CUSTOMER_IMPORT_MAX_ROWS) {
      setFileError(tSafe("customers.import.tooManyRows", "The file has more than {max} rows. Split it and import the parts one at a time.", { max: CUSTOMER_IMPORT_MAX_ROWS }));
      return;
    }
    const rows = parsed.records.map((record) => ({ row: record.row, cells: parsed.headers.map((header) => record.values[header] ?? "") }));
    // The last row for a customer wins: earlier ones are held back here, so a
    // customer split across two requests is still written once.
    const lastByKey = new Map<string, number>();
    const keys = rows.map((entry) => customerRowKey(readCustomerCells(checked.map, entry.cells)));
    keys.forEach((key, index) => {
      if (key) lastByKey.set(key, rows[index]!.row);
    });
    const heldBack: Problem[] = [];
    const kept = rows.filter((entry, index) => {
      const key = keys[index];
      const winner = key ? lastByKey.get(key) : undefined;
      if (key && winner !== entry.row) {
        heldBack.push({ row: entry.row, status: "skip", reason: { code: "duplicate_in_file", params: { row: winner! } } });
        return false;
      }
      return true;
    });
    setConsentAgreed(false);
    setFile({ name: picked.name, headers: parsed.headers, rows: kept, heldBack, consentColumns: consentColumnsOf(parsed.headers) });
  };

  // The file-wide warnings as the tick stands: without it, the consent columns are among the left out.
  const fileWarnings = (() => {
    if (!file) return [];
    const checked = checkCustomerHeaders(file.headers, { consent: consentAgreed });
    return checked.ok ? checked.warnings : [];
  })();

  const run = async (dryRun: boolean) => {
    if (!file) return;
    const runTag = normalizeImportTag(tag);
    if (!runTag) {
      toast.error(tSafe("customers.import.badTag", "Enter one tag, without commas"));
      return;
    }
    setStage(dryRun ? "previewing" : "importing");
    setProgress(0);
    let total: Counts = { ...ZERO, skip: file.heldBack.length };
    const found: Problem[] = [...file.heldBack];
    try {
      for (let start = 0; start < file.rows.length; start += CUSTOMER_IMPORT_CHUNK_ROWS) {
        const rows = file.rows.slice(start, start + CUSTOMER_IMPORT_CHUNK_ROWS);
        const result = await apiClient.post<{ counts: Counts; problems: Problem[] }>("/api/customers/import", {
          fileName: file.name,
          headers: file.headers,
          rows,
          options: {
            updateExisting: canUpdateExisting && updateExisting,
            tag: runTag,
            ...(file.consentColumns.length > 0 && consentAgreed ? { consentAgreed: true } : {}),
          },
          dryRun,
        });
        total = add(total, result.counts);
        found.push(...result.problems);
        setProgress(Math.round(((start + rows.length) / file.rows.length) * 100));
      }
      setCounts(total);
      setProblems(found.sort((a, b) => a.row - b.row));
      setStage(dryRun ? "preview" : "done");
      if (!dryRun) {
        toast.success(tSafe("customers.import.finished", "Import finished: {create} added, {update} updated", { create: total.create, update: total.update }));
        onFinished();
      }
    } catch (error) {
      toast.error(describeApiError(error, tSafe("customers.import.failed", "The import stopped. Rows sent before the error were saved.")));
      setCounts(total);
      setProblems(found);
      setStage(dryRun ? "choose" : "done");
      if (!dryRun) onFinished();
    }
  };

  const busy = stage === "previewing" || stage === "importing";

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="max-h-[90vh] grid-cols-1 overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{tSafe("customers.import.title", "Import customers")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "customers.import.description",
              "A CSV with an Email or a Phone column. Customers are matched by email, then phone. Empty cells keep what a customer has.",
            )}
          </DialogDescription>
        </DialogHeader>

        {stage === "choose" || stage === "previewing" ? (
          <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="secondary" size="sm" onClick={downloadSample}>
                <Download className="h-4 w-4" />
                {tSafe("customers.import.sample", "Download a sample")}
              </Button>
              <span className="text-muted-foreground text-xs">
                {tSafe("customers.import.otherPlatforms", "Shopify's customer export and WooCommerce's billing columns are read as they are.")}
              </span>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="customer-import-file" required>{tSafe("customers.import.file", "CSV file")}</Label>
              <Input
                id="customer-import-file"
                type="file"
                accept=".csv,text/csv"
                disabled={busy}
                onChange={(event) => void readFile(event.target.files?.[0])}
              />
              {fileError ? <p className="text-status-danger-ink text-sm">{fileError}</p> : null}
              {file ? (
                <p className="text-muted-foreground text-sm">
                  {tSafe("customers.import.rowsRead", "{count} rows read from {name}", { count: file.rows.length + file.heldBack.length, name: file.name })}
                </p>
              ) : null}
              {fileWarnings.map((warning) => (
                <p key={warning.code} className="text-muted-foreground text-xs">
                  {message(warning)}
                </p>
              ))}
            </div>
            {file && file.consentColumns.length > 0 ? (
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3" data-testid="customer-import-consent">
                <Checkbox
                  id="customer-import-consent"
                  checked={consentAgreed}
                  disabled={busy}
                  onCheckedChange={setConsentAgreed}
                  className="mt-0.5"
                />
                <div className="space-y-0.5">
                  <Label htmlFor="customer-import-consent" className="text-sm font-medium">
                    {tSafe("customers.import.consentTick", "These customers really agreed to get offers")}
                  </Label>
                  <p className="text-muted-foreground text-xs">
                    {tSafe(
                      "customers.import.consentHint",
                      "The file says who agreed to offers ({columns}). Tick only if they agreed themselves, for example at your old shop system. Not ticked: these columns are left out and nobody is agreed. A yes agrees them; a no changes nothing.",
                      { columns: file.consentColumns.join(", ") },
                    )}
                  </p>
                </div>
              </div>
            ) : null}
            <div className="grid gap-1.5">
              <Label htmlFor="customer-import-tag">{tSafe("customers.import.tag", "Tag every imported customer with")}</Label>
              <Input id="customer-import-tag" value={tag} maxLength={50} disabled={busy} onChange={(event) => setTag(event.target.value)} />
            </div>
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-0.5">
                <Label htmlFor="customer-import-update">{tSafe("customers.import.updateExisting", "Update existing customers")}</Label>
                <p className="text-muted-foreground text-xs">
                  {canUpdateExisting
                    ? tSafe("customers.import.updateHint", "Off: customers already here are skipped. On: their filled-in cells are written; tags are added, never removed.")
                    : tSafe("customers.import.updateLocked", "Updating customers needs the permission to edit them.")}
                </p>
              </div>
              <Switch
                id="customer-import-update"
                checked={canUpdateExisting && updateExisting}
                disabled={!canUpdateExisting || busy}
                onCheckedChange={setUpdateExisting}
              />
            </div>
            {!canSetCredit ? (
              <p className="text-muted-foreground text-xs">
                {tSafe("customers.import.creditLocked", "Credit Limit and Tax Exempt columns are left out: you may not set credit terms.")}
              </p>
            ) : null}
          </div>
        ) : (
          <div className="grid gap-4">
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              {(
                [
                  ["create", stage === "done" ? tSafe("customers.import.created", "Added") : tSafe("customers.import.willCreate", "To add")],
                  ["update", stage === "done" ? tSafe("customers.import.updated", "Updated") : tSafe("customers.import.willUpdate", "To update")],
                  ["skip", tSafe("customers.import.skipped", "Skipped")],
                  ["error", tSafe("customers.import.errors", "With errors")],
                ] as const
              ).map(([key, label]) => (
                <div key={key} className="rounded-lg border px-3 py-2">
                  <p className="text-muted-foreground text-xs">{label}</p>
                  <p className="text-lg font-semibold tabular-nums">{counts[key]}</p>
                </div>
              ))}
            </div>
            {problems.length > 0 ? (
              <div className="space-y-1">
                <p className="text-sm font-medium">{tSafe("customers.import.problems", "Rows worth a look")}</p>
                <ul className="max-h-60 divide-y overflow-y-auto rounded-md border text-sm">
                  {problems.slice(0, MAX_PROBLEMS_SHOWN).map((problem) => (
                    <li key={`${problem.row}-${problem.status}`} className="px-3 py-2">
                      <span className="font-medium tabular-nums">{tSafe("customers.import.row", "Row {row}", { row: problem.row })}</span>
                      {problem.key ? <span className="text-muted-foreground"> · {problem.key}</span> : null}
                      <span className="text-muted-foreground block text-xs">
                        {[problem.reason, ...(problem.warnings ?? [])].filter(Boolean).map((entry) => message(entry)).join(" · ")}
                      </span>
                    </li>
                  ))}
                </ul>
                {problems.length > MAX_PROBLEMS_SHOWN ? (
                  <p className="text-muted-foreground text-xs">
                    {tSafe("customers.import.moreProblems", "And {count} more", { count: problems.length - MAX_PROBLEMS_SHOWN })}
                  </p>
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
              <Button type="button" disabled={!file || busy} onClick={() => void run(true)}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
                {tSafe("customers.import.preview", "Check the file")}
              </Button>
            </>
          ) : stage === "preview" || stage === "importing" ? (
            <>
              <Button type="button" variant="secondary" disabled={busy} onClick={() => setStage("choose")}>
                {tSafe("customers.import.back", "Back")}
              </Button>
              <Button type="button" disabled={busy || counts.create + counts.update === 0} onClick={() => void run(false)}>
                {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {tSafe("customers.import.run", "Import {count} customers", { count: counts.create + counts.update })}
              </Button>
            </>
          ) : (
            <Button type="button" onClick={() => close(false)}>
              {tSafe("customers.import.close", "Done")}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
