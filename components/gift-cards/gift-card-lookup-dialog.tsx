"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons/i/loader-2";
import { Search } from "@/components/icons/i/search";
import Link from "@/components/language/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { GiftCardStatusBadge } from "@/components/gift-cards/gift-card-ui";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { ApiClientError, apiClient, describeApiError, refusalMessage } from "@/lib/api/client";
import type { GiftCardTillView } from "@/lib/gift-cards/gift-cards";
import { useCurrencyFormatter } from "@/providers/currency-provider";

/**
 * "Check a code": what a typed or scanned code holds. The code goes up in a
 * POST body (never a URL) and is dropped from state as soon as the answer
 * comes back; the answer names the card by its number, never the code.
 */
export function GiftCardLookupDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const tSafe = useFallbackTranslator(useTranslations());
  const format = useFormatter();
  const [code, setCode] = useState("");
  const [card, setCard] = useState<GiftCardTillView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const fp = useCurrencyFormatter(card?.currency);

  const close = (next: boolean) => {
    if (next) return;
    setCode("");
    setCard(null);
    setProblem(null);
    onOpenChange(false);
  };

  const check = async () => {
    const typed = code.trim();
    if (!typed) return;
    setChecking(true);
    setProblem(null);
    setCard(null);
    try {
      const found = await apiClient.post<GiftCardTillView>("/api/gift-cards/lookup", { code: typed });
      setCard(found);
    } catch (error) {
      if (error instanceof ApiClientError && error.status === 404) {
        setProblem(tSafe("giftCards.lookup.notFound", "No gift card has that code"));
      } else {
        setProblem(refusalMessage(error) ?? describeApiError(error, tSafe("giftCards.lookup.failed", "The code could not be checked")));
      }
    } finally {
      // Whatever the answer, the code does not stay on screen.
      setCode("");
      setChecking(false);
    }
  };

  const day = (iso: string) => format.dateTime(new Date(iso), { dateStyle: "medium" });

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogContent className="grid-cols-1">
        <DialogHeader>
          <DialogTitle>{tSafe("giftCards.lookup.title", "Check a gift card code")}</DialogTitle>
          <DialogDescription>
            {tSafe("giftCards.lookup.hint", "Type or scan the code to see what the card holds. The code is not kept or shown again.")}
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4 py-2">
          <div className="grid gap-1.5">
            <Label htmlFor="gift-card-lookup-code" required>{tSafe("giftCards.lookup.code", "Code")}</Label>
            <Input
              id="gift-card-lookup-code"
              value={code}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              maxLength={60}
              className="font-mono"
              onChange={(event) => setCode(event.target.value)}
            />
          </div>
          {problem ? (
            <p role="alert" className="text-sm text-status-danger-ink">
              {problem}
            </p>
          ) : null}
          {card ? (
            <div className="space-y-2 rounded-lg border p-3 text-sm" data-testid="gift-card-lookup-result">
              <div className="flex items-center justify-between gap-2">
                <Link href={`/gift-cards/${card.id}`} className="font-mono font-medium underline-offset-4 hover:underline">
                  {card.number}
                </Link>
                <GiftCardStatusBadge status={card.status} />
              </div>
              <div className="flex items-baseline justify-between gap-2">
                <span className="text-muted-foreground">{tSafe("giftCards.fields.balance", "Balance")}</span>
                <span className="text-lg font-semibold tabular-nums">{fp(card.balance)}</span>
              </div>
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <span>{tSafe("giftCards.fields.initialValue", "Initial value")}</span>
                <span className="tabular-nums">{fp(card.initialValue)}</span>
              </div>
              <div className="flex justify-between gap-2 text-xs text-muted-foreground">
                <span>{tSafe("giftCards.fields.expires", "Expires")}</span>
                <span>{card.expiresAt ? day(card.expiresAt) : tSafe("giftCards.never", "Never")}</span>
              </div>
            </div>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => close(false)}>
            {tSafe("giftCards.close", "Close")}
          </Button>
          <Button type="button" disabled={checking || !code.trim()} onClick={() => void check()}>
            {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <Search className="h-4 w-4" />}
            {tSafe("giftCards.lookup.check", "Check")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
