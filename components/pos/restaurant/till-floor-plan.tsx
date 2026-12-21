"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { useTranslations } from "next-intl";
import type { RestaurantFloor, RestaurantTable } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";
import { PlanTable, useRoving, type TableFacts } from "./table-card";
import { CHAIR_ROOM } from "./table-glyph";

/** FLOOR (owner, 26 Nov): the smaller side of the smallest table, in px, so its top holds the name, amount, guests and time. */
const MIN_SIDE = 112;
/** One grid cell on the till's plan, in px, kept between these (the editor's plan scaled up so the facts fit on the tables). */
const UNIT = { min: 44, max: 72 } as const;
/** Room kept between two tables (beyond their chairs) and round the plan; `PAD` is never under the chairs' reach (`CHAIR_ROOM`, 20). */
const GAP = 12;
export const PAD = 24;
/**
 * Smaller than this the tables stop reading: the plan scrolls inside its card instead. The tiles hold their words at a readable
 * size through the scale (`PlanCard`), so the plan may shrink to half: a 1280px laptop fits a floor of a dozen tables.
 */
const MIN_SCALE = 0.5;
/** The width of the mark on an edge that has more plan beyond it, in px. */
const EDGE_MARK = 3;
/** Room kept round a chosen table when it is scrolled into view (a breath beyond the mark). */
const SCROLL_MARGIN = 40;

/** The sides of the canvas that have more plan beyond them. */
export interface ScrollEdges {
  left: boolean;
  right: boolean;
  top: boolean;
  bottom: boolean;
}

/** Which sides of a scrolled box have more content beyond them (a half pixel of slack: scroll positions are fractional). */
export function scrollEdgesOf(box: { scrollLeft: number; scrollTop: number; scrollWidth: number; scrollHeight: number; clientWidth: number; clientHeight: number }): ScrollEdges {
  return {
    left: box.scrollLeft > 0.5,
    right: box.scrollLeft + box.clientWidth < box.scrollWidth - 0.5,
    top: box.scrollTop > 0.5,
    bottom: box.scrollTop + box.clientHeight < box.scrollHeight - 0.5,
  };
}

/**
 * The line on each side of the canvas that has more plan beyond it (TABLES-VIEW-2 §5: the plan's cut edges are never silent); none
 * when it fits. A solid inset line in the strong border colour: Posmic fades these edges with a gradient mask, which the port's
 * design rules (D-79) do not allow.
 */
export function scrollEdgeMarks(edges: ScrollEdges): CSSProperties | undefined {
  const lines = [
    edges.left ? `inset ${EDGE_MARK}px 0 0 0 var(--border-strong)` : null,
    edges.right ? `inset -${EDGE_MARK}px 0 0 0 var(--border-strong)` : null,
    edges.top ? `inset 0 ${EDGE_MARK}px 0 0 var(--border-strong)` : null,
    edges.bottom ? `inset 0 -${EDGE_MARK}px 0 0 var(--border-strong)` : null,
  ].filter((line): line is string => line !== null);
  return lines.length > 0 ? { boxShadow: lines.join(", ") } : undefined;
}

export interface PlacedTable {
  table: RestaurantTable;
  /** The table's footprint (unturned) on the plan, in px; its turn is drawn round its middle. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * FLOOR (owner, 26 Nov): where each table stands on the till's plan and how big it is: the floor plan's own arrangement (its
 * cells, sizes and turns), every cell `unit` px so the smallest table's top holds its facts. A table's reach is its turned top
 * plus its chairs (`CHAIR_ROOM`) and half a `GAP`: when two tables' reaches meet, the middles are spread apart (sizes kept)
 * just enough to part them, and two tables still on top of each other (the editor flags it) are set side by side. `PAD` round
 * it all. Returns the tables' places and the plan's size.
 */
export function tillFloorLayout(tables: readonly RestaurantTable[]): { placed: PlacedTable[]; width: number; height: number; unit: number } {
  if (tables.length === 0) return { placed: [], width: 0, height: 0, unit: UNIT.min };
  const smallest = Math.min(...tables.map((table) => Math.max(1, Math.min(table.width, table.height))));
  const unit = Math.max(UNIT.min, Math.min(UNIT.max, MIN_SIDE / smallest));
  const items = tables.map((table) => {
    const width = table.width * unit;
    const height = table.height * unit;
    const turn = (((table.rotation ?? 0) % 360) * Math.PI) / 180;
    const cos = Math.abs(Math.cos(turn));
    const sin = Math.abs(Math.sin(turn));
    return {
      table,
      width,
      height,
      cx: (table.x + table.width / 2) * unit,
      cy: (table.y + table.height / 2) * unit,
      hx: (width * cos + height * sin) / 2 + CHAIR_ROOM + GAP / 2,
      hy: (width * sin + height * cos) / 2 + CHAIR_ROOM + GAP / 2,
    };
  });

  // The spread: the least that parts every two tables whose reaches meet (along whichever way parts them sooner).
  let spread = 1;
  for (let i = 0; i < items.length; i += 1) {
    for (let j = i + 1; j < items.length; j += 1) {
      const a = items[i]!;
      const b = items[j]!;
      const dx = Math.abs(a.cx - b.cx);
      const dy = Math.abs(a.cy - b.cy);
      const need = Math.min(dx > 0 ? (a.hx + b.hx) / dx : Number.POSITIVE_INFINITY, dy > 0 ? (a.hy + b.hy) / dy : Number.POSITIVE_INFINITY);
      if (Number.isFinite(need)) spread = Math.max(spread, need);
    }
  }
  spread = Math.min(spread, 4);
  for (const item of items) {
    item.cx *= spread;
    item.cy *= spread;
  }

  // Any two still meeting (the same spot on the plan): the later one, left to right, steps to the right of the other.
  const meets = (a: (typeof items)[number], b: (typeof items)[number]) => Math.abs(a.cx - b.cx) < a.hx + b.hx - 0.5 && Math.abs(a.cy - b.cy) < a.hy + b.hy - 0.5;
  const ordered = [...items].sort((a, b) => a.cx - b.cx || a.cy - b.cy);
  const settled: typeof items = [];
  for (const item of ordered) {
    for (let guard = 0; guard <= settled.length; guard += 1) {
      const hit = settled.find((other) => meets(item, other));
      if (!hit) break;
      item.cx = hit.cx + hit.hx + item.hx;
    }
    settled.push(item);
  }

  const minX = Math.min(...items.map((item) => item.cx - item.hx));
  const minY = Math.min(...items.map((item) => item.cy - item.hy));
  const maxX = Math.max(...items.map((item) => item.cx + item.hx));
  const maxY = Math.max(...items.map((item) => item.cy + item.hy));
  const placed = items.map((item) => ({ table: item.table, left: PAD + item.cx - minX - item.width / 2, top: PAD + item.cy - minY - item.height / 2, width: item.width, height: item.height }));
  // Read (and tabbed) as rows, top to bottom, then left to right.
  const row = (each: PlacedTable) => Math.round((each.top + each.height / 2) / unit);
  placed.sort((a, b) => row(a) - row(b) || a.left - b.left);
  return { placed, width: Math.ceil(maxX - minX + PAD * 2), height: Math.ceil(maxY - minY + PAD * 2), unit };
}

/**
 * RT L5/L8, V2 (owner, 26 Nov): the till's floor plan. The tables stand where the floor plan puts them, each as the shared
 * table card (the grid's), and the plan is scaled to fit the canvas it fills (never up; down to 50%) and centred both
 * ways (TABLES-VIEW-2 §2: it has no fill of its own and no height of its own); a plan bigger than that scrolls inside the
 * canvas, each side with more plan beyond it fading out, and the chosen table is scrolled into view. The box keeps `pt-16` for the canvas's controls and takes `className` for the rest of its
 * inset. The tables are one tab stop (arrows move).
 *
 * FLOOR (owner, 26 Nov): each table is drawn as the floor plan draws it (its shape, size, turn and chairs, `PlanTable`), the live
 * facts on its top; the Grid and List views keep the cards.
 */
export function TillFloorPlan({
  floor,
  factsOf,
  selectedId,
  formatPrice,
  onTap,
  className,
  endInset,
}: {
  floor: RestaurantFloor;
  factsOf: (table: RestaurantTable) => TableFacts;
  selectedId: string | null;
  formatPrice: (amount: number) => string;
  onTap: (table: RestaurantTable) => void;
  className?: string;
  /** QA round 2: the room kept under the plan for a button floating over the canvas's corner, measured from the button (tables-screen.tsx). */
  endInset?: number;
}) {
  const t = useTranslations("restaurant.till.rt");
  const layout = tillFloorLayout(floor.tables);
  const facts = new Map(floor.tables.map((table) => [table.id, factsOf(table)] as const));
  const rove = useRoving(layout.placed.filter(({ table }) => !facts.get(table.id)?.faded).map(({ table }) => table.id));

  const boxRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  const [edges, setEdges] = useState<ScrollEdges>({ left: false, right: false, top: false, bottom: false });
  const readEdges = useCallback(() => {
    const node = boxRef.current;
    if (!node) return;
    const next = scrollEdgesOf(node);
    setEdges((current) => (current.left === next.left && current.right === next.right && current.top === next.top && current.bottom === next.bottom ? current : next));
  }, []);
  useEffect(() => {
    const node = boxRef.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      const height = entry?.contentRect.height ?? 0;
      setRoom((current) => (current.width === width && current.height === height ? current : { width, height }));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const clamp = (value: number) => Math.max(MIN_SCALE, Math.min(1, value));
  // The plan fits the canvas both ways (never up, down to MIN_SCALE).
  const widthScale = room.width > 0 && layout.width > 0 ? clamp(room.width / layout.width) : 1;
  const scale = room.width > 0 && room.height > 0 && layout.width > 0 ? clamp(Math.min(room.width / layout.width, room.height / layout.height)) : widthScale;

  // The edges are read again whenever the canvas or the plan changes size (the scale is part of both), and while it scrolls.
  useLayoutEffect(readEdges, [readEdges, room.width, room.height, scale, layout.width, layout.height]);

  // A table chosen at the edge is brought into view (and kept there when the canvas resizes round it: the side column opening).
  const chosen = floor.tables.find((table) => table.id === selectedId)?.name;
  useEffect(() => {
    const node = boxRef.current;
    if (!node || chosen === undefined) return;
    const tile = Array.from(node.querySelectorAll<HTMLElement>("[data-till-table]")).find((each) => each.getAttribute("data-till-table") === chosen);
    const calm = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    tile?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: calm ? "auto" : "smooth" });
  }, [chosen, scale, room.width, room.height]);

  return (
    <div ref={boxRef} onScroll={readEdges} className={cn("flex h-full min-h-0 w-full overflow-auto px-6 pt-16 pb-6", className)} style={{ ...scrollEdgeMarks(edges), ...(endInset === undefined ? null : { paddingBottom: endInset }) }} dir="ltr" data-rt-floor-plan="">
      <div role="group" aria-label={t("views.floor")} {...rove.containerProps} className="relative m-auto shrink-0" style={{ width: layout.width * scale, height: layout.height * scale }}>
        <div className="absolute start-0 top-0 origin-top-left" style={{ width: layout.width, height: layout.height, transform: scale === 1 ? undefined : `scale(${scale})` }}>
          {layout.placed.map(({ table, left, top, width, height }) => {
            const each = facts.get(table.id)!;
            return <PlanTable key={table.id} facts={each} selected={selectedId === table.id} formatPrice={formatPrice} onTap={() => onTap(table)} rove={rove.item(table.id)} width={width} height={height} scale={scale} style={{ left, top, scrollMargin: SCROLL_MARGIN }} />;
          })}
        </div>
      </div>
    </div>
  );
}
