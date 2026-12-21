"use client";

import { useState, type FormEvent } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { ScanBarcode } from "@/components/icons/i/scan-barcode";
import { Search } from "@/components/icons/i/search";
import { Smartphone } from "@/components/icons/i/smartphone";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/toast-notification";
import { EmptyState } from "@/components/common/empty-state";
import { FiltersBar, SearchField } from "@/components/common/filters-bar";
import { FactRow } from "@/components/common/fact-list";
import { IconTile } from "@/components/common/icon-tile";
import { PageHeader } from "@/components/common/page-header";
import { PageShell } from "@/components/common/page-shell";
import { StatusTimeline } from "@/components/patterns/status-timeline";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { useRecentLookups } from "@/hooks/use-recent-lookups";
import { describeApiError } from "@/lib/api/client";
import { formatPartyPhone } from "@/lib/parties/contact";
import { api, native } from "@/lib/api/native";
import { normalizeSerial } from "@/lib/inventory/serial-rules";
import { useDays } from "@/lib/format/use-days";
import { useShopToday } from "@/lib/format/use-shop-today";
import type { SerialUnit, UnitFacts, WarrantyCard } from "@/lib/electronics/electronics-view";
import { UnitConditionPanel } from "@/components/electronics/unit-condition-panel";
import { printSaleWarrantyCards } from "@/lib/electronics/warranty-print";

const STATUS_WORDS: Record<SerialUnit["status"], string> = {
  in_stock: "In stock",
  in_transit: "On a transfer",
  sold: "Sold",
  returned_to_supplier: "Returned to the supplier",
  written_off: "Written off",
  faulty: "Held as faulty",
};

/** A unit's state as a badge: green while it is ours to sell, blue while it moves, grey once it left, amber when held back. */
const STATUS_BADGE: Record<SerialUnit["status"], "success" | "info" | "neutral" | "warning" | "danger"> = {
  in_stock: "success",
  in_transit: "info",
  sold: "neutral",
  returned_to_supplier: "neutral",
  written_off: "neutral",
  faulty: "warning",
};

const STEP_WORDS: Record<string, string> = {
  receipt: "Received",
  sale: "Sold",
  sale_return: "Returned by the customer",
  void: "Sale voided",
  transfer_out: "Sent on a transfer",
  transfer_in: "Arrived on a transfer",
  supplier_return: "Returned to the supplier",
  adjustment: "Stock adjustment",
  count: "Stock count",
  manual: "Recorded",
  trade_in: "Traded in",
  warranty_claim: "Warranty claim",
};

/**
 * BT T1 Electronics (D-769): Inventory → Serial numbers (Settings → Inventory "Serial numbers"). A unit found by its serial
 * or either IMEI, as printed: what it is, where it is now, every step with its document, and once sold the sale, the
 * customer (with every unit they hold) and the warranty today; its warranty cards, reprinted here (each print counted).
 *
 * Posmic POS-107 1D, 1D2: the page as a record (the unit's head, its facts, the history as a timeline), the last five lookups on
 * this device, days as the app writes them.
 *
 * BT T3 Electronics (D-771): in an electronics shop (`devices`), the unit's activation and used grade, recorded here.
 */
export function SerialLookupPage({
  canPrintCards,
  devices = false,
  canRecordActivation = false,
  canGrade = false,
}: {
  canPrintCards: boolean;
  devices?: boolean;
  canRecordActivation?: boolean;
  canGrade?: boolean;
}) {
  const tSafe = useFallbackTranslator(useTranslations());
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [units, setUnits] = useState<SerialUnit[] | null>(null);
  const [cards, setCards] = useState<WarrantyCard[]>([]);
  const [customerUnits, setCustomerUnits] = useState<{ name: string; units: SerialUnit[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<{ message: string; failure: unknown } | null>(null);
  const { recent, remember } = useRecentLookups("posify:serials:recent");
  const days = useDays();
  const today = useShopToday();
  const keep = (facts: UnitFacts) => {
    setUnits((current) => (current ?? []).map((unit) => unit.id === facts.serialId ? { ...unit, activation: facts.activation, grade: facts.grade } : unit));
    void search();
  };

  async function search(event?: FormEvent, asked?: string) {
    event?.preventDefault();
    const q = (asked ?? query).trim();
    if (!q) return;
    setBusy(true);
    setCustomerUnits(null);
    setFailed(null);
    try {
      const found = (await native(api.GET("/api/v1/serials/trace", { params: { query: { q } } }))) as { units: SerialUnit[] };
      setUnits(found.units);
      const listed = canPrintCards ? ((await native(api.GET("/api/v1/warranty/cards", { params: { query: { serial: q } } }))) as { cards: WarrantyCard[] }).cards : [];
      setCards(listed);
      if (found.units.length > 0) remember(q);
    } catch (error) {
      setFailed({ message: describeApiError(error, tSafe("electronics.lookup.failed", "The serial number could not be looked up")), failure: error });
    } finally {
      setBusy(false);
    }
  }

  async function holdings(customerId: string, name: string) {
    try {
      const found = (await native(api.GET("/api/v1/serials/customers/{id}", { params: { path: { id: customerId } } }))) as { units: SerialUnit[] };
      setCustomerUnits({ name, units: found.units });
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.lookup.failed", "The serial number could not be looked up")));
    }
  }

  async function print(saleId: string, cardIds?: string[], serialId?: string) {
    try {
      await printSaleWarrantyCards(saleId, { ...(cardIds ? { cardIds } : {}), serialId, locale });
      await search();
    } catch (error) {
      toast.error(describeApiError(error, tSafe("electronics.cards.failed", "The warranty card was not printed")));
    }
  }

  return (
    <PageShell>
      <PageHeader title={tSafe("electronics.lookup.title", "Serial numbers")} description={tSafe("electronics.lookup.shortDescription", "Where a unit is, who bought it, and its warranty.")} />
      <form onSubmit={(event) => void search(event)}>
        <FiltersBar>
          <SearchField label={tSafe("electronics.lookup.query", "Serial number or IMEI")} value={query} onChange={setQuery} maxLength={80} autoFocus autoComplete="off" className="max-sm:min-w-0 max-sm:flex-1 max-sm:w-auto" data-serial-query="" />
          <Button type="submit" variant="secondary" className="max-sm:h-11 max-sm:shrink-0" disabled={busy || !query.trim()}>
            {tSafe("electronics.lookup.find", "Find")}
          </Button>
        </FiltersBar>
      </form>

      {failed ? (
        <EmptyState kind="error" title={failed.message} failure={failed.failure} onRetry={() => void search()} retryLabel={tSafe("electronics.lookup.retry", "Try again")} />
      ) : units === null ? (
        busy ? (
          <Card aria-busy="true"><CardContent className="space-y-3"><Skeleton className="h-6 w-1/3" /><Skeleton className="h-4 w-full" /><Skeleton className="h-4 w-2/3" /></CardContent></Card>
        ) : (
          <EmptyState
            kind="empty"
            icon={<ScanBarcode />}
            title={tSafe("electronics.lookup.emptyTitle", "Look up a unit")}
            description={tSafe("electronics.lookup.emptyHelp", "Scan or type a serial number or IMEI. It is on the box, under the battery, or in the phone's settings.")}
            primary={
              recent.length > 0 ? (
                <div className="flex flex-wrap items-center justify-center gap-2" data-testid="serials-recent">
                  <span className="text-small text-ink-2">{tSafe("electronics.lookup.recent", "Looked up on this device")}</span>
                  {recent.map((entry) => (
                    <Button key={entry} type="button" variant="secondary" size="sm" className="font-mono" onClick={() => { setQuery(entry); void search(undefined, entry); }}>
                      {entry}
                    </Button>
                  ))}
                </div>
              ) : undefined
            }
          />
        )
      ) : units.length === 0 ? (
        <div data-serial-none="">
          <EmptyState kind="filtered" icon={<Search />} title={tSafe("electronics.lookup.none", "No unit has this serial number or IMEI.")} description={tSafe("electronics.lookup.noneHelp", "Check the digits, or try the other IMEI.")} />
        </div>
      ) : null}

      {(units ?? []).map((unit) => {
        const unitCards = cards.filter((card) => normalizeSerial(card.serial) === normalizeSerial(unit.serial) && card.saleId === unit.sale?.id);
        const customerName = [unit.sale?.customer.name, formatPartyPhone(unit.sale?.customer.phone)].filter(Boolean).join(" · ");
        return (
          <section key={unit.id} className="space-y-4" data-serial-unit={unit.serial}>
            <div className="flex items-center gap-4">
              <IconTile icon={<Smartphone />} size="lg" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <h2 className="min-w-0 break-words text-title-2 text-ink">{unit.name}</h2>
                  <Badge dot variant={STATUS_BADGE[unit.status]}>{tSafe(`electronics.lookup.statuses.${unit.status}`, STATUS_WORDS[unit.status])}</Badge>
                </div>
                <p className="mt-1 truncate font-mono text-body text-ink-2">{[unit.serial, unit.serial2].filter(Boolean).join(" / ")}</p>
              </div>
            </div>

            <Card>
              <CardContent>
                <dl className="grid gap-x-8 md:grid-cols-2">
                  <FactRow label={tSafe("electronics.lookup.branch", "Branch")}>{unit.location?.name}</FactRow>
                  {unit.sale ? (
                    <>
                      <FactRow label={tSafe("electronics.lookup.sale", "Sale")}>
                        <Link href={`/sales/${unit.sale.id}`} className="font-medium text-action-ink underline-offset-4 hover:underline">{unit.sale.number}</Link> · {days.at(unit.sale.soldAt)}
                      </FactRow>
                      <FactRow label={tSafe("electronics.lookup.customer", "Customer")}>
                        {unit.sale.customer.id ? (
                          <Link href={`/customers/${unit.sale.customer.id}`} className="font-medium text-action-ink underline-offset-4 hover:underline">{customerName || tSafe("electronics.lookup.walkIn", "Walk-in customer")}</Link>
                        ) : (
                          customerName || tSafe("electronics.lookup.walkIn", "Walk-in customer")
                        )}
                        {unit.sale.customer.id ? (
                          <Button type="button" variant="link" size="sm" className="ms-2 h-auto p-0" onClick={() => void holdings(unit.sale!.customer.id!, unit.sale!.customer.name ?? "")} data-customer-units="">
                            {tSafe("electronics.lookup.customerUnits", "Their units")}
                          </Button>
                        ) : null}
                      </FactRow>
                      <FactRow label={tSafe("electronics.lookup.warranty", "Warranty")}>
                        {unit.warrantyUntil
                          ? unit.inWarranty
                            ? tSafe("electronics.lookup.inWarranty", "Covered until {day} ({days} days left)", { day: days.day(unit.warrantyUntil), days: unit.daysLeft ?? 0 })
                            : tSafe("electronics.lookup.outOfWarranty", "Ended on {day}", { day: days.day(unit.warrantyUntil) })
                          : tSafe("electronics.lookup.noWarranty", "No warranty")}
                      </FactRow>
                    </>
                  ) : null}
                </dl>
              </CardContent>
            </Card>

            {devices ? <UnitConditionPanel key={`${unit.id}:${unit.activation?.recordedAt ?? ""}:${unit.grade?.gradedAt ?? ""}`} unit={unit} today={today} canRecordActivation={canRecordActivation} canGrade={canGrade} onSaved={keep} /> : null}

            <div data-serial-history="">
              <StatusTimeline
                title={tSafe("electronics.lookup.history", "History")}
                entries={unit.events.map((event, index) => ({
                  id: `e${index}`,
                  at: event.at,
                  atDisplay: event.receiptDay ? days.day(event.receiptDay) : days.at(event.at),
                  kind: "event" as const,
                  text: [tSafe(`electronics.lookup.steps.${event.refType}`, STEP_WORDS[event.refType] ?? event.refType), event.refNumber, event.toLocation ?? event.fromLocation, event.note ? `“${event.note}”` : null].filter(Boolean).join(" · "),
                }))}
              />
            </div>

            {canPrintCards && unit.sale && (unit.warrantyUntil || unitCards.length > 0) ? (
              <Card data-serial-cards="">
                <CardHeader>
                  <CardTitle>{tSafe("electronics.cards.title", "Warranty cards")}</CardTitle>
                </CardHeader>
                <CardContent>
                  {unitCards.length === 0 ? (
                    <Button type="button" variant="secondary" size="sm" onClick={() => void print(unit.sale!.id, undefined, unit.id)}>
                      {tSafe("electronics.cards.issue", "Issue and print the card")}
                    </Button>
                  ) : (
                    <dl>
                      {unitCards.map((card) => (
                        <FactRow key={card.id} label={<span className="font-mono">{card.number}</span>}>
                          <span className="inline-flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                            <span>
                              {days.short(card.purchaseDay)} to {days.short(card.expiresOn)}
                              {card.warrantyFrom ? ` · ${tSafe("electronics.cards.fromActivation", "from activation {day}", { day: days.short(card.warrantyFrom) })}` : ""}
                            </span>
                            <span className="text-ink-3">{tSafe("electronics.cards.printed", "Printed {count} times", { count: card.printCount })}</span>
                            <Button type="button" variant="secondary" size="sm" onClick={() => void print(card.saleId, [card.id])} data-reprint-card={card.number}>
                              {tSafe("electronics.cards.reprint", "Reprint")}
                            </Button>
                          </span>
                        </FactRow>
                      ))}
                    </dl>
                  )}
                </CardContent>
              </Card>
            ) : null}
          </section>
        );
      })}

      {customerUnits ? (
        <Card data-customer-holdings="">
          <CardHeader>
            <CardTitle>{tSafe("electronics.lookup.holdings", "{name}'s units", { name: customerUnits.name })}</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="space-y-1 text-sm">
              {customerUnits.units.map((unit) => (
                <li key={unit.id} className="flex flex-wrap gap-x-3">
                  <span>{unit.name}</span>
                  <span className="font-mono">{unit.serial}</span>
                  {unit.sale ? <span className="text-muted-foreground">{unit.sale.number}</span> : null}
                  {unit.warrantyUntil ? <span className="text-muted-foreground">{days.day(unit.warrantyUntil)}</span> : null}
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </PageShell>
  );
}
