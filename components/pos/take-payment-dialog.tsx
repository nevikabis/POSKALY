"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { X } from "@/components/icons/i/x";
import { Banknote } from "@/components/icons/i/banknote";
import { CreditCard } from "@/components/icons/i/credit-card";
import { Building2 } from "@/components/icons/i/building-2";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Check } from "@/components/icons/i/check";
import { Tag } from "@/components/icons/i/tag";
import { Nfc } from "@/components/icons/i/nfc";
import { Wallet } from "@/components/icons/i/wallet";
import { Gift } from "@/components/icons/i/gift";
import { Star } from "@/components/icons/i/star";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { CalendarClock } from "@/components/icons/i/calendar-clock";
import { BookUser } from "@/components/icons/i/book-user";
import { Repeat } from "@/components/icons/i/repeat";
import { BedDouble } from "@/components/icons/i/bed-double";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { quantizeToCurrency, roundMoney } from "@/lib/intl/money";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import type { POSCustomer, POSSettings, POSTenderDraft } from "@/lib/pos/pos-types";
import type { POSSaleDiscount } from "@/lib/pos/sale-math";
import { remainingAfterTenders, roundedTotal, sumTenders } from "@/lib/pos/sale-math";
import { getTenderSlot } from "@/components/pos/tender-slots";
import { decideCreditSale } from "@/lib/customers/customer-credit";
import { isBalanceTender } from "@/lib/gift-cards/gift-card-rules";
import type { TenderKind } from "@/lib/settings/sections/tenders";
import dynamic from "next/dynamic";

// BT port wave 4: the rest of a sale on an installment contract (its plan, schedule and signature), loaded only when offered.
const InstallmentTillOffer = dynamic(() => import("@/components/pos/installments/installment-till").then((module) => module.InstallmentTillOffer), { ssr: false });

interface PaymentMethodOption {
  id: TenderKind;
  label: string;
  description: string;
  icon: React.ReactNode;
  offline: boolean;
  cash: boolean;
  reference: boolean;
}

export interface POSTakePaymentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The exact total before cash rounding. */
  total: number;
  itemCount: number;
  discount: POSSaleDiscount | null;
  /**
   * Take the sale with these tenders. `deposit` asks for part now and the
   * rest later; `onCredit` puts the rest on the customer's account.
   * Resolves true when the sale went through (or was queued).
   */
  onComplete: (tenders: POSTenderDraft[], options: { deposit: boolean; onCredit: boolean }) => Promise<boolean>;
  isProcessing: boolean;
  error?: string | null;
  settings: POSSettings;
  isOffline?: boolean;
  fp: (amount: number) => string;
  /** The sale's customer, if any: a deposit, a credit sale and some kinds need one. */
  customer: POSCustomer | null;
  /** An exchange's refund paying toward this sale: opens as a tender carrying the return. */
  exchangeCredit?: { amount: number; returnId: string; reference: string } | null;
  /**
   * What the sale's gift card lines come to (R5): points, gift cards, store
   * credit and an exchange's refund together pay at most the rest.
   */
  giftCardTotal?: number;
  /** "sale" rings a sale up; "balance" takes a payment toward a deposit sale's balance. */
  mode?: "sale" | "balance";
}

const QUICK_CASH_DENOMINATIONS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];

/** The exact amount, then the next three standard notes above it. */
function getQuickCashAmounts(total: number): number[] {
  if (!Number.isFinite(total) || total <= 0) return [];
  const exact = roundMoney(total);
  const above = QUICK_CASH_DENOMINATIONS.filter((d) => d > total).slice(0, 3);
  return Array.from(new Set<number>([exact, ...above])).sort((a, b) => a - b);
}

const KIND_ICONS: Record<TenderKind, React.ReactNode> = {
  cash: <Banknote className="h-4 w-4" />,
  card: <CreditCard className="h-4 w-4" />,
  bkash: <Wallet className="h-4 w-4" />,
  nagad: <Wallet className="h-4 w-4" />,
  bank: <Building2 className="h-4 w-4" />,
  manual: <Tag className="h-4 w-4" />,
  store_credit: <Wallet className="h-4 w-4" />,
  loyalty: <Star className="h-4 w-4" />,
  gift_card: <Gift className="h-4 w-4" />,
  trade_in: <Repeat className="h-4 w-4" />,
  installment: <CalendarClock className="h-4 w-4" />,
  room_charge: <BedDouble className="h-4 w-4" />,
  // Catering port: a catering event's advance (its final bill only, never at the till).
  catering_advance: <BedDouble className="h-4 w-4" />,
  credit: <BookUser className="h-4 w-4" />,
};

/**
 * Taking the money (main-app F3's dialog on T1's registry): the kinds the
 * registry knows AND Settings → Tenders switched on, each with its slot
 * (L1's kinds render their own), split across several tenders, a deposit
 * (the rest owed, collected at the till) or a credit sale (the rest on the
 * customer's account, within their limit), change due and cash rounding.
 * Offline, a kind whose `offline` is false is simply not offered.
 */
export function POSTakePaymentDialog({
  open,
  onOpenChange,
  total: exactTotal,
  itemCount,
  discount,
  onComplete,
  isProcessing,
  error,
  settings,
  isOffline = false,
  fp,
  customer,
  exchangeCredit = null,
  giftCardTotal = 0,
  mode = "sale",
}: POSTakePaymentDialogProps) {
  const isBalance = mode === "balance";
  const t = useTranslations("pos.pay");
  const tf = useFallbackTranslator(useTranslations());
  const tt = useTranslations("pos.tenders");
  const { currency } = settings;
  const money = React.useCallback((value: number) => quantizeToCurrency(value, currency), [currency]);

  const [tenders, setTenders] = React.useState<POSTenderDraft[]>([]);
  const [selectedMethod, setSelectedMethod] = React.useState<TenderKind>("cash");
  const [amountText, setAmountText] = React.useState("");
  const [reference, setReference] = React.useState("");
  const [meta, setMeta] = React.useState<Record<string, unknown>>({});
  const [blocked, setBlocked] = React.useState<string | null>(null);

  // Which kinds the till offers: registered, enabled, offline-capable when offline, available per their slot.
  const methods: PaymentMethodOption[] = React.useMemo(() => {
    const list: PaymentMethodOption[] = [];
    for (const kind of settings.tenderKinds) {
      if (!settings.enabledTenders.includes(kind.kind)) continue;
      if (isOffline && !kind.offline) continue;
      if (kind.requiresCustomer && !customer) continue;
      const slot = getTenderSlot(kind.kind);
      if (slot?.available && !slot.available({ customer, isOffline })) continue;
      list.push({
        id: kind.kind,
        label: tt(kind.kind),
        description: slot?.description ? slot.description({ customer, fp, isOffline }) : tt.has(`${kind.kind}Desc`) ? tt(`${kind.kind}Desc`) : "",
        icon: slot?.icon ?? KIND_ICONS[kind.kind],
        offline: kind.offline,
        cash: kind.cash,
        reference: kind.reference,
      });
    }
    return list;
  }, [settings.tenderKinds, settings.enabledTenders, isOffline, customer, fp, tt]);

  // The cash rounding on what is being paid now: the total the tenders must cover.
  const rounded = roundedTotal({
    exactTotal,
    tenders,
    kinds: settings.tenderKinds,
    rounding: settings.cashRounding,
    currency,
    allowPartial: false,
  });
  const cashSelected = Boolean(methods.find((m) => m.id === selectedMethod)?.cash);
  // With a cash entry in progress the total rounds as if the cash were on the list.
  const effectiveTotal = cashSelected && !tenders.some((tender) => settings.tenderKinds.find((k) => k.kind === tender.kind)?.cash)
    ? roundedTotal({ exactTotal, tenders: [...tenders, { kind: selectedMethod, amount: 0 }], kinds: settings.tenderKinds, rounding: settings.cashRounding, currency, allowPartial: false }).total
    : rounded.total;
  const total = effectiveTotal;
  const remaining = remainingAfterTenders(total, tenders, currency);
  const paidSoFar = sumTenders(tenders, currency);
  const slot = getTenderSlot(selectedMethod);
  // R5: points, gift cards, store credit and an exchange's refund never buy a gift card. With
  // gift card lines on the sale, together they pay at most the rest (the server checks the same).
  const balanceRoomAfter = React.useCallback(
    (list: readonly POSTenderDraft[]) =>
      money(
        Math.max(
          0,
          exactTotal - giftCardTotal - sumTenders(list.filter((tender) => isBalanceTender({ method: tender.kind, meta: tender.meta })), currency),
        ),
      ),
    [exactTotal, giftCardTotal, currency, money],
  );
  const balanceRoom = giftCardTotal > 0 && isBalanceTender({ method: selectedMethod }) ? balanceRoomAfter(tenders) : null;
  const slotRemaining = balanceRoom === null ? remaining : Math.min(remaining, balanceRoom);
  const kindMax = slot?.maxAmount ? money(slot.maxAmount({ customer, remaining: slotRemaining })) : null;
  const slotMax = balanceRoom === null ? kindMax : kindMax === null ? balanceRoom : Math.min(kindMax, balanceRoom);

  const prefillFor = React.useCallback(
    (method: TenderKind, left: number, list: readonly POSTenderDraft[]) => {
      const kindSlot = getTenderSlot(method);
      const room = giftCardTotal > 0 && isBalanceTender({ method }) ? Math.min(left, balanceRoomAfter(list)) : left;
      const cap = kindSlot?.maxAmount ? kindSlot.maxAmount({ customer, remaining: room }) : room;
      const value = Math.min(room, cap);
      return value > 0 ? String(money(value)) : "";
    },
    [customer, money, giftCardTotal, balanceRoomAfter],
  );

  // A fresh sale opens empty, on the first method, asking for all of it.
  useApplyOnChange([open, exactTotal], () => {
    if (!open) return;
    // An exchange's refund is the customer's credit: it never pays for the sale's gift cards (R5).
    const exchange =
      !isBalance && exchangeCredit && exchangeCredit.amount > 0
        ? money(Math.min(exchangeCredit.amount, Math.max(0, exactTotal - giftCardTotal)))
        : 0;
    const opening: POSTenderDraft[] = exchange > 0 ? [{ kind: "manual", amount: exchange, reference: exchangeCredit!.reference, meta: { exchangeReturnId: exchangeCredit!.returnId } }] : [];
    setTenders(opening);
    const first = methods[0]?.id ?? "cash";
    setSelectedMethod(first);
    const left = money(exactTotal - exchange);
    setAmountText(giftCardTotal > 0 ? prefillFor(first, left, opening) : left > 0 ? String(left) : "");
    setReference("");
    setMeta({});
    setBlocked(null);
  });

  useApplyOnChange([methods, selectedMethod], () => {
    if (!methods.find((m) => m.id === selectedMethod) && methods.length > 0) setSelectedMethod(methods[0]!.id);
  });

  const quickAmounts = React.useMemo(() => getQuickCashAmounts(remaining), [remaining]);

  React.useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !isProcessing) {
        event.preventDefault();
        onOpenChange(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, isProcessing, onOpenChange]);

  if (!open) return null;

  const entered = money(Number.parseFloat(amountText) || 0);
  const applied = cashSelected ? Math.min(entered, remaining) : Math.min(entered, remaining, slotMax ?? remaining);
  const tooMuch = !cashSelected && entered > remaining + 0.000001;
  const tooMuchForKind = slotMax !== null && entered > slotMax + 0.000001;
  const change = cashSelected ? Math.max(0, money(entered - remaining)) : 0;
  const coversRest = applied > 0 && applied >= remaining - 0.000001;
  const fullyTendered = tenders.length > 0 && remaining <= 0.000001;
  const entryValid = applied > 0 && !tooMuch && !tooMuchForKind && !blocked;

  const entryTender = (): POSTenderDraft => ({
    kind: selectedMethod,
    amount: money(applied),
    ...(reference.trim() ? { reference: reference.trim() } : {}),
    ...(cashSelected ? { tendered: entered } : {}),
    ...(Object.keys(meta).length ? { meta } : {}),
  });

  const resetEntry = (left: number, method: TenderKind = selectedMethod, list: readonly POSTenderDraft[] = tenders) => {
    setAmountText(prefillFor(method, left, list));
    setReference("");
    setMeta({});
    setBlocked(null);
  };

  const choose = (method: TenderKind) => {
    setSelectedMethod(method);
    resetEntry(remaining, method);
  };

  const addTender = () => {
    if (!entryValid || coversRest) return;
    const next = [...tenders, entryTender()];
    setTenders(next);
    resetEntry(remainingAfterTenders(total, next, currency), selectedMethod, next);
  };

  const complete = async (options: { deposit: boolean; onCredit: boolean }) => {
    const list = applied > 0 && entryValid ? [...tenders, entryTender()] : tenders;
    await onComplete(list, options);
  };

  const handlePrimary = async () => {
    if (fullyTendered) return complete({ deposit: false, onCredit: false });
    if (!entryValid) return;
    if (coversRest) return complete({ deposit: false, onCredit: false });
    addTender();
  };

  const methodLabel = (id: TenderKind) => methods.find((method) => method.id === id)?.label ?? tt(id);

  const confirmLabel = isProcessing
    ? t("processing")
    : fullyTendered
      ? t("completeSale")
      : !coversRest
        ? t("addPayment", { method: methodLabel(selectedMethod), amount: fp(applied) })
        : cashSelected
          ? t("acceptCash")
          : t("charge", { amount: fp(applied) });

  // A deposit: something paid, something left, a customer to owe it, a business that takes deposits.
  const paidWithEntry = money(paidSoFar + (entryValid ? applied : 0));
  const leftAfter = money(exactTotal - paidWithEntry);
  const canDeposit = isBalance ? paidWithEntry > 0 && paidWithEntry < exactTotal : settings.allowDeposits && Boolean(customer) && paidWithEntry > 0 && paidWithEntry < exactTotal;
  const depositNeedsCustomer = !isBalance && settings.allowDeposits && !customer && paidWithEntry > 0 && paidWithEntry < exactTotal;
  // A credit sale: the rest on the customer's account, within their limit, by a seat that may.
  // Offered whenever something is left to pay. The amount box starts at the whole rest, which left nothing "after" it:
  // then the account takes the rest before the box (the box's entry is left out of the sale).
  const creditSkipsEntry = leftAfter <= 0;
  const creditRest = creditSkipsEntry ? money(exactTotal - paidSoFar) : leftAfter;
  const creditDecision =
    !isBalance && settings.canSellOnCredit && customer && creditRest > 0 && settings.enabledTenders.includes("credit")
      ? decideCreditSale({ creditLimit: customer.creditLimit ?? 0, due: customer.due ?? 0, isActive: true }, creditRest, currency)
      : null;
  const canCredit = Boolean(creditDecision?.allowed);

  const currencySymbol = fp(0).replace(/[\d\s.,]/g, "") || currency;
  const fieldLabel = "mb-1.5 block text-small font-medium text-muted-foreground";

  const amountField = (id: string, label: string, autoFocus: boolean) => (
    <div>
      <label className={fieldLabel} htmlFor={id}>
        {label}
      </label>
      <div className="relative">
        <span className="pointer-events-none absolute start-3.5 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">{currencySymbol}</span>
        <Input
          id={id}
          type="number"
          min={0}
          step="0.01"
          inputMode="decimal"
          value={amountText}
          onChange={(e) => setAmountText(e.target.value)}
          placeholder={String(remaining)}
          className="h-12 rounded-xl pl-9 pr-4 text-base font-semibold tabular-nums [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
          autoFocus={autoFocus}
        />
      </div>
      {tooMuch ? (
        <p className="mt-1.5 text-xs text-destructive">{t("tooMuch", { amount: fp(remaining) })}</p>
      ) : tooMuchForKind ? (
        <p className="mt-1.5 text-xs text-destructive">{t("tooMuchForKind", { amount: fp(slotMax ?? 0) })}</p>
      ) : blocked ? (
        <p className="mt-1.5 text-xs text-destructive">{blocked}</p>
      ) : null}
    </div>
  );

  const referenceField = (id: string) => (
    <div>
      <label className={fieldLabel} htmlFor={id}>
        {t("referenceOptional")}
      </label>
      <Input id={id} value={reference} onChange={(e) => setReference(e.target.value)} placeholder={t("referencePlaceholder")} className="h-11 rounded-xl text-sm" maxLength={120} />
    </div>
  );

  const selected = methods.find((m) => m.id === selectedMethod);

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-scrim animate-in fade-in duration-200 sm:items-center sm:p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isProcessing) onOpenChange(false);
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={isBalance ? t("balanceTitle") : t("title")}
        className="flex max-h-[92dvh] w-full max-w-2xl flex-col overflow-hidden rounded-t-2xl border bg-background shadow-2xl animate-in slide-in-from-bottom-4 duration-300 sm:max-h-[calc(100dvh-2rem)] sm:rounded-2xl sm:zoom-in-95"
      >
        <div className="flex shrink-0 items-start justify-between gap-3 border-b px-4 py-3.5 sm:px-6 sm:py-4">
          <div className="min-w-0">
            <h2 className="text-base font-semibold tracking-tight">{isBalance ? t("balanceTitle") : t("title")}</h2>
            <p className="mt-0.5 text-xs text-muted-foreground">{t("draftItems", { count: itemCount })}</p>
          </div>
          <Button variant="ghost" size="icon" className="-me-1 h-8 w-8 shrink-0 rounded-full" onClick={() => onOpenChange(false)} disabled={isProcessing} aria-label={t("close")}>
            <X className="h-4 w-4" />
          </Button>
        </div>

        {error ? <p role="alert" className="border-b px-4 py-3 text-small text-status-danger-ink">{error}</p> : null}
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-[240px_1fr]">
            <div className="border-b p-3 sm:border-b-0 sm:border-e sm:p-2">
              <div className="grid grid-cols-1 gap-2 min-[380px]:grid-cols-2 sm:grid-cols-1 sm:gap-1">
                {methods.map((m) => {
                  const active = selectedMethod === m.id;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => choose(m.id)}
                      disabled={isProcessing}
                      aria-pressed={active}
                      className={cn(
                        "flex w-full items-center gap-2.5 rounded-xl border px-2.5 py-2.5 text-start transition-colors sm:border-transparent sm:px-3",
                        // Chosen: the accent's soft fill in its edge; its icon and check in ink inside a round accent ring, readable on any accent (owner, 26 Nov).
                        active ? "border-action bg-action-soft sm:border-action" : "border-border/60 hover:bg-muted/60",
                        isProcessing && "opacity-60",
                      )}
                    >
                      <span className={cn("flex h-8 w-8 shrink-0 items-center justify-center transition-colors", active ? "rounded-full bg-card text-foreground ring-2 ring-action" : "rounded-lg bg-muted text-muted-foreground")}>{m.icon}</span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium leading-tight">{m.label}</span>
                        <span className="mt-0.5 line-clamp-2 text-caption text-muted-foreground">{m.description}</span>
                      </span>
                      {active ? (
                        <span aria-hidden className="hidden size-5 shrink-0 items-center justify-center rounded-full bg-card text-foreground ring-2 ring-action sm:flex">
                          <Check className="size-3.5" />
                        </span>
                      ) : null}
                    </button>
                  );
                })}
                {methods.length === 0 ? <p className="px-2 text-xs text-muted-foreground">{t("noMethods")}</p> : null}
              </div>
            </div>

            <div className="space-y-4 p-4 sm:p-6">
              <div className="space-y-1">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="text-small font-medium text-muted-foreground">{tenders.length > 0 ? t("remaining") : t("totalDue")}</span>
                  <span className="text-2xl font-semibold tabular-nums tracking-tight">{fp(remaining)}</span>
                </div>
                {tenders.length > 0 ? <p className="text-end text-xs text-muted-foreground tabular-nums">{t("ofTotal", { paid: fp(paidSoFar), total: fp(total) })}</p> : null}
                {total !== exactTotal ? <p className="text-end text-xs text-muted-foreground tabular-nums">{t("rounded", { from: fp(exactTotal), to: fp(total) })}</p> : null}
              </div>

              {tenders.length > 0 ? (
                <div className="rounded-xl border">
                  <p className="border-b px-3 py-2 text-small font-medium text-muted-foreground">{t("payments")}</p>
                  <ul className="divide-y">
                    {tenders.map((tender, index) => (
                      <li key={index} className="flex items-center gap-2 px-3 py-2 text-sm">
                        <span className="min-w-0 flex-1 truncate">
                          {methodLabel(tender.kind)}
                          {tender.reference ? <span className="ms-1.5 text-xs text-muted-foreground">{tender.reference}</span> : null}
                        </span>
                        <span className="font-medium tabular-nums">{fp(tender.amount)}</span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon"
                          className="h-7 w-7 rounded-full"
                          aria-label={t("remove")}
                          disabled={isProcessing}
                          onClick={() => {
                            const next = tenders.filter((_, at) => at !== index);
                            setTenders(next);
                            resetEntry(remainingAfterTenders(total, next, currency), selectedMethod, next);
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {discount ? (
                <div className="flex items-center gap-2 rounded-lg border border-action/40 bg-action-soft px-3 py-2 text-xs text-action-ink">
                  <Tag className="h-3.5 w-3.5 shrink-0" />
                  <span>{discount.type === "percent" ? t("discountPercent", { value: discount.value }) : t("discountAmount", { amount: fp(discount.value) })}</span>
                </div>
              ) : null}

              {selected && slot ? (
                <div className="space-y-3">
                  {slot.render({ remaining: slotRemaining, amount: applied, setAmount: (value) => setAmountText(String(money(value))), meta, setMeta, customer, isOffline, fp, currency, setBlocked })}
                  {blocked ? <p className="text-xs text-destructive">{blocked}</p> : null}
                  {balanceRoom !== null ? (
                    <p className={cn("text-xs", tooMuchForKind ? "text-destructive" : "text-muted-foreground")}>{t("balanceNoGiftCards", { amount: fp(balanceRoom) })}</p>
                  ) : null}
                </div>
              ) : selected?.cash ? (
                <>
                  {amountField("pos-cash-given", t("cashGiven"), true)}
                  {quickAmounts.length > 0 ? (
                    <div className="grid grid-cols-[repeat(auto-fit,minmax(8rem,1fr))] gap-2">
                      {quickAmounts.map((amt) => {
                        const isExact = Math.abs(amt - remaining) < 0.005;
                        return (
                          <button
                            key={amt}
                            type="button"
                            onClick={() => setAmountText(String(amt))}
                            className={cn("h-10 min-w-0 whitespace-nowrap rounded-xl border px-2 text-sm font-medium tabular-nums transition-colors", isExact ? "border-action bg-action-soft text-action-ink" : "border-border/60 hover:bg-muted")}
                          >
                            {fp(amt)}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                  <div className="flex items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-3">
                    <span className="text-small font-medium text-muted-foreground">{coversRest ? t("changeDue") : t("stillOwed")}</span>
                    <span className={cn("text-base font-semibold tabular-nums", coversRest ? "text-foreground" : "text-status-warning-ink")}>{fp(coversRest ? change : money(remaining - applied))}</span>
                  </div>
                </>
              ) : selected ? (
                <div className="space-y-3">
                  {amountField(`pos-${selected.id}-amount`, t("amount"), true)}
                  {selected.id === "card" ? (
                    <div className="rounded-xl border border-dashed bg-muted/30 px-4 py-5 text-center">
                      <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-full bg-muted">
                        <Nfc className="h-5 w-5 animate-pulse text-muted-foreground" />
                      </span>
                      <p className="mt-3 text-sm font-medium">{t("readyForTap")}</p>
                      <p className="mt-1 text-xs text-muted-foreground">{t("readyForTapNote")}</p>
                    </div>
                  ) : null}
                  {selected.reference ? referenceField(`pos-${selected.id}-ref`) : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>

        <div className="shrink-0 space-y-2 border-t bg-background px-4 pb-[max(env(safe-area-inset-bottom),1rem)] pt-3 sm:px-6 sm:pb-4">
          <Button onClick={() => void handlePrimary()} disabled={isProcessing || (!fullyTendered && !entryValid)} className="h-12 w-full rounded-xl text-sm font-semibold">
            {isProcessing ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : !coversRest && !fullyTendered ? <Plus className="me-2 h-4 w-4" /> : selected?.id === "card" ? <Nfc className="me-2 h-4 w-4" /> : null}
            {confirmLabel}
          </Button>
          {canDeposit ? (
            <Button type="button" variant="outline" onClick={() => void complete({ deposit: true, onCredit: false })} disabled={isProcessing || (applied > 0 && !entryValid)} className="h-11 w-full rounded-xl text-sm">
              <CalendarClock className="me-2 h-4 w-4" />
              {t(isBalance ? "takePart" : "takeDeposit", { amount: fp(paidWithEntry), due: fp(leftAfter) })}
            </Button>
          ) : depositNeedsCustomer ? (
            <p className="text-center text-xs text-muted-foreground">{t("depositNeedsCustomer")}</p>
          ) : null}
          {canCredit ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => void (creditSkipsEntry ? onComplete(tenders, { deposit: false, onCredit: true }) : complete({ deposit: false, onCredit: true }))}
              disabled={isProcessing || (!creditSkipsEntry && applied > 0 && !entryValid)}
              className="h-11 w-full rounded-xl text-sm"
            >
              <BookUser className="me-2 h-4 w-4" />
              {t("onAccount", { amount: fp(creditRest), available: fp(creditDecision?.available ?? 0) })}
            </Button>
          ) : creditDecision && !creditDecision.allowed && creditDecision.reason === "over_limit" ? (
            <p className="text-center text-xs text-muted-foreground">{t("creditOverLimit", { available: fp(creditDecision.available) })}</p>
          ) : creditDecision && !creditDecision.allowed && creditDecision.reason === "no_credit" ? (
            // On account is on but this customer has no credit limit: say why it is not offered.
            <p className="text-center text-xs text-muted-foreground" data-credit-no-limit="">{tf("pos.pay.setCreditLimit", "Set a credit limit on this customer to sell on account")}</p>
          ) : null}
          {/* BT port wave 4: the rest on an installment contract (the electronics_installments type; online only). */}
          {!isBalance && settings.installments ? <InstallmentTillOffer total={exactTotal} rest={leftAfter} tendered={paidWithEntry} tenders={applied > 0 && entryValid ? [...tenders, entryTender()] : tenders} isProcessing={isProcessing} fp={fp} onComplete={onComplete} /> : null}
        </div>
      </div>
    </div>
  );
}
