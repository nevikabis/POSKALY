"use client";

import { useMemo, useState } from "react";
import { Info } from "@/components/icons/i/info";
import { MapPinned } from "@/components/icons/i/map-pinned";
import { useTranslations } from "next-intl";
import Link from "@/components/language/link";
import { hasAmount, tableFactsOf, tableMarksOf, TableMarks, useTableWords, type FactsContext } from "@/components/pos/restaurant/table-card";
import { TABLE_STATE_ORDER } from "@/lib/status-registry";
import { orderStageOf } from "@/lib/pos/restaurant/order-stage";
import type { TableLink } from "@/lib/pos/pos-deep-link";
import { minutesOpen, openFor, tabsByTable, walkInTabs, tableStateOf, type RestaurantFloor, type TableState, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";
import { FloorTableCard } from "./floor-table-card";
import { TableStatusChip } from "./table-status-chip";

/** Where a tile or a tab at no table leads in the till; null: the person may only watch. */
export interface TablesFloorBoard {
  hrefOf: ((link: TableLink) => string) | null;
}

/**
 * L9 (layout fixes, 26 Nov): Restaurant → Tables' floor. The branch's floors as tabs, the state filters as the filled `TableStatusChip`s
 * (TABLES-VIEW-2: the order of an order's life, no dot), and the tables as the shared table card (`FloorTableCard`) in a responsive grid that fills the width, so a branch's
 * tables fit one screen without empty bands. The tabs at no table stand in a 280 column that exists only while there is something
 * in it. Every tile keeps its hooks (`data-till-table`, `data-state`, ...), its link into the till (or none, for someone who may
 * not open it) and the facts it had: total, guests, minutes, waiter, held items, the section. Bookings, a blocked table and a
 * guest's QR orders and calls are not here (PLAN D2; Wave Q).
 */
export function TablesFloor({ floors, tabs, now, formatPrice, board, hint }: { floors: readonly RestaurantFloor[]; tabs: readonly TabSummary[]; now: number; formatPrice: (amount: number) => string; board: TablesFloorBoard; hint: string }) {
  const t = useTranslations("restaurant.till");
  const tRt = useTranslations("restaurant.till.rt");
  const tBoard = useTranslations("restaurant.tables");
  const [floorId, setFloorId] = useState<string | null>(null);
  const [kept, setKept] = useState<ReadonlySet<TableState>>(() => new Set());

  const floor = floors.find((each) => each.id === floorId) ?? floors[0] ?? null;
  const byTable = useMemo(() => tabsByTable(tabs), [tabs]);
  const walkIns = useMemo(() => walkInTabs(tabs), [tabs]);
  const sectionNames = useMemo(() => new Map(floors.flatMap((each) => (each.sections ?? []).map((section) => [section.id, section.name] as const))), [floors]);
  const context = useMemo<FactsContext>(() => ({ byTable, now, sectionNames, states: null }), [byTable, now, sectionNames]);
  const counts = useMemo(() => {
    const found: Record<TableState, number> = { free: 0, seated: 0, ordering: 0, served: 0, clearing: 0, ready: 0 };
    for (const table of floor?.tables ?? []) found[tableStateOf(byTable.get(table.id), table)] += 1;
    return found;
  }, [floor, byTable]);

  const shown = (floor?.tables ?? []).filter((table) => kept.size === 0 || kept.has(tableStateOf(byTable.get(table.id), table)));
  const hasColumn = walkIns.length > 0;
  const words = useTableWords(formatPrice);

  return (
    <div className={cn("flex min-h-0 flex-1 flex-col gap-4", hasColumn ? "2xl:flex-row" : "")} data-restaurant-floor="" data-floor-board={board.hrefOf ? "links" : "read-only"}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2" data-floor-bar="">
          {floors.length > 1 ? (
            <div role="tablist" aria-label={t("floors")} className="flex min-w-0 gap-1 overflow-x-auto">
              {floors.map((each) => {
                const busy = each.tables.filter((table) => byTable.has(table.id)).length;
                return (
                  <button
                    key={each.id}
                    type="button"
                    role="tab"
                    aria-selected={each.id === floor?.id}
                    onClick={() => setFloorId(each.id)}
                    className={cn(
                      "inline-flex h-8 shrink-0 items-center rounded-full px-3 text-small font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft",
                      each.id === floor?.id ? "bg-foreground text-background" : "text-ink-2 hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {each.name}
                    <span className="ms-1.5 text-caption tabular-nums opacity-80">{t("busyOf", { busy, total: each.tables.length })}</span>
                  </button>
                );
              })}
            </div>
          ) : null}
          <div className="flex flex-wrap gap-1.5" data-floor-legend="" role="group" aria-label={tBoard("filter")}>
            {TABLE_STATE_ORDER.map((state) => (
              <TableStatusChip
                key={state}
                state={state}
                size="sm"
                wordWhenEmpty
                word={t(`states.${state}`)}
                count={counts[state]}
                on={kept.has(state)}
                aria-label={tRt("filters.chipAria", { state: t(`states.${state}`), count: counts[state] })}
                onClick={() =>
                  setKept((current) => {
                    const next = new Set(current);
                    if (next.has(state)) next.delete(state);
                    else next.add(state);
                    return next;
                  })
                }
                data-floor-chip={state}
              />
            ))}
          </div>
          {floor && (floor.sections ?? []).length > 0 ? (
            <div className="flex flex-wrap gap-1.5 text-caption" data-floor-sections="">
              {(floor.sections ?? []).map((section) => (
                <span key={section.id} className="inline-flex items-center gap-1 rounded-full border border-border-strong bg-card px-2 py-0.5 text-ink-2" data-floor-section={section.name}>
                  <MapPinned className="size-3" aria-hidden />
                  {section.name}
                </span>
              ))}
            </div>
          ) : null}
          <span className="ms-auto inline-flex size-8 items-center justify-center rounded-full text-ink-3 hover:bg-muted" tabIndex={0} title={hint} data-tables-mode={board.hrefOf ? "links" : "read-only"}>
            <Info className="size-4" aria-hidden />
            <span className="sr-only">{hint}</span>
          </span>
        </div>

        {floor && floor.tables.length > 0 ? (
          // The chair marks reach 13px outside a card: the gaps and the padding are `CARD_CLEARANCE` (32 across, 48 down), so no mark meets a neighbour or the chips.
          <div className="grid grid-cols-[repeat(auto-fill,minmax(min(13rem,100%),1fr))] gap-x-8 gap-y-12 px-4 pt-4 pb-4" data-rt-board-grid="">
            {shown.map((table) => {
              const facts = tableFactsOf(table, context);
              const href = board.hrefOf?.(facts.tabs.length === 1 ? { kind: "tab", id: facts.tabs[0]!.id } : { kind: "table", id: table.id }) ?? null;
              const common = {
                mode: "live" as const,
                name: table.name,
                seats: table.seats,
                state: facts.state,
                statusLabel: words.stateWord(facts.state),
                amount: hasAmount(facts) ? formatPrice(facts.total) : undefined,
                guests: facts.guests,
                minutes: facts.minutes,
                waiter: facts.waiters || undefined,
                stage: orderStageOf(facts.state, facts.tabs),
                flags: facts.held > 0 ? <TableMarks facts={facts} /> : undefined,
                marks: facts.sectionName ? (
                  <span className="min-w-0 truncate" data-table-section="">
                    {facts.sectionName}
                  </span>
                ) : undefined,
                title: words.aria(facts),
                "aria-label": words.aria(facts),
                ...tableMarksOf(facts),
              };
              return href ? <FloorTableCard key={table.id} component={Link} href={href} {...common} /> : <FloorTableCard key={table.id} role="group" {...common} />;
            })}
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center rounded-card border border-dashed border-border-strong p-8 text-center text-body text-ink-2" data-floor-empty="">
            {t("noTables")}
          </div>
        )}
      </div>

      {hasColumn ? (
        <aside className="grid w-full gap-4 md:grid-cols-2 2xl:flex 2xl:w-70 2xl:shrink-0 2xl:flex-col" aria-label={t("walkIns")}>
          <section className="space-y-2">
            <h2 className="text-caption font-semibold text-ink-3">{t("walkIns")}</h2>
            <ul className="space-y-1.5">
              {walkIns.map((tab) => {
                const row = "flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-card px-3 py-2 text-start text-body";
                const inner = (
                  <>
                    <span className="min-w-0">
                      <span className="block truncate font-medium text-foreground">{tab.label}</span>
                      <span className="text-caption text-ink-3">
                        {t(`kinds.${tab.kind}`)} · {openFor(minutesOpen(tab.openedAt, now))}
                        {tab.kitchen.readyLines > 0 ? ` · ${t("readyCount", { count: tab.kitchen.readyLines })}` : ""}
                        {tab.kitchenUnsentCount > 0 ? ` · ${t("unsent", { count: tab.kitchenUnsentCount })}` : ""}
                        {tab.kitchenHeldCount > 0 ? ` · ${t("held", { count: tab.kitchenHeldCount })}` : ""}
                        {tab.serverName ? ` · ${tab.serverName}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 tabular-nums">{formatPrice(Number(tab.subtotal))}</span>
                  </>
                );
                const href = board.hrefOf?.({ kind: "tab", id: tab.id }) ?? null;
                return (
                  <li key={tab.id}>
                    {href ? (
                      <Link href={href} className={cn(row, "hover:bg-muted")} data-walk-in-tab={tab.label}>
                        {inner}
                      </Link>
                    ) : (
                      <div className={row} data-walk-in-tab={tab.label}>
                        {inner}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
        </aside>
      ) : null}
    </div>
  );
}
