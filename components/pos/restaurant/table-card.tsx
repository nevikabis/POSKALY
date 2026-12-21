"use client";

import { useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from "react";
import { Hourglass } from "@/components/icons/i/hourglass";
import { useFormatter, useTranslations } from "next-intl";
import { FloorTableCard } from "@/components/restaurant/floor-table-card";
import { ORDER_STAGES, orderStageOf } from "@/lib/pos/restaurant/order-stage";
import { minutesOpen, openFor, tabWaiters, heldCountOf, servedByOthers, tableStateOf, type RestaurantTable, type TableState, type TabSummary } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";
// --- rst-t6 ---
import { QrTableMark, useQrTableMark } from "@/components/restaurant/qr/qr-table-marks";

/**
 * RT (D4.1, D4.2): what one table says, read once and drawn by the card, the list row, the panel and the floor tile, so the
 * four always match. `tableFactsOf` reads the facts; `useTableWords` words them; `TableCard` is the grid's card.
 * Not in v1.1 (PLAN D2, ui-spec 2.3): a booked table, a table taken out of service, a guest's QR order or call and a slip that did
 * not print; the facts, marks and words for them join with their features.
 */

export interface TableFacts {
  table: RestaurantTable;
  tabs: readonly TabSummary[];
  state: TableState;
  total: number;
  guests: number;
  /** Minutes the oldest open tab has been open; null without a tab. */
  minutes: number | null;
  /** Items held to send later (RST11). */
  held: number;
  waiters: string;
  sectionName: string | null;
  /** "My tables" puts the table aside (its state stays; `data-others`). */
  others: boolean;
  /** A status filter fades it in place (`data-rt-faded`, `inert`). */
  faded: boolean;
}

export interface FactsContext {
  byTable: ReadonlyMap<string, TabSummary[]>;
  now: number;
  mine?: { id: string; only: boolean };
  sectionNames: ReadonlyMap<string, string>;
  /** The states a status filter keeps; null: every table shows. */
  states: ReadonlySet<TableState> | null;
}

export function tableFactsOf(table: RestaurantTable, context: FactsContext): TableFacts {
  const tabs = context.byTable.get(table.id) ?? [];
  const state = tableStateOf(tabs, table);
  const oldest = tabs[0];
  const mineOnly = Boolean(context.mine?.only);
  return {
    table,
    tabs,
    state,
    total: tabs.reduce((sum, tab) => sum + Number(tab.subtotal), 0),
    guests: tabs.reduce((sum, tab) => sum + (tab.guests ?? 0), 0),
    minutes: oldest ? minutesOpen(oldest.openedAt, context.now) : null,
    held: heldCountOf(tabs),
    waiters: tabWaiters(tabs),
    sectionName: table.sectionId ? (context.sectionNames.get(table.sectionId) ?? null) : null,
    others: mineOnly && context.mine ? servedByOthers(tabs, context.mine.id) : false,
    faded: Boolean(context.states && !context.states.has(state)),
  };
}

/** A table with an order that has something on it: only then does its card, tile and row say an amount ("No items yet" otherwise, D-20). */
export function hasAmount(facts: TableFacts): boolean {
  return facts.tabs.length > 0 && facts.total > 0;
}

/** I7: the hooks on the tapped element (floor tile, card, list row). */
export function tableMarksOf(facts: TableFacts) {
  return {
    "data-till-table": facts.table.name,
    "data-state": facts.state,
    "data-held": facts.held > 0 ? facts.held : undefined,
    "data-others": facts.others ? "" : undefined,
    "data-section": facts.sectionName ?? undefined,
    "data-rt-faded": facts.faded ? "" : undefined,
  };
}

/** A media query as state, read live (D3: the panel, the top bar). Without `matchMedia` (jsdom) or before the first paint it reads `fallback`. */
export function useMedia(query: string, fallback: boolean): boolean {
  return useSyncExternalStore(
    (notify) => {
      if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
      const list = window.matchMedia(query);
      list.addEventListener("change", notify);
      return () => list.removeEventListener("change", notify);
    },
    () => (typeof window !== "undefined" && typeof window.matchMedia === "function" ? window.matchMedia(query).matches : fallback),
    () => fallback,
  );
}

/** The words of a table: "56 min", "8 guests · 56 min", its accessible name. */
export function useTableWords(formatPrice: (amount: number) => string) {
  const t = useTranslations("restaurant.till.rt");
  const tTill = useTranslations("restaurant.till");
  // One spelling of a duration on the Tables screen, the card's: "7m", "1h 05m", "68h 01m" (TABLES-VIEW-2 §4.5).
  const minutes = openFor;
  /** "8 guests · 56m"; either part left out when unknown. */
  const meta = (facts: TableFacts) => {
    if (facts.minutes === null) return "";
    return facts.guests > 0 ? t("common.meta", { guests: facts.guests, time: minutes(facts.minutes) }) : minutes(facts.minutes);
  };
  const stateWord = (state: TableState) => tTill(`states.${state}`);
  /** "Table T2, Not sent yet, 8 guests, 56 min, ৳5,110" (D8). */
  const aria = (facts: TableFacts) => {
    const busy = facts.tabs.length > 0;
    const stage = orderStageOf(facts.state, facts.tabs);
    const details = [
      busy ? undefined : t("common.seats", { count: facts.table.seats }),
      busy && facts.guests > 0 ? t("common.guests", { count: facts.guests }) : undefined,
      busy && facts.minutes !== null ? minutes(facts.minutes) : undefined,
      busy && hasAmount(facts) ? formatPrice(facts.total) : undefined,
      busy && stage !== null ? t("card.stageAria", { stage: t(`panel.stages.${ORDER_STAGES[stage]}`), step: stage + 1 }) : undefined,
      facts.held > 0 ? t("card.held") : undefined,
    ].filter(Boolean);
    return t("card.aria", { name: facts.table.name, state: stateWord(facts.state), details: details.join(", ") });
  };
  return { minutes, meta, stateWord, aria };
}

/** The marks after the state pill: held items (a 16px icon, named by its tooltip). */
export function TableMarks({ facts, className }: { facts: TableFacts; className?: string }) {
  const t = useTranslations("restaurant.till.rt");
  if (facts.held <= 0) return null;
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)}>
      <span className="inline-flex" data-table-held="" title={t("card.held")}>
        <Hourglass className="size-4" aria-hidden />
        <span className="sr-only">{t("card.held")}</span>
      </span>
    </span>
  );
}

/**
 * D8: the tables are one tab stop and the arrows move between them. `ids` are the tables that can be focused, in order
 * (faded ones are `inert` and left out). Put `containerProps` on the group and `item(id)` on each table's button.
 */
export function useRoving(ids: readonly string[]) {
  const ref = useRef<HTMLDivElement | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const current = active && ids.includes(active) ? active : (ids[0] ?? null);

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || event.altKey || event.ctrlKey || event.metaKey) return;
    const root = ref.current;
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("[data-rt-roving]:not([inert])"));
    const index = nodes.findIndex((node) => node === document.activeElement);
    if (index < 0) return;
    const rtl = getComputedStyle(root).direction === "rtl";
    let target: HTMLElement | undefined;
    if (event.key === "Home") target = nodes[0];
    else if (event.key === "End") target = nodes[nodes.length - 1];
    else if (event.key === "ArrowRight") target = nodes[index + (rtl ? -1 : 1)];
    else if (event.key === "ArrowLeft") target = nodes[index + (rtl ? 1 : -1)];
    else {
      // Up and down: the nearest table in the next row above or below, by the middle of its box.
      const here = nodes[index]!.getBoundingClientRect();
      const down = event.key === "ArrowDown";
      const rows = nodes
        .map((node) => ({ node, box: node.getBoundingClientRect() }))
        .filter(({ box }) => (down ? box.top > here.top + 4 : box.top < here.top - 4));
      if (rows.length > 0) {
        const rowTop = down ? Math.min(...rows.map(({ box }) => box.top)) : Math.max(...rows.map(({ box }) => box.top));
        const middle = here.left + here.width / 2;
        target = rows
          .filter(({ box }) => Math.abs(box.top - rowTop) < 8)
          .sort((a, b) => Math.abs(a.box.left + a.box.width / 2 - middle) - Math.abs(b.box.left + b.box.width / 2 - middle))[0]?.node;
      }
    }
    if (!target) return;
    event.preventDefault();
    target.focus();
  };

  return {
    containerProps: { ref, onKeyDown },
    item: (id: string) => ({ "data-rt-roving": "", tabIndex: id === current ? 0 : -1, onFocus: () => setActive(id) }),
  };
}

export type Roving = ReturnType<typeof useRoving>;

/** The root of a live card at the till: a button (FloorTableCard types its root as a div). */
const AS_BUTTON = { type: "button" } as Record<string, unknown>;

/**
 * FLOOR (owner, 26 Nov): the till's table on the floor view, drawn as the floor plan draws it (`FloorTableCard` in plan mode):
 * its shape, size and turn (`width`/`height` in px, `rotation`), its chairs (occupied filled, free outlined) and the live facts
 * on its top. The small marks sit on its corner; the section on its top when there is room. The same hooks as the grid's card
 * (`tableMarksOf`, `data-table-total`, `data-table-waiter`, `data-table-section`), and one tap opens the table's panel.
 */
export function PlanTable({
  facts,
  selected,
  formatPrice,
  onTap,
  rove,
  width,
  height,
  scale = 1,
  style,
}: {
  facts: TableFacts;
  selected: boolean;
  formatPrice: (amount: number) => string;
  onTap: () => void;
  rove: ReturnType<Roving["item"]>;
  width: number;
  height: number;
  /** The factor the plan is shown at (1 to 0.5): the tile keeps its words readable through it. */
  scale?: number;
  style?: CSSProperties;
}) {
  const words = useTableWords(formatPrice);
  const qrMark = useQrTableMark(facts.table.id);
  const format = useFormatter();
  // The total in three spellings, most exact first: a small tile draws the first that fits (whole, then 1.2K), never a cut one; the exact one stays in its tooltip.
  const total = hasAmount(facts) ? [formatPrice(facts.total), format.number(Math.round(facts.total), { maximumFractionDigits: 0 }), format.number(facts.total, { notation: "compact" })] : [];
  return (
    <FloorTableCard
      mode="plan"
      component="button"
      {...AS_BUTTON}
      {...tableMarksOf(facts)}
      {...rove}
      description={words.aria(facts)}
      aria-pressed={selected}
      inert={facts.faded}
      onClick={onTap}
      name={facts.table.name}
      seats={facts.table.seats}
      shape={facts.table.shape}
      width={width}
      height={height}
      scale={scale}
      rotation={facts.table.rotation ?? 0}
      state={facts.state}
      statusLabel={words.stateWord(facts.state)}
      amount={total[0]}
      amountSteps={total.filter((spelling, index) => total.indexOf(spelling) === index)}
      guests={facts.guests}
      minutes={facts.minutes}
      waiter={facts.waiters || undefined}
      stage={orderStageOf(facts.state, facts.tabs)}
      selected={selected}
      flags={facts.held > 0 || qrMark.order || qrMark.call ? <><TableMarks facts={facts} /><QrTableMark tableId={facts.table.id} /></> : undefined}
      marks={
        facts.sectionName ? (
          <span className="min-w-0 truncate" data-table-section="">
            {facts.sectionName}
          </span>
        ) : undefined
      }
      style={{ width, height, ...style }}
      className={cn("cursor-pointer", facts.faded ? "opacity-30" : facts.others ? "opacity-35" : "")}
    />
  );
}

/**
 * D4.1, RT L8 (owner, 26 Nov: minimal colour): the till's table, one button drawn by the shared table card
 * (`FloorTableCard`, white, a 3px state edge, the state in a neutral pill with a dot, neutral seat marks): name, the meta
 * line, the amount or "Free", the pill and the waiter. The held mark and the section sit in its marks line. Every hook stays
 * on the button (`tableMarksOf`, `data-table-total`, `data-table-waiter`, `data-table-section`). The grid and the floor plan draw it.
 */
export function TableCard({
  facts,
  selected,
  formatPrice,
  onTap,
  rove,
  className,
  style,
}: {
  facts: TableFacts;
  selected: boolean;
  formatPrice: (amount: number) => string;
  onTap: () => void;
  rove: ReturnType<Roving["item"]>;
  className?: string;
  style?: CSSProperties;
}) {
  const words = useTableWords(formatPrice);
  const qrMark = useQrTableMark(facts.table.id);
  return (
    <FloorTableCard
      mode="live"
      component="button"
      {...AS_BUTTON}
      {...tableMarksOf(facts)}
      {...rove}
      description={words.aria(facts)}
      aria-pressed={selected}
      inert={facts.faded}
      onClick={onTap}
      name={facts.table.name}
      seats={facts.table.seats}
      state={facts.state}
      statusLabel={words.stateWord(facts.state)}
      amount={hasAmount(facts) ? formatPrice(facts.total) : undefined}
      guests={facts.guests}
      minutes={facts.minutes}
      waiter={facts.waiters || undefined}
      stage={orderStageOf(facts.state, facts.tabs)}
      selected={selected}
      flags={facts.held > 0 || qrMark.order || qrMark.call ? <><TableMarks facts={facts} /><QrTableMark tableId={facts.table.id} /></> : undefined}
      marks={
        facts.sectionName ? (
          <span className="min-w-0 truncate" data-table-section="">
            {facts.sectionName}
          </span>
        ) : undefined
      }
      style={style}
      className={cn(
        "w-full cursor-pointer active:scale-[0.98] active:duration-(--motion-instant) motion-reduce:active:scale-100",
        facts.faded ? "opacity-30" : facts.others ? "opacity-35" : "",
        className,
      )}
    />
  );
}
