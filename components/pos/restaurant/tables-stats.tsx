"use client";

import { useState, type ReactNode } from "react";
import { Armchair } from "@/components/icons/i/armchair";
import { BellRing } from "@/components/icons/i/bell-ring";
import { NotebookPen } from "@/components/icons/i/notebook-pen";
import { Receipt } from "@/components/icons/i/receipt";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import type { AttentionRow } from "@/lib/pos/restaurant/floor-attention";
import type { FloorStats } from "@/lib/pos/restaurant/floor-summary";
import { openFor } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";
import { AttentionRowView, type AttentionRowHandlers } from "./attention-band";
import { useMedia } from "./table-card";

export interface TablesStatsProps {
  stats: FloorStats;
  /** What waits for a person (calls, QR orders, food ready, paid online), oldest first. */
  rows: readonly AttentionRow[];
  now: number;
  formatPrice: (amount: number) => string;
  /** D-545: the open bills' money only for roles that see sales totals. */
  seeTotals: boolean;
  handlers: AttentionRowHandlers;
  /** "Not sent": sets (or, when it is already set, clears) the Not sent yet chip filter. */
  notSentFilter: { on: boolean; toggle: () => void };
}

const CELL = "flex h-full min-w-0 shrink-0 items-center gap-1.5 px-3 text-body";
const DIVIDER = <span aria-hidden className="h-6 w-px shrink-0 bg-border" />;

/**
 * TABLES-VIEW-2 §4.2: the floor's four figures as one hairline strip in the till's top row (it replaces the four stat cards):
 * Needs you (a danger pill with the count and the longest wait; its popover lists the requests, oldest first, with their buttons),
 * Not sent (sets the Not sent yet filter), Occupied, and Open bills (the money for a role that sees totals, else the count).
 * From 1280 each cell has its label; from 768 to 1279 an icon and a value (the label in the title and the name); under 768 only
 * Needs you and Occupied, and Occupied becomes a button whose sheet lists all four. Rendered last in the row by `TablesTopBar`.
 * QA round 2 (the phone bar): under 768 Needs you keeps its place (a red pill: something waits for a person) and Occupied is a tool of its
 * own that the row may fold into More ("Occupied · 5/10") when there is no room for it beside the ⋯ button; a sheet held in this
 * component's state, not a popover on the button, so the More row's click on the hidden button still opens it.
 */
export function TablesStats({ stats, rows, now, formatPrice, seeTotals, handlers, notSentFilter }: TablesStatsProps) {
  const t = useTranslations("restaurant.till.rt");
  const wide = useMedia("(min-width: 1280px)", true);
  const mid = useMedia("(min-width: 768px)", true);
  const [asking, setAsking] = useState(false);
  const [more, setMore] = useState(false);

  const minutes = openFor;
  const waiting = rows.length;
  const longest = rows.reduce<number | null>((oldest, row) => {
    const since = Date.parse(row.since);
    if (!Number.isFinite(since)) return oldest;
    const age = Math.max(0, Math.floor((now - since) / 60_000));
    return oldest === null || age > oldest ? age : oldest;
  }, null);
  const money = seeTotals ? formatPrice(stats.openTotal) : String(stats.openBills);
  const moneyWord = seeTotals ? t("strip.open") : t("strip.openBills");
  const moneyTitle = seeTotals ? `${money} ${moneyWord}` : t("strip.openBillsTitle", { count: stats.openBills });
  const occupiedTitle = t("strip.occupiedTitle", { busy: stats.occupied, total: stats.tables });
  const notSentTitle = t("strip.notSentTitle", { count: stats.notSent.count });
  const waitingTitle = t("strip.waitingTitle", { count: waiting });

  /** A value and its word: shown from 1280, else for the screen reader after the value, so a button's name always starts with what is on it (WCAG 2.5.3). */
  const body = (icon: ReactNode, value: ReactNode, word: string, valueClass = "") => (
    <>
      <span aria-hidden className="inline-flex shrink-0 text-ink-2 [&_svg]:size-4">
        {icon}
      </span>
      <span className={cn("font-semibold tabular-nums", valueClass)}>{value}</span>
      <span className={wide ? "text-small text-ink-2" : "sr-only"}>{word}</span>
    </>
  );

  // Rows that act (Accept, Mark served) keep the popover open; one that leads somewhere closes it.
  const closing: AttentionRowHandlers = {
    ...handlers,
    onSelectTable: (tableId) => {
      setAsking(false);
      handlers.onSelectTable(tableId);
    },
    onOpenTab: (tabId, intent) => {
      setAsking(false);
      handlers.onOpenTab(tabId, intent);
    },
  };

  const needsYou =
    waiting > 0 ? (
      <Popover open={asking} onOpenChange={setAsking}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant={null}
            size={null}
            className={cn(
              mid ? CELL : "inline-flex h-12 min-w-12 shrink-0 items-center justify-center gap-1.5 rounded-full bg-destructive px-3 text-small font-bold text-destructive-foreground",
              "gap-1.5 whitespace-nowrap rounded-full font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
            )}
            title={waitingTitle}
            data-rt-stat="needsYou"
            data-pos-tool-keep=""
          >
            <span className={cn("inline-flex items-center gap-1.5 text-small font-bold [&_svg]:size-4", mid && "h-8 rounded-full bg-destructive px-3 text-destructive-foreground")}>
              <BellRing aria-hidden />
              <span className="tabular-nums">{wide ? t("strip.waitingCount", { count: waiting }) : waiting}</span>
              {wide ? null : <span className="sr-only">{t("strip.waiting")}</span>}
              {wide && longest !== null ? <span className="font-semibold">· {minutes(longest)}</span> : null}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="end" className="max-h-[60dvh] w-[min(26rem,calc(100vw-2rem))] overflow-y-auto rounded-panel bg-popover p-3 shadow-e2" aria-label={t("strip.needsYou")} data-rt-attention="">
          <ul aria-live="polite" className="space-y-2">
            {rows.map((row) => (
              <AttentionRowView key={row.key} row={row} now={now} handlers={closing} compact />
            ))}
          </ul>
        </PopoverContent>
      </Popover>
    ) : (
      <span className={CELL} title={t("strip.nothingWaiting")} data-rt-stat="needsYou" data-pos-tool-keep="">
        {body(<BellRing />, 0, t("strip.waiting"), "text-ink-2")}
      </span>
    );

  const notSent = (
    <Button
      type="button"
      variant={null}
      size={null}
      aria-pressed={notSentFilter.on}
      disabled={stats.notSent.count === 0 && !notSentFilter.on}
      onClick={notSentFilter.toggle}
      className={cn(CELL, "whitespace-nowrap rounded-none font-normal outline-none hover:bg-subtle focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset", notSentFilter.on ? "bg-subtle" : "")}
      title={notSentTitle}
      data-rt-stat="notSent"
    >
      {body(<NotebookPen />, stats.notSent.count, t("strip.notSent"), stats.notSent.count > 0 ? "text-table-ordering-ink" : "text-ink-2")}
    </Button>
  );
  const occupied = (
    <span className={CELL} title={occupiedTitle} data-rt-stat="occupied">
      {body(<Armchair />, `${stats.occupied}/${stats.tables}`, t("strip.occupied"))}
    </span>
  );
  const openBills = (
    <span className={CELL} title={moneyTitle} data-rt-stat="openBills">
      {body(<Receipt />, money, moneyWord)}
    </span>
  );

  const shell = "ms-auto inline-flex h-12 shrink-0 items-center rounded-xl border border-border bg-popover";
  if (!mid) {
    // Under 768: Needs you (a red pill, only while something waits) and Occupied; Occupied is a button, its sheet the four figures.
    return (
      <>
        {waiting > 0 ? needsYou : null}
        <Button
          type="button"
          variant={null}
          size={null}
          className={cn(shell, "ms-0 whitespace-nowrap font-normal outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background", CELL)}
          title={occupiedTitle}
          aria-haspopup="dialog"
          aria-expanded={more}
          onClick={() => setMore(true)}
          data-rt-stat="occupied"
          data-pos-tool-label={t("summary.occupied")}
        >
          <span aria-hidden className="inline-flex shrink-0 text-ink-2 [&_svg]:size-4">
            <Armchair />
          </span>
          <span className="font-semibold tabular-nums" data-pos-tool-count="">{`${stats.occupied}/${stats.tables}`}</span>
          {/* The word follows the value, so the button's name starts with what is on it (WCAG 2.5.3). */}
          <span className="sr-only">{t("strip.occupied")}</span>
        </Button>
        <Sheet open={more} onOpenChange={setMore}>
          <SheetContent side="bottom" showCloseButton aria-describedby={undefined} className="max-h-[85dvh] gap-0 overflow-y-auto rounded-t-sheet p-0" data-rt-strip-list="">
            <SheetTitle className="px-5 pt-5 pb-2 text-title-3 text-foreground">{t("strip.label")}</SheetTitle>
            <ul className="space-y-1 px-3 pb-4 text-body">
              <li className="flex h-11 items-center px-2">{occupiedTitle}</li>
              <li className="flex h-11 items-center px-2">{notSentTitle}</li>
              <li className="flex h-11 items-center px-2">{moneyTitle}</li>
              <li className="flex h-11 items-center px-2">{waitingTitle}</li>
            </ul>
          </SheetContent>
        </Sheet>
      </>
    );
  }
  return (
    <div role="group" aria-label={t("strip.label")} className={shell} data-rt-strip="" data-pos-tool-keep="">
      {needsYou}
      {DIVIDER}
      {notSent}
      {DIVIDER}
      {occupied}
      {DIVIDER}
      {openBills}
    </div>
  );
}
