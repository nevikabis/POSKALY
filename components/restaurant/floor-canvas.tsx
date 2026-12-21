"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { RotateCw } from "@/components/icons/i/rotate-cw";
import { useTranslations } from "next-intl";
import { IconButton } from "@/components/ui/icon-button";
import { canvasSize, clampPlace, dragTo, nextRotation, nudge, type Place } from "@/lib/restaurant/floor-layout";
import type { RestaurantTable } from "@/lib/restaurant/restaurant-view";
import { cn } from "@/lib/utils";
import { CHAIR_ROOM } from "@/components/pos/restaurant/table-glyph";
import { FloorTableCard } from "./floor-table-card";

/**
 * FLOOR (owner, 26 Nov: "changing settings preview is not a live change"): how a table looks while its form (the inspector or
 * the dialog) has changes not saved yet. The canvas draws the table so, with a dashed ring; `rotation` absent keeps its place's turn.
 */
export interface TableLook {
  id: string;
  name: string;
  seats: number;
  shape: RestaurantTable["shape"];
  width: number;
  height: number;
  rotation?: number;
}

/** One grid unit on screen, in pixels. */
export const CELL = 28;

/** The turn button's box (IconButton sm) and the room kept between it and any table. */
const HANDLE = 30;
const HANDLE_GAP = 8;

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

function meets(a: Box, b: Box): boolean {
  return a.left < b.left + b.width && b.left < a.left + a.width && a.top < b.top + b.height && b.top < a.top + a.height;
}

/**
 * V11: where the turn button of the chosen table stands: outside the table's top edge (past its chairs, with a gap); if
 * that would cover another table, below it, then to its right, then to its left. `boxes` are the tables' boxes on screen
 * with their chairs, the chosen one first.
 */
export function handlePlace(boxes: readonly Box[]): { left: number; top: number } {
  const [own, ...others] = boxes;
  if (!own) return { left: 0, top: 0 };
  const middleX = own.left + own.width / 2 - HANDLE / 2;
  const middleY = own.top + own.height / 2 - HANDLE / 2;
  const candidates = [
    { left: middleX, top: own.top - HANDLE_GAP - HANDLE },
    { left: middleX, top: own.top + own.height + HANDLE_GAP },
    { left: own.left + own.width + HANDLE_GAP, top: middleY },
    { left: own.left - HANDLE_GAP - HANDLE, top: middleY },
  ];
  const free = candidates.find((spot) => spot.left >= 0 && spot.top >= 0 && !others.some((box) => meets({ ...spot, width: HANDLE, height: HANDLE }, box)));
  const chosen = free ?? candidates[0]!;
  return { left: Math.max(0, chosen.left), top: Math.max(0, chosen.top) };
}

/**
 * S12: the room the editor's floating controls take at the canvas's right edge (floor-canvas-controls.tsx): Add table at the
 * top, the zoom bar at the bottom, each with its margin. `fitView` keeps the tables out of them.
 */
export const CONTROLS_ROOM = { width: 176, top: 60, bottom: 64 };

/** A box's size and place in the canvas's own pixels, once the plan is drawn at `scale` and moved by `offset`. */
function boxAt(place: Place, scale: number, offset: { x: number; y: number }): Box {
  const turned = (place.rotation ?? 0) % 90 !== 0;
  const reach = (CHAIR_ROOM + (turned ? 0.21 * Math.max(place.width, place.height) * CELL : 0)) * scale;
  return { left: offset.x + place.x * CELL * scale - reach, top: offset.y + place.y * CELL * scale - reach, width: place.width * CELL * scale + reach * 2, height: place.height * CELL * scale + reach * 2 };
}

/** The smallest scale a fit may use on a desktop canvas; a phone's is higher (`PHONE_MIN_SCALE`). */
const MIN_SCALE = 0.4;
/** DC-18: under 640 the tables stay at 80% or more (about 45px, labels at 9px+ before the zoom, 12px held): the plan scrolls inside the canvas instead of shrinking to fit. */
export const PHONE_MIN_SCALE = 0.8;

/**
 * V11: the scale and offset that fit the tables in the `room`: their bounds (a cell and a half of margin round them) in both
 * directions, centred. S12: when, so fitted, a table (with its chairs) would sit under the floating controls, the fit is made again
 * in the room between them (the top and bottom bands they take, full width), so every table can be grabbed; a floor where none
 * would collide keeps the plain fit. DC-18: the scale never goes under `minScale`; a plan bigger than the room at that scale
 * starts at its top left (the margin kept) and `extent` is the size it needs, which the canvas scrolls.
 */
export function fitView(room: { width: number; height: number }, tables: readonly Place[], minScale = MIN_SCALE): { scale: number; offset: { x: number; y: number }; extent: { width: number; height: number } } {
  if (room.width <= 0 || room.height <= 0) return { scale: 1, offset: { x: 0, y: 0 }, extent: { width: Math.max(0, room.width), height: Math.max(0, room.height) } };
  const bounds = tables.length
    ? tables.reduce(
        (box, table) => ({ x0: Math.min(box.x0, table.x), y0: Math.min(box.y0, table.y), x1: Math.max(box.x1, table.x + table.width), y1: Math.max(box.y1, table.y + table.height) }),
        { x0: Number.POSITIVE_INFINITY, y0: Number.POSITIVE_INFINITY, x1: Number.NEGATIVE_INFINITY, y1: Number.NEGATIVE_INFINITY },
      )
    : { x0: 0, y0: 0, x1: 1, y1: 1 };
  const within = (top: number, height: number) => {
    const scale = Math.min(2.2, Math.max(minScale, Math.min(room.width / ((bounds.x1 - bounds.x0 + 3) * CELL), height / ((bounds.y1 - bounds.y0 + 3) * CELL))));
    const planWidth = (bounds.x1 - bounds.x0 + 3) * CELL * scale;
    const planHeight = (bounds.y1 - bounds.y0 + 3) * CELL * scale;
    const x = planWidth <= room.width ? room.width / 2 - ((bounds.x0 + bounds.x1) / 2) * CELL * scale : (1.5 - bounds.x0) * CELL * scale;
    const y = planHeight <= height ? top + height / 2 - ((bounds.y0 + bounds.y1) / 2) * CELL * scale : top + (1.5 - bounds.y0) * CELL * scale;
    const below = top > 0 ? CONTROLS_ROOM.bottom : 0;
    return { scale, offset: { x, y }, extent: { width: Math.max(room.width, planWidth), height: Math.max(room.height, top + planHeight + below) } };
  };
  const whole = within(0, room.height);
  const corners: Box[] = [
    { left: room.width - CONTROLS_ROOM.width, top: 0, width: CONTROLS_ROOM.width, height: CONTROLS_ROOM.top },
    { left: room.width - CONTROLS_ROOM.width, top: room.height - CONTROLS_ROOM.bottom, width: CONTROLS_ROOM.width, height: CONTROLS_ROOM.bottom },
  ];
  const covered = tables.some((table) => {
    const box = boxAt(table, whole.scale, whole.offset);
    return corners.some((corner) => meets(box, corner));
  });
  return covered ? within(CONTROLS_ROOM.top, Math.max(CELL, room.height - CONTROLS_ROOM.top - CONTROLS_ROOM.bottom)) : whole;
}

/** DC-16, DC-17: the room kept between a chosen table (with its chairs) and the panel it is panned clear of, in px. */
const PAN_MARGIN = 24;

/**
 * DC-16: how far to move the plan left so the chosen table's `box` (with its chairs, in the canvas's pixels) stands clear of the
 * drawer lying over the canvas's right edge (`cover`, in the same pixels): by the overlap plus `PAN_MARGIN`. A table clear of the
 * drawer stays where it is, and the move never pushes the table's own left edge out of the canvas.
 * QA round 3: `avoid` are the boxes of the controls floating over the canvas (Add table, the zoom bar, which step left of the drawer
 * with it). A table that, once moved left, still stands under one moves up or down out of it (down from one in the top half of the canvas,
 * which is `height` high, up from one in the bottom half), by `PAN_MARGIN` clear and never out of the canvas.
 */
export function panClear(box: Box, cover: Box | null, avoid: readonly Box[] = [], height = Number.POSITIVE_INFINITY): { x: number; y: number } {
  const covered = cover !== null && cover.width > 0 && cover.height > 0 && meets(box, cover);
  const x = covered ? Math.max(cover.left - PAN_MARGIN - (box.left + box.width), -Math.max(0, box.left)) : 0;
  const moved = { ...box, left: box.left + x };
  const hit = avoid.find((control) => control.width > 0 && control.height > 0 && meets(moved, control));
  if (!hit) return { x, y: 0 };
  const below = hit.top + hit.height / 2 < height / 2;
  const wanted = below ? hit.top + hit.height + PAN_MARGIN - moved.top : hit.top - PAN_MARGIN - (moved.top + moved.height);
  const y = Math.max(-moved.top, Math.min(wanted, height - (moved.top + moved.height)));
  return { x, y };
}

/**
 * DC-17 (second try): the part of the canvas a bottom sheet leaves free, in the canvas's own client pixels: from the top of what the
 * screen shows of it to the sheet's top edge, both read from the rects of the canvas (`view`) and the sheet (`cover`) as they stand once
 * the sheet is open. The first try moved the plan inside the canvas and could not take the table past the canvas's own top, which lies
 * below the sheet's top on a phone.
 */
export function stripOf(view: { top: number; height: number }, cover: { top: number }): { top: number; bottom: number } {
  const top = Math.max(0, -view.top);
  const bottom = Math.min(view.height, cover.top - view.top);
  return { top, bottom: Math.max(bottom, top + 1) };
}

/**
 * DC-17: where to scroll the canvas so the chosen table's `box` (with its chairs, in the content's pixels) sits centred in the
 * `strip` the sheet leaves free (`stripOf`), and across the canvas. `content` is the scrollable size (the plan with the room reserved
 * under it, `reserveFor`); a box taller than the strip keeps its top at the strip's top.
 */
export function scrollToStrip(box: Box, strip: { top: number; bottom: number }, view: { width: number; height: number }, content: { width: number; height: number }): { left: number; top: number } {
  const free = strip.bottom - strip.top;
  const boxTop = box.height <= free ? strip.top + (free - box.height) / 2 : strip.top;
  const within = (value: number, extent: number, size: number) => Math.min(Math.max(0, value), Math.max(0, extent - size));
  return { left: within(box.left + box.width / 2 - view.width / 2, content.width, view.width), top: within(box.top - boxTop, content.height, view.height) };
}

/** DC-17: the blank room under the plan while a sheet is open, so any table (the last row's too) can be scrolled up to the strip's middle. */
export function reserveFor(view: { height: number }, strip: { top: number; bottom: number }): number {
  return Math.max(0, Math.ceil(view.height - (strip.top + strip.bottom) / 2));
}

/** A press that moves less than this is a click (select), not a drag. */
const DRAG_THRESHOLD = 4;

interface Drag {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  start: Place;
  moved: boolean;
}

/**
 * RST5 (D-330): a floor drawn on its grid, the tables where they sit (`places`: the saved place, or where
 * the person dragged it since). A table is dragged to a cell, moved a cell at a time by the arrow keys once
 * focused, turned 45 degrees by R (or the turn button beside the selected table) and opened (to rename, resize
 * or switch off) by a double click or Enter. A switched-off table is drawn dashed; one sitting on another is
 * marked, since the till would draw them over each other.
 *
 * L10: each table is drawn by the shared card in editor mode (`FloorTableCard`): its top by shape and size, one neutral seat
 * mark per seat round it, turned by its rotation with the name kept upright, a ring when chosen. The canvas fills the room its
 * parent gives it (a faint dot grid to every edge) and opens zoomed to fit the tables (`zoom="fit"`; a number is a fixed
 * scale, and `onScale` tells the toolbar the scale in use). Places stay in grid cells whatever the scale: a drag is
 * divided by it.
 *
 * The grid counts from the left edge whatever the language's direction (the API's `x`), so the canvas is
 * drawn left to right in every language.
 */
/**
 * The canvas's dot grid: one dot at every cell corner, lined up with the cells wherever the plan is drawn, panned and scrolled
 * (it lies in the scrolled box). An SVG pattern in the ink-3 token, not a gradient (D-79).
 */
function DotGrid({ cell, x, y }: { cell: number; x: number; y: number }) {
  const id = useId();
  return (
    <svg aria-hidden className="pointer-events-none absolute inset-0 size-full text-subtle-foreground/30" data-floor-grid="">
      <defs>
        <pattern id={id} width={cell} height={cell} patternUnits="userSpaceOnUse" x={x - cell / 2} y={y - cell / 2}>
          <circle cx={cell / 2} cy={cell / 2} r={1} fill="currentColor" />
        </pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

export function FloorCanvas({
  tables,
  places,
  selectedId,
  overlaps,
  disabled,
  onSelect,
  onMove,
  onOpen,
  onTap,
  onAnnounce,
  zoom = "fit",
  onScale,
  look = null,
  minScale = MIN_SCALE,
  overlay = null,
  overlayKind = "drawer",
  avoid = null,
}: {
  tables: readonly RestaurantTable[];
  places: ReadonlyMap<string, Place>;
  selectedId: string | null;
  overlaps: ReadonlySet<string>;
  disabled?: boolean;
  onSelect: (id: string | null) => void;
  onMove: (id: string, place: Place) => void;
  onOpen: (id: string) => void;
  /** V11: a table pressed and let go without a drag (the editor opens its drawer then, never mid-drag). */
  onTap?: (id: string) => void;
  /**
   * A table put somewhere by the keyboard (an arrow, a turn) or dropped by a drag, once and where it ended: what the editor
   * says to a screen reader (a drag says nothing while it moves: that would be one announcement per cell).
   */
  onAnnounce?: (change: { id: string; place: Place; kind: "move" | "turn" }) => void;
  zoom?: "fit" | number;
  onScale?: (scale: number) => void;
  /** FLOOR: the table being changed, drawn as its form says until it is saved or reset. */
  look?: TableLook | null;
  /** DC-18: the smallest scale the fit may use (a phone's is `PHONE_MIN_SCALE`: the plan scrolls rather than shrinks). */
  minScale?: number;
  /** DC-16, DC-17: the panel lying over the canvas (the drawer or the sheet), or none: the chosen table is moved clear of it. */
  overlay?: HTMLElement | null;
  /** Which panel `overlay` is: a drawer pans the plan clear of it; a bottom sheet scrolls the table into the strip above it. */
  overlayKind?: "drawer" | "sheet";
  /** QA round 3: the layer of floating controls (floor-canvas-controls.tsx): a table panned clear of the drawer is not left under one of them. */
  avoid?: HTMLElement | null;
}) {
  const tGu = useTranslations("glowUp.restaurant");
  const drag = useRef<Drag | null>(null);
  const placeOf = (table: RestaurantTable): Place => places.get(table.id) ?? table;
  /** Where the table is drawn: its place, with the size and turn of changes not saved yet. */
  const drawnOf = (table: RestaurantTable): Place => {
    const place = placeOf(table);
    return look?.id === table.id ? { ...place, width: look.width, height: look.height, rotation: look.rotation ?? place.rotation } : place;
  };
  const viewport = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const node = viewport.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => setRoom({ width: Math.floor(entry?.contentRect.width ?? 0), height: Math.floor(entry?.contentRect.height ?? 0) }));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // The fit looks at where the tables are saved, so a drag does not zoom the canvas under the finger (fitView).
  const fitted = fitView(room, tables, minScale);
  const fit = zoom === "fit";
  const scale = fit ? fitted.scale : zoom;
  const offset = fit ? fitted.offset : { x: 0, y: 0 };
  // A fit that cannot shrink more (a phone) leaves a plan bigger than the canvas: it scrolls.
  const scrolls = fit && (fitted.extent.width > room.width + 0.5 || fitted.extent.height > room.height + 0.5);
  /** The plan moved clear of the drawer over it (reset when the drawer closes, so the earlier view returns). */
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const drawer = overlay !== null && overlayKind === "drawer" ? overlay : null;
  const sheet = overlay !== null && overlayKind === "sheet" ? overlay : null;
  /** DC-17: the blank room kept under the plan while a sheet is open, and a count that re-reads the sheet when it changes size. */
  const [reserve, setReserve] = useState(0);
  const [sheetSize, setSheetSize] = useState(0);
  const scrolledBefore = useRef<{ left: number; top: number } | null>(null);
  /** A table's box on screen with its chairs (a turned table reaches further at its corners). */
  const boxOf = (place: Place): Box => boxAt(place, scale, offset);
  useEffect(() => {
    onScale?.(scale);
  }, [scale, onScale]);
  // What the pan reads is kept here so a drag (which moves the table under the pointer) never moves the plan.
  const latest = useRef({ tables, drawnOf, boxOf });
  useLayoutEffect(() => {
    latest.current = { tables, drawnOf, boxOf };
  });
  useLayoutEffect(() => {
    const node = viewport.current;
    const table = selectedId ? latest.current.tables.find((each) => each.id === selectedId) : undefined;
    if (!node || !drawer || !table) {
      setPan((was) => (was.x === 0 && was.y === 0 ? was : { x: 0, y: 0 }));
      return;
    }
    const view = node.getBoundingClientRect();
    const cover = drawer.getBoundingClientRect();
    const controls = Array.from(avoid?.children ?? []).map((control) => {
      const rect = control.getBoundingClientRect();
      return { left: rect.left - view.left, top: rect.top - view.top, width: rect.width, height: rect.height };
    });
    const next = panClear(latest.current.boxOf(latest.current.drawnOf(table)), { left: cover.left - view.left, top: cover.top - view.top, width: cover.width, height: cover.height }, controls, view.height);
    setPan((was) => (was.x === next.x && was.y === next.y ? was : next));
  }, [drawer, avoid, selectedId, scale, room.width, room.height, offset.x, offset.y]);

  // DC-17: a sheet over the canvas's bottom. It is measured once it is open (its rect is read here, in the commit after it mounted, and
  // again whenever it changes size), the plan gets blank room under it, and the canvas is scrolled so the chosen table stands centred in
  // the strip above the sheet. The scroll the person had is put back when the sheet closes.
  useEffect(() => {
    if (!sheet || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setSheetSize((count) => count + 1));
    observer.observe(sheet);
    return () => observer.disconnect();
  }, [sheet]);
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!node || !sheet) {
      setReserve(0);
      return;
    }
    const view = node.getBoundingClientRect();
    const next = reserveFor(view, stripOf(view, sheet.getBoundingClientRect()));
    setReserve((was) => (was === next ? was : next));
  }, [sheet, sheetSize, room.height]);
  const { cols, rows } = canvasSize(tables.map(drawnOf));
  const wrapWidth = Math.max(cols * CELL, Math.floor(room.width / scale));
  const wrapHeight = Math.max(rows * CELL, Math.floor(room.height / scale));
  const contentHeight = (fit ? fitted.extent.height : wrapHeight * scale) + reserve;
  const contentWidth = fit ? fitted.extent.width : wrapWidth * scale;
  useLayoutEffect(() => {
    const node = viewport.current;
    const table = selectedId ? latest.current.tables.find((each) => each.id === selectedId) : undefined;
    if (!node || !sheet) {
      if (node && scrolledBefore.current) {
        node.scrollLeft = scrolledBefore.current.left;
        node.scrollTop = scrolledBefore.current.top;
      }
      scrolledBefore.current = null;
      return;
    }
    if (!table) return;
    scrolledBefore.current ??= { left: node.scrollLeft, top: node.scrollTop };
    const view = node.getBoundingClientRect();
    const to = scrollToStrip(latest.current.boxOf(latest.current.drawnOf(table)), stripOf(view, sheet.getBoundingClientRect()), { width: view.width, height: view.height }, { width: contentWidth, height: contentHeight });
    node.scrollLeft = to.left;
    node.scrollTop = to.top;
  }, [sheet, selectedId, sheetSize, reserve, scale, room.width, room.height, offset.x, offset.y, contentWidth, contentHeight]);

  const down = (table: RestaurantTable) => (event: PointerEvent<HTMLButtonElement>) => {
    if (disabled || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { id: table.id, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, start: placeOf(table), moved: false };
    onSelect(table.id);
  };

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== event.pointerId) return;
    const dx = event.clientX - current.startX;
    const dy = event.clientY - current.startY;
    if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    current.moved = true;
    const next = dragTo(current.start, dx / scale, dy / scale, CELL);
    const now = places.get(current.id) ?? current.start;
    if (next.x !== now.x || next.y !== now.y) onMove(current.id, next);
  };

  const up = (event: PointerEvent<HTMLButtonElement>) => {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (!drag.current.moved) onTap?.(drag.current.id);
    else {
      const dropped = places.get(drag.current.id);
      if (dropped) onAnnounce?.({ id: drag.current.id, place: dropped, kind: "move" });
    }
    drag.current = null;
  };

  /** The table turned one step: a new place (the corner and size kept) that carries the rotation. */
  const turn = (table: RestaurantTable) => {
    const place = placeOf(table);
    onSelect(table.id);
    const turned = clampPlace({ x: place.x, y: place.y, width: place.width, height: place.height, rotation: nextRotation(place.rotation ?? 0) });
    onMove(table.id, turned);
    onAnnounce?.({ id: table.id, place: turned, kind: "turn" });
  };

  const key = (table: RestaurantTable) => (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      onOpen(table.id);
      return;
    }
    if (disabled) return;
    if ((event.key === "r" || event.key === "R") && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      turn(table);
      return;
    }
    const next = nudge(placeOf(table), event.key, event.shiftKey);
    if (!next) return;
    event.preventDefault();
    onSelect(table.id);
    onMove(table.id, next);
    onAnnounce?.({ id: table.id, place: next, kind: "move" });
  };

  return (
    <div
      ref={viewport}
      className={cn("min-h-0 flex-1 bg-subtle", fit && !scrolls && !sheet ? "overflow-hidden" : "overflow-auto")}
      dir="ltr"
      data-floor-canvas=""
      data-scale={scale.toFixed(2)}
      onPointerDown={(event) => {
        // A press on the empty canvas (not on a table or the turn button) lets the chosen table go.
        if (!(event.target as HTMLElement).closest("button")) onSelect(null);
      }}
    >
      <div className="relative" style={{ width: contentWidth, height: contentHeight }}>
        <DotGrid cell={CELL * scale} x={offset.x + pan.x} y={offset.y + pan.y} />
        {/* The plan and the turn button move together when a panel pushes the chosen table aside (200ms, none with reduced motion). */}
        <div className="absolute inset-0 transition-transform duration-(--motion-base) ease-out motion-reduce:transition-none" style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }} data-floor-pan={pan.x || pan.y ? `${pan.x},${pan.y}` : undefined}>
          <div
            role="presentation"
            className="absolute start-0 top-0 origin-top-left"
            style={{
              width: wrapWidth,
              height: wrapHeight,
              transform: `translate(${offset.x}px, ${offset.y}px) scale(${scale})`,
            }}
          >
            {tables.map((table) => {
              const place = drawnOf(table);
              const shown = look?.id === table.id ? look : null;
              const selected = table.id === selectedId;
              const moved = places.has(table.id);
              const rotation = place.rotation ?? 0;
              const width = place.width * CELL;
              const height = place.height * CELL;
              return (
                <button
                  key={table.id}
                  type="button"
                  className={cn("group absolute block touch-none select-none text-center outline-none", disabled ? "cursor-default" : "cursor-grab active:cursor-grabbing")}
                  style={{ left: place.x * CELL, top: place.y * CELL, width, height }}
                  aria-pressed={selected}
                  onPointerDown={down(table)}
                  onPointerMove={move}
                  onPointerUp={up}
                  onPointerCancel={up}
                  onDoubleClick={() => onOpen(table.id)}
                  onKeyDown={key(table)}
                  data-floor-table={table.name}
                  data-moved={moved ? "" : undefined}
                  data-rotation={rotation || undefined}
                  data-draft={shown ? "" : undefined}
                >
                  <FloorTableCard
                    mode="editor"
                    name={shown ? shown.name : table.name}
                    seats={shown ? shown.seats : table.seats}
                    shape={shown ? shown.shape : table.shape}
                    width={width}
                    height={height}
                    rotation={rotation}
                    selected={selected}
                    inactive={!table.isActive}
                    overlapping={overlaps.has(table.id)}
                    draft={Boolean(shown)}
                  />
                </button>
              );
            })}
          </div>
          {/* The turn button stays one size whatever the zoom: it sits over the canvas, not in it; V11: outside the table's top
              edge, never over another table (handlePlace). */}
          {tables.map((table) => {
            if (table.id !== selectedId || disabled) return null;
            const spot = handlePlace([boxOf(drawnOf(table)), ...tables.filter((other) => other.id !== table.id).map((other) => boxOf(drawnOf(other)))]);
            return (
              <IconButton
                key={table.id}
                label={tGu("rotateTable")}
                title={tGu("rotateTable")}
                variant="secondary"
                size="sm"
                tooltip={false}
                className="absolute z-10 bg-card"
                style={{ left: spot.left, top: spot.top }}
                onClick={() => turn(table)}
                data-rotate-table={table.name}
              >
                <RotateCw className="size-4" />
              </IconButton>
            );
          })}
        </div>
      </div>
    </div>
  );
}
