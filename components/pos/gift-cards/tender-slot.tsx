"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Input } from "@/components/ui/input";
import { NumberInput } from "@/components/ui/number-input";
import { registerTenderSlot, type TenderSlotContext } from "@/components/pos/tender-slots";
import { GiftCardCodeField, GiftCardSummary, useGiftCardLookup } from "@/components/pos/gift-cards/gift-card-lookup";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { quantizeToCurrency } from "@/lib/intl/money";

/**
 * The `gift_card` tender's panel in the payment dialog (L1): the code typed
 * or scanned, checked against the server, then how much of the card pays
 * (all of what is left to pay, or less — a card pays in part). The tender
 * carries the code (and the PIN) only to the server, which swaps them for the
 * card's id before the sale is stored; the server checks the balance again
 * inside the sale and spends it with one conditional update.
 */
function GiftCardTenderPanel(context: TenderSlotContext) {
  const tSafe = useFallbackTranslator(useTranslations());
  const { remaining, currency, fp } = context;
  const { card, error, loading, lookup, reset } = useGiftCardLookup();
  const [code, setCode] = React.useState("");
  const [pin, setPin] = React.useState("");
  const [amount, setAmount] = React.useState<number | undefined>(undefined);
  const push = React.useEffectEvent((value: number, meta: Record<string, unknown>, blocked: string | null) => {
    context.setAmount(value);
    context.setMeta(meta);
    context.setBlocked(blocked);
  });

  const check = async () => {
    const found = await lookup(code);
    if (found) setAmount(quantizeToCurrency(Math.min(found.balance, remaining), currency));
  };

  const spendable = card && card.status === "active" && card.balance > 0;
  const value = quantizeToCurrency(amount ?? 0, currency);
  const problem = !card
    ? (error ?? tSafe("giftCards.till.checkFirst", "Check the card first"))
    : card.status === "void"
      ? tSafe("giftCards.till.isVoid", "This gift card was voided")
      : card.status === "blocked"
        ? tSafe("giftCards.till.isBlocked", "This gift card is blocked")
        : card.status === "expired"
        ? tSafe("giftCards.till.isExpired", "This gift card has expired")
        : !spendable
          ? tSafe("giftCards.till.empty", "This gift card has nothing left on it")
          : value > card.balance + 1e-9
            ? tSafe("giftCards.till.overBalance", "This gift card holds {amount}", { amount: fp(card.balance) })
            : card.hasPin && !/^\d{4,8}$/.test(pin)
              ? tSafe("giftCards.till.pinNeeded", "Enter the card's PIN")
              : null;

  React.useEffect(() => {
    push(problem ? 0 : value, !problem && card ? { code, ...(card.hasPin ? { pin } : {}) } : {}, problem);
  }, [problem, value, code, pin, card]);

  return (
    <div className="space-y-3">
      <GiftCardCodeField
        id="pos-gift-card-code"
        code={code}
        onCodeChange={(next) => {
          setCode(next);
          if (card) reset();
        }}
        onSubmit={() => void check()}
        loading={loading}
      />
      {card ? <GiftCardSummary card={card} fp={fp} /> : null}
      {card?.hasPin ? (
        <div>
          <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-gift-card-pin">
            {tSafe("giftCards.till.pin", "PIN")}
          </label>
          <Input
            id="pos-gift-card-pin"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={8}
            value={pin}
            onChange={(event) => setPin(event.target.value.replace(/\D/g, ""))}
            className="h-12 rounded-xl text-base tracking-widest"
          />
        </div>
      ) : null}
      {spendable ? (
        <div>
          <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor="pos-gift-card-amount">
            {tSafe("giftCards.till.amount", "Amount from the card")}
          </label>
          <NumberInput
            id="pos-gift-card-amount"
            value={amount}
            onValueChange={setAmount}
            min={0}
            inputMode="decimal"
            className="h-12 rounded-xl text-base font-semibold tabular-nums"
            placeholder={String(Math.min(card.balance, remaining))}
          />
          {value > 0 && value <= card.balance ? (
            <p className="mt-1.5 text-xs text-muted-foreground">{tSafe("giftCards.till.leaves", "Leaves {amount} on the card", { amount: fp(quantizeToCurrency(card.balance - value, currency)) })}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

registerTenderSlot("gift_card", {
  available: ({ isOffline }) => !isOffline,
  render: (context) => <GiftCardTenderPanel {...context} />,
});
