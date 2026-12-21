"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Gift } from "@/components/icons/i/gift";
import { Loader2 } from "@/components/icons/i/loader-2";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { GiftCardCodeField, GiftCardSummary, useGiftCardLookup } from "@/components/pos/gift-cards/gift-card-lookup";
import { registerProductKindHandler, registerTillExtension, type ProductKindHandlerArgs, type TillExtensionContext } from "@/components/pos/till-extensions";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { toast } from "@/components/ui/toast-notification";
import { apiClient } from "@/lib/api/client";
import { giftCardAmountProblem, MAX_GIFT_CARDS_PER_SALE } from "@/lib/gift-cards/gift-card-rules";
import { quantizeToCurrency } from "@/lib/intl/money";
import { cn } from "@/lib/utils";

/**
 * Selling and checking gift cards at the till (L1, PLAN §4.3-ক).
 *
 * - A product of kind `gift_card` tapped in the grid opens the sell dialog
 *   instead of going straight into the cart: a new card (an amount, how many,
 *   an email for the code) or a reload of a card looked up by its code. The
 *   line it adds is sold at that amount, never discounted or taxed; the
 *   server mints the card when the sale commits and the receipt prints its
 *   code once.
 *   With selling off in Settings → Gift cards (R4) the dialog does not open:
 *   the cashier is told so.
 * - The cart's toolbar gets a "Gift card" button: a balance check, there
 *   while the till takes cards as payment.
 * - Online only: offline both say so and add nothing.
 */

interface TillGiftCardSettings {
  /** Cards are sold and reloaded. */
  enabled: boolean;
  /** Cards are taken as payment (R4); the till's enabledTenders already leaves Gift card out when not. */
  acceptRedemption: boolean;
  minValue: number;
  maxValue: number;
  pinRequired: boolean;
  currency: string;
}

// The sell dialog is opened by the grid's handler and rendered by the till's host.
let pending: ProductKindHandlerArgs | null = null;
const listeners = new Set<() => void>();
function setPending(next: ProductKindHandlerArgs | null) {
  pending = next;
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const getPending = () => pending;
const getServerPending = () => null;

registerProductKindHandler("gift_card", (args) => setPending(args));

function useTillGiftCardSettings(open: boolean) {
  const [settings, setSettings] = React.useState<TillGiftCardSettings | null>(null);
  React.useEffect(() => {
    if (!open || settings) return;
    let cancelled = false;
    apiClient
      .get<TillGiftCardSettings>("/api/gift-cards/till")
      .then((data) => {
        if (!cancelled) setSettings(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, settings]);
  return settings;
}

const QUICK_AMOUNTS = [10, 25, 50, 100, 200, 500, 1000, 2000, 5000];

function GiftCardSellHost({ settings: till, isOffline, fp, currency }: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const pendingRequest = React.useSyncExternalStore(subscribe, getPending, getServerPending);
  // R4: selling off opens no Sell dialog (a page cached before R4 has no flag: the dialog checks).
  const sellingOff = till.sellGiftCards === false;
  const request = sellingOff ? null : pendingRequest;
  const open = request !== null;
  React.useEffect(() => {
    if (!pendingRequest || !sellingOff) return;
    toast.error(tSafe("giftCards.till.disabled", "Selling gift cards is switched off in Settings → Gift cards"));
    setPending(null);
  }, [pendingRequest, sellingOff, tSafe]);
  const settings = useTillGiftCardSettings(open);
  const [mode, setMode] = React.useState<"new" | "reload">("new");
  const [amount, setAmount] = React.useState<number | undefined>(undefined);
  const [quantity, setQuantity] = React.useState<number | undefined>(1);
  const [email, setEmail] = React.useState("");
  const [code, setCode] = React.useState("");
  const { card, error, loading, lookup, reset } = useGiftCardLookup();

  // Each opening starts clean, on a new card at the product's suggested amount.
  React.useEffect(() => {
    if (!request) return;
    setMode("new");
    setAmount(request.product.price > 0 ? request.product.price : undefined);
    setQuantity(1);
    setEmail("");
    setCode("");
    reset();
  }, [request, reset]);

  if (!request) return null;
  const close = () => setPending(null);
  const value = quantizeToCurrency(amount ?? 0, currency);
  const count = Math.max(1, Math.floor(quantity ?? 1));
  const emailValid = !email.trim() || /^\S+@\S+\.\S+$/.test(email.trim());
  const reloadable = card && (card.status === "active" || card.status === "redeemed");

  let problem: string | null = null;
  if (isOffline) problem = tSafe("giftCards.till.offline", "Gift cards are sold online only");
  else if (!settings) problem = null;
  else if (!settings.enabled) problem = tSafe("giftCards.till.disabled", "Selling gift cards is switched off in Settings → Gift cards");
  else if (mode === "reload" && !card) problem = error ?? tSafe("giftCards.till.checkFirst", "Check the card first");
  else if (mode === "reload" && !reloadable) {
    problem =
      card?.status === "void"
        ? tSafe("giftCards.till.isVoid", "This gift card was voided")
        : card?.status === "blocked"
          ? tSafe("giftCards.till.isBlocked", "This gift card is blocked")
          : tSafe("giftCards.till.isExpired", "This gift card has expired");
  }
  else if (value > 0) {
    const amountProblem = giftCardAmountProblem(value, settings, currency, { balance: mode === "reload" ? card?.balance : undefined });
    if (amountProblem) {
      problem =
        value < settings.minValue
          ? tSafe("giftCards.till.belowMin", "A gift card is sold for at least {amount}", { amount: fp(settings.minValue) })
          : tSafe("giftCards.till.overMax", "A gift card holds at most {amount}", { amount: fp(settings.maxValue) });
    }
  }
  if (!problem && !emailValid) problem = tSafe("giftCards.till.emailInvalid", "Enter a valid email address, or leave it empty");
  const ready = Boolean(settings) && !problem && value > 0 && (mode === "new" || Boolean(reloadable));

  const add = () => {
    if (!ready) return;
    const { product, variant, addLine } = request;
    const reloadCard = mode === "reload" && card ? card : null;
    addLine({
      id: `${product._id}-gc-${crypto.randomUUID()}`,
      productId: product._id,
      ...(variant ? { variantId: variant._id } : {}),
      kind: "gift_card",
      name: product.name,
      variantName: reloadCard ? tSafe("giftCards.till.reloadLine", "Reload {number}", { number: reloadCard.number }) : email.trim() || undefined,
      sku: variant?.sku || product.sku,
      price: value,
      listPrice: value,
      quantity: reloadCard ? 1 : count,
      unit: product.unit,
      image: variant?.image || product.images?.[0],
      maxStock: reloadCard ? 1 : MAX_GIFT_CARDS_PER_SALE,
      taxGroupId: null,
      chargeTax: false,
      giftCard: reloadCard
        ? { reloadCardId: reloadCard.id, reloadLabel: reloadCard.number }
        : email.trim()
          ? { recipientEmail: email.trim() }
          : {},
    });
    close();
  };

  const quick = settings ? QUICK_AMOUNTS.filter((option) => option >= settings.minValue && option <= settings.maxValue).slice(0, 4) : [];

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent className="max-h-[92dvh] overflow-y-auto sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Gift className="h-5 w-5 text-primary" />
            {tSafe("giftCards.till.sellTitle", "Sell a gift card")}
          </DialogTitle>
          <DialogDescription>{tSafe("giftCards.till.sellDescription", "Sold at its value: no tax, no discount, no points. The code prints on the receipt.")}</DialogDescription>
        </DialogHeader>

        {isOffline ? (
          <p className="flex items-center gap-2 rounded-xl border border-amber-500/30 bg-amber-50 px-3 py-2 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">
            <WifiOff className="h-4 w-4 shrink-0" />
            {tSafe("giftCards.till.offline", "Gift cards are sold online only")}
          </p>
        ) : null}

        <div className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
          {(["new", "reload"] as const).map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={mode === option}
              onClick={() => {
                setMode(option);
                reset();
              }}
              className={cn("h-9 rounded-lg text-sm font-medium transition-colors", mode === option ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
            >
              {option === "new" ? tSafe("giftCards.till.newCard", "New card") : tSafe("giftCards.till.reloadCard", "Reload a card")}
            </button>
          ))}
        </div>

        {mode === "reload" ? (
          <div className="space-y-3">
            <GiftCardCodeField id="pos-gift-reload-code" code={code} onCodeChange={(next) => { setCode(next); if (card) reset(); }} onSubmit={() => void lookup(code)} loading={loading} />
            {card ? <GiftCardSummary card={card} fp={fp} /> : error ? <p className="text-xs text-destructive">{error}</p> : null}
          </div>
        ) : null}

        <div className="space-y-3">
          <div>
            <label className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-muted-foreground" htmlFor="pos-gift-amount">
              {mode === "reload" ? tSafe("giftCards.till.reloadAmount", "Amount to add") : tSafe("giftCards.till.cardAmount", "Amount on the card")}
            </label>
            <NumberInput id="pos-gift-amount" value={amount} onValueChange={setAmount} min={0} inputMode="decimal" className="h-12 rounded-xl text-base font-semibold tabular-nums" autoFocus={mode === "new"} />
            {quick.length > 0 ? (
              <div className="mt-2 grid grid-cols-4 gap-2">
                {quick.map((option) => (
                  <button key={option} type="button" onClick={() => setAmount(option)} className={cn("h-9 rounded-xl border text-sm font-medium tabular-nums", value === option ? "border-primary/40 bg-primary/5 text-primary" : "border-border/60 hover:bg-muted")}>
                    {fp(option)}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {mode === "new" ? (
            <div className="grid grid-cols-[96px_1fr] gap-3">
              <div>
                <label className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-muted-foreground" htmlFor="pos-gift-qty">
                  {tSafe("giftCards.till.quantity", "Cards")}
                </label>
                <NumberInput id="pos-gift-qty" value={quantity} onValueChange={setQuantity} min={1} max={MAX_GIFT_CARDS_PER_SALE} inputMode="numeric" className="h-11 rounded-xl tabular-nums" />
              </div>
              <div>
                <label className="mb-1.5 block text-xs font-medium uppercase tracking-wide text-muted-foreground" htmlFor="pos-gift-email">
                  {tSafe("giftCards.till.email", "Email the code (optional)")}
                </label>
                <Input id="pos-gift-email" type="email" value={email} onChange={(event) => setEmail(event.target.value)} className="h-11 rounded-xl" maxLength={320} autoComplete="off" />
              </div>
            </div>
          ) : null}
          {settings?.pinRequired && mode === "new" ? <p className="text-xs text-muted-foreground">{tSafe("giftCards.till.pinNote", "Each card gets a PIN, printed with its code.")}</p> : null}
          {problem && (value > 0 || mode === "reload" || isOffline) ? <p className="text-xs text-destructive">{problem}</p> : null}
        </div>

        <DialogFooter className="gap-2 sm:gap-2">
          <Button type="button" variant="outline" onClick={close}>
            {tSafe("common.cancel", "Cancel")}
          </Button>
          <Button type="button" onClick={add} disabled={!ready}>
            {!settings && !isOffline ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
            {mode === "new" && count > 1
              ? tSafe("giftCards.till.addCards", "Add {count} cards · {amount}", { count, amount: fp(quantizeToCurrency(value * count, currency)) })
              : tSafe("giftCards.till.addCard", "Add to sale · {amount}", { amount: fp(value) })}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function GiftCardBalanceButton({ settings, isOffline, fp }: TillExtensionContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const [open, setOpen] = React.useState(false);
  const [code, setCode] = React.useState("");
  const { card, error, loading, lookup, reset } = useGiftCardLookup();
  if (!settings.enabledTenders.includes("gift_card")) return null;
  const close = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setCode("");
      reset();
    }
  };
  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        disabled={isOffline}
        className="h-8 w-8 shrink-0 rounded-full border-border/60 p-0 text-muted-foreground"
        title={tSafe("giftCards.till.balanceTitle", "Gift card balance")}
        aria-label={tSafe("giftCards.till.balanceTitle", "Gift card balance")}
      >
        <Gift className="h-3.5 w-3.5" />
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{tSafe("giftCards.till.balanceTitle", "Gift card balance")}</DialogTitle>
            <DialogDescription>{tSafe("giftCards.till.balanceDescription", "Type or scan the code. The balance shows here; the code is not kept.")}</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <GiftCardCodeField id="pos-gift-balance-code" code={code} onCodeChange={(next) => { setCode(next); if (card) reset(); }} onSubmit={() => void lookup(code)} loading={loading} />
            {card ? <GiftCardSummary card={card} fp={fp} /> : error ? <p className="text-sm text-destructive">{error}</p> : null}
            {card?.hasPin ? <p className="text-xs text-muted-foreground">{tSafe("giftCards.till.hasPin", "Paying with this card asks for its PIN.")}</p> : null}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => close(false)}>
              {tSafe("common.close", "Close")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

registerTillExtension({ name: "gift-cards", toolbar: GiftCardBalanceButton, host: GiftCardSellHost });
