"use client";

import { useEffect, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import { Button } from "@/components/ui/button";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { toast } from "@/components/ui/toast-notification";
import { formatCalendarDay } from "@/lib/dates/calendar-day";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { describeApiError } from "@/lib/api/client";
import { api, native } from "@/lib/api/native";
import { printSaleWarrantyCards } from "@/lib/electronics/warranty-print";

export interface SaleWarrantyCardRow {
  id: string;
  number: string;
  itemName: string;
  serial: string | null;
  purchaseDay: string;
  expiresOn: string;
  state: "active" | "returned" | "void";
  printCount: number;
}

/** The cards a reprint offers: the ones still standing (a returned or voided card is listed, not printed). */
export function reprintableCards(cards: readonly SaleWarrantyCardRow[]): string[] {
  return cards.filter((card) => card.state === "active").map((card) => card.id);
}

export function SaleWarrantyCardsCard({ saleId, eligibleUnits = [] }: {
  saleId: string;
  eligibleUnits?: Array<{ id: string; name: string; serial: string; serial2: string | null }>;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [cards, setCards] = useState<SaleWarrantyCardRow[]>([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let live = true;
    native(api.GET("/api/v1/warranty/cards", { params: { query: { saleId } } }))
      .then((result) => live && setCards(result.cards as SaleWarrantyCardRow[]))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [saleId]);
  const missing = eligibleUnits.filter((unit) => !cards.some((card) => normalizeSerial(card.serial) === normalizeSerial(unit.serial)));
  if (cards.length === 0 && missing.length === 0) return null;
  const printable = reprintableCards(cards);

  const print = async (serialId?: string) => {
    setBusy(true);
    try {
      await printSaleWarrantyCards(saleId, { ...(serialId ? { serialId } : { cardIds: printable }), locale });
      const result = await native(api.GET("/api/v1/warranty/cards", { params: { query: { saleId } } }));
      setCards(result.cards as SaleWarrantyCardRow[]);
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.cards.printFailed", "Could not print the warranty cards")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card data-sale-warranty-cards={cards.length}>
      <CardHeader>
        <CardTitle>{tSafe("electronics.saleCards.title", "Warranty cards")}</CardTitle>
        {printable.length ? (
          <CardAction>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void print()} data-reprint-warranty-cards="">
              {tSafe("electronics.saleCards.reprint", "Reprint")}
            </Button>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent>
        <ul className="divide-y text-sm">
          {missing.map((unit) => (
            <li key={unit.id} className="flex flex-wrap items-center gap-2 py-2">
              <span>{unit.name}</span>
              <bdi className="font-mono text-xs">{[unit.serial, unit.serial2].filter(Boolean).join(" / ")}</bdi>
              <Button type="button" size="sm" variant="outline" className="ms-auto" disabled={busy} onClick={() => void print(unit.id)}>
                {tSafe("electronics.cards.issue", "Issue and print the card")}
              </Button>
            </li>
          ))}
          {cards.map((card) => (
            <li key={card.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
              <span className="font-mono text-xs">{card.number}</span>
              <span>{card.itemName}</span>
              {card.serial ? <span className="font-mono text-xs text-muted-foreground">{card.serial}</span> : null}
              <span className="ms-auto text-xs text-muted-foreground">
                {tSafe("electronics.saleCards.until", "{from} to {until}", { from: formatCalendarDay(card.purchaseDay, locale), until: formatCalendarDay(card.expiresOn, locale) })}
              </span>
              {card.state !== "active" ? (
                <span className="rounded bg-muted px-1.5 py-0.5 text-xs">{card.state === "returned" ? tSafe("electronics.saleCards.returned", "Returned") : tSafe("electronics.saleCards.void", "Void")}</span>
              ) : null}
              <span className="text-xs text-muted-foreground">{tSafe("electronics.saleCards.prints", "Printed {count}×", { count: card.printCount })}</span>
            </li>
          ))}
        </ul>
      </CardContent>
    </Card>
  );
}
