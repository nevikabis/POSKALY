"use client";

import { useCallback, useMemo, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { DateField } from "@/components/ui/date-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toast-notification";
import { useMoney } from "@/components/accounting/accounting-ui";
import { cashShortOf, useCashShort } from "@/components/accounting/cash-short";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import {
  EXPENSES_API,
  formatDay,
  isVersionConflict,
  newRequestKey,
  useExpenseLabels,
  type ExpenseView,
  type MoneyAccountOption,
} from "@/components/expenses/expense-types";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, ApiClientError, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { dayToLocalDate } from "@/lib/dates/date-filter";

/**
 * Recording that a bill entered as "not paid yet" has been paid.
 *
 * Asks the two things the books need and editing "Paid from" could not say:
 * the day the money left, and which account it left. The bill itself is not
 * touched: its cost stays on its own day.
 */
export function ExpenseSettleDialog({
  expense,
  accounts,
  today,
  onOpenChange,
  onSettled,
  onReload,
}: {
  /** The bill being paid; null when the dialog is closed. */
  expense: ExpenseView | null;
  accounts: MoneyAccountOption[];
  /** The business's today, "YYYY-MM-DD". */
  today: string;
  onOpenChange: (open: boolean) => void;
  onSettled: () => void;
  /** Reads the expense again after someone else saved it. */
  onReload: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const money = useMoney();
  const cashShort = useCashShort();
  const { accountLabel } = useExpenseLabels();

  const defaultAccount = useMemo(() => accounts.find((account) => account.subtype === "cash")?.id ?? accounts[0]?.id ?? "", [accounts]);
  const [day, setDay] = useState(today);
  const [accountId, setAccountId] = useState(defaultAccount);
  const [error, setError] = useState<string | null>(null);
  const [dayError, setDayError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [requestKey, setRequestKey] = useState(() => newRequestKey("expense-settle"));

  // A key stands for one expense: another expense is another request, even
  // when the last one's answer never arrived.
  useApplyOnChange([expense?.id], () => {
    setRequestKey(newRequestKey("expense-settle"));
  });

  useApplyOnChange([expense, today, defaultAccount], () => {
    if (!expense) return;
    // Today, unless the bill is dated later: it cannot be paid before it existed.
    setDay(expense.day > today ? expense.day : today);
    // A repeating copy left owed offers its template's account first (Money review gap 2), when still offered.
    const suggested = expense.suggestedAccount?.id;
    setAccountId(suggested && accounts.some((account) => account.id === suggested) ? suggested : defaultAccount);
    setError(null);
    setDayError(null);
    setConflict(false);
  });

  const submit = useCallback(async () => {
    if (!expense || isSaving) return;
    if (!day) {
      setDayError(tSafe("expenses.settle.dayRequired", "Choose the day it was paid"));
      return;
    }
    if (!accountId) {
      setError(tSafe("expenses.settle.accountRequired", "Choose the account it was paid from"));
      return;
    }
    setIsSaving(true);
    setError(null);
    setDayError(null);
    setConflict(false);
    try {
      let key = requestKey;
      let allowOverdraw = false;
      for (;;) {
        try {
          await apiClient.post(
            `${EXPENSES_API}/${expense.id}/settle`,
            { version: expense.version, day, accountId, ...(allowOverdraw ? { allowOverdraw: true } : {}) },
            { headers: { "Idempotency-Key": key } },
          );
          break;
        } catch (failure) {
          const short = cashShortOf(failure);
          if (!short) throw failure;
          // The server keeps that refusal for its key: what is sent next is a new request.
          key = newRequestKey("expense-settle");
          setRequestKey(key);
          if (!allowOverdraw && short.canOverride && (await cashShort.askAnyway(short))) {
            allowOverdraw = true;
            continue;
          }
          if (!short.canOverride) setError(cashShort.message(short));
          return;
        }
      }
      setRequestKey(newRequestKey("expense-settle"));
      toast.success(tSafe("expenses.settle.done", "{number} marked as paid", { number: expense.number }));
      onOpenChange(false);
      onSettled();
    } catch (failure) {
      // A refusal the server keeps for its key: the next try is a new request.
      if (isKeptRefusal(failure)) setRequestKey(newRequestKey("expense-settle"));
      if (isVersionConflict(failure)) setConflict(true);
      const fieldMessage = failure instanceof ApiClientError ? failure.errors?.day?.[0] : null;
      if (fieldMessage) setDayError(fieldMessage);
      else setError(describeApiError(failure, tSafe("expenses.settle.failed", "Could not record the payment")));
    } finally {
      setIsSaving(false);
    }
  }, [accountId, cashShort, day, expense, isSaving, onOpenChange, onSettled, requestKey, tSafe]);

  return (
    <Dialog open={Boolean(expense)} onOpenChange={(next) => (!isSaving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md" data-testid="expense-settle-dialog">
        <form
          noValidate
          className="grid gap-4"
          onKeyDown={preventEnterSubmit}
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>{tSafe("expenses.settle.title", "Mark as paid")}</DialogTitle>
            <DialogDescription>
              {expense
                ? tSafe(
                    "expenses.settle.description",
                    "{description} · {amount}, dated {date}. The cost stays on that day; the payment is recorded on the day the money left.",
                    { description: expense.description, amount: money(expense.amount), date: formatDay(expense.day, locale) },
                  )
                : null}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="expense-paid-on">{tSafe("expenses.settle.paidOn", "Paid on")}</Label>
              <DateField
                id="expense-paid-on"
                value={day}
                onChange={(value) => {
                  setDay(value);
                  setDayError(null);
                }}
                disableAfter={dayToLocalDate(today)}
                disableBefore={expense ? dayToLocalDate(expense.day) : undefined}
                invalid={Boolean(dayError)}
                ariaDescribedBy={dayError ? "expense-paid-on-error" : undefined}
                disabled={isSaving}
              />
              {dayError ? (
                <p id="expense-paid-on-error" className="text-xs font-medium text-destructive">
                  {dayError}
                </p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="expense-settled-from" required>{tSafe("expenses.settle.paidFrom", "Paid from")}</Label>
              <Select value={accountId} onValueChange={setAccountId} disabled={isSaving}>
                <SelectTrigger id="expense-settled-from" className="w-full">
                  <SelectValue placeholder={tSafe("expenses.settle.chooseAccount", "Choose an account")} />
                </SelectTrigger>
                <SelectContent>
                  {accounts.map((account) => (
                    <SelectItem key={account.id} value={account.id}>
                      {accountLabel(account)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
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
            <Button type="submit" disabled={isSaving || !accountId}>
              {isSaving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
              {tSafe("expenses.settle.submit", "Mark as paid")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
