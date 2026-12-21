"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useTranslations } from "next-intl";
import { ListOrdered } from "@/components/icons/i/list-ordered";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { dayToLocalDate } from "@/lib/dates/date-filter";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { Input } from "@/components/ui/input";
import { SuggestInput } from "@/components/ui/suggest-input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { ActionBar } from "@/components/common/action-bar";
import { AdminFormStickyHeader } from "@/components/common/admin-form-sticky-header";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { useAccountingLabels } from "@/components/accounting/accounting-ui";
import { cashShortOf, useCashShort } from "@/components/accounting/cash-short";
import { BillAllocationList, openPayablesOf, payableAllocations } from "@/components/purchasing/bill-allocation-list";
import { Notice, newIdempotencyKey } from "@/components/purchasing/purchasing-ui";
import { SupplierPicker, type PickedSupplier } from "@/components/purchasing/supplier-picker";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError } from "@/lib/api/client";
import type { MoneyAccountOption } from "@/lib/accounting/money-accounts";
import { quantizeToCurrency } from "@/lib/intl/money";
import { allocationTarget, autoAllocate } from "@/lib/purchasing/payment-allocation";
import type { OpeningDueView } from "@/lib/accounting/opening-dues";
import type { PurchasingFormOptions } from "@/lib/purchasing/purchasing-form-options";
import type { SupplierBillListRow } from "@/lib/purchasing/supplier-bills";
import type { SupplierPaymentView } from "@/lib/purchasing/supplier-payments";
import { useAppSettings } from "@/providers/app-settings-provider";
import { useCurrency } from "@/providers/currency-provider";

/**
 * Purchasing → Payments → New: money paid to a supplier from a branch, spread
 * over their open bills; what is not allocated stays with them as an advance
 * (the owner's decision) for a later bill. G2: the cash or bank account it
 * left ("Paid from"), filled in from the method as it is typed — the branch's
 * cash when it says cash, else the default bank — so the person sees it before
 * saving and changes it if the money left another account (owner,
 * 2026-10-13); and the supplier's opening dues, paid like a bill.
 *
 * Money review gap 1: a cash account the books say is short refuses the
 * payment (409 CASH_SHORT); someone who keeps the books is asked whether the
 * money really left and may record it anyway, anyone else is told why.
 */
export function SupplierPaymentForm({
  options,
  defaultSupplier,
  preselectBillId,
}: {
  options: PurchasingFormOptions;
  defaultSupplier?: PickedSupplier | null;
  /** Pay this bill to start with (the bill page's button). */
  preselectBillId?: string;
}) {
  const t = useTranslations();
  const tSafe = useFallbackTranslator(t);
  const { accountName } = useAccountingLabels();
  const router = useRouter();
  const { formatPrice } = useCurrency();
  const bangladesh = useAppSettings().country === "BD";
  const q = (value: number) => quantizeToCurrency(value, options.currency);

  const [supplier, setSupplier] = useState<PickedSupplier | null>(defaultSupplier ?? null);
  const [locationId, setLocationId] = useState(options.branches.find((branch) => branch.isDefault)?.id ?? options.branches[0]?.id ?? "");
  // The business's today, not the UTC one (in Dhaka 00:00–06:00 that was still yesterday).
  const [paidAt, setPaidAt] = useState(options.today);
  const [amount, setAmount] = useState(0);
  const [method, setMethod] = useState("");
  const [accountId, setAccountId] = useState("");
  // Picked by hand: the method no longer changes it.
  const [accountPicked, setAccountPicked] = useState(false);
  const [moneyAccounts, setMoneyAccounts] = useState<MoneyAccountOption[]>([]);
  const [defaults, setDefaults] = useState<{ cash: string; bank: string } | null>(null);
  const [openingDues, setOpeningDues] = useState<OpeningDueView[]>([]);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  // G16: tax held back for the tax office — optional; the supplier's default rate is picked for them.
  const [withholdingRates, setWithholdingRates] = useState<Array<{ _id: string; name: string; rate: number; isActive: boolean }>>([]);
  const [withholdingRateId, setWithholdingRateId] = useState("");
  const [withheldTyped, setWithheldTyped] = useState<number | undefined>(undefined);
  const [bills, setBills] = useState<SupplierBillListRow[]>([]);
  const [allocateOldest, setAllocateOldest] = useState(true);
  const [billPrefilled, setBillPrefilled] = useState(false);
  const [manualAllocations, setAllocations] = useState<Record<string, number>>({});
  const [loadingBills, setLoadingBills] = useState(false);
  const [saving, setSaving] = useState(false);
  const [requestKey, setRequestKey] = useState(() => newIdempotencyKey("supplier-payment"));
  const [cashError, setCashError] = useState<string | null>(null);
  const cashShort = useCashShort();

  // G2: the cash and bank accounts (and the till's cash in transit) a payment can leave from,
  // and where this branch's cash and bank money land by default.
  useEffect(() => {
    let live = true;
    apiClient
      .get<{ accounts: MoneyAccountOption[]; defaults?: { cash: string; bank: string } }>("/api/accounting/money-accounts", {
        query: { transit: 1, ...(locationId ? { defaultsFor: locationId } : {}) },
      })
      .then((data) => {
        if (!live) return;
        setMoneyAccounts(data.accounts);
        setDefaults(data.defaults ?? null);
      })
      .catch(() => {
        // The server still picks the method's account when none is sent.
      });
    return () => {
      live = false;
    };
  }, [locationId]);

  useEffect(() => {
    if (bangladesh) return;
    let live = true;
    void (async () => {
      try {
        const data = await apiClient.get<{ rates: Array<{ _id: string; name: string; rate: number; isActive: boolean }> }>("/api/tax/withholding-rates");
        if (live) setWithholdingRates(data.rates);
      } catch {
        // No withholding rates to offer: the picker stays hidden.
      }
    })();
    return () => {
      live = false;
    };
  }, [bangladesh]);
  useEffect(() => {
    setWithholdingRateId(supplier?.withholdingRateId ?? "");
    setWithheldTyped(undefined);
  }, [supplier]);
  const withholdingRate = !bangladesh ? withholdingRates.find((rate) => rate._id === withholdingRateId) ?? null : null;
  // What is held back: the certificate's figure when typed, else the rate's share of the amount.
  const withheld = withholdingRate ? (withheldTyped ?? quantizeToCurrency((amount * withholdingRate.rate) / 100, options.currency)) : 0;

  // Until one is picked by hand, "Paid from" follows the method and the branch: the methods are
  // offered in the reader's language, so their own word for cash counts as well as "cash".
  const cashWord = tSafe("purchasing.payments.methods.cash", "Cash").trim().toLocaleLowerCase();
  const saysCash = /cash/i.test(method) || method.trim().toLocaleLowerCase() === cashWord;
  const suggested = defaults ? (saysCash ? defaults.cash : defaults.bank) : "";
  const shownAccountId = accountPicked ? accountId : suggested;

  useEffect(() => {
    setAllocations({});
    setAllocateOldest(true);
    setBillPrefilled(false);
    setBills([]);
    setOpeningDues([]);
    if (!supplier) {
      setBills([]);
      setOpeningDues([]);
      return;
    }
    let live = true;
    setLoadingBills(true);
    Promise.all([
      apiClient.get<{ bills: SupplierBillListRow[] }>("/api/purchases/bills/open", { query: { supplierId: supplier.id } }),
      // G2: what was owed them from before the books started here.
      apiClient
        .get<{ items: OpeningDueView[] }>("/api/accounting/opening-dues", { query: { partyType: "supplier", partyId: supplier.id, open: 1 } })
        .then((data) => data.items)
        .catch(() => [] as OpeningDueView[]),
    ])
      .then(([data, openings]) => {
        if (!live) return;
        setBills(data.bills);
        setOpeningDues(openings);
        const chosen = preselectBillId ? data.bills.find((bill) => bill.id === preselectBillId) : undefined;
        if (chosen) {
          setAmount(chosen.dueAmount);
          setBillPrefilled(true);
          setAllocateOldest(false);
          setAllocations({ [chosen.id]: chosen.dueAmount });
        }
      })
      .catch(() => {
        if (!live) return;
        setBills([]);
        setOpeningDues([]);
      })
      .finally(() => live && setLoadingBills(false));
    return () => {
      live = false;
    };
  }, [supplier, preselectBillId]);

  const autoPlan = autoAllocate({ available: amount, bills: openPayablesOf(bills, openingDues), currency: options.currency });
  const allocations = allocateOldest
    ? Object.fromEntries(autoPlan.allocations.map((row) => [allocationTarget(row), row.amount]))
    : manualAllocations;
  const allocated = q(Object.values(allocations).reduce((sum, value) => sum + (value || 0), 0));
  const unallocated = q(amount - allocated);
  const over =
    allocated > q(amount) ||
    bills.some((bill) => (allocations[bill.id] ?? 0) > bill.dueAmount) ||
    openingDues.some((due) => (allocations[due.id] ?? 0) > due.due);
  const owed = q(bills.reduce((sum, bill) => sum + bill.dueAmount, 0) + openingDues.reduce((sum, due) => sum + due.due, 0));
  const open = bills.length + openingDues.length;

  const spread = () => {
    setBillPrefilled(false);
    setAllocateOldest(true);
  };

  const methods = [
    tSafe("purchasing.payments.methods.cash", "Cash"),
    tSafe("purchasing.payments.methods.bank", "Bank transfer"),
    tSafe("purchasing.payments.methods.cheque", "Cheque"),
    tSafe("purchasing.payments.methods.card", "Card"),
    tSafe("purchasing.payments.methods.mobile", "Mobile money"),
  ];

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!supplier) return toast.error(tSafe("purchasing.orders.form.chooseSupplier", "Choose the supplier"));
    if (!(amount > 0)) return toast.error(tSafe("purchasing.payments.form.amountNeeded", "Enter how much was paid"));
    setSaving(true);
    setCashError(null);
    const send = (key: string, allowOverdraw: boolean) =>
      apiClient.post<{ payment: SupplierPaymentView }>(
        "/api/purchases/payments",
        {
          supplierId: supplier.id,
          locationId,
          paidAt,
          amount,
          // G16: "" sends none, so the supplier's default is not applied behind the form's back.
          withholdingRateId: bangladesh ? null : withholdingRateId || null,
          ...(withholdingRate && withheldTyped !== undefined ? { withheldAmount: withheldTyped } : {}),
          method: method.trim() || undefined,
          accountId: shownAccountId || undefined,
          reference: reference.trim() || undefined,
          note: note.trim() || undefined,
          allocations: payableAllocations(allocations, openingDues),
          ...(allowOverdraw ? { allowOverdraw: true } : {}),
        },
        { headers: { "Idempotency-Key": key } },
      );
    try {
      let key = requestKey;
      let allowOverdraw = false;
      let payment: SupplierPaymentView | null = null;
      while (!payment) {
        try {
          ({ payment } = await send(key, allowOverdraw));
        } catch (error) {
          const short = cashShortOf(error);
          if (!short) throw error;
          // What is sent next is another request ("record anyway", or the form changed): a new key.
          key = newIdempotencyKey("supplier-payment");
          setRequestKey(key);
          if (!allowOverdraw && short.canOverride && (await cashShort.askAnyway(short))) {
            allowOverdraw = true;
            continue;
          }
          if (!short.canOverride) setCashError(cashShort.message(short));
          setSaving(false);
          return;
        }
      }
      toast.success(tSafe("purchasing.payments.form.created", "Payment {number} recorded", { number: payment.number }));
      router.push(`/purchases/payments/${payment.id}`);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("purchasing.payments.form.failed", "The payment was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} className="space-y-4" data-testid="supplier-payment-form">
      <AdminFormStickyHeader
        title={tSafe("purchasing.payments.form.title", "Pay a supplier")}
      />

      {cashError ? (
        <Notice tone="rose" testId="payment-cash-short">
          {cashError}
        </Notice>
      ) : null}

      <FormLayout
        actionBar={
          <ActionBar>
            <Button type="button" variant="ghost" disabled={saving} onClick={() => router.push("/purchases/payments")}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" variant="primary" disabled={saving || over || !(amount > 0)} loading={saving}>
              {tSafe("purchasing.payments.form.submit", "Record payment")}
            </Button>
          </ActionBar>
        }
      >
        <FormSection title={tSafe("purchasing.payments.form.paymentTitle", "Payment")} fullWidth>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="purchase-supplier">{tSafe("purchasing.fields.supplier", "Supplier")}</Label>
              <SupplierPicker value={supplier} onChange={setSupplier} disabled={saving} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="payment-branch">{tSafe("purchasing.payments.fromBranch", "Paid from branch")}</Label>
              <NativeSelect id="payment-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={saving}>
                {options.branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </NativeSelect>
            </div>
            <div className="space-y-2">
              <Label htmlFor="payment-date">{tSafe("purchasing.payments.paidAt", "Paid on")}</Label>
              <DateField id="payment-date" value={paidAt} disableAfter={dayToLocalDate(options.today)} onChange={setPaidAt} disabled={saving} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="payment-amount">{tSafe("purchasing.payments.amount", "Amount")}</Label>
              <NumberInput id="payment-amount" value={amount} min={0} step={0.01} whenEmpty={0} onValueChange={(next) => {
                setAmount(next ?? 0);
                if (billPrefilled) spread();
              }} disabled={saving} />
            </div>
            {!bangladesh && (withholdingRates.length > 0 || withholdingRateId) ? (
              <div className="space-y-2">
                <Label htmlFor="payment-withholding">{tSafe("purchasing.payments.withholding", "Withholding tax (optional)")}</Label>
                <div className="flex gap-2">
                  <NativeSelect
                    id="payment-withholding"
                    className="min-w-0 flex-1"
                    value={withholdingRateId}
                    onChange={(event) => {
                      setWithholdingRateId(event.target.value);
                      setWithheldTyped(undefined);
                    }}
                    disabled={saving}
                  >
                    <option value="">{tSafe("purchasing.payments.noWithholding", "None")}</option>
                    {withholdingRates
                      .filter((rate) => rate.isActive || rate._id === withholdingRateId)
                      .map((rate) => (
                        <option key={rate._id} value={rate._id}>
                          {`${rate.name} · ${rate.rate}%`}
                        </option>
                      ))}
                  </NativeSelect>
                  {withholdingRate ? (
                    <NumberInput
                      id="payment-withheld"
                      className="w-32"
                      aria-label={tSafe("purchasing.payments.withheldAmount", "Tax withheld")}
                      value={withheld}
                      min={0}
                      step={0.01}
                      whenEmpty={0}
                      onValueChange={(next) => setWithheldTyped(next ?? 0)}
                      disabled={saving}
                    />
                  ) : null}
                </div>
                {withholdingRate && amount > 0 ? (
                  <p className="text-muted-foreground text-xs">
                    {tSafe("purchasing.payments.withholdingHint", "{withheld} held back for the tax office; {paid} leaves the account. The supplier's bills are settled for the full {amount}.", {
                      withheld: formatPrice(withheld),
                      paid: formatPrice(q(amount - withheld)),
                      amount: formatPrice(amount),
                    })}
                  </p>
                ) : null}
              </div>
            ) : null}
            <div className="space-y-2">
              <Label htmlFor="payment-method">{tSafe("purchasing.payments.method", "How it was paid")}</Label>
              <SuggestInput id="payment-method" suggestions={methods} value={method} maxLength={60} onValueChange={setMethod} disabled={saving} />
            </div>
            <div className="space-y-2">
              <Label htmlFor="payment-account">{tSafe("purchasing.payments.paidFrom", "Paid from")}</Label>
              <NativeSelect
                id="payment-account"
                className="w-full"
                value={shownAccountId}
                onChange={(event) => {
                  setAccountId(event.target.value);
                  setAccountPicked(true);
                }}
                disabled={saving || moneyAccounts.length === 0}
              >
                {!shownAccountId ? (
                  <option value="" disabled>
                    {tSafe("purchasing.payments.paidFromLoading", "Loading the accounts…")}
                  </option>
                ) : null}
                {moneyAccounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {`${account.code} · ${accountName(account)}`}
                  </option>
                ))}
              </NativeSelect>
              {!accountPicked && shownAccountId ? (
                <p className="text-xs text-muted-foreground">
                  {tSafe("purchasing.payments.paidFromSuggested", "Picked from the method: the branch's cash for cash, otherwise the default bank. Change it if the money left another account.")}
                </p>
              ) : null}
            </div>
            <div className="space-y-2">
              <Label htmlFor="payment-reference">{tSafe("purchasing.payments.reference", "Cheque or transfer number")}</Label>
              <Input id="payment-reference" value={reference} maxLength={120} onChange={(event) => setReference(event.target.value)} disabled={saving} />
            </div>
            <div className="space-y-2 sm:col-span-2">
              <Label htmlFor="payment-note">{tSafe("purchasing.fields.note", "Note")}</Label>
              <Textarea id="payment-note" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} />
            </div>
          </div>
        </FormSection>

        <FormSection title={tSafe("purchasing.payments.form.billsTitle", "Bills it pays")} fullWidth description={<>{openingDues.length > 0
                ? tSafe("purchasing.payments.form.billsAndOpeningOwed", "{bills, plural, one {# open bill} other {# open bills}} and {openings, plural, one {# opening due} other {# opening dues}}, {amount} owed", {
                    bills: bills.length,
                    openings: openingDues.length,
                    amount: formatPrice(owed),
                  })
                : bills.length > 0
                  ? tSafe("purchasing.payments.form.billsOwed", "{count, plural, one {# open bill} other {# open bills}}, {amount} owed", { count: bills.length, amount: formatPrice(owed) })
                  : tSafe("purchasing.payments.form.billsHint", "The supplier's open bills, oldest due first.")}</>}>
          <div className="space-y-3">
            {open > 0 ? (
              <div className="flex justify-end">
                <Button type="button" variant="secondary" size="sm" disabled={saving || !(amount > 0)} onClick={spread}>
                  <ListOrdered className="me-1.5 h-4 w-4" />
                  {tSafe("purchasing.payments.form.spread", "Spread oldest due first")}
                </Button>
              </div>
            ) : null}
            {!supplier ? (
              <p className="text-sm text-muted-foreground">{tSafe("purchasing.payments.form.pickSupplier", "Choose the supplier to see their open bills.")}</p>
            ) : loadingBills ? (
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("purchasing.picker.searching", "Searching…")}
              </p>
            ) : open === 0 ? (
              <p className="text-sm text-muted-foreground">{tSafe("purchasing.payments.form.noBills", "No open bills: the whole payment is an advance.")}</p>
            ) : (
              <BillAllocationList
                bills={bills}
                openingDues={openingDues}
                allocations={allocations}
                onChange={(billId, value) => { setBillPrefilled(false); setAllocateOldest(false); setAllocations({ ...allocations, [billId]: value }); }}
                disabled={saving}
              />
            )}
            <dl className="ms-auto grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-sm" data-testid="payment-allocation-summary">
              <dt className="text-muted-foreground">{tSafe("purchasing.payments.allocated", "Allocated")}</dt>
              <dd className="text-end tabular-nums">{formatPrice(allocated)}</dd>
              <dt className="text-muted-foreground">{tSafe("purchasing.payments.unallocated", "Advance")}</dt>
              <dd className="text-end tabular-nums">{formatPrice(Math.max(0, unallocated))}</dd>
            </dl>
            {over ? (
              <Notice tone="rose">{tSafe("purchasing.payments.form.over", "The allocations come to more than the payment or than a bill owes.")}</Notice>
            ) : unallocated > 0 && amount > 0 ? (
              <Notice tone="sky" testId="payment-advance-note">
                {tSafe("purchasing.payments.form.advance", "{amount} stays with the supplier as an advance, to put on a later bill.", { amount: formatPrice(unallocated) })}
              </Notice>
            ) : null}
          </div>
        </FormSection>
      </FormLayout>
    </form>
  );
}
