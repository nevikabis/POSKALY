"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Gift } from "@/components/icons/i/gift";
import { Loader2 } from "@/components/icons/i/loader-2";
import { ScanLine } from "@/components/icons/i/scan-line";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError } from "@/lib/api/client";
import { maskGiftCardCode, normalizeGiftCardCode } from "@/lib/gift-cards/gift-card-rules";
import type { GiftCardTillView } from "@/lib/gift-cards/gift-cards";
import { cn } from "@/lib/utils";

/**
 * Looking a gift card up by its code at the till (L1): the field a scanner or
 * a cashier types into, the request (a POST: the code never goes in a URL),
 * and the card it found shown by number and last four. Used by the balance
 * check, the redeem panel and the reload tab of the sell dialog.
 */

/** What a till sees of a card it looked up (R12, G12: not the buyer, note or recipient). */
export type GiftCardView = GiftCardTillView;

export function useGiftCardLookup() {
  const tSafe = useFallbackTranslator(useTranslations());
  const [card, setCard] = React.useState<GiftCardView | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  const lookup = React.useCallback(
    async (code: string) => {
      const normalized = normalizeGiftCardCode(code);
      setCard(null);
      setError(null);
      if (normalized.length < 8) {
        setError(tSafe("giftCards.till.codeTooShort", "Type or scan the whole code"));
        return null;
      }
      setLoading(true);
      try {
        const found = await apiClient.post<GiftCardView>("/api/gift-cards/lookup", { code: normalized });
        setCard(found);
        return found;
      } catch (failure) {
        setError(
          failure instanceof ApiClientError && failure.status === 404
            ? tSafe("giftCards.till.notFound", "No gift card has that code")
            : describeApiError(failure, tSafe("giftCards.till.lookupFailed", "The gift card could not be checked")),
        );
        return null;
      } finally {
        setLoading(false);
      }
    },
    [tSafe],
  );

  const reset = React.useCallback(() => {
    setCard(null);
    setError(null);
  }, []);

  return { card, error, loading, lookup, reset };
}

export function GiftCardCodeField({
  id,
  code,
  onCodeChange,
  onSubmit,
  loading,
  autoFocus = true,
}: {
  id: string;
  code: string;
  onCodeChange: (code: string) => void;
  onSubmit: () => void;
  loading: boolean;
  autoFocus?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <div>
      <label className="mb-1.5 block text-small font-medium text-muted-foreground" htmlFor={id}>
        {tSafe("giftCards.till.code", "Gift card code")}
      </label>
      <div className="flex gap-2">
        <div className="relative flex-1">
          <ScanLine className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            id={id}
            value={code}
            onChange={(event) => onCodeChange(event.target.value.toUpperCase())}
            onKeyDown={(event) => {
              // A scanner ends with Enter: check the code, never submit a form.
              if (event.key === "Enter") {
                event.preventDefault();
                onSubmit();
              }
            }}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            className="h-12 rounded-xl ps-9 font-mono text-base tracking-wider"
            placeholder="XXXX-XXXX-XXXX-XXXX"
            autoFocus={autoFocus}
          />
        </div>
        <Button type="button" variant="outline" className="h-12 rounded-xl" onClick={onSubmit} disabled={loading || !code.trim()}>
          {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : tSafe("giftCards.till.check", "Check")}
        </Button>
      </div>
    </div>
  );
}

export function GiftCardSummary({ card, fp, className }: { card: GiftCardView; fp: (amount: number) => string; className?: string }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const status =
    card.status === "active"
      ? null
      : card.status === "redeemed"
        ? tSafe("giftCards.status.redeemed", "Spent")
        : card.status === "void"
          ? tSafe("giftCards.status.void", "Void")
          : card.status === "blocked"
            ? tSafe("giftCards.till.isBlocked", "This gift card is blocked")
            : tSafe("giftCards.status.expired", "Expired");
  return (
    <div className={cn("flex items-center justify-between gap-3 rounded-xl border bg-muted/40 px-4 py-3", className)}>
      <span className="flex min-w-0 items-center gap-2 text-sm">
        <Gift className="h-4 w-4 shrink-0 text-action-ink" />
        <span className="min-w-0">
          <span className="block truncate font-medium">
            {card.number} <span className="font-mono text-muted-foreground">{maskGiftCardCode(card.last4)}</span>
          </span>
          <span className="block text-xs text-muted-foreground">
            {status ?? (card.expiresAt ? tSafe("giftCards.till.validUntil", "Valid until {date}", { date: new Date(card.expiresAt).toLocaleDateString() }) : tSafe("giftCards.till.noExpiry", "Never expires"))}
          </span>
        </span>
      </span>
      <span className={cn("text-base font-semibold tabular-nums", status && "text-muted-foreground line-through")}>{fp(card.balance)}</span>
    </div>
  );
}
