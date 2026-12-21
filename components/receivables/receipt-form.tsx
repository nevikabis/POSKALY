"use client";

import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ListOrdered } from "@/components/icons/i/list-ordered";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import { X } from "@/components/icons/i/x";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DateField } from "@/components/ui/date-field";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";
import { NumberInput } from "@/components/ui/number-input";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast-notification";
import { FormActionBar } from "@/components/common/action-bar";
import { FormLayout, FormSection } from "@/components/common/form-layout";
import { PageHeader } from "@/components/common/page-header";
import { preventEnterSubmit } from "@/components/common/prevent-enter-submit";
import { useAccountingLabels, useMoney } from "@/components/accounting/accounting-ui";
import { generateId } from "@/components/catalog/option-helpers";
import { Notice } from "@/components/purchasing/purchasing-ui";
import { allocationsFor, DepositBalances, DueAllocationList, useReceivablesLabels } from "@/components/receivables/receivables-ui";
import { useRouter } from "@/hooks/use-locale-navigation";
import { apiClient, describeApiError, isKeptRefusal } from "@/lib/api/client";
import { MONEY_METHODS, type MoneyMethod } from "@/lib/accounting/money-methods";
import type { SystemAccountKey } from "@/lib/accounting/system-accounts";
import type { CustomerSaleView } from "@/lib/customers/customer-types";
import { businessDay } from "@/lib/dates/business-time";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { CustomerReceiptView, DepositDueRow, OpenDueRow } from "@/lib/receivables/customer-receipts";
import { allocationTarget, autoAllocateDues } from "@/lib/receivables/receipt-rules";

export interface PickedCustomer {
  id: string;
  name: string;
  phone?: string;
  /** What they owe on credit sales (the customer's cache, every branch). */
  due: number;
}

interface MoneyAccountChoice {
  id: string;
  code: string;
  name: string;
  subtype: string;
  systemKey: SystemAccountKey | null;
}

/** "YYYY-MM-DD" as a local date (the date field's calendar reads local days). */
function localDate(day: string): Date {
  const [year, month, date] = day.split("-").map(Number);
  return new Date(year, month - 1, date);
}

/**
 * Accounting → Customer receipts → New: money a customer paid toward what
 * they owe, at a branch, into a cash or bank account (or wherever this
 * method's money lands there), spread over their open credit sales by hand
 * or oldest first. What no sale takes stays with them as an advance, to
 * apply to a later sale from the receipt's page.
 */
export function ReceiptForm({
  locations,
  accounts,
  today,
  timezone,
  currency,
  defaultCustomer,
  canWriteOff = false,
}: {
  locations: Array<{ _id: string; name: string }>;
  accounts: MoneyAccountChoice[];
  /** The business's today, "YYYY-MM-DD". */
  today: string;
  timezone: string;
  currency: string;
  defaultCustomer: PickedCustomer | null;
  /** Money review gap 1: the person may write off the rest of a due paid in part (`accounting.write_off`). */
  canWriteOff?: boolean;
}) {
  const { t, tSafe, methodLabel } = useReceivablesLabels();
  const { accountName } = useAccountingLabels();
  const money = useMoney();
  const router = useRouter();
  const q = (value: number) => quantizeToCurrency(value, currency);

  const [customer, setCustomer] = useState<PickedCustomer | null>(defaultCustomer);
  const [locationId, setLocationId] = useState(locations[0]?._id ?? "");
  const [method, setMethod] = useState<MoneyMethod>("cash");
  const [accountId, setAccountId] = useState("");
  const [amount, setAmount] = useState(0);
  const [day, setDay] = useState(today);
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [dues, setDues] = useState<OpenDueRow[]>([]);
  const [deposits, setDeposits] = useState<DepositDueRow[]>([]);
  const [advance, setAdvance] = useState(0);
  const [allocations, setAllocations] = useState<Record<string, number>>({});
  const [loadingDues, setLoadingDues] = useState(Boolean(defaultCustomer));
  const [duesError, setDuesError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // One key per form: a double submit, or a retry after a lost answer, records one receipt. Money review gap 3:
  // a refusal the server keeps for its key (a 4xx) makes the next try a new request, as the expense forms do.
  const [requestKey, setRequestKey] = useState(() => `receipt-${generateId()}`);
  // Money review gap 1: the rest of the dues this receipt pays in part, written off with it (a settlement discount).
  const [writeOffRest, setWriteOffRest] = useState(false);
  const [writeOffReason, setWriteOffReason] = useState("");

  // Another customer: their dues replace the last one's, nothing allocated yet.
  const pickCustomer = (next: PickedCustomer | null) => {
    setCustomer(next);
    setAllocations({});
    setDues([]);
    setDeposits([]);
    setAdvance(0);
    setDuesError(null);
    setLoadingDues(Boolean(next));
  };

  useEffect(() => {
    if (!customer) return;
    let live = true;
    apiClient
      .get<{ currency: string; dues: OpenDueRow[]; deposits: DepositDueRow[]; advance: number }>("/api/accounting/receipts/open", { query: { customerId: customer.id } })
      .then((data) => {
        if (!live) return;
        setDues(data.dues);
        setDeposits(data.deposits ?? []);
        setAdvance(data.advance);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setDues([]);
        setDeposits([]);
        setAdvance(0);
        setDuesError(describeApiError(error, tSafe("receivables.form.duesFailed", "The customer's dues could not be loaded")));
      })
      .finally(() => live && setLoadingDues(false));
    return () => {
      live = false;
    };
  }, [customer, tSafe]);

  // A due (a sale, an opening due) is never paid by a receipt dated before it.
  const blocked = useMemo(() => new Set(dues.filter((due) => businessDay(new Date(due.soldAt), timezone) > day).map((due) => due.id)), [day, dues, timezone]);
  const eligible = useMemo(() => dues.filter((due) => !blocked.has(due.id)), [blocked, dues]);
  const owed = q(dues.reduce((sum, due) => sum + due.due, 0));
  const owedEligible = q(eligible.reduce((sum, due) => sum + due.due, 0));
  const allocated = q(eligible.reduce((sum, due) => sum + (allocations[due.id] || 0), 0));
  const advanceLeft = q(amount - allocated);
  const over = allocated > q(amount) || eligible.some((due) => (allocations[due.id] ?? 0) > due.due);
  // The dues this receipt pays only part of: what is left of each could be written off with it.
  const partial = eligible
    .filter((due) => (allocations[due.id] ?? 0) > 0 && (allocations[due.id] ?? 0) < due.due)
    .map((due) => ({ due, rest: q(due.due - allocations[due.id]!) }));
  const restTotal = q(partial.reduce((sum, row) => sum + row.rest, 0));
  const writingOff = canWriteOff && writeOffRest && partial.length > 0;
  const ready = Boolean(customer) && Boolean(locationId) && amount > 0 && !over && !saving && (!writingOff || Boolean(writeOffReason.trim()));

  const changeDay = (next: string) => {
    setDay(next);
    // What was put on a due dated after the new date comes off it.
    const late = new Set(dues.filter((due) => businessDay(new Date(due.soldAt), timezone) > next).map((due) => due.id));
    if (late.size > 0) setAllocations((current) => Object.fromEntries(Object.entries(current).filter(([dueId]) => !late.has(dueId))));
  };

  const fillOldestFirst = () => {
    const available = amount > 0 ? amount : owedEligible;
    if (!(available > 0) || !customer) return;
    if (!(amount > 0)) setAmount(owedEligible);
    const plan = autoAllocateDues({
      available,
      dues: eligible.map((due) => ({ id: due.id, kind: due.kind, customerId: customer.id, due: due.due, soldAt: due.soldAt, number: due.number })),
      currency,
    });
    setAllocations(Object.fromEntries(plan.allocations.map((row) => [allocationTarget(row), row.amount])));
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!customer) return toast.error(tSafe("receivables.form.chooseCustomer", "Choose the customer who paid"));
    if (!(amount > 0)) return toast.error(tSafe("receivables.form.amountNeeded", "Enter how much was received"));
    if (!ready) return;
    setSaving(true);
    try {
      const { receipt } = await apiClient.post<{ receipt: CustomerReceiptView }>(
        "/api/accounting/receipts",
        {
          customerId: customer.id,
          locationId,
          method,
          accountId: accountId || null,
          amount: q(amount),
          day,
          reference: reference.trim() || null,
          note: note.trim() || null,
          allocations: allocationsFor(eligible, allocations).map((row) => ({ ...row, amount: q(row.amount) })),
          autoAllocate: false,
          ...(writingOff
            ? {
                writeOff: {
                  dues: partial.map(({ due }) => (due.kind === "opening_due" ? { openingDueId: due.id } : { saleId: due.id })),
                  reason: writeOffReason.trim(),
                },
              }
            : {}),
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(tSafe("receivables.form.created", "Receipt {number} recorded", { number: receipt.number }));
      router.push(`/accounting/receipts/${receipt.id}`);
    } catch (error) {
      // The server keeps a refusal (4xx) for its key: the corrected form is a new request.
      if (isKeptRefusal(error)) setRequestKey(`receipt-${generateId()}`);
      toast.error(describeApiError(error, tSafe("receivables.form.failed", "The receipt was not recorded")));
      setSaving(false);
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} onKeyDown={preventEnterSubmit} data-testid="receipt-form">
      <FormLayout
        wide
        actionBar={
          <FormActionBar
            mode="create"
            saving={saving}
            canSave={ready}
            reason={tSafe("receivables.form.toContinue", "Choose a customer and an amount to continue")}
            saveLabel={tSafe("receivables.form.submit", "Record receipt")}
            cancelLabel={t("common.cancel")}
            onCancel={() => router.push("/accounting/receipts")}
          />
        }
      >
      <PageHeader title={tSafe("receivables.form.title", "Receive payment")} />

      <FormSection title={tSafe("receivables.form.paymentTitle", "Payment")}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="receipt-customer" required>{tSafe("receivables.receipts.customer", "Customer")}</Label>
            <CustomerPicker id="receipt-customer" value={customer} onChange={pickCustomer} disabled={saving} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="receipt-branch">{tSafe("receivables.form.branch", "Received at branch")}</Label>
            <NativeSelect id="receipt-branch" value={locationId} onChange={(event) => setLocationId(event.target.value)} disabled={saving}>
              {locations.map((location) => (
                <option key={location._id} value={location._id}>
                  {location.name}
                </option>
              ))}
            </NativeSelect>
            {locations.length === 0 ? (
              <p className="text-xs text-destructive">{tSafe("receivables.form.noBranch", "You work at no branch, so you cannot take a payment.")}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="receipt-day">{tSafe("receivables.form.day", "Received on")}</Label>
            <DateField id="receipt-day" value={day} onChange={changeDay} disabled={saving} disableAfter={localDate(today)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="receipt-method">{tSafe("receivables.receipts.method", "Method")}</Label>
            <NativeSelect id="receipt-method" value={method} onChange={(event) => setMethod(event.target.value as MoneyMethod)} disabled={saving}>
              {MONEY_METHODS.map((entry) => (
                <option key={entry} value={entry}>
                  {methodLabel(entry)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="receipt-account">{tSafe("receivables.form.account", "Into account")}</Label>
            <NativeSelect id="receipt-account" value={accountId} onChange={(event) => setAccountId(event.target.value)} disabled={saving}>
              <option value="">{tSafe("receivables.form.defaultAccount", "Default for this method")}</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.code} · {accountName(account)}
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="space-y-2">
            <Label htmlFor="receipt-amount" required>{tSafe("receivables.receipts.amount", "Amount")}</Label>
            <NumberInput
              id="receipt-amount"
              value={amount}
              min={0}
              step={0.01}
              whenEmpty={0}
              inputMode="decimal"
              onValueChange={(next) => setAmount(next ?? 0)}
              className="tabular-nums"
              disabled={saving}
            />
            {owedEligible > 0 && amount !== owedEligible ? (
              <button
                type="button"
                className="text-xs text-action-ink underline-offset-4 hover:underline disabled:opacity-50"
                onClick={() => setAmount(owedEligible)}
                disabled={saving}
              >
                {tSafe("receivables.form.wholeDue", "The whole due: {amount}", { amount: money(owedEligible) })}
              </button>
            ) : null}
          </div>
          <div className="space-y-2">
            <Label htmlFor="receipt-reference">{tSafe("receivables.form.reference", "Reference")}</Label>
            <Input
              id="receipt-reference"
              value={reference}
              maxLength={120}
              onChange={(event) => setReference(event.target.value)}
              placeholder={tSafe("receivables.form.referencePlaceholder", "Cheque, slip or transfer number")}
              disabled={saving}
            />
          </div>
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor="receipt-note">{tSafe("receivables.form.note", "Note")}</Label>
            <Textarea id="receipt-note" rows={2} maxLength={2000} value={note} onChange={(event) => setNote(event.target.value)} disabled={saving} />
          </div>
        </div>
      </FormSection>

      <FormSection
        fullWidth
        title={tSafe("receivables.form.paysTitle", "What it pays")}
        description={
          dues.length > 0
            ? tSafe("receivables.form.duesOwing", "{count, plural, one {# due} other {# dues}} owing, {amount} in all", { count: dues.length, amount: money(owed) })
            : tSafe("receivables.form.paysHint", "The customer's credit sales and opening dues still owed, oldest first.")
        }
        action={
          eligible.length > 0 ? (
            <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={fillOldestFirst} data-testid="receipt-oldest-first">
              <ListOrdered className="me-1.5 h-4 w-4" />
              {tSafe("receivables.form.oldestFirst", "Oldest first")}
            </Button>
          ) : undefined
        }
      >
          {!customer ? (
            <p className="text-small text-ink-3">{tSafe("receivables.form.pickCustomer", "Choose the customer to see what they owe.")}</p>
          ) : loadingDues ? (
            <p className="flex items-center gap-2 text-small text-ink-3">
              <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.form.loadingDues", "Loading their dues…")}
            </p>
          ) : duesError ? (
            <Notice tone="rose">{duesError}</Notice>
          ) : dues.length === 0 ? (
            <p className="text-small text-ink-3">{tSafe("receivables.form.noDues", "Nothing owing at your branches: the whole payment is an advance.")}</p>
          ) : (
            <DueAllocationList
              dues={dues}
              allocations={allocations}
              onChange={(dueId, value) => setAllocations((current) => ({ ...current, [dueId]: value }))}
              disabled={saving}
              blocked={blocked}
              idPrefix="receipt-due"
            />
          )}
          {customer ? <DepositBalances deposits={deposits} /> : null}
          {customer && advance > 0 ? (
            <Notice tone="sky">
              {tSafe("receivables.form.existingAdvance", "{name} already has {amount} of advance not applied yet.", { name: customer.name, amount: money(advance) })}{" "}
              <Link href={`/accounting/receipts?customerId=${customer.id}&advance=1`} className="font-medium underline underline-offset-4">
                {tSafe("receivables.form.seeAdvances", "See those receipts")}
              </Link>
            </Notice>
          ) : null}
          <dl className="ms-auto grid max-w-xs grid-cols-2 gap-x-6 gap-y-1 text-sm" data-testid="receipt-allocation-summary">
            <dt className="text-muted-foreground">{tSafe("receivables.receipts.applied", "Applied")}</dt>
            <dd className="text-end tabular-nums">{money(allocated)}</dd>
            <dt className="text-muted-foreground">{tSafe("receivables.form.advanceLeft", "Advance left")}</dt>
            <dd className="text-end tabular-nums" data-testid="receipt-advance-left">
              {money(Math.max(0, advanceLeft))}
            </dd>
          </dl>
          {canWriteOff && partial.length > 0 && !over ? (
            <div className="space-y-2 rounded-control border border-border px-3 py-2" data-testid="receipt-write-off-rest">
              <label className="flex items-start gap-2 text-sm">
                <Checkbox className="mt-0.5" checked={writeOffRest} onCheckedChange={(checked) => setWriteOffRest(checked === true)} disabled={saving} />
                <span>
                  {tSafe("receivables.form.writeOffRest", "Write off the rest: {amount} left on {dues}", {
                    amount: money(restTotal),
                    dues: partial.map(({ due }) => due.number).join(", "),
                  })}
                  <span className="block text-xs text-muted-foreground">
                    {tSafe("receivables.form.writeOffRestHint", "A settlement discount: the dues are settled, and the rest is booked as an expense at each sale's branch.")}
                  </span>
                </span>
              </label>
              {writeOffRest ? (
                <div className="space-y-1.5">
                  <Label htmlFor="receipt-write-off-reason">{tSafe("receivables.writeOff.reason", "Why is it written off?")}</Label>
                  <Input
                    id="receipt-write-off-reason"
                    value={writeOffReason}
                    maxLength={500}
                    onChange={(event) => setWriteOffReason(event.target.value)}
                    placeholder={tSafe("receivables.form.writeOffReasonPlaceholder", "Discount for paying, small difference…")}
                    disabled={saving}
                  />
                </div>
              ) : null}
            </div>
          ) : null}
          {over ? (
            <Notice tone="rose">{tSafe("receivables.form.overDues", "The amounts come to more than the payment, or than a due owes.")}</Notice>
          ) : advanceLeft > 0 && amount > 0 && customer ? (
            <Notice tone="sky" testId="receipt-advance-note">
              {tSafe("receivables.form.advanceNote", "{amount} stays with the customer as an advance, to apply to a later sale.", { amount: money(advanceLeft) })}
            </Notice>
          ) : null}
      </FormSection>
      </FormLayout>
    </form>
  );
}

/**
 * Chooses the customer who paid: a name, phone or email (M3's customer
 * search, two letters at least). Shows the chosen one with a way to change it.
 */
function CustomerPicker({
  id,
  value,
  onChange,
  disabled = false,
}: {
  id: string;
  value: PickedCustomer | null;
  onChange: (customer: PickedCustomer | null) => void;
  disabled?: boolean;
}) {
  const { tSafe } = useReceivablesLabels();
  const money = useMoney();
  const [text, setText] = useState("");
  const [results, setResults] = useState<PickedCustomer[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const requestId = useRef(0);
  // Closing on blur waits a moment for a click on a result; coming back meanwhile keeps it open.
  const blurTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keepOpen = () => {
    if (blurTimer.current) clearTimeout(blurTimer.current);
    blurTimer.current = null;
    setOpen(true);
  };
  const term = text.trim();

  useEffect(() => {
    if (!open || value || term.length < 2) return;
    const current = (requestId.current += 1);
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      apiClient
        .get<{ customers: CustomerSaleView[] }>("/api/customers/search", { query: { q: term, limit: 8 } })
        .then((data) => {
          if (requestId.current !== current) return;
          setResults(data.customers.map((row) => ({ id: row.id, name: row.name, phone: row.phone || undefined, due: row.balances?.due ?? 0 })));
        })
        .catch((caught: unknown) => {
          if (requestId.current !== current) return;
          setResults([]);
          setError(describeApiError(caught, tSafe("receivables.picker.failed", "The search did not answer")));
        })
        .finally(() => {
          if (requestId.current === current) setLoading(false);
        });
    }, 250);
    return () => clearTimeout(timer);
  }, [open, term, tSafe, value]);

  if (value) {
    return (
      <div className="flex min-h-10 items-center justify-between gap-2 rounded-control border border-border px-3 py-2" data-testid="customer-picked">
        <div className="min-w-0">
          <p className="truncate text-sm font-medium">{value.name}</p>
          <p className="truncate text-xs text-muted-foreground">
            {value.phone ? `${value.phone} · ` : ""}
            {value.due > 0 ? tSafe("receivables.picker.owes", "Owes {amount}", { amount: money(value.due) }) : tSafe("receivables.picker.owesNothing", "Owes nothing")}
          </p>
        </div>
        {!disabled ? (
          <Button type="button" variant="ghost" size="icon" onClick={() => onChange(null)} aria-label={tSafe("receivables.picker.change", "Change customer")}>
            <X className="h-4 w-4" />
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="relative">
      <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
      <Input
        id={id}
        value={text}
        disabled={disabled}
        onChange={(event) => {
          setText(event.target.value);
          keepOpen();
        }}
        onFocus={keepOpen}
        onBlur={() => {
          blurTimer.current = setTimeout(() => setOpen(false), 150);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (term.length >= 2 && results[0]) onChange(results[0]);
          }
          if (event.key === "Escape") setOpen(false);
        }}
        placeholder={tSafe("receivables.picker.search", "Search customers by name, phone or email")}
        className="pl-9"
        autoComplete="off"
        role="combobox"
        aria-expanded={open}
        aria-controls={`${id}-results`}
        data-testid="customer-picker"
      />
      {open ? (
        <div id={`${id}-results`} className="absolute z-40 mt-1 max-h-72 w-full overflow-auto rounded-md border bg-popover p-1 shadow-md" role="listbox">
          {term.length < 2 ? (
            <div className="px-2 py-2 text-small text-ink-3">{tSafe("receivables.picker.typeMore", "Type two letters or more")}</div>
          ) : loading && results.length === 0 ? (
            <div className="flex items-center gap-2 px-2 py-2 text-small text-ink-3">
              <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.picker.searching", "Searching…")}
            </div>
          ) : error ? (
            <div className="px-2 py-2 text-sm text-destructive">{error}</div>
          ) : results.length === 0 ? (
            <div className="px-2 py-2 text-small text-ink-3">{tSafe("receivables.picker.none", "No customer matches")}</div>
          ) : (
            results.map((customer) => (
              <button
                key={customer.id}
                type="button"
                role="option"
                aria-selected={false}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onChange(customer)}
                className="flex w-full items-center justify-between gap-3 rounded-sm px-2 py-2 text-left text-sm hover:bg-accent hover:text-accent-foreground"
              >
                <span className="min-w-0">
                  <span className="block truncate font-medium">{customer.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">{customer.phone || "—"}</span>
                </span>
                {customer.due > 0 ? (
                  <span className="shrink-0 text-xs tabular-nums text-amber-700 dark:text-amber-400">
                    {tSafe("receivables.picker.owes", "Owes {amount}", { amount: money(customer.due) })}
                  </span>
                ) : null}
              </button>
            ))
          )}
        </div>
      ) : null}
    </div>
  );
}
