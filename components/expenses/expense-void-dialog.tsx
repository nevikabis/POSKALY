"use client";

import { useCallback, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useMoney } from "@/components/accounting/accounting-ui";
import { EXPENSES_API, formatDay, isVersionConflict, newRequestKey, type ExpenseView } from "@/components/expenses/expense-types";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";

const REASON_MAX = 500;

/**
 * Voiding an expense entered by mistake. Everything it posted is reversed on
 * its own date, its payment too, and a repeating one stops; the row stays in
 * the list, marked void, with the reason given here.
 */
export function ExpenseVoidDialog({
  expense,
  onOpenChange,
  onVoided,
  onReload,
}: {
  /** The expense being voided; null when the dialog is closed. */
  expense: ExpenseView | null;
  onOpenChange: (open: boolean) => void;
  onVoided: () => void;
  /** Reads the expense again after someone else saved it. */
  onReload: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const money = useMoney();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [requestKey, setRequestKey] = useState(() => newRequestKey("expense-void"));

  // A key stands for one expense: another expense is another request, even
  // when the last one's answer never arrived.
  useApplyOnChange([expense?.id], () => {
    setRequestKey(newRequestKey("expense-void"));
  });

  useApplyOnChange([expense], () => {
    if (!expense) return;
    setReason("");
    setError(null);
    setConflict(false);
  });

  const submit = useCallback(async () => {
    if (!expense || isSaving) return;
    if (!reason.trim()) {
      setError(tSafe("expenses.void.reasonRequired", "Say why the expense is voided"));
      return;
    }
    setIsSaving(true);
    setError(null);
    setConflict(false);
    try {
      await apiClient.post(
        `${EXPENSES_API}/${expense.id}/void`,
        { version: expense.version, reason: reason.trim() },
        { headers: { "Idempotency-Key": requestKey } },
      );
      setRequestKey(newRequestKey("expense-void"));
      toast.success(tSafe("expenses.void.done", "{number} was voided", { number: expense.number }));
      onOpenChange(false);
      onVoided();
    } catch (failure) {
      setConflict(isVersionConflict(failure));
      setError(describeApiError(failure, tSafe("expenses.void.failed", "The expense was not voided")));
    } finally {
      setIsSaving(false);
    }
  }, [expense, isSaving, onOpenChange, onVoided, reason, requestKey, tSafe]);

  const notes = expense
    ? [
        tSafe(
          "expenses.void.ledgerNote",
          "Everything it posted is reversed, not erased: a closed period keeps its figures and the reversal is booked after the close. The expense stays in the list, marked void.",
        ),
        expense.settlement ? tSafe("expenses.void.paidNote", "Its recorded payment is reversed too.") : null,
        expense.recurring?.enabled ? tSafe("expenses.void.templateNote", "This also stops the repeating schedule. Copies already made stay.") : null,
      ].filter((note): note is string => Boolean(note))
    : [];

  return (
    <Dialog open={Boolean(expense)} onOpenChange={(next) => (!isSaving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md" data-testid="expense-void-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("expenses.void.title", "Void this expense?")}</DialogTitle>
          <DialogDescription>
            {expense
              ? tSafe("expenses.void.subtitle", "{number} · {description} · {amount}, dated {date}.", {
                  number: expense.number,
                  description: expense.description,
                  amount: money(expense.amount),
                  date: formatDay(expense.day, locale),
                })
              : null}
          </DialogDescription>
        </DialogHeader>

        <ul className="space-y-1 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          {notes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>

        <div className="space-y-1.5">
          <Label htmlFor="expense-void-reason" required>{tSafe("expenses.void.reason", "Why is it voided?")}</Label>
          <Textarea
            id="expense-void-reason"
            rows={3}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value);
              if (error && !conflict) setError(null);
            }}
            placeholder={tSafe("expenses.void.reasonPlaceholder", "Entered twice, wrong amount…")}
            disabled={isSaving}
          />
        </div>

        {error ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{error}</span>
            {conflict ? (
              <Button type="button" variant="secondary" size="sm" onClick={onReload}>
                {tSafe("expenses.reload", "Reload")}
              </Button>
            ) : null}
          </div>
        ) : null}

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={isSaving}>
            {tSafe("expenses.cancel", "Cancel")}
          </Button>
          <Button type="button" variant="destructive" onClick={() => void submit()} disabled={isSaving || !reason.trim()}>
            {isSaving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("expenses.void.submit", "Void expense")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
