"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SuggestInput } from "@/components/ui/suggest-input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { Notice, localDay, newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { quantizeToCurrency } from "@/lib/intl/money";
import { useCurrency } from "@/providers/currency-provider";

/**
 * Money a supplier paid back — a purchase return's credit no bill took, or a
 * payment's advance — recorded into a cash or bank account at the document's
 * branch. "Came into" follows the method (the branch's cash for cash, else
 * the default bank) until it is picked by hand, as the payment form's "Paid
 * from" does. One key per opening, so a double click records one refund.
 */
export function SupplierRefundDialog({
  open,
  onOpenChange,
  endpoint,
  locationId,
  available,
  currency,
  notBefore,
  title,
  description,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** `/api/purchases/returns/{id}/refund` or `/api/purchases/payments/{id}/refund`. */
  endpoint: string;
  /** The document's branch: the money comes into it. */
  locationId: string;
  /** What is still with the supplier. */
  available: number;
  currency: string;
  /** The document's date, "YYYY-MM-DD": a refund never comes before it. */
  notBefore: string;
  title: string;
  description: string;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const { accountName } = useAccountingLabels();
  const [amount, setAmount] = useState(available);
  const [receivedAt, setReceivedAt] = useState(localDay());
  const [method, setMethod] = useState("");
  const [reference, setReference] = useState("");
  const [accountId, setAccountId] = useState("");
  const [accountPicked, setAccountPicked] = useState(false);
  const [accounts, setAccounts] = useState<MoneyAccountOption[]>([]);
  const [defaults, setDefaults] = useState<{ cash: string; bank: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [key, setKey] = useState("");

  useEffect(() => {
    if (!open) return;
    setAmount(available);
    setReceivedAt(localDay());
    setMethod("");
    setReference("");
    setAccountId("");
    setAccountPicked(false);
    setKey(newIdempotencyKey("supplier-refund"));
    let live = true;
    apiClient
      .get<{ accounts: MoneyAccountOption[]; defaults?: { cash: string; bank: string } }>("/api/accounting/money-accounts", { query: { defaultsFor: locationId } })
      .then((data) => {
        if (!live) return;
        setAccounts(data.accounts);
        setDefaults(data.defaults ?? null);
      })
      .catch(() => {
        // The server still picks the method's account when none is sent.
      });
    return () => {
      live = false;
    };
  }, [open, available, locationId]);

  const cashWord = tSafe("purchasing.payments.methods.cash", "Cash").trim().toLocaleLowerCase();
  const saysCash = /cash/i.test(method) || method.trim().toLocaleLowerCase() === cashWord;
  const suggested = defaults ? (saysCash ? defaults.cash : defaults.bank) : "";
  const shownAccountId = accountPicked ? accountId : suggested;
  const rounded = quantizeToCurrency(amount || 0, currency);
  const over = rounded > quantizeToCurrency(available, currency);
  const methods = [
    tSafe("purchasing.payments.methods.cash", "Cash"),
    tSafe("purchasing.payments.methods.bank", "Bank transfer"),
    tSafe("purchasing.payments.methods.cheque", "Cheque"),
    tSafe("purchasing.payments.methods.mobile", "Mobile money"),
  ];

  const submit = async () => {
    setSaving(true);
    try {
      await apiClient.post(
        endpoint,
        {
          amount: rounded,
          receivedAt,
          method: method.trim() || undefined,
          accountId: shownAccountId || undefined,
          reference: reference.trim() || undefined,
        },
        { headers: { "Idempotency-Key": key } },
      );
      toast.success(tSafe("purchasing.refunds.done", "{amount} paid back is recorded", { amount: formatPrice(rounded) }));
      onOpenChange(false);
      router.refresh();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.refunds.failed", "The refund was not recorded")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="sm:max-w-lg" data-testid="refund-dialog">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="refund-amount">{tSafe("purchasing.refunds.amount", "Amount paid back")}</Label>
            <NumberInput id="refund-amount" value={amount} min={0} step={0.01} whenEmpty={0} onValueChange={(next) => setAmount(next ?? 0)} disabled={saving} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="refund-date">{tSafe("purchasing.refunds.receivedAt", "Received on")}</Label>
            <Input id="refund-date" type="date" value={receivedAt} min={notBefore} max={localDay()} onChange={(event) => setReceivedAt(event.target.value)} disabled={saving} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="refund-method">{tSafe("purchasing.refunds.method", "How it came back")}</Label>
            <SuggestInput id="refund-method" suggestions={methods} value={method} maxLength={60} onValueChange={setMethod} disabled={saving} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="refund-account">{tSafe("purchasing.refunds.account", "Came into")}</Label>
            <NativeSelect
              id="refund-account"
              className="w-full"
              value={shownAccountId}
              onChange={(event) => {
                setAccountId(event.target.value);
                setAccountPicked(true);
              }}
              disabled={saving || accounts.length === 0}
            >
              {!shownAccountId ? (
                <option value="" disabled>
                  {tSafe("purchasing.payments.paidFromLoading", "Loading the accounts…")}
                </option>
              ) : null}
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {`${account.code} · ${accountName(account)}`}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="refund-reference">{tSafe("purchasing.payments.reference", "Cheque or transfer number")}</Label>
            <Input id="refund-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
          </div>
        </div>
        {over ? (
          <Notice tone="rose">{tSafe("purchasing.refunds.over", "At most {amount} is left with the supplier.", { amount: formatPrice(available) })}</Notice>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" disabled={saving || over || rounded <= 0 || !receivedAt} onClick={() => void submit()} data-testid="refund-submit">
            {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : null}
            {tSafe("purchasing.refunds.submit", "Record {amount}", { amount: formatPrice(rounded) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
