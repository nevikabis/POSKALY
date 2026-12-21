"use client";

import { useEffect, useMemo, useState } from "react";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { LayoutGrid } from "@/components/icons/filled/layout-grid";
import { List } from "@/components/icons/filled/list";
import { Map as MapIcon } from "@/components/icons/i/map";
import { Plus } from "@/components/icons/i/plus";
import { WifiOff } from "@/components/icons/i/wifi-off";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { EmptyState } from "@/components/common/empty-state";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { attentionRows } from "@/lib/pos/restaurant/floor-attention";
import { floorStats } from "@/lib/pos/restaurant/floor-summary";
import { openIntentOf, panelMainOf, tapOutcome, type OpenTabTarget, type TabIntent } from "@/lib/pos/restaurant/table-actions";
import { tabsByTable, tabsServedBy, tableStateOf, walkInTabs, type RestaurantFloor, type RestaurantTable, type TableState, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import { defaultFloorView, planDrawn, saveFloorView, type FloorViewMode } from "@/lib/pos/restaurant/till-view-memory";
import { cn } from "@/lib/utils";
import type { AttentionRowHandlers } from "./attention-band";
import { FloorFilters, FloorPicker } from "./floor-filters";
import { NewOrderButton, NewOrderTiles, type DeliveryActions } from "./new-order-tiles";
import { tableFactsOf, useMedia, type FactsContext, type TableFacts } from "./table-card";
import { TableGrid } from "./table-grid";
import { TableList } from "./table-list";
import { TablePanel, TablePanelEmpty, type PanelOffers } from "./table-panel";
import { TillFloorPlan } from "./till-floor-plan";
import { TablesTopBar, type TablesTopBarProps } from "./tables-top-bar";
import { useFloorActions } from "./use-floor-actions";
import { useFloatingClearance } from "./use-floating-clearance";

export type { TablesTopBarProps } from "./tables-top-bar";

/** INTERFACES I2 (frozen): what `restaurant-till.tsx` mounts (W5-T1). */
export interface TablesScreenProps {
  floors: readonly RestaurantFloor[];
  tabs: readonly TabSummary[];
  now: number;
  /** The register the till is: its writes name it (the tab-owner rule); null at no till. */
  registerId: string | null;
  formatPrice: (amount: number) => string;
  mine: { id: string; only: boolean; onChange: (only: boolean) => void };
  tapOpensOrder: boolean;
  can: { seeTotals: boolean; serve: boolean };
  /** W5-T1: the panel's actions this till offers (absent: all). */
  offers?: PanelOffers;
  topBar: TablesTopBarProps;
  tapTable: string | null;
  onTapTable: (found: boolean) => void;
  onStartOrder: (target: OpenTabTarget) => void;
  /** rst-t4: a delivery order and the riders' hand-in (absent: not offered). */
  deliveries?: DeliveryActions;
  onOpenTab: (tabId: string, intent: TabIntent) => void;
  onPrintBill: (tabId: string) => void;
  /** The floor was written (a table cleared, food served): the till reads it again (`useRestaurantFloor().load`). */
  onChanged: () => void;
  /** TABLES-VIEW-2 §5, ui-spec S5: how the floor's reads stand (the till's `useRestaurantFloor`): absent, they are fine. `signedOut`: the server refused the person (401, 403) and the polling has ended. */
  status?: { ready: boolean; loadError: string | null; live: boolean; signedOut?: boolean; onRetry: () => void };
}

/** RST16 (D-372): a table that waits to be cleared asks what to do when tapped. */
interface TableAsk {
  table: Pick<RestaurantTable, "id" | "name" | "seats">;
}

const VIEWS = [
  { view: "floor", icon: MapIcon, word: "views.floor" },
  { view: "grid", icon: LayoutGrid, word: "views.grid" },
  { view: "list", icon: List, word: "views.list" },
] as const;

/** The first view's width test (D-540): under 768 with nothing remembered, the grid. jsdom has no `matchMedia`: wide. */
function isNarrow(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia("(max-width: 767px)").matches : false;
}

/**
 * ui-spec S5: under the top row, said once, only while it is true: the floor has not been read for two polls in a row.
 * Buttons stay usable (a write the server refuses answers 409 as it does). `signedOut`: the server no longer knows the person
 * (401, 403), so the line says so and leads to the sign-in page instead of "Reconnecting".
 */
export function NotLiveStrip({ className, signedOut = false }: { className?: string; signedOut?: boolean }) {
  const t = useTranslations("restaurant.till.rt");
  return (
    <div role="status" className={cn("flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 bg-status-warning-soft px-4 py-2 text-small font-medium text-status-warning-ink", className)} data-rt-not-live={signedOut ? "signed-out" : ""}>
      <WifiOff aria-hidden className="size-4 shrink-0" />
      {signedOut ? (
        <>
          {t("signedOut")}
          <Link href="/login" className="underline underline-offset-2" data-rt-sign-in="">
            {t("signIn")}
          </Link>
        </>
      ) : (
        t("notLive")
      )}
    </div>
  );
}

/**
 * RT (D5.1): the Tables screen of the restaurant till: top bar, the summary strip, the filter row and one tables card that draws
 * the floor as a plan, a grid of cards or a list from the same facts; the chosen table's panel (a side column from 1280, a
 * bottom sheet under it) and "New order". A tap follows `tapOutcome`: a free table starts an order, one waiting to be cleared
 * asks first, a busy one shows its panel (or opens its order when "Tap opens the order" is on). Enter opens the chosen table's
 * main action, Esc clears the choice (D8). The back office keeps its own board (`TablesBoard`); this screen is the till's.
 * Not in v1.1 (PLAN D2, ui-spec 2.3): bookings and the waitlist, a blocked table, delivery and pickup for later, tips and the
 * seat bills of the panel, and a guest's QR orders and calls (Wave Q).
 */
export function TablesScreen(props: TablesScreenProps) {
  const { floors, tabs, now, registerId, formatPrice, mine, tapOpensOrder, can, offers, topBar, tapTable, onTapTable, onStartOrder, onOpenTab, onPrintBill, onChanged, status } = props;
  const t = useTranslations("restaurant.till.rt");
  const tTill = useTranslations("restaurant.till");
  const wide = useMedia("(min-width: 1280px)", true);
  const docked = useMedia("(min-width: 1024px)", true);

  const sectionNames = useMemo(() => new Map(floors.flatMap((each) => (each.sections ?? []).map((section) => [section.id, section.name] as const))), [floors]);

  const [floorId, setFloorId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [chosenView, setChosenView] = useState<FloorViewMode | null>(null);
  const [stateFilter, setStateFilter] = useState<TableState | null>(null);
  const [asking, setAsking] = useState<TableAsk | null>(null);
  const [choosing, setChoosing] = useState<TabSummary[] | null>(null);
  const [narrow] = useState(isNarrow);

  const actions = useFloorActions({ registerId, onChanged });

  const floor = floors.find((each) => each.id === floorId) ?? floors[0] ?? null;
  const byTable = useMemo(() => tabsByTable(tabs), [tabs]);
  const walkIns = useMemo(() => walkInTabs(mine.only ? tabsServedBy(tabs, mine.id) : tabs), [tabs, mine.id, mine.only]);

  // The view: what the person chose, else the remembered one, else by width and plan (D-540). A plan view needs a drawn plan.
  const hasPlan = planDrawn(floors);
  const remembered = useMemo(() => defaultFloorView({ floors, narrow }), [floors, narrow]);
  // V2: under 640 the plan's cards are too small to read: a remembered Floor opens as the Grid.
  const phone = useMedia("(max-width: 639.98px)", false);
  const view: FloorViewMode = (() => {
    const wanted = chosenView ?? (phone && remembered === "floor" ? "grid" : remembered);
    return wanted === "floor" && !hasPlan ? "grid" : wanted;
  })();
  const changeView = (next: FloorViewMode) => {
    setChosenView(next);
    saveFloorView(next);
  };

  // One state at a time (a chip, or the strip's Not sent); it fades the other tables in place.
  const keptStates = useMemo<ReadonlySet<TableState> | null>(() => (stateFilter ? new Set([stateFilter]) : null), [stateFilter]);
  const context: FactsContext = { byTable, now, mine: { id: mine.id, only: mine.only }, sectionNames, states: keptStates };
  const facts = (floor?.tables ?? []).map((table) => tableFactsOf(table, context));
  const factsById = new Map(facts.map((each) => [each.table.id, each] as const));
  const activeCount = [stateFilter !== null, mine.only].filter(Boolean).length;
  const clearFilters = () => {
    setStateFilter(null);
    mine.onChange(false);
  };

  // The chips count this floor's tables by state (unfiltered).
  const counts = useMemo(() => {
    const out: Record<TableState, number> = { free: 0, seated: 0, ordering: 0, served: 0, clearing: 0, ready: 0 };
    for (const table of floor?.tables ?? []) out[tableStateOf(byTable.get(table.id), table)] += 1;
    return out;
  }, [floor, byTable]);

  const rows = useMemo(() => attentionRows({ tabs }), [tabs]);
  const stats = useMemo(() => floorStats({ floors, tabs, now }), [floors, tabs, now]);

  const allTables = useMemo(() => floors.flatMap((each) => each.tables), [floors]);
  const selectedTable = selectedId ? (allTables.find((table) => table.id === selectedId) ?? null) : null;
  const selectedFacts: TableFacts | null = selectedTable ? (factsById.get(selectedTable.id) ?? tableFactsOf(selectedTable, context)) : null;

  /** A table's panel: its floor shown, the table chosen. */
  const selectTable = (tableId: string) => {
    const home = floors.find((each) => each.tables.some((table) => table.id === tableId));
    if (home) setFloorId(home.id);
    setSelectedId(tableId);
  };

  /** A finger on a table (D-541): the tap rule of `tapOutcome`. */
  const tap = (table: Pick<RestaurantTable, "id" | "name" | "seats" | "needsClearingSince">) => {
    const tableTabs = byTable.get(table.id);
    const outcome = tapOutcome({ tableTabs, state: tableStateOf(tableTabs, table), tapOpensOrder });
    if (outcome.kind === "start") onStartOrder({ kind: "table", tableId: table.id, tableName: table.name, seats: table.seats });
    else if (outcome.kind === "ask") setAsking({ table });
    else if (outcome.kind === "panel") setSelectedId(table.id);
    else if (outcome.kind === "open") onOpenTab(outcome.tabId, outcome.intent);
    else setChoosing(tableTabs ?? []);
  };

  // CG-TB (D-464): the table a link asked the till to tap: its floor shown, then tapped once.
  useEffect(() => {
    if (!tapTable) return;
    const home = floors.find((each) => each.tables.some((table) => table.id === tapTable));
    const table = home?.tables.find((each) => each.id === tapTable);
    if (home && table) {
      setFloorId(home.id);
      tap(table);
    }
    onTapTable(Boolean(table));
  }, [tapTable]); // eslint-disable-line react-hooks/exhaustive-deps

  // A chosen table that left the floor plan lets its panel go.
  useEffect(() => {
    if (selectedId && !allTables.some((table) => table.id === selectedId)) setSelectedId(null);
  }, [selectedId, allTables]);

  /** The chosen table's main button (D4.7), for the Enter key. */
  const runMain = (chosen: TableFacts) => {
    const tab = chosen.tabs[0];
    const main = panelMainOf(chosen.state, { canServe: can.serve });
    if (main === "addItems" && tab) onOpenTab(tab.id, "add");
    else if (main === "reviewAndSend" && tab) onOpenTab(tab.id, "review");
    else if (main === "markServed" && tab) void actions.serveTab(tab.id);
    else if (main === "markCleared") void actions.clearTable({ id: chosen.table.id, name: chosen.table.name });
  };

  // D8: Enter opens the chosen table's main action; Esc closes the ask or chooser, else clears the choice.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key === "Escape") {
        if (asking || choosing) return;
        if (selectedId && !document.querySelector('[role="dialog"], [role="menu"]')) setSelectedId(null);
        return;
      }
      if (event.key !== "Enter" || !selectedFacts || asking || choosing) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("button, a, input, textarea, select, [role='menuitem'], [role='tab'], [contenteditable='true']") || document.querySelector('[role="dialog"], [role="menu"]')) return;
      runMain(selectedFacts);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const handlers: AttentionRowHandlers = { actions, can: { serve: can.serve }, onOpenTab, onSelectTable: selectTable };
  const everyTable = allTables.length === 0 || (floor?.tables.length ?? 0) === 0;
  /** The chosen table's panel: the column's first card from 1024, a bottom sheet under it. */
  const panel = selectedFacts ? (
    <TablePanel
      facts={selectedFacts}
      now={now}
      formatPrice={formatPrice}
      can={{ serve: can.serve }}
      attention={rows.filter((row) => row.tableId === selectedFacts.table.id)}
      handlers={handlers}
      busy={actions.busy}
      onClose={() => setSelectedId(null)}
      onOpenTab={onOpenTab}
      onClearTable={(table) => void actions.clearTable(table)}
      onPrintBill={onPrintBill}
      onServe={(tabId) => void actions.serveTab(tabId)}
      onStartOrder={onStartOrder}
      offers={offers}
    />
  ) : null;
  const allFaded = facts.length > 0 && facts.every((each) => each.faded);
  // V2: under 640 the Floor shows the cards as the Grid (the plan's cards would be too small to read); the switch stays.
  const showFloorPlan = view === "floor" && hasPlan && !phone;

  const column = wide || (docked && selectedFacts !== null);
  // The New order button floats on the canvas under 1280 (from 1280 the column carries New order).
  const floatNewOrder = !wide;
  const canvasInset = "px-6 pt-16";
  // Under it, the last card scrolls clear of the floating button: its height and its offset, measured from the button, and a breath
  // (QA round 2); `pb-24` is only what the first paint has before the button is read.
  const [floatingRef, floatingClearance] = useFloatingClearance();
  const canvasEnd = floatNewOrder ? "pb-24" : "pb-6";
  const endStyle = floatNewOrder && floatingClearance !== undefined ? { paddingBottom: floatingClearance } : undefined;
  const needsRetry = Boolean(status && status.loadError && allTables.length === 0);
  const loading = Boolean(status && !status.ready && !status.loadError);
  const stripOn = !everyTable || walkIns.length > 0;
  // The filter row and the floor and view switches stay while the floor loads; they go with no tables to filter, or a failed read.
  const barHidden = (everyTable && !loading) || needsRetry;

  return (
    // TABLES-VIEW-2 §2: the screen is the page itself (no fill of its own, no inner corner): a row of filter chips, the canvas that
    // holds the floor, and a side column. Only the canvas scrolls, and only when the tables cannot fit.
    <div className="flex h-full min-h-0 flex-1 flex-col" data-restaurant-floor="">
      <TablesTopBar
        {...topBar}
        stats={stripOn ? { stats, rows, now, formatPrice, seeTotals: can.seeTotals, handlers, notSentFilter: { on: stateFilter === "ordering", toggle: () => setStateFilter(stateFilter === "ordering" ? null : "ordering") } } : undefined}
        noTable={{ tabs: walkIns, now, formatPrice, onOpenTab }}
      />
      {status && !status.live ? <NotLiveStrip signedOut={status.signedOut} /> : null}
      <div className="flex min-h-0 flex-1 gap-4 p-3 md:p-4">
        {/* Not a <main>: the page already sits in the app's main landmark (axe: a main inside a main, two mains). */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-4">
          <h1 className="sr-only">{t("bar.tables")}</h1>
          {/* W6-T1 (E-T-18): while the floor loads the row stays (All alone), as the toolbar does, so the screen has its shape. */}
          {barHidden ? null : <FloorFilters counts={counts} state={stateFilter} onState={setStateFilter} mine={mine} activeCount={activeCount} onClear={clearFilters} />}
          <section className="@container relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-panel bg-card shadow-card" aria-label={t("bar.tables")} data-rt-canvas="">
            {barHidden ? null : (
              <div className="pointer-events-none absolute inset-x-3 top-3 z-10 flex items-start justify-between gap-3">
                <div className="pointer-events-auto min-w-0">
                  <FloorPicker floors={floors} value={floor?.id ?? null} onChange={setFloorId} />
                </div>
                <Tabs value={view} onValueChange={(next) => changeView(next as FloorViewMode)} className="pointer-events-auto shrink-0 gap-0">
                  <TabsList className="h-12 rounded-full bg-popover shadow-e2" aria-label={t("views.label")} data-rt-view-switch="">
                    {VIEWS.filter((entry) => entry.view !== "floor" || hasPlan).map((entry) => (
                      <TabsTrigger key={entry.view} value={entry.view} icon={entry.icon} className="min-w-12 rounded-full px-3 text-body @[720px]:px-5" aria-controls={undefined} aria-label={t(entry.word)} title={t(entry.word)} data-rt-view-option={entry.view}>
                        <span className="hidden @[720px]:inline">{t(entry.word)}</span>
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>
              </div>
            )}
            <div className="relative flex min-h-0 flex-1 flex-col overflow-auto">
              {needsRetry ? (
                <div className="m-auto p-6" data-floor-error="">
                  <EmptyState
                    kind="empty"
                    icon={<LayoutGrid />}
                    title={t("tables.loadFailed")}
                    description={status!.loadError ?? undefined}
                    primary={
                      <Button type="button" variant="secondary" size="lg" onClick={status!.onRetry}>
                        {t("common.retry")}
                      </Button>
                    }
                  />
                </div>
              ) : loading ? (
                <div className={cn("grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-8 pb-6", canvasInset)} aria-busy="true" data-floor-loading="">
                  {Array.from({ length: 8 }, (_, index) => (
                    <div key={index} className="h-40 rounded-3xl bg-muted" />
                  ))}
                </div>
              ) : everyTable ? (
                <div className="m-auto" data-floor-empty="">
                  <EmptyState kind="empty" icon={<LayoutGrid />} title={t("tables.emptyTitle")} description={t("tables.emptyText")} />
                </div>
              ) : allFaded ? (
                <div className="m-auto p-6">
                  <EmptyState
                    kind="filtered"
                    icon={<LayoutGrid />}
                    title={t("tables.noMatch")}
                    primary={
                      <Button type="button" variant="secondary" size="lg" onClick={clearFilters}>
                        {t("filters.clear")}
                      </Button>
                    }
                  />
                </div>
              ) : showFloorPlan ? (
                // RT L5 (owner, 26 Nov): the plan as the shared table cards at their places, scaled to the canvas.
                <TillFloorPlan className={cn("flex-1", floatNewOrder ? "pb-24" : "")} endInset={endStyle?.paddingBottom} floor={floor!} formatPrice={formatPrice} factsOf={(table) => factsById.get(table.id) ?? tableFactsOf(table, context)} selectedId={selectedId} onTap={tap} />
              ) : view === "list" ? (
                <TableList className={cn(canvasInset, canvasEnd)} style={endStyle} facts={facts} selectedId={selectedId} formatPrice={formatPrice} onTap={(each) => tap(each.table)} />
              ) : (
                // shrink-0: a flex child with a min-height of 100% shrinks to the canvas and leaves its bottom padding inside the box, not after the overflow.
                <div className={cn("flex min-h-full shrink-0", canvasInset, canvasEnd)} style={endStyle}>
                  <TableGrid facts={facts} selectedId={selectedId} formatPrice={formatPrice} onTap={(each) => tap(each.table)} />
                </div>
              )}
            </div>
            {floatNewOrder && !everyTable ? (
              <div ref={floatingRef} className="absolute bottom-4 end-4 z-10">
                <NewOrderButton onStartOrder={onStartOrder} floating {...props.deliveries} />
              </div>
            ) : null}
          </section>
        </div>

        {/* The chosen table's panel heads the side column (a card saying what to tap while none is chosen), then New order. From
            1280 the column is always there; from 1024 it opens while a table is chosen; under 1024 the panel is a bottom sheet. */}
        {column ? (
          <aside
            className={cn(
              "flex h-full min-h-0 w-[352px] shrink-0 flex-col gap-3 overflow-y-auto min-[1280px]:w-[360px] min-[1440px]:w-[400px]",
              // Docked (1024 to 1279): it slides in as a table is chosen; the canvas width snaps and is never animated.
              wide ? "" : "animate-in fade-in slide-in-from-right-4 duration-200 motion-reduce:animate-none",
            )}
            aria-label={t("newOrder.title")}
            data-rt-column=""
          >
            {selectedFacts ? panel : <TablePanelEmpty />}
            {wide ? (
              <>
                <NewOrderTiles className="mt-auto [@media(max-height:799.98px)]:hidden" tableChosen={selectedFacts !== null} onStartOrder={onStartOrder} {...props.deliveries} />
                <div className="mt-auto hidden [@media(max-height:799.98px)]:block">
                  <NewOrderButton onStartOrder={onStartOrder} {...props.deliveries} />
                </div>
              </>
            ) : null}
          </aside>
        ) : selectedFacts ? (
          panel
        ) : null}
      </div>

      <Dialog open={asking !== null} onOpenChange={(open) => !open && setAsking(null)}>
        <DialogContent className="max-w-sm" data-table-ask="">
          <DialogHeader>
            <DialogTitle>{tTill("bookings.askTitle", { name: asking?.table.name ?? "" })}</DialogTitle>
            <DialogDescription>{tTill("bookings.waitsClearing")}</DialogDescription>
          </DialogHeader>
          <Button
            type="button"
            size="lg"
            variant="secondary"
            className="w-full"
            loading={actions.busy !== null && actions.busy === asking?.table.id}
            onClick={() => {
              const table = asking?.table;
              if (!table) return;
              void actions.clearTable({ id: table.id, name: table.name }).then((done) => done && setAsking(null));
            }}
            data-ask-cleared=""
          >
            <CircleCheck />
            {tTill("bookings.cleared")}
          </Button>
          <Button
            type="button"
            size="lg"
            variant="quiet"
            className="w-full"
            data-ask-someone-else=""
            onClick={() => {
              const table = asking?.table;
              setAsking(null);
              if (table) onStartOrder({ kind: "table", tableId: table.id, tableName: table.name, seats: table.seats });
            }}
          >
            <Plus />
            {tTill("bookings.openAnyway")}
          </Button>
        </DialogContent>
      </Dialog>

      <Dialog open={choosing !== null} onOpenChange={(open) => !open && setChoosing(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>{tTill("chooseTab")}</DialogTitle>
            <DialogDescription className="sr-only">{tTill("chooseTab")}</DialogDescription>
          </DialogHeader>
          {(choosing ?? []).map((tab) => (
            <Button
              key={tab.id}
              type="button"
              variant={null}
              size={null}
              className="flex min-h-11 w-full items-center justify-between whitespace-normal rounded-control border border-border bg-card px-3 py-2 text-body font-normal hover:bg-subtle focus-visible:ring-offset-0"
              onClick={() => {
                setChoosing(null);
                onOpenTab(tab.id, openIntentOf(tab));
              }}
            >
              <span>{tab.label}</span>
              <span className="tabular-nums">{formatPrice(Number(tab.subtotal))}</span>
            </Button>
          ))}
          <Button
            type="button"
            size="lg"
            variant="quiet"
            className="w-full"
            onClick={() => {
              const table = allTables.find((each) => each.id === choosing?.[0]?.tableId);
              setChoosing(null);
              if (table) onStartOrder({ kind: "table", tableId: table.id, tableName: table.name, seats: table.seats });
            }}
          >
            <Plus />
            {tTill("anotherTab")}
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}
