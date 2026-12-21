"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { CheckCircle2 } from "@/components/icons/i/check-circle-2";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Loader2 } from "@/components/icons/i/loader-2";
import { XCircle } from "@/components/icons/i/x-circle";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { SuggestInput } from "@/components/ui/suggest-input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { cashShortOf, useCashShort } from "@/components/accounting/cash-short";
import { Notice, newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { PayablesAgingRow } from "@/lib/payables/statements";
import type { SupplierPaymentRun } from "@/lib/purchasing/supplier-payment-run";

/**
 * Money review gap 3: Payables' payment run. The suppliers ticked on the
 * page, paid at once from one account, on one day, the same way: each one's
 * amount starts at what is owed them net and may be lowered, never raised
 * past it. The server makes one ordinary payment per supplier, oldest bill
 * first (lib/purchasing/supplier-payment-run.ts); a cash account the books
 * say is short refuses the run before anyone is paid, and someone who keeps
 * the books may record it anyway (components/accounting/cash-short.ts).
 * Afterwards the dialog lists who was paid, and why anyone was not.
 */

export interface PaymentRunBranch {
  id: string;
  name: string;
  isDefault: boolean;
}

/** The bank account a run starts on: the first bank, else the first account. */
const firstBank = (accounts: MoneyAccountOption[]) => accounts.find((account) => account.subtype === "bank")?.id ?? accounts[0]?.id ?? "";

export function SupplierPaymentRunDialog({
  open,
  onOpenChange,
  rows,
  branches,
  defaultBranch,
  today,
  currency,
  onFinished,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The suppliers ticked, as Payables shows them. */
  rows: PayablesAgingRow[];
  /** The branches the payer may pay from. */
  branches: PaymentRunBranch[];
  /** The branch the page shows, when it shows one. */
  defaultBranch?: string;
  /** The business's today ("YYYY-MM-DD"): a payment is never dated after it. */
  today: string;
  currency: string;
  /** After a run paid anyone: the page reloads its figures. */
  onFinished: () => void;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { accountName } = useAccountingLabels();
  const money = useMoney();
  const cashShort = useCashShort();
  const q = (value: number) => quantizeToCurrency(value, currency);

  const initialBranch = (defaultBranch && branches.some((branch) => branch.id === defaultBranch) ? defaultBranch : null) ?? branches.find((branch) => branch.isDefault)?.id ?? branches[0]?.id ?? "";
  const [locationId, setLocationId] = useState(initialBranch);
  const [accountId, setAccountId] = useState("");
  const [accounts, setAccounts] = useState<MoneyAccountOption[]>([]);
  const [paidAt, setPaidAt] = useState(today);
  const [method, setMethod] = useState("");
  const [reference, setReference] = useState("");
  const [amounts, setAmounts] = useState<Record<string, number>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [run, setRun] = useState<SupplierPaymentRun | null>(null);
  const [requestKey, setRequestKey] = useState(() => newIdempotencyKey("payment-run"));

  // Each opening starts afresh: today, every supplier at what is owed them, a new key.
  useEffect(() => {
    if (!open) return;
    setLocationId(initialBranch);
    setPaidAt(today);
    setMethod("");
    setReference("");
    setAmounts(Object.fromEntries(rows.map((row) => [row.supplier.id, row.net])));
    setError(null);
    setRun(null);
    setRequestKey(newIdempotencyKey("payment-run"));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reset only when it opens
  }, [open]);

  // The accounts money can leave (the payer's branches' cash, the banks, the till's cash in transit).
  useEffect(() => {
    if (!open) return;
    let live = true;
    apiClient
      .get<{ accounts: MoneyAccountOption[] }>("/api/accounting/money-accounts", { query: { transit: 1 } })
      .then((data) => {
        if (!live) return;
        setAccounts(data.accounts);
        setAccountId((current) => (current && data.accounts.some((account) => account.id === current) ? current : firstBank(data.accounts)));
      })
      .catch(() => live && setAccounts([]));
    return () => {
      live = false;
    };
  }, [open]);

  const lines = useMemo(
    () =>
      rows.map((row) => {
        const amount = q(amounts[row.supplier.id] ?? 0);
        const net = q(row.net);
        return { row, amount, net, over: amount > net, empty: !(amount > 0) };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- q only rounds to the currency
    [rows, amounts, currency],
  );
  const toPay = lines.filter((line) => !line.empty);
  const total = q(toPay.reduce((sum, line) => sum + line.amount, 0));
  const invalid = lines.some((line) => line.over) || toPay.length === 0 || !accountId || !locationId;

  const methods = [
    tSafe("purchasing.payments.methods.cash", "Cash"),
    tSafe("purchasing.payments.methods.bank", "Bank transfer"),
    tSafe("purchasing.payments.methods.cheque", "Cheque"),
    tSafe("purchasing.payments.methods.card", "Card"),
    tSafe("purchasing.payments.methods.mobile", "Mobile money"),
  ];

  const failureText = (result: Extract<SupplierPaymentRun["results"][number], { ok: false }>) =>
    result.code === "OVER_OWED"
      ? tSafe("payables.run.overOwed", "More than is owed to this supplier now")
      : result.code === "NOTHING_OWED"
        ? tSafe("payables.run.nothingOwed", "Nothing is owed to this supplier now")
        : result.message;

  const submit = async () => {
    setSaving(true);
    setError(null);
    const send = (key: string, allowOverdraw: boolean) =>
      apiClient.post<{ run: SupplierPaymentRun }>(
        "/api/purchases/payments/run",
        {
          locationId,
          accountId,
          paidAt,
          method: method.trim() || undefined,
          reference: reference.trim() || undefined,
          payments: toPay.map((line) => ({ supplierId: line.row.supplier.id, amount: line.amount })),
          ...(allowOverdraw ? { allowOverdraw: true } : {}),
        },
        { headers: { "Idempotency-Key": key } },
      );
    try {
      let key = requestKey;
      let allowOverdraw = false;
      let answer: SupplierPaymentRun | null = null;
      while (!answer) {
        try {
          ({ run: answer } = await send(key, allowOverdraw));
        } catch (caught) {
          const short = cashShortOf(caught);
          if (!short) throw caught;
          // The run with "record anyway" is another request: a new key.
          key = newIdempotencyKey("payment-run");
          setRequestKey(key);
          if (!allowOverdraw && short.canOverride && (await cashShort.askAnyway(short))) {
            allowOverdraw = true;
            continue;
          }
          if (!short.canOverride) setError(cashShort.message(short));
          return;
        }
      }
      setRun(answer);
      setRequestKey(newIdempotencyKey("payment-run"));
      if (answer.paid > 0) {
        toast.success(tSafe("payables.run.done", "{count, plural, one {# supplier paid} other {# suppliers paid}}, {amount}", { count: answer.paid, amount: money(answer.total) }));
        onFinished();
      }
      if (answer.failed > 0) toast.error(tSafe("payables.run.someFailed", "{count, plural, one {# payment was not made} other {# payments were not made}}", { count: answer.failed }));
    } catch (caught) {
      setError(describeApiError(caught, tSafe("payables.run.failed", "The payment run was not made")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => (!saving ? onOpenChange(next) : undefined)}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl" data-testid="payment-run-dialog">
        <DialogHeader>
          <DialogTitle>{tSafe("payables.run.title", "Pay suppliers")}</DialogTitle>
          <DialogDescription>
            {tSafe(
              "payables.run.description",
              "One payment per supplier, from one account, spread over their open bills oldest due first. Each amount starts at what is owed them.",
            )}
          </DialogDescription>
        </DialogHeader>

        {run ? (
          <ul className="divide-y rounded-md border" data-testid="payment-run-results">
            {run.results.map((result) => (
              <li key={result.supplierId} className="flex items-start justify-between gap-3 px-3 py-2 text-sm" data-ok={result.ok}>
                <div className="flex min-w-0 items-start gap-2">
                  {result.ok ? (
                    <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-status-success-ink" aria-hidden />
                  ) : (
                    <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-status-danger-ink" aria-hidden />
                  )}
                  <div className="min-w-0">
                    <p className="font-medium">{result.supplierName || rows.find((row) => row.supplier.id === result.supplierId)?.supplier.name}</p>
                    {result.ok ? (
                      <Link href={`/purchases/payments/${result.payment.id}`} className="text-xs text-muted-foreground hover:underline">
                        {result.payment.number}
                      </Link>
                    ) : (
                      <p className="text-xs text-status-danger-ink">{failureText(result)}</p>
                    )}
                  </div>
                </div>
                {result.ok ? <span className="shrink-0 tabular-nums">{money(result.payment.amount)}</span> : null}
              </li>
            ))}
          </ul>
        ) : (
          <div className="space-y-4">
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="run-branch">{tSafe("purchasing.payments.fromBranch", "Paid from branch")}</Label>
                <NativeSelect id="run-branch" className="w-full" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={saving}>
                  {branches.map((branch) => (
                    <option key={branch.id} value={branch.id}>
                      {branch.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="space-y-2">
                <Label htmlFor="run-account">{tSafe("purchasing.payments.paidFrom", "Paid from")}</Label>
                <NativeSelect id="run-account" className="w-full" value={accountId} onChange={(event) => setAccountId(event.target.value)} disabled={saving || accounts.length === 0}>
                  {!accountId ? (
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
              <div className="space-y-2">
                <Label htmlFor="run-date">{tSafe("purchasing.payments.paidAt", "Paid on")}</Label>
                <DateField id="run-date" value={paidAt} onChange={setPaidAt} disabled={saving} disableAfter={new Date(`${today}T00:00:00`)} />
              </div>
              <div className="space-y-2">
                <Label htmlFor="run-method">{tSafe("purchasing.payments.method", "How it was paid")}</Label>
                <SuggestInput id="run-method" suggestions={methods} value={method} maxLength={60} onValueChange={setMethod} disabled={saving} />
              </div>
              <div className="space-y-2 sm:col-span-2">
                <Label htmlFor="run-reference">{tSafe("purchasing.payments.reference", "Cheque or transfer number")}</Label>
                <Input id="run-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
              </div>
            </div>

            <ul className="divide-y rounded-md border" data-testid="payment-run-lines">
              {lines.map((line) => (
                <li key={line.row.supplier.id} className="flex flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <p className="font-medium">{line.row.supplier.name}</p>
                    <p className="text-xs text-muted-foreground">{tSafe("payables.run.owed", "Owed {amount}", { amount: money(line.net) })}</p>
                  </div>
                  <div className="sm:w-40">
                    <NumberInput
                      aria-label={tSafe("payables.run.amountFor", "Amount for {supplier}", { supplier: line.row.supplier.name })}
                      value={amounts[line.row.supplier.id] ?? 0}
                      min={0}
                      max={line.net}
                      step={0.01}
                      whenEmpty={0}
                      onValueChange={(next) => setAmounts((current) => ({ ...current, [line.row.supplier.id]: next ?? 0 }))}
                      disabled={saving}
                    />
                    {line.over ? <p className="mt-1 text-xs text-status-danger-ink">{tSafe("payables.run.overOwed", "More than is owed to this supplier now")}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
            <div className="flex items-center justify-between text-sm font-medium">
              <span>{tSafe("payables.run.total", "{count, plural, one {# payment} other {# payments}}, total", { count: toPay.length })}</span>
              <span className="tabular-nums" data-testid="payment-run-total">
                {money(total)}
              </span>
            </div>
            {error ? <Notice tone="rose">{error}</Notice> : null}
          </div>
        )}

        <DialogFooter>
          {run ? (
            <Button type="button" onClick={() => onOpenChange(false)}>
              {tSafe("payables.run.close", "Done")}
            </Button>
          ) : (
            <>
              <Button type="button" variant="secondary" disabled={saving} onClick={() => onOpenChange(false)}>
                {tSafe("common.cancel", "Cancel")}
              </Button>
              <Button type="button" disabled={saving || invalid} onClick={() => void submit()} data-testid="payment-run-submit">
                {saving ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" /> : <HandCoins className="me-1.5 h-4 w-4" />}
                {tSafe("payables.run.submit", "Pay {amount}", { amount: money(total) })}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
