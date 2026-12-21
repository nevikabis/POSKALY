"use client";

import { useState, type ReactNode } from "react";
import { ArrowRight } from "@/components/icons/i/arrow-right";
import { Banknote } from "@/components/icons/i/banknote";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { MoveRight } from "@/components/icons/i/move-right";
import { Printer } from "@/components/icons/i/printer";
import { Split } from "@/components/icons/i/split";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { OrderStageTrack } from "@/components/restaurant/order-stage-track";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet";
import type { AttentionRow } from "@/lib/pos/restaurant/floor-attention";
import { itemStatesOfSummary } from "@/lib/pos/restaurant/item-states";
import { orderStageOf } from "@/lib/pos/restaurant/order-stage";
import { panelMainOf, type OpenTabTarget, type PanelMain, type TabIntent } from "@/lib/pos/restaurant/table-actions";
import { minutesOpen, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import { TABLE_STATE_CLASSES, statusOf } from "@/lib/status-registry";
import { cn } from "@/lib/utils";
import { ACTION_TILE } from "./new-order-tiles";
import { AttentionRowView, type AttentionRowHandlers } from "./attention-band";
import { ItemStateBar } from "./item-state-bar";
import { useMedia, useTableWords, type TableFacts } from "./table-card";

export interface TablePanelProps {
  facts: TableFacts;
  now: number;
  formatPrice: (amount: number) => string;
  /** Plan feature `kitchenDisplay`: ready food may be marked served from here. */
  can: { serve: boolean };
  /** The attention rows of this table (food ready; a guest's calls and QR orders join with Wave Q). */
  attention: readonly AttentionRow[];
  handlers: AttentionRowHandlers;
  /** The id a floor write is busy with (`useFloorActions`). */
  busy: string | null;
  onClose: () => void;
  onOpenTab: (tabId: string, intent: TabIntent) => void;
  onClearTable: (table: { id: string; name: string }) => void;
  onPrintBill: (tabId: string) => void;
  onServe: (tabId: string) => void;
  /** TOUCH: a free table's panel starts its order. */
  onStartOrder?: (target: OpenTabTarget) => void;
  /** W5-T1: the panel's actions the till offers; one set false is not drawn (absent: all of them). */
  offers?: PanelOffers;
}

/** The actions a till may leave out of the panel: merging orders, reprinting the kitchen slips, printing the bill. */
export interface PanelOffers {
  merge?: boolean;
  slips?: boolean;
  printBill?: boolean;
}

const MAIN_WORD: Record<Exclude<PanelMain, null>, string> = {
  addItems: "panel.addItems",
  reviewAndSend: "panel.reviewAndSend",
  markServed: "panel.markServed",
  markCleared: "panel.markCleared",
};

/**
 * D4.7, TABLES-VIEW-2 §4.5: the chosen table's panel. From 1024 a card in the side column (the screen places it); under it a kit
 * `Sheet` from the bottom, its content at most 560 wide. Top to bottom, 436 px at the fullest, so the column never scrolls from a
 * 650 px viewport up: a head in the state's own fill (the state's icon and word, the name, the tab picker when there are two or
 * more, ⋯ and ✕, then Guests | Time | Total and the order's five-step track); one line of where the items stand (or the booking
 * or the block); the most urgent request, with "+N" for the rest; the one main button (D-1); and four quick actions in one row
 * (Pay, Print bill, Move table, Split bill). ⋯ keeps Merge, Kitchen slips and Cancel order; items are counts, never a list, so a
 * 30-item tab is as tall as a 3-item one.
 */
export function TablePanel(props: TablePanelProps) {
  const docked = useMedia("(min-width: 1024px)", true);
  const key = props.facts.table.id;
  if (docked) {
    return (
      <section className="shrink-0 overflow-hidden rounded-panel bg-card shadow-card" aria-label={props.facts.table.name} data-rt-panel={props.facts.tabs[0]?.id ?? props.facts.table.id}>
        <PanelBody key={key} {...props} sheet={false} />
      </section>
    );
  }
  return (
    <Sheet open onOpenChange={(open) => !open && props.onClose()}>
      <SheetContent
        side="bottom"
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-h-[85dvh] gap-0 overflow-y-auto rounded-t-sheet p-0 duration-(--motion-slow) ease-drawer motion-reduce:transition-none motion-reduce:animate-none"
        data-rt-panel={props.facts.tabs[0]?.id ?? props.facts.table.id}
      >
        <div className="mx-auto w-full max-w-[560px]">
          <PanelBody key={key} {...props} sheet />
        </div>
      </SheetContent>
    </Sheet>
  );
}

/** The side column's first card while no table is chosen: what to tap (TABLES-VIEW-2 §4.5, no legend: the chips are the legend). */
export function TablePanelEmpty() {
  const t = useTranslations("restaurant.till.rt");
  return (
    <section className="shrink-0 space-y-1 rounded-panel bg-card p-5 shadow-card" aria-labelledby="rt-panel-empty-title" data-rt-panel-empty="">
      <h2 id="rt-panel-empty-title" className="text-title-2 text-foreground">
        {t("panel.noneTitle")}
      </h2>
      <p className="text-small text-ink-2">{t("panel.noneText")}</p>
    </section>
  );
}

function PanelBody({ facts, now, formatPrice, can, attention, handlers, busy, onClose, onOpenTab, onClearTable, onPrintBill, onServe, onStartOrder, offers, sheet }: TablePanelProps & { sheet: boolean }) {
  const offersMerge = offers?.merge !== false;
  const offersSlips = offers?.slips !== false;
  const offersBill = offers?.printBill !== false;
  const t = useTranslations("restaurant.till.rt");
  const words = useTableWords(formatPrice);
  const [pickedTab, setPickedTab] = useState<string | null>(null);
  const [rest, setRest] = useState(false);
  const tab: TabSummary | undefined = facts.tabs.find((each) => each.id === pickedTab) ?? facts.tabs[0];
  const main = panelMainOf(facts.state, { canServe: can.serve });
  // A free table: the panel starts its order (as a tap on the table does).
  const startsOrder = !main && facts.state === "free" && Boolean(onStartOrder);
  const classes = TABLE_STATE_CLASSES[facts.state];
  const Icon = statusOf("table", facts.state).icon;
  const stage = orderStageOf(facts.state, facts.tabs);
  // A sheet closes when a tab opens (D4.7).
  const open = (intent: TabIntent) => {
    if (!tab) return;
    if (sheet) onClose();
    onOpenTab(tab.id, intent);
  };
  const Name = sheet ? SheetTitle : "h2";

  const runMain = () => {
    if (main === "addItems") open("add");
    else if (main === "reviewAndSend") open("review");
    else if (main === "markServed" && tab) onServe(tab.id);
    else if (main === "markCleared") onClearTable({ id: facts.table.id, name: facts.table.name });
  };

  const empty = !tab || tab.lineCount === 0;
  const quick = (action: string, icon: ReactNode, word: string, run: () => void, disabled = false) => (
    <Button
      type="button"
      // W6-T1 (E-T-5): blue is for money: the Pay tile alone; the main step above it is the dark pill.
      variant={action === "pay" ? "primary" : "secondary"}
      size="lg"
      className={ACTION_TILE}
      disabled={disabled}
      title={disabled && empty && action !== "move" ? t("panel.nothingOnBill") : undefined}
      onClick={run}
      data-rt-panel-action={action}
    >
      {icon}
      <span className="line-clamp-2 min-w-0 text-center leading-tight" title={word}>{word}</span>
    </Button>
  );
  const fact = (label: string, value: ReactNode, hook?: Record<string, string>) => (
    <div className="min-w-0 px-3 first:ps-0 last:pe-0">
      <dt className="truncate text-caption">{label}</dt>
      <dd className="truncate text-title-3 font-bold tabular-nums" {...hook}>
        {value}
      </dd>
    </div>
  );
  const control = "size-11 rounded-full bg-popover text-foreground hover:bg-popover/80";
  // The most urgent request is shown; the others sit behind "+N" at its end.
  const [first, ...others] = attention;
  // The row's own button would repeat the panel's main button ("Mark served" twice, D-1): then the row only informs.
  const repeatsMain = first?.kind === "foodReady" && main === "markServed";
  const urgent = first
    ? (
        <div className="flex items-center gap-2">
          <ul aria-live="polite" className="min-w-0 flex-1">
            <AttentionRowView row={first} now={now} handlers={handlers} compact informOnly={repeatsMain} />
          </ul>
          {others.length > 0 ? (
            <Popover open={rest} onOpenChange={setRest}>
              <PopoverTrigger asChild>
                <Button type="button" variant="secondary" size="lg" className="size-11 shrink-0 rounded-full px-0 text-small font-bold" aria-label={t("panel.moreRequestsAria", { count: others.length })} title={t("panel.moreRequests", { count: others.length })} data-rt-panel-more-requests="">
                  +{others.length}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-[min(24rem,calc(100vw-2rem))] rounded-panel bg-popover p-3 shadow-e2">
                <ul className="space-y-2">
                  {others.map((row) => (
                    <AttentionRowView key={row.key} row={row} now={now} handlers={handlers} compact />
                  ))}
                </ul>
              </PopoverContent>
            </Popover>
          ) : null}
        </div>
      )
    : null;

  return (
    <div className="flex flex-col">
      <div className={cn("flex flex-col gap-3 p-4", classes.fill, classes.ink)}>
        {sheet ? <span className="mx-auto -mt-1 h-1 w-9 shrink-0 rounded-full bg-border-strong" aria-hidden /> : null}
        <p className="flex items-center gap-1.5 text-caption font-semibold" data-rt-panel-state={facts.state}>
          <Icon aria-hidden className="size-4 shrink-0" />
          {words.stateWord(facts.state)}
        </p>
        <div className="flex flex-wrap items-center gap-2">
          {/* The panel is where the table's full name is read (the plan's tiles and rows may cut it): it wraps, never cut (QA round 3). */}
          <Name className="flex-1 break-words text-figure-l" style={{ minWidth: `${Math.min(facts.table.name.length, 10)}ch` }} title={facts.table.name}>
            {facts.table.name}
          </Name>
          {/* Beside a long name that has a tab picker too, the controls drop to their own line rather than squeeze it to a word a line. */}
          <div className="ms-auto flex items-center gap-2">
            {facts.tabs.length > 1 ? (
              <Select value={tab?.id} onValueChange={setPickedTab}>
                <SelectTrigger aria-label={t("panel.tabPicker")} className="h-11 max-w-40 rounded-full border-0 bg-popover px-3 text-small font-semibold text-foreground" data-rt-panel-tab-select="">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {facts.tabs.map((each) => (
                    <SelectItem key={each.id} value={each.id} className="min-h-11" data-rt-panel-tab={each.id}>
                      {each.label} · {formatPrice(Number(each.subtotal))}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ) : null}
            {tab ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="quiet" size="icon-lg" className={control} aria-label={t("common.more")}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {offersMerge ? (
                    <DropdownMenuItem className="h-11" onSelect={() => open("merge")} data-rt-panel-action="merge">
                      {t("panel.merge")}
                    </DropdownMenuItem>
                  ) : null}
                  {offersSlips ? (
                    <DropdownMenuItem className="h-11" onSelect={() => open("slips")} data-rt-panel-action="slips">
                      {t("panel.kitchenSlips")}
                    </DropdownMenuItem>
                  ) : null}
                  {offersMerge || offersSlips ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem className="h-11" variant="destructive" onSelect={() => open("cancel")} data-rt-panel-action="cancel">
                    {t("panel.cancelOrder")}
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            <Button type="button" variant="quiet" size="icon-lg" className={control} onClick={onClose} aria-label={t("panel.close")}>
              <X />
            </Button>
          </div>
        </div>

        <dl className="grid grid-cols-[auto_auto_1fr] divide-x divide-current/20">
          {fact(t("panel.guests"), tab?.guests ?? "–")}
          {fact(t("panel.time"), tab ? words.minutes(minutesOpen(tab.openedAt, now)) : "–")}
          <div className="min-w-0 px-3 text-end last:pe-0">
            <dt className="truncate text-caption">{t("panel.total")}</dt>
            <dd className="truncate text-title-3 font-bold tabular-nums" title={tab ? formatPrice(Number(tab.subtotal)) : undefined} {...(tab ? { "data-table-total": "" } : {})}>
              {tab ? formatPrice(Number(tab.subtotal)) : "–"}
            </dd>
          </div>
        </dl>
        {stage !== null ? (
          <div data-rt-panel-stages={stage}>
            <OrderStageTrack stage={stage} state={facts.state} size="panel" />
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-3 p-4">
        {/* One line: where the items stand, or its seats. */}
        {tab ? (
          <ItemStateBar states={itemStatesOfSummary(tab)} variant="line" className="text-ink-2" />
        ) : (
          <p className="truncate text-small text-ink-2">{t("common.seats", { count: facts.table.seats })}</p>
        )}

        {urgent}

        {main ? (
          <Button type="button" variant="strong" size="lg" className="h-14 w-full rounded-2xl text-lg font-bold [&_svg]:size-5" loading={main === "markServed" && busy !== null && busy === tab?.id} onClick={runMain} data-rt-panel-main={main}>
            {t(MAIN_WORD[main])}
            <ArrowRight />
          </Button>
        ) : startsOrder ? (
          <Button
            type="button"
            variant="strong"
            size="lg"
            className="h-14 w-full rounded-2xl text-lg font-bold [&_svg]:size-5"
            onClick={() => {
              if (sheet) onClose();
              onStartOrder?.({ kind: "table", tableId: facts.table.id, tableName: facts.table.name, seats: facts.table.seats });
            }}
            data-rt-panel-start=""
          >
            {t("panel.startOrder")}
            <ArrowRight />
          </Button>
        ) : null}

        {tab ? (
          <div className={cn("grid gap-2", offersBill ? "grid-cols-4" : "grid-cols-3")}>
            {quick("pay", <Banknote />, t("panel.pay"), () => open("checkout"), empty)}
            {offersBill ? quick("printBill", <Printer />, t("panel.printBill"), () => onPrintBill(tab.id), empty) : null}
            {quick("move", <MoveRight />, t("panel.moveTable"), () => open("move"))}
            {quick("split", <Split />, t("panel.splitBill"), () => open("split"), empty)}
          </div>
        ) : null}
      </div>
    </div>
  );
}
