"use client";

import { useEffect, useRef, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { canvasSize, dragTo, nudge, resizeByKey, resizeTo, type Place } from "@/lib/layout-plan/geometry";
import { cn } from "@/lib/utils";

/**
 * D-820: a layout editor's canvas, for any kind of thing laid out on a grid (a hotel's rooms; a restaurant's floor could use it).
 * The caller says what the items are and how each is drawn (`renderItem`, inside the box the canvas gives it); the canvas owns
 * how they are moved: a drag with the mouse or a finger (to the nearest cell, the canvas scrolling when the item is held at its
 * edge), the arrow keys (one cell; with Shift the size), a handle at the bottom right corner to resize, and the mark on an item that
 * sits on another. It never decides what a place means: every change is given back to the caller (`onMove`).
 *
 * The plan scrolls inside its box and holds its own touches: an item and its handle take no browser pan (`touch-action: none`), and
 * the box keeps its scroll to itself (`overscroll-behavior: contain`), so dragging a room never drags the page.
 * The restaurant's floor editor keeps its own canvas (components/restaurant/floor-canvas.tsx): it zooms and fits, pans a table clear of
 * its drawer and sheet, turns tables with chairs, and must look and behave exactly as before; this one is fixed-scale and scrolls.
 * The grid counts from the left edge whatever the language's direction, so the canvas is drawn left to right in every language.
 */

/** A press that moves less than this (px) is a click, not a drag. */
const DRAG_THRESHOLD = 4;
/** Held within this many px of the box's edge, a drag scrolls the box. */
const EDGE = 36;
/** px scrolled per frame at the very edge. */
const EDGE_SPEED = 14;
/** The resize handle's side: a touch target. */
const HANDLE = 24;

export interface PlanItemState {
  place: Place;
  /** The item's box on the canvas, in px. */
  width: number;
  height: number;
  selected: boolean;
  /** The item sits on another one. */
  overlapping: boolean;
}

interface Gesture {
  id: string;
  kind: "move" | "resize";
  pointerId: number;
  startX: number;
  startY: number;
  scrollX: number;
  scrollY: number;
  start: Place;
  moved: boolean;
}

export function PlanEditorCanvas<T extends { id: string }>({
  items,
  places,
  cell,
  selectedId,
  overlaps,
  disabled = false,
  label,
  itemLabel,
  resizeLabel,
  onSelect,
  onMove,
  renderItem,
  className,
}: {
  items: readonly T[];
  /** Where each item is drawn now (an item without one is not drawn). */
  places: ReadonlyMap<string, Place>;
  /** One grid unit, in px. */
  cell: number;
  selectedId: string | null;
  /** The ids of the items that sit on another. */
  overlaps: ReadonlySet<string>;
  disabled?: boolean;
  /** What the group of items is called. */
  label: string;
  /** What an item is called (its button's name). */
  itemLabel: (item: T, state: { overlapping: boolean }) => string;
  /** What an item's resize handle is called. */
  resizeLabel: (item: T) => string;
  onSelect: (id: string | null) => void;
  onMove: (id: string, place: Place) => void;
  /** Draws the inside of an item's box. */
  renderItem: (item: T, state: PlanItemState) => ReactNode;
  className?: string;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const frame = useRef<number | null>(null);
  const latest = useRef({ places, onMove, cell });
  useEffect(() => {
    latest.current = { places, onMove, cell };
  });
  useEffect(() => () => {
    if (frame.current !== null) cancelAnimationFrame(frame.current);
  }, []);

  const { cols, rows } = canvasSize([...places.values()]);

  /** The gesture's result for the pointer where it is now, the box's own scroll since it began counted in. */
  const apply = () => {
    const current = gesture.current;
    const node = box.current;
    if (!current || !node) return;
    const dx = pointer.current.x - current.startX + (node.scrollLeft - current.scrollX);
    const dy = pointer.current.y - current.startY + (node.scrollTop - current.scrollY);
    if (!current.moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
    current.moved = true;
    const next = current.kind === "move" ? dragTo(current.start, dx, dy, latest.current.cell) : resizeTo(current.start, dx, dy, latest.current.cell);
    const now = latest.current.places.get(current.id) ?? current.start;
    if (next.x !== now.x || next.y !== now.y || next.width !== now.width || next.height !== now.height) latest.current.onMove(current.id, next);
  };

  /** While a drag is held at the box's edge the box scrolls (a finger cannot scroll it, the item has its touch). */
  const edgeScroll = () => {
    frame.current = null;
    const node = box.current;
    if (!gesture.current || !node) return;
    const rect = node.getBoundingClientRect();
    const push = (position: number, near: number, far: number) => (position < near + EDGE ? -Math.ceil(EDGE_SPEED * Math.min(1, (near + EDGE - position) / EDGE)) : position > far - EDGE ? Math.ceil(EDGE_SPEED * Math.min(1, (position - (far - EDGE)) / EDGE)) : 0);
    const sx = push(pointer.current.x, rect.left, rect.right);
    const sy = push(pointer.current.y, rect.top, rect.bottom);
    if (sx === 0 && sy === 0) return;
    const before = { left: node.scrollLeft, top: node.scrollTop };
    node.scrollLeft += sx;
    node.scrollTop += sy;
    if (node.scrollLeft !== before.left || node.scrollTop !== before.top) apply();
    frame.current = requestAnimationFrame(edgeScroll);
  };

  const begin = (item: T, kind: Gesture["kind"]) => (event: PointerEvent<HTMLElement>) => {
    // Only a press on the empty canvas reaches its own handler (it lets the chosen item go).
    event.stopPropagation();
    const place = places.get(item.id);
    if (disabled || event.button !== 0 || !place || !box.current) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { x: event.clientX, y: event.clientY };
    gesture.current = { id: item.id, kind, pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, scrollX: box.current.scrollLeft, scrollY: box.current.scrollTop, start: place, moved: false };
    onSelect(item.id);
  };
  const track = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.pointerId !== event.pointerId) return;
    pointer.current = { x: event.clientX, y: event.clientY };
    apply();
    if (gesture.current.moved && frame.current === null) frame.current = requestAnimationFrame(edgeScroll);
  };
  const end = (event: PointerEvent<HTMLElement>) => {
    if (gesture.current?.pointerId !== event.pointerId) return;
    gesture.current = null;
  };

  const press = (item: T) => (event: KeyboardEvent<HTMLElement>) => {
    const place = places.get(item.id);
    if (disabled || !place || event.altKey || event.ctrlKey || event.metaKey) return;
    const next = event.shiftKey ? resizeByKey(place, event.key) : nudge(place, event.key);
    if (!next) return;
    event.preventDefault();
    onSelect(item.id);
    onMove(item.id, next);
  };

  return (
    <div
      ref={box}
      className={cn("relative min-h-0 flex-1 touch-pan-x touch-pan-y overflow-auto overscroll-contain bg-subtle", className)}
      dir="ltr"
      data-plan-canvas=""
      onPointerDown={() => onSelect(null)}
    >
      <div role="group" aria-label={label} className="relative" style={{ width: cols * cell, height: rows * cell }} data-plan-ground="">
        {/* The grid: a dot at every cell's corner. */}
        <svg aria-hidden className="pointer-events-none absolute inset-0 text-ink-3 opacity-40" width={cols * cell} height={rows * cell}>
          <defs>
            <pattern id="plan-dots" width={cell} height={cell} patternUnits="userSpaceOnUse">
              <circle cx={1} cy={1} r={1} fill="currentColor" />
            </pattern>
          </defs>
          <rect width="100%" height="100%" fill="url(#plan-dots)" />
        </svg>
        {items.map((item) => {
          const place = places.get(item.id);
          if (!place) return null;
          const selected = item.id === selectedId;
          const overlapping = overlaps.has(item.id);
          const width = place.width * cell;
          const height = place.height * cell;
          const style: CSSProperties = { left: place.x * cell, top: place.y * cell, width, height };
          return (
            <div key={item.id} className={cn("absolute", selected ? "z-10" : "")} style={style}>
              <button
                type="button"
                className={cn(
                  "absolute inset-0 block touch-none select-none overflow-hidden rounded-2xl text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
                  disabled ? "cursor-default" : "cursor-grab active:cursor-grabbing",
                  selected ? "ring-[3px] ring-foreground" : "",
                  overlapping ? "outline-2 outline-offset-0 outline-status-danger" : "",
                )}
                aria-pressed={selected}
                aria-label={itemLabel(item, { overlapping })}
                onPointerDown={begin(item, "move")}
                onPointerMove={track}
                onPointerUp={end}
                onPointerCancel={end}
                onKeyDown={press(item)}
                data-plan-item={item.id}
                data-overlapping={overlapping ? "" : undefined}
              >
                {renderItem(item, { place, width, height, selected, overlapping })}
              </button>
              {selected && !disabled ? (
                <button
                  type="button"
                  tabIndex={-1}
                  aria-label={resizeLabel(item)}
                  className="absolute -bottom-2 -end-2 z-10 flex touch-none cursor-nwse-resize items-center justify-center rounded-md border-2 border-foreground bg-card outline-none focus-visible:ring-[3px] focus-visible:ring-ring"
                  style={{ width: HANDLE, height: HANDLE }}
                  onPointerDown={begin(item, "resize")}
                  onPointerMove={track}
                  onPointerUp={end}
                  onPointerCancel={end}
                  data-plan-resize={item.id}
                >
                  <span aria-hidden className="size-2 rounded-sm bg-foreground" />
                </button>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
