"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { HandCoins } from "@/components/icons/i/hand-coins";
import { Loader2 } from "@/components/icons/i/loader-2";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { toast } from "@/components/ui/toast-notification";
import { generateId } from "@/components/catalog/option-helpers";
import { registerTillExtension, type TillExtensionContext } from "@/components/pos/till-extensions";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { MONEY_METHODS, type MoneyMethod } from "@/lib/accounting/money-methods";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { quantizeToCurrency } from "@/lib/intl/money";
import type { POSCustomer } from "@/lib/pos/pos-types";
import type { CustomerReceiptView, DepositDueRow, OpenDueRow } from "@/lib/receivables/customer-receipts";
import { allocationTarget, autoAllocateDues } from "@/lib/receivables/receipt-rules";
import { cn } from "@/lib/utils";

/**
 * A customer pays what they owe at the counter (G2, D-E19).
 *
 * - The cart's toolbar gets a "Receive due" button while a customer who owes
 *   something is attached and the till is online.
 * - Its dialog lists the customer's open credit sales (read as the person
 *   working the till), takes an amount (the whole due to start with) and a
 *   method the till's tenders allow, and records a receipt that pays the
 *   oldest dues first; what is left over stays with them as an advance. The
 *   money goes into this register's drawer session.
 * - Who may: the till does not carry the operator's rights, so the first
 *   attempt to read a customer's dues asks the server, which refuses (403)
 *   someone without `sales.receipt`. That answer is kept per operator: the
 *   button stays away for them until another operator takes the till.
 */

type Verdict = "yes" | "no" | "unknown";

// Who may take payments against dues, per operator, as the server answered.
const verdicts = new Map<string, Verdict>();
const probing = new Set<string>();
const verdictListeners = new Set<() => void>();
let verdictVersion = 0;
function setVerdict(operatorId: string, verdict: Verdict) {
  verdicts.set(operatorId, verdict);
  verdictVersion += 1;
  for (const listener of verdictListeners) listener();
}
function subscribeVerdicts(listener: () => void) {
  verdictListeners.add(listener);
  return () => verdictListeners.delete(listener);
}
const getVerdictVersion = () => verdictVersion;
const getServerVerdictVersion = () => 0;

// The dialog is opened by the toolbar's button and rendered by the till's host; each opening is numbered.
let target: { customer: POSCustomer; opening: number } | null = null;
let openings = 0;
const listeners = new Set<() => void>();
function setTarget(customer: POSCustomer | null) {
  target = customer ? { customer, opening: (openings += 1) } : null;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const getTarget = () => target;
const getServerTarget = () => null;

interface OpenDues {
  currency: string;
  dues: OpenDueRow[];
  /** Deposit balances: shown, collected with the goods (the sale's own balance at the till), never by a receipt. */
  deposits?: DepositDueRow[];
  advance: number;
}

function readDues(customerId: string): Promise<OpenDues> {
  return apiClient.get<OpenDues>("/api/accounting/receipts/open", { query: { customerId, till: 1 } });
}

const forbidden = (error: unknown) => error instanceof ApiClientError && error.status === 403;

/** A customer the till can take a due from: a real one (not made offline and still queued) who owes something. */
function owing(customer: POSCustomer | null): customer is POSCustomer {
  return Boolean(customer && /^[0-9a-f]{24}$/i.test(customer._id) && (customer.due ?? 0) > 0);
}

function useMethodLabel() {
  const tSafe = useFallbackTranslator(useTranslations());
  return React.useCallback(
    (method: MoneyMethod) =>
      ({
        cash: tSafe("receivables.till.methods.cash", "Cash"),
        card: tSafe("receivables.till.methods.card", "Card"),
        bank: tSafe("receivables.till.methods.bank", "Bank"),
        manual: tSafe("receivables.till.methods.manual", "Other"),
      })[method] ?? method,
    [tSafe],
  );
}

function ReceivePaymentButton({ settings, customer, isOffline, fp }: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  React.useSyncExternalStore(subscribeVerdicts, getVerdictVersion, getServerVerdictVersion);
  const operatorId = settings.cashierId || "self";
  const verdict = verdicts.get(operatorId);
  const eligible = owing(customer) && !isOffline;
  const customerId = customer?._id ?? "";

  // The first customer who owes something tells us whether this operator may take it.
  React.useEffect(() => {
    if (!eligible || verdict || probing.has(operatorId)) return;
    probing.add(operatorId);
    readDues(customerId)
      .then(() => setVerdict(operatorId, "yes"))
      .catch((error: unknown) => setVerdict(operatorId, forbidden(error) ? "no" : "unknown"))
      .finally(() => probing.delete(operatorId));
  }, [customerId, eligible, operatorId, verdict]);

  if (!eligible || !verdict || verdict === "no") return null;
  const label = tSafe("receivables.till.button", "Receive due");
  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => setTarget(customer)}
      className="h-8 shrink-0 rounded-full border-status-warning/40 px-2.5 text-xs text-status-warning-ink sm:px-3"
      title={tSafe("receivables.till.buttonTitle", "{name} owes {amount}", { name: customer?.name ?? "", amount: fp(customer?.due ?? 0) })}
      aria-label={label}
      data-testid="till-receive-due"
    >
      <HandCoins className="h-3.5 w-3.5 sm:me-1" />
      <span className="hidden sm:inline">{label}</span>
    </Button>
  );
}

function ReceivePaymentHost(context: TillExtensionContext) {
  const request = React.useSyncExternalStore(subscribe, getTarget, getServerTarget);
  if (!request) return null;
  // Mounted afresh for each opening: a clean dialog and a new Idempotency-Key.
  return <ReceiveDueDialog key={request.opening} {...context} target={request.customer} />;
}

function ReceiveDueDialog({
  settings,
  customer: current,
  isOffline,
  fp,
  currency,
  registerId,
  branchId,
  registerSessionId,
  onCustomerChange,
  refreshRegister,
  target: customer,
}: TillExtensionContext & { target: POSCustomer }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const methodLabel = useMethodLabel();
  const q = React.useCallback((value: number) => quantizeToCurrency(value, currency), [currency]);
  const operatorId = settings.cashierId || "self";

  const methods = React.useMemo<MoneyMethod[]>(() => {
    const enabled = MONEY_METHODS.filter((method) => settings.enabledTenders.includes(method));
    return enabled.length > 0 ? enabled : ["cash"];
  }, [settings.enabledTenders]);

  const [data, setData] = React.useState<OpenDues | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  // The whole due to start with: the till's figure, then the server's once the dues are read.
  const [amount, setAmount] = React.useState<number | undefined>(() => (customer.due && customer.due > 0 ? customer.due : undefined));
  const amountTouched = React.useRef(false);
  const [method, setMethod] = React.useState<MoneyMethod>(() => methods[0] ?? "cash");
  const [reference, setReference] = React.useState("");
  const [saving, setSaving] = React.useState(false);
  // One key per opening: a double tap, or a retry after a lost answer, records one receipt.
  const [requestKey] = React.useState(() => `till-receipt-${generateId()}`);

  // The customer's dues as the server has them now, read as the person working the till.
  React.useEffect(() => {
    let live = true;
    readDues(customer._id)
      .then((loaded) => {
        if (!live) return;
        setData(loaded);
        const owed = quantizeToCurrency(loaded.dues.reduce((sum, due) => sum + due.due, 0), loaded.currency);
        // The till's figure counts deposit balances too, which a receipt does not pay: start from what it does.
        if (!amountTouched.current) setAmount(owed > 0 ? owed : undefined);
      })
      .catch((error: unknown) => {
        if (!live) return;
        if (forbidden(error)) setVerdict(operatorId, "no");
        setLoadError(describeApiError(error, tSafe("receivables.till.loadFailed", "The customer's dues could not be loaded")));
      });
    return () => {
      live = false;
    };
  }, [customer._id, operatorId, tSafe]);

  const close = () => {
    if (!saving) setTarget(null);
  };
  const dues = data?.dues ?? [];
  const owed = q(dues.reduce((sum, due) => sum + due.due, 0));
  const value = q(amount ?? 0);
  const plan = autoAllocateDues({
    available: value > 0 ? value : 0,
    dues: dues.map((due) => ({ id: due.id, kind: due.kind, customerId: customer._id, due: due.due, soldAt: due.soldAt, number: due.number })),
    currency,
  });
  const paysByDue = new Map(plan.allocations.map((row) => [allocationTarget(row), row.amount]));
  const deposits = data?.deposits ?? [];
  const leftOver = value > 0 ? q(value - plan.allocated) : 0;
  const needsSession = settings.requireOpenRegister && !registerSessionId;

  let problem: string | null = null;
  if (isOffline) problem = tSafe("receivables.till.offline", "Dues are paid online only: reconnect to take this payment");
  else if (needsSession) problem = tSafe("receivables.till.openRegister", "Open the register first: the money goes into its drawer");
  const ready = !problem && Boolean(data) && value > 0 && Boolean(requestKey) && !saving;

  const submit = async () => {
    if (!ready) return;
    setSaving(true);
    try {
      const { receipt } = await apiClient.post<{ receipt: CustomerReceiptView }>(
        "/api/accounting/receipts",
        {
          customerId: customer._id,
          locationId: branchId,
          method,
          amount: value,
          autoAllocate: true,
          ...(method !== "cash" && reference.trim() ? { reference: reference.trim() } : {}),
          till: { registerId, registerSessionId },
        },
        { headers: { "Idempotency-Key": requestKey } },
      );
      toast.success(
        receipt.unallocatedAmount > 0
          ? tSafe("receivables.till.doneAdvance", "Receipt {number}: {amount} received, {advance} kept as an advance", {
              number: receipt.number,
              amount: fp(receipt.amount),
              advance: fp(receipt.unallocatedAmount),
            })
          : tSafe("receivables.till.done", "Receipt {number}: {amount} received", { number: receipt.number, amount: fp(receipt.amount) }),
      );
      // The customer on the sale now owes what the receipt did not pay.
      const base = current && current._id === customer._id ? current : customer;
      onCustomerChange({ ...base, due: Math.max(0, q((base.due ?? 0) - receipt.allocatedAmount)) });
      refreshRegister();
      setSaving(false);
      setTarget(null);
    } catch (error) {
      if (forbidden(error)) setVerdict(operatorId, "no");
      toast.error(describeApiError(error, tSafe("receivables.till.failed", "The payment was not recorded")));
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md" data-testid="till-receipt-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <HandCoins className="h-5 w-5 text-primary" />
            {tSafe("receivables.till.title", "Receive a due")}
          </DialogTitle>
          <DialogDescription>
            {tSafe("receivables.till.descriptionDues", "{name} pays toward what they owe, oldest first.", { name: customer.name })}
          </DialogDescription>
        </DialogHeader>

        {isOffline ? (
          <p className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
            <WifiOff className="h-4 w-4 shrink-0" />
            {tSafe("receivables.till.offline", "Dues are paid online only: reconnect to take this payment")}
          </p>
        ) : null}

        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-2">
            <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{tSafe("receivables.till.owing", "Owing")}</p>
            {data ? <p className="text-sm font-semibold tabular-nums">{fp(owed)}</p> : null}
          </div>
          {loadError ? (
            <p className="text-sm text-destructive">{loadError}</p>
          ) : !data ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <Loader2 className="h-4 w-4 animate-spin" /> {tSafe("receivables.till.loading", "Loading their dues…")}
            </p>
          ) : dues.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tSafe("receivables.till.noDues", "Nothing owing at this branch: what they pay is kept as an advance.")}</p>
          ) : (
            <ul className="max-h-48 divide-y overflow-y-auto rounded-xl border text-sm" data-testid="till-receipt-dues">
              {dues.map((due) => {
                const pays = paysByDue.get(due.id) ?? 0;
                return (
                  <li key={due.id} className="flex items-center justify-between gap-3 px-3 py-2" data-kind={due.kind}>
                    <div className="min-w-0">
                      <p className="truncate font-mono text-xs font-medium">
                        {due.number}
                        {due.kind === "opening_due" ? (
                          <span className="ml-1.5 font-sans font-normal text-muted-foreground">{tSafe("receivables.dues.openingDue", "Opening due")}</span>
                        ) : null}
                      </p>
                      <p className="truncate text-xs text-muted-foreground">
                        {new Date(due.soldAt).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" })}
                        {due.location.name ? ` · ${due.location.name}` : ""}
                      </p>
                    </div>
                    <div className="shrink-0 text-right">
                      <p className="tabular-nums">{fp(due.due)}</p>
                      {pays > 0 ? (
                        <p className={cn("text-xs tabular-nums", pays >= due.due ? "text-emerald-600 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400")}>
                          {pays >= due.due ? tSafe("receivables.till.paysAll", "paid in full") : tSafe("receivables.till.paysPart", "pays {amount}", { amount: fp(pays) })}
                        </p>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {deposits.length > 0 ? (
            <p className="text-xs text-muted-foreground" data-testid="till-receipt-deposits">
              {tSafe("receivables.till.deposits", "Deposit balances ({amount}) are paid on their sale, when the goods are collected.", {
                amount: fp(q(deposits.reduce((sum, deposit) => sum + deposit.due, 0))),
              })}
            </p>
          ) : null}
          {data && data.advance > 0 ? (
            <p className="text-xs text-muted-foreground">
              {tSafe("receivables.till.hasAdvance", "They also hold {amount} of advance not applied yet; the back office applies it.", { amount: fp(data.advance) })}
            </p>
          ) : null}
        </div>

        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-muted-foreground" htmlFor="pos-due-amount">
              {tSafe("receivables.till.amount", "Amount received")}
            </label>
            <NumberInput
              id="pos-due-amount"
              value={amount}
              onValueChange={(next) => {
                amountTouched.current = true;
                setAmount(next);
              }}
              min={0}
              inputMode="decimal"
              className="h-12 rounded-xl text-base font-semibold tabular-nums"
              disabled={saving}
            />
            {owed > 0 && value !== owed ? (
              <button type="button" className="mt-1.5 text-xs text-primary underline-offset-4 hover:underline" onClick={() => setAmount(owed)} disabled={saving}>
                {tSafe("receivables.till.wholeDue", "The whole due: {amount}", { amount: fp(owed) })}
              </button>
            ) : null}
          </div>

          <div>
            <p className="mb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground" id="pos-due-method">
              {tSafe("receivables.till.method", "Paid by")}
            </p>
            <div className={cn("grid gap-1 rounded-xl bg-muted p-1", methods.length >= 4 ? "grid-cols-4" : methods.length === 3 ? "grid-cols-3" : methods.length === 2 ? "grid-cols-2" : "grid-cols-1")} role="group" aria-labelledby="pos-due-method">
              {methods.map((option) => (
                <button
                  key={option}
                  type="button"
                  aria-pressed={method === option}
                  onClick={() => setMethod(option)}
                  disabled={saving}
                  className={cn("h-9 truncate rounded-lg px-1 text-sm font-medium transition-colors", method === option ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
                >
                  {methodLabel(option)}
                </button>
              ))}
            </div>
          </div>

          {method !== "cash" ? (
            <div>
              <label className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-muted-foreground" htmlFor="pos-due-reference">
                {tSafe("receivables.till.reference", "Reference (optional)")}
              </label>
              <Input
                id="pos-due-reference"
                value={reference}
                maxLength={120}
                onChange={(event) => setReference(event.target.value)}
                placeholder={tSafe("receivables.till.referencePlaceholder", "Slip or transfer number")}
                className="h-11 rounded-xl"
                autoComplete="off"
                disabled={saving}
              />
            </div>
          ) : null}

          <p className="text-xs text-muted-foreground">{tSafe("receivables.till.oldestDuesFirst", "Pays the oldest dues first.")}</p>
          {leftOver > 0 && data ? (
            <p className="text-xs text-sky-700 dark:text-sky-300">
              {tSafe("receivables.till.advance", "{amount} is more than they owe here: it is kept as an advance.", { amount: fp(leftOver) })}
            </p>
          ) : null}
          {problem && !isOffline ? <p className="text-xs text-destructive">{problem}</p> : null}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={close} disabled={saving}>
            {tSafe("receivables.till.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={() => void submit()} disabled={!ready} data-testid="till-receipt-submit">
            {saving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {tSafe("receivables.till.submit", "Receive {amount}", { amount: fp(value) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

registerTillExtension({ name: "customer-receipts", toolbar: ReceivePaymentButton, host: ReceivePaymentHost });
