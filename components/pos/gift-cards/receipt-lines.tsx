"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Copy } from "@/components/icons/i/copy";
import { Gift } from "@/components/icons/i/gift";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toast-notification";
import { registerReceiptSlot } from "@/components/pos/receipt-slots";
import { registerTillExtension } from "@/components/pos/till-extensions";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { maskGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import type { SaleDetail } from "@/lib/sales/sale-read";

/**
 * Gift cards on the receipt (L1):
 * - a sale that sold cards prints each card's number, CODE (and PIN), value
 *   and expiry — from `giftCardSecrets`, which only the till's answer to the
 *   sale carries (again on a retry by the same cashier, for a while); a
 *   reprint from the server shows the number and the last four only;
 * - when the answer carries `giftCardCodesWithheld` instead, the
 *   sale-complete screen says which cards a manager must show the code of;
 * - a sale paid with a card prints what is left on it (the tender's
 *   settlement).
 * The sale-complete screen shows the codes large, with a copy button, so the
 * cashier can read them out when no receipt prints.
 */

interface MintedCard {
  giftCardId: string;
  number: string;
  code: string;
  pin: string | null;
  amount: number;
  expiresAt: string | null;
}

interface WithheldCard {
  giftCardId: string;
  number: string;
  last4: string;
}

type SaleWithSecrets = SaleDetail & { giftCardSecrets?: MintedCard[]; giftCardCodesWithheld?: WithheldCard[] };

const labels = {
  card: "Gift card",
  code: "Code",
  pin: "PIN",
  validUntil: "Valid until",
  left: "Left on gift card",
  reload: "Gift card reloaded",
};

function secretsOf(sale: SaleDetail | null): MintedCard[] {
  return (sale as SaleWithSecrets | null)?.giftCardSecrets ?? [];
}

function withheldOf(sale: SaleDetail | null): WithheldCard[] {
  return (sale as SaleWithSecrets | null)?.giftCardCodesWithheld ?? [];
}

/** Also mounted beside Print invoice on a sale's page, which prints these lines too. */
export function GiftCardLabels() {
  const tSafe = useFallbackTranslator(useTranslations());
  React.useEffect(() => {
    Object.assign(labels, {
      card: tSafe("giftCards.receipt.card", "Gift card"),
      code: tSafe("giftCards.receipt.code", "Code"),
      pin: tSafe("giftCards.receipt.pin", "PIN"),
      validUntil: tSafe("giftCards.receipt.validUntil", "Valid until"),
      left: tSafe("giftCards.receipt.left", "Left on gift card"),
      reload: tSafe("giftCards.receipt.reload", "Gift card reloaded"),
    });
  }, [tSafe]);
  return null;
}

function MintedCards({ cards, fp }: { cards: MintedCard[]; fp: (amount: number) => string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <div className="space-y-2 text-start">
      {cards.map((card) => (
        <div key={card.giftCardId} className="rounded-xl border border-primary/20 bg-primary/5 px-3 py-2.5">
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="flex items-center gap-1.5">
              <Gift className="h-3.5 w-3.5 text-action-ink" />
              {card.number} · {fp(card.amount)}
            </span>
            {card.expiresAt ? <span>{tSafe("giftCards.receipt.validUntilDate", "Valid until {date}", { date: new Date(card.expiresAt).toLocaleDateString() })}</span> : null}
          </div>
          <div className="mt-1 flex items-center justify-between gap-2">
            <span className="font-mono text-base font-semibold tracking-wider">{card.code}</span>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-7 w-7 rounded-full"
              aria-label={tSafe("giftCards.receipt.copy", "Copy the code")}
              onClick={() => {
                void navigator.clipboard?.writeText(card.code).then(
                  () => toast.success(tSafe("giftCards.receipt.copied", "Code copied")),
                  () => undefined,
                );
              }}
            >
              <Copy className="h-3.5 w-3.5" />
            </Button>
          </div>
          {card.pin ? <p className="mt-0.5 text-xs">{tSafe("giftCards.receipt.pinIs", "PIN {pin}", { pin: card.pin })}</p> : null}
        </div>
      ))}
    </div>
  );
}

/** Cards this sale sold whose codes the till was not given again (its first answer was lost). */
function CodesWithheld({ cards }: { cards: WithheldCard[] }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <p role="status" className="rounded-xl border border-status-warning/40 bg-status-warning/10 px-3 py-2.5 text-start text-xs text-status-warning-ink">
      {tSafe(
        "giftCards.receipt.codesWithheld",
        "The code of {cards} could not be shown again. A manager can open the card in {screen}, use {showCode}, and {newPin} if it has a PIN.",
        {
          cards: cards.map((card) => `${card.number} ${maskGiftCardCode(card.last4)}`).join(", "),
          screen: tSafe("giftCards.list.title", "Gift cards"),
          showCode: tSafe("giftCards.reveal.action", "Show code"),
          newPin: tSafe("giftCards.pin.action", "New PIN"),
        },
      )}
    </p>
  );
}

/** What each card that paid has left, from the tenders' settlements. */
function cardsLeft(sale: SaleDetail | null): Array<{ last4: string; balanceAfter: number }> {
  return (sale?.tenders ?? []).flatMap((tender) => {
    const settlement = tender.method === "gift_card" ? (tender.settlement as { last4?: string; balanceAfter?: number } | undefined) : undefined;
    return settlement && typeof settlement.balanceAfter === "number" ? [{ last4: settlement.last4 ?? "", balanceAfter: settlement.balanceAfter }] : [];
  });
}

function CardsLeft({ cards, fp }: { cards: Array<{ last4: string; balanceAfter: number }>; fp: (amount: number) => string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <div className="space-y-1">
      {cards.map((card, index) => (
        <p key={index} className="flex items-center justify-center gap-1.5 text-sm text-muted-foreground">
          <Gift className="h-4 w-4 text-action-ink" />
          {tSafe("giftCards.receipt.leftOnCard", "{card} has {amount} left", { card: maskGiftCardCode(card.last4), amount: fp(card.balanceAfter) })}
        </p>
      ))}
    </div>
  );
}

registerReceiptSlot({
  name: "gift-cards",
  printedLines: (sale, fp) => {
    if (!sale) return [];
    const lines: Array<{ label: string; value: string }> = [];
    const minted = secretsOf(sale);
    if (minted.length > 0) {
      for (const card of minted) {
        lines.push({ label: `${labels.card} ${card.number}`, value: fp(card.amount) });
        lines.push({ label: labels.code, value: card.code });
        if (card.pin) lines.push({ label: labels.pin, value: card.pin });
        if (card.expiresAt) lines.push({ label: labels.validUntil, value: new Date(card.expiresAt).toLocaleDateString() });
      }
    } else {
      for (const line of sale.lines) {
        for (const card of line.giftCard?.cards ?? []) {
          lines.push({
            label: line.giftCard?.reload ? `${labels.reload} ${card.number}` : `${labels.card} ${card.number} ${maskGiftCardCode(card.last4)}`,
            value: fp(card.amount),
          });
        }
      }
    }
    for (const card of cardsLeft(sale)) {
      lines.push({ label: `${labels.left} ${maskGiftCardCode(card.last4)}`, value: fp(card.balanceAfter) });
    }
    return lines;
  },
  complete: (sale, fp) => {
    const minted = secretsOf(sale);
    const withheld = withheldOf(sale);
    const left = cardsLeft(sale);
    if (minted.length === 0 && withheld.length === 0 && left.length === 0) return null;
    return (
      <>
        {minted.length > 0 ? <MintedCards cards={minted} fp={fp} /> : null}
        {withheld.length > 0 ? <CodesWithheld cards={withheld} /> : null}
        {left.length > 0 ? <CardsLeft cards={left} fp={fp} /> : null}
      </>
    );
  },
});

registerTillExtension({ name: "gift-card-labels", host: GiftCardLabels });
