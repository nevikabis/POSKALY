"use client";

import { useMemo, useRef, useState, type FormEvent } from "react";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { FileText } from "@/components/icons/i/file-text";
import { Paperclip } from "@/components/icons/i/paperclip";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { X } from "@/components/icons/i/x";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { JournalLineField, JournalLineRow } from "@/components/accounting/journal-line-fields";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { uploadJournalAttachment } from "@/components/accounting/journal-attachments";
import { generateId } from "@/components/catalog/option-helpers";
import { MAX_MANUAL_LINES } from "@/lib/accounting/accounting-schemas";
import { JOURNAL_ATTACHMENT_ACCEPT, JOURNAL_ATTACHMENT_MAX_SIZE_MB } from "@/lib/accounting/journal-attachment-rules";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";

interface PickableAccount {
  id: string;
  code: string;
  name: string;
  systemKey: SystemAccountKey | null;
  isSystem: boolean;
}

interface Line {
  key: string;
  accountId: string;
  locationId: string;
  debit: number;
  credit: number;
  memo: string;
}

/** The files a journal keeps at most (models/journal-attachment.model.ts). */
const ATTACHMENT_LIMIT = 10;

/** Amounts compared in millionths, whatever the currency's decimals. */
const units = (value: number) => Math.round(value * 1e6);

/**
 * Accounting → Journals → New: a journal typed by hand. It posts only when
 * the debits equal the credits, every line names an account, and its date
 * is after the last closed period; a branch-scoped person names a branch on
 * every line. Files picked here (the slip or invoice behind it) are sent once
 * the journal is posted; one that fails can be added again on the journal.
 */
export function ManualJournalForm({
  accounts,
  locations,
  today,
  closedThrough,
  branchRequired,
}: {
  accounts: PickableAccount[];
  locations: Array<{ _id: string; name: string }>;
  /** The business's today, "YYYY-MM-DD". */
  today: string;
  /** The last closed day, or null. */
  closedThrough: string | null;
  branchRequired: boolean;
}) {
  const { t, tSafe, accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const blank = (): Line => ({
    key: generateId(),
    accountId: "",
    locationId: branchRequired ? (locations[0]?._id ?? "") : "",
    debit: 0,
    credit: 0,
    memo: "",
  });
  const [day, setDay] = useState(today);
  const [memo, setMemo] = useState("");
  const [lines, setLines] = useState<Line[]>(() => [blank(), blank()]);
  const [saving, setSaving] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const fileInput = useRef<HTMLInputElement>(null);
  // One key per form: a double submit, or a retry after a lost answer, posts once.
  const [requestKey] = useState(() => `manual-${generateId()}`);

  const options = useMemo(
    () => accounts.map((account) => ({ value: account.id, label: `${account.code} · ${accountName(account)}`, keywords: account.name })),
    [accountName, accounts],
  );
  const totals = useMemo(
    () => ({
      debit: lines.reduce((sum, line) => sum + (line.debit || 0), 0),
      credit: lines.reduce((sum, line) => sum + (line.credit || 0), 0),
    }),
    [lines],
  );
  const difference = (units(totals.debit) - units(totals.credit)) / 1e6;
  const inClosedPeriod = Boolean(closedThrough && day && day <= closedThrough);
  const filled = lines.filter((line) => line.accountId && (line.debit > 0 || line.credit > 0));
  // An amount on a line with no account would be dropped: the screen would say "Balanced" and the server refuse.
  const orphaned = new Set(lines.filter((line) => !line.accountId && (line.debit > 0 || line.credit > 0)).map((line) => line.key));
  const ready = memo.trim().length > 0 && filled.length >= 2 && orphaned.size === 0 && difference === 0 && totals.debit > 0 && !inClosedPeriod;

  const update = (key: string, patch: Partial<Line>) =>
    setLines((current) => current.map((line) => (line.key === key ? { ...line, ...patch } : line)));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    setSaving(true);
    try {
      const { journal } = await apiClient.post<{ journal: { id: string; number: string } }>(
        "/api/accounting/journals",
        {
          day,
          memo: memo.trim(),
          lines: filled.map((line) => ({
            accountId: line.accountId,
            ...(line.debit > 0 ? { debit: line.debit } : { credit: line.credit }),
            memo: line.memo.trim() || null,
            locationId: line.locationId || null,
          })),
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("accounting.manual.posted", "{number} was posted", { number: journal.number }));
      // The journal stands whatever happens to its files: a refused one is named, and can be attached again there.
      for (const file of files) {
        try {
          await uploadJournalAttachment(journal.id, file, tSafe("accounting.attachments.uploadFailed", "The file was not added"));
        } catch (error) {
          toast.error(`${file.name}: ${error instanceof Error ? error.message : tSafe("accounting.attachments.uploadFailed", "The file was not added")}`);
        }
      }
      router.push(`/accounting/journals/${journal.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("accounting.manual.failed", "The journal was not posted")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} data-testid="manual-journal-form">
      <FormLayout
        wide
        actionBar={
          <FormActionBar
            mode="create"
            saving={saving}
            canSave={ready}
            reason={tSafe("accounting.manual.toContinue", "Add a memo and two lines that balance to continue")}
            saveLabel={tSafe("accounting.manual.post", "Post journal")}
            cancelLabel={t("common.cancel")}
            onCancel={() => router.push("/accounting/journals")}
          />
        }
      >
        <PageHeader title={tSafe("accounting.manual.title", "New journal")} />

        <FormSection title={tSafe("accounting.journal.details", "Details")}>
          <div className="space-y-2 sm:max-w-[220px]">
            <Label htmlFor="manual-day">{tSafe("accounting.journals.date", "Date")}</Label>
            <DateField id="manual-day" value={day} onChange={setDay} disabled={saving} invalid={inClosedPeriod} />
            {inClosedPeriod ? (
              <p className="text-xs text-destructive">
                {tSafe("accounting.manual.closedPeriod", "The books are closed through {day}: choose a later date.", { day: closedThrough ?? "" })}
              </p>
            ) : day > today ? (
              // Allowed (a rent paid ahead, say), but easy to type by mistake: say what it means.
              <p className="text-xs text-status-warning-ink" role="status">
                {tSafe("accounting.manual.futureDate", "This date is after today: the journal counts from that day, not in today's figures.")}
              </p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="manual-memo" required>{tSafe("accounting.journals.memo", "Memo")}</Label>
            <Textarea
              id="manual-memo"
              rows={2}
              maxLength={500}
              value={memo}
              onChange={(event) => setMemo(event.target.value)}
              placeholder={tSafe("accounting.manual.memoPlaceholder", "What is this journal for?")}
              disabled={saving}
            />
          </div>
        </FormSection>

        <FormSection
          title={tSafe("accounting.journal.lines", "Lines")}
          description={tSafe("accounting.manual.linesHint", "Each line is a debit or a credit; the debits and the credits must be equal.")}
          fullWidth
        >
          <ul className="space-y-3" data-testid="manual-lines">
            {lines.map((line, index) => (
              <JournalLineRow key={line.key} invalid={orphaned.has(line.key)}>
                <JournalLineField label={tSafe("accounting.journal.account", "Account")} required>
                  <SearchableSelect
                    options={options}
                    value={line.accountId}
                    onValueChange={(value) => update(line.key, { accountId: value })}
                    placeholder={tSafe("accounting.manual.pickAccount", "Choose an account")}
                    searchPlaceholder={tSafe("accounting.manual.searchAccount", "Search by code or name")}
                    ariaLabel={tSafe("accounting.manual.accountOfLine", "Account, line {n}", { n: index + 1 })}
                    disabled={saving}
                  />
                  {orphaned.has(line.key) ? (
                    <p className="text-xs text-destructive">{tSafe("accounting.manual.needsAccount", "Choose the account for this amount")}</p>
                  ) : null}
                  <Input
                    value={line.memo}
                    maxLength={500}
                    onChange={(event) => update(line.key, { memo: event.target.value })}
                    placeholder={tSafe("accounting.manual.lineMemo", "Line memo (optional)")}
                    aria-label={tSafe("accounting.manual.lineMemoOf", "Memo, line {n}", { n: index + 1 })}
                    className="mt-1 h-8 text-xs"
                    disabled={saving}
                  />
                </JournalLineField>
                <JournalLineField label={tSafe("accounting.journals.branch", "Branch")}>
                  <NativeSelect
                    value={line.locationId}
                    onChange={(event) => update(line.key, { locationId: event.target.value })}
                    aria-label={tSafe("accounting.manual.branchOfLine", "Branch, line {n}", { n: index + 1 })}
                    disabled={saving}
                  >
                    {branchRequired ? null : <option value="">{tSafe("accounting.manual.noBranch", "The whole business")}</option>}
                    {locations.map((location) => (
                      <option key={location._id} value={location._id}>
                        {location.name}
                      </option>
                    ))}
                  </NativeSelect>
                </JournalLineField>
                <JournalLineField label={tSafe("accounting.journal.debit", "Debit")}>
                  <NumberInput
                    value={line.debit || undefined}
                    min={0}
                    step={0.01}
                    whenEmpty={0}
                    onValueChange={(next) => update(line.key, { debit: next ?? 0, ...(next ? { credit: 0 } : {}) })}
                    aria-label={tSafe("accounting.manual.debitOfLine", "Debit, line {n}", { n: index + 1 })}
                    className="text-end"
                    disabled={saving}
                  />
                </JournalLineField>
                <JournalLineField label={tSafe("accounting.journal.credit", "Credit")}>
                  <NumberInput
                    value={line.credit || undefined}
                    min={0}
                    step={0.01}
                    whenEmpty={0}
                    onValueChange={(next) => update(line.key, { credit: next ?? 0, ...(next ? { debit: 0 } : {}) })}
                    aria-label={tSafe("accounting.manual.creditOfLine", "Credit, line {n}", { n: index + 1 })}
                    className="text-end"
                    disabled={saving}
                  />
                </JournalLineField>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  disabled={saving || lines.length <= 2}
                  onClick={() => setLines((current) => current.filter((entry) => entry.key !== line.key))}
                  aria-label={tSafe("accounting.manual.removeLine", "Remove line {n}", { n: index + 1 })}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </JournalLineRow>
            ))}
          </ul>
          <Button type="button" variant="secondary" size="sm" disabled={saving || lines.length >= MAX_MANUAL_LINES} onClick={() => setLines((current) => [...current, blank()])}>
            <Plus className="me-1.5 h-4 w-4" />
            {tSafe("accounting.manual.addLine", "Add a line")}
          </Button>

          <div className="flex flex-wrap items-center justify-end gap-x-6 gap-y-1 border-t pt-3 text-sm" data-testid="manual-totals">
            <span>
              {tSafe("accounting.journal.debit", "Debit")}: <strong className="tabular-nums">{money(totals.debit)}</strong>
            </span>
            <span>
              {tSafe("accounting.journal.credit", "Credit")}: <strong className="tabular-nums">{money(totals.credit)}</strong>
            </span>
            {difference !== 0 ? (
              <span className="inline-flex items-center gap-1 font-medium text-destructive">
                <AlertTriangle className="h-4 w-4" aria-hidden />
                {tSafe("accounting.manual.outBy", "Out of balance by {amount}", { amount: money(Math.abs(difference)) })}
              </span>
            ) : totals.debit > 0 ? (
              <span className="font-medium text-status-success-ink">{tSafe("accounting.manual.balanced", "Balanced")}</span>
            ) : null}
          </div>
        </FormSection>

        <FormSection
          title={tSafe("accounting.attachments.title", "Attachments")}
          description={tSafe("accounting.attachments.formHint", "The slip, invoice or photo behind this entry, kept with the journal. PDF, PNG, JPG or WebP, up to {size} MB each.", { size: JOURNAL_ATTACHMENT_MAX_SIZE_MB })}
          fullWidth
          action={
            <>
              <input
                ref={fileInput}
                type="file"
                accept={JOURNAL_ATTACHMENT_ACCEPT}
                multiple
                className="sr-only"
                tabIndex={-1}
                aria-hidden
                onChange={(event) => {
                  const picked = Array.from(event.target.files ?? []);
                  setFiles((current) => [...current, ...picked].slice(0, ATTACHMENT_LIMIT));
                  event.target.value = "";
                }}
              />
              <Button type="button" variant="secondary" size="sm" disabled={saving || files.length >= ATTACHMENT_LIMIT} onClick={() => fileInput.current?.click()}>
                <Paperclip className="me-1.5 h-4 w-4" />
                {tSafe("accounting.attachments.add", "Attach a file")}
              </Button>
            </>
          }
        >
          {files.length > 0 ? (
            <ul className="divide-y divide-border border-t border-border" data-testid="manual-attachments">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`} className="flex items-center gap-3 py-2 text-sm">
                  <FileText className="h-4 w-4 shrink-0 text-ink-3" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={saving}
                    onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}
                    aria-label={tSafe("accounting.attachments.remove", "Remove {name}", { name: file.name })}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          ) : null}
        </FormSection>
      </FormLayout>
    </form>
  );
}
