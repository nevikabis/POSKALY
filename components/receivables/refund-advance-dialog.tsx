"use client";

import { useState } from "react";
import { Banknote } from "@/components/icons/i/banknote";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { cashShortOf, useCashShort } from "@/components/accounting/cash-short";
import { generateId } from "@/components/catalog/option-helpers";
import { Notice } from "@/components/purchasing/purchasing-ui";
import { useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import type { MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { MONEY_METHODS, type MoneyMethod } from "@/lib/accounting/money-methods";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { CustomerReceiptView } from "@/lib/receivables/customer-receipts";

const newKey = () => `receipt-refund-${generateId()}`;

/**
 * Money review gap 2: pays part or all of a receipt's advance back to the
 * customer, out of a cash or bank account, with the day, the method, a
 * reference and why. A cash account the books say is short asks someone who
 * keeps the books whether to record it anyway (cash-short.ts); anyone else is
 * told why and keeps the form. Mount it afresh for each opening (a `key`).
 */
export function RefundAdvanceDialog({
  receipt,
  accounts,
  today,
  open,
  onOpenChange,
}: {
  receipt: CustomerReceiptView;
  accounts: MoneyAccountOption[];
  /** The business's today, "YYYY-MM-DD". */
  today: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { t, tSafe, methodLabel } = useReceivablesLabels();
  const { accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const cashShort = useCashShort();
  const q = (value: number) => quantizeToCurrency(value, receipt.currency);
  const [amount, setAmount] = useState(receipt.unallocatedAmount);
  const [day, setDay] = useState(today);
  const [method, setMethod] = useState<MoneyMethod>("cash");
  const [accountId, setAccountId] = useState("");
  const [reference, setReference] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One key per opening; a refusal the server keeps for it makes the next try a new request.
  const [requestKey, setRequestKey] = useState(newKey);
  const over = q(amount) > receipt.unallocatedAmount;
  const ready = amount > 0 && !over && Boolean(reason.trim()) && Boolean(day) && !saving;

  const submit = async () => {
    if (!ready) return;
    setSaving(true);
    setError(null);
    try {
      let key = requestKey;
      let allowOverdraw = false;
      for (;;) {
        try {
          await apiClient.post(
            `/api/accounting/receipts/${receipt.id}/refund`,
            {
              amount: q(amount),
              day,
              method,
              accountId: accountId || null,
              reference: reference.trim() || null,
              reason: reason.trim(),
              ...(allowOverdraw ? { allowOverdraw: true } : {}),
            },
            { headers: { "Idempotency-Key": key } },
          );
          break;
        } catch (failure) {
          const short = cashShortOf(failure);
          if (!short) throw failure;
          // The server keeps that refusal for its key: what is sent next is a new request.
          key = newKey();
          setRequestKey(key);
          if (!allowOverdraw && short.canOverride && (await cashShort.askAnyway(short))) {
            allowOverdraw = true;
            continue;
          }
          if (!short.canOverride) setError(cashShort.message(short));
          return;
        }
      }
      toast.success(tSafe("receivables.refund.done", "{amount} paid back to {name}", { amount: money(q(amount)), name: receipt.customer.name }));
      onOpenChange(false);
      router.refresh();
    } catch (failure) {
      if (isKeptRefusal(failure)) setRequestKey(newKey());
      setError(describeApiError(failure, tSafe("receivables.refund.failed", "The refund was not recorded")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="refund-advance-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("receivables.refund.dialogTitle", "Pay back the advance")}</DialogTitle>
          <DialogDescription>
            {tSafe("receivables.refund.description", "{amount} of {number} is still {name}'s advance. Record the money handed back to them.", {
              amount: money(receipt.unallocatedAmount),
              number: receipt.number,
              name: receipt.customer.name,
            })}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="refund-amount" required>{tSafe("receivables.receipts.amount", "Amount")}</Label>
            <NumberInput
              id="refund-amount"
              value={amount}
              min={0}
              step={0.01}
              whenEmpty={0}
              inputMode="decimal"
              onValueChange={(next) => setAmount(next ?? 0)}
              className="tabular-nums"
              disabled={saving}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="refund-day">{tSafe("receivables.refund.day", "Paid back on")}</Label>
            <DateField id="refund-day" value={day} onChange={setDay} disableAfter={dayToLocalDate(today)} disabled={saving} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="refund-method">{tSafe("receivables.receipts.method", "Method")}</Label>
            <NativeSelect id="refund-method" value={method} onChange={(event) => setMethod(event.target.value as MoneyMethod)} disabled={saving}>
              {MONEY_METHODS.map((entry) => (
                <option key={entry} value={entry}>
                  {methodLabel(entry)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="refund-account">{tSafe("receivables.refund.account", "From account")}</Label>
            <NativeSelect id="refund-account" value={accountId} onChange={(event) => setAccountId(event.target.value)} disabled={saving}>
              <option value="">{tSafe("receivables.form.defaultAccount", "Default for this method")}</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.code} · {accountName(account)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="refund-reference">{tSafe("receivables.form.reference", "Reference")}</Label>
            <Input id="refund-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="refund-reason" required>{tSafe("receivables.refund.reason", "Why is it paid back?")}</Label>
            <Textarea
              id="refund-reason"
              rows={2}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={tSafe("receivables.refund.reasonPlaceholder", "The customer asked for it, the order was cancelled…")}
              disabled={saving}
            />
          </div>
        </div>
        {over ? <Notice tone="rose">{tSafe("receivables.refund.over", "That is more than the advance left.")}</Notice> : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : null}
        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {t("common.cancel")}
          </Button>
          <Button type="button" disabled={!ready} onClick={() => void submit()} data-testid="refund-advance-submit">
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <Banknote className="me-1.5 h-4 w-4" />}
            {tSafe("receivables.refund.submit", "Pay back {amount}", { amount: money(q(amount)) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
