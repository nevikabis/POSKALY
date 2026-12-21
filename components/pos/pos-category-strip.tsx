"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { Star } from "@/components/icons/i/star";
import { Button } from "@/components/ui/button";
import { useHoverPick } from "@/components/pos/use-hover-pick";
import { cn } from "@/lib/utils";
import type { POSCategory } from "@/lib/pos/pos-types";

type RailEdges = { left: boolean; right: boolean; /** The row is too short for arrows and a wide fade (an Aisle strip beside its view controls). */ narrow: boolean };
const NO_EDGES: RailEdges = { left: false, right: false, narrow: false };

/** Under this width (px) the row is narrow (the Aisle's, beside its view controls): smaller arrows and a shorter fade, so a pill is still left clear. */
export const NARROW_STRIP_PX = 420;
/** The fade that hides a pill under an arrow (set on the row), the narrow row's, and the short one where there are no arrows (px). */
const WIDE_FADE_PX = 104;
const NARROW_FADE_PX = 60;
const SHORT_FADE_PX = 24;

/** Which sides of a horizontally scrolling row still hide content (main-app's `useRailEdges`), and whether the row is narrow. */
function useRailEdges<T extends HTMLElement>(ref: React.RefObject<T | null>): { edges: RailEdges; measure: () => void } {
  const [edges, setEdges] = React.useState<RailEdges>(NO_EDGES);
  const measure = React.useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const max = el.scrollWidth - el.clientWidth;
    // In RTL `scrollLeft` runs from -max to 0, so the two sides swap.
    const rtl = getComputedStyle(el).direction === "rtl";
    const left = (rtl ? max + el.scrollLeft : el.scrollLeft) > 4;
    const right = (rtl ? -el.scrollLeft : max - el.scrollLeft) > 4;
    const narrow = el.clientWidth < NARROW_STRIP_PX;
    setEdges((current) => (current.left === left && current.right === right && current.narrow === narrow ? current : { left, right, narrow }));
  }, [ref]);
  React.useEffect(() => {
    const el = ref.current;
    if (!el) return;
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    for (const child of Array.from(el.children)) observer.observe(child);
    return () => observer.disconnect();
  }, [measure, ref]);
  return { edges, measure };
}

/** A mouse drag moves the row only after the pointer has gone this far (px): a click that wobbles is still a click. */
export const STRIP_DRAG_PX = 6;

/**
 * The POS category pills (main-app's pos-category-strip): a row that scrolls
 * on its own box, with arrows and an edge fade only on the side that hides
 * pills, and that a mouse can drag (COUNTER-2 §4.8; the wheel, the arrows and
 * the touch scroll stay). Its order: the Favourites star (icon only, only when
 * the till has favourites), All, then the categories.
 */
export function POSCategoryStrip({
  categories,
  selectedCategory,
  onSelect,
  favourites,
  trailing,
}: {
  categories: POSCategory[];
  selectedCategory: string;
  onSelect: (categoryId: string) => void;
  /** Present only when the till has favourites: the star chip before All. */
  favourites?: { value: string; label: string };
  /** Drawn at the row's end, past the last pill (the terminal's stock filter). */
  trailing?: React.ReactNode;
}) {
  const t = useTranslations("pos");
  const railRef = React.useRef<HTMLDivElement>(null);
  const { edges, measure } = useRailEdges(railRef);
  // V6: pills that arrive after the first paint (the catalogue loading) widen the row without resizing its box: measure again.
  React.useEffect(() => {
    measure();
  }, [categories, favourites, measure]);

  const scrollByPage = (direction: -1 | 1) => {
    const el = railRef.current;
    if (!el) return;
    el.scrollBy({ left: direction * Math.floor(el.clientWidth * 0.7), behavior: "smooth" });
  };

  // A mouse wheel only scrolls vertically; a vertical notch turns the row instead of doing nothing.
  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
    if (el.scrollWidth <= el.clientWidth) return;
    const rtl = getComputedStyle(el).direction === "rtl";
    el.scrollLeft += rtl ? -event.deltaY : event.deltaY;
  };

  // Drag to scroll (a mouse; a finger scrolls the row itself): the row follows the pointer once it has moved six px, and the
  // click that ends a drag is not a pick.
  const drag = React.useRef<{ x: number; left: number; id: number; moved: boolean } | null>(null);
  const swallowClick = React.useRef(false);
  const [dragging, setDragging] = React.useState(false);
  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    swallowClick.current = false;
    if (event.pointerType !== "mouse" || event.button !== 0) return;
    drag.current = { x: event.clientX, left: event.currentTarget.scrollLeft, id: event.pointerId, moved: false };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const dx = event.clientX - d.x;
    if (!d.moved) {
      if (Math.abs(dx) <= STRIP_DRAG_PX) return;
      d.moved = true;
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // The pointer already ended: the drag ends with its pointerup.
      }
    }
    event.currentTarget.scrollLeft = d.left - dx;
  };
  const endDrag = () => {
    if (drag.current?.moved) swallowClick.current = true;
    drag.current = null;
    setDragging(false);
  };
  const onClickCapture = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  // Resting the mouse on a pill shows its products before any click (useHoverPick). A pick the
  // hover made leaves the row where it is: scrolling it would slide another pill under the mouse.
  const hoverPickedRef = React.useRef(false);
  const hoverPick = useHoverPick(selectedCategory, onSelect, () => {
    hoverPickedRef.current = true;
  });
  // A click on the chosen pill goes back to all, unless the hover chose it (useHoverPick.clicked).
  const choose = (value: string) => onSelect(hoverPick.clicked(value));
  const hoverProps = (value: string) => ({
    onPointerEnter: (event: React.PointerEvent) => hoverPick.enter(event, value),
    onPointerLeave: hoverPick.leave,
  });

  // Keep the picked pill in view without scrolling the POS shell's ancestors.
  React.useEffect(() => {
    if (hoverPickedRef.current) {
      hoverPickedRef.current = false;
      return;
    }
    const el = railRef.current;
    const active = el?.querySelector<HTMLElement>("[aria-pressed='true']");
    if (!el || !active) return;
    const rail = el.getBoundingClientRect();
    const box = active.getBoundingClientRect();
    // Clear of the fade the row draws on that side (and of the arrow under it), not just of its box.
    const inset = window.innerWidth < 640 ? SHORT_FADE_PX : el.clientWidth < NARROW_STRIP_PX ? NARROW_FADE_PX : WIDE_FADE_PX;
    const delta = box.left < rail.left + inset ? box.left - rail.left - inset : box.right > rail.right - inset ? box.right - rail.right + inset : 0;
    if (delta) el.scrollBy({ left: delta, behavior: "smooth" });
  }, [selectedCategory]);

  const pill = (active: boolean) =>
    cn(
      // TOUCH (owner, 26 Nov): 48px pills; the chosen one filled dark, the others on white with an edge. Chips stay neutral:
      // a category is not a state (COUNTER-2 §4.8).
      "inline-flex h-12 shrink-0 items-center justify-center rounded-full px-5 text-body font-medium transition-colors duration-150 active:scale-[0.97]",
      active ? "bg-foreground font-semibold text-background shadow-e1" : "border border-border bg-card text-foreground/80 hover:bg-muted hover:text-foreground",
    );
  // V6: the row itself fades out under an arrow (a mask, so it holds on a see-through card): hidden under the arrow and 8px
  // past it, then a wide fade, so no pill shows behind or beside an arrow. Where there are no arrows (under 640, a finger scrolls
  // the row; or a row under NARROW_STRIP_PX, the Aisle's beside its view controls, which has the wheel and the drag) the fade is a
  // short 24px edge: a narrow row keeps its pills readable (--strip-hide, --strip-fade, set on the row). A picked pill is scrolled
  // in past that fade.
  const mask = `linear-gradient(to right, ${edges.left ? "transparent 0, transparent var(--strip-hide), black var(--strip-fade)" : "black 0"}, ${edges.right ? "black calc(100% - var(--strip-fade)), transparent calc(100% - var(--strip-hide)), transparent 100%" : "black 100%"})`;
  // A narrow row keeps the arrows too, smaller (36, with the 44 hit area round them), so the cut-off end always says there is more (D-58).
  const arrow = cn(
    "absolute top-1/2 z-10 hidden -translate-y-1/2 items-center justify-center rounded-full border border-border bg-card text-foreground shadow-e1 transition-colors hover:bg-muted sm:flex",
    edges.narrow ? "size-9 after:absolute after:-inset-1 after:content-['']" : "size-11",
  );

  return (
    // A container: what sits at the row's end (the per-row choice, Add items' seat and course) shrinks to icons when the row is narrow
    // (`@max-[700px]`), so the categories keep the width.
    <div className="@container flex shrink-0 items-center border-b border-border bg-card">
      <div className="relative min-w-0 flex-1">
        <div
          ref={railRef}
          onScroll={measure}
          onWheel={onWheel}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
          onClickCapture={onClickCapture}
          style={edges.left || edges.right ? { maskImage: mask, WebkitMaskImage: mask } : undefined}
          className={cn("flex select-none gap-2 overflow-x-auto overscroll-x-contain px-3 py-3 [--strip-fade:24px] [--strip-hide:0px] [-ms-overflow-style:none] [scrollbar-width:none] sm:px-5 [&::-webkit-scrollbar]:hidden", edges.narrow ? "sm:[--strip-fade:60px] sm:[--strip-hide:36px]" : "sm:[--strip-fade:104px] sm:[--strip-hide:56px]", dragging ? "cursor-grabbing" : "cursor-grab")}
          data-category-strip=""
        >
          {/* The Favourites star: icon only, before All, only when the till has favourites. */}
          {favourites ? (
            <Button
              type="button"
              variant={null}
              size={null}
              aria-pressed={selectedCategory === favourites.value}
              aria-label={favourites.label}
              title={favourites.label}
              onClick={() => choose(favourites.value)}
              {...hoverProps(favourites.value)}
              className={cn(pill(selectedCategory === favourites.value), "size-12 px-0")}
              data-favourites-chip=""
            >
              <Star className="size-5" />
            </Button>
          ) : null}
          <Button type="button" variant={null} size={null} aria-pressed={selectedCategory === ""} onClick={() => choose("")} {...hoverProps("")} className={pill(selectedCategory === "")}>
            {t("allProducts")}
          </Button>
          {categories.map((cat) => (
            <Button
              key={cat._id}
              type="button"
              variant={null}
              size={null}
              aria-pressed={selectedCategory === cat._id}
              onClick={() => choose(cat._id)}
              {...hoverProps(cat._id)}
              className={pill(selectedCategory === cat._id)}
            >
              {cat.name}
            </Button>
          ))}
        </div>
        {edges.left && (
          <>
            <button type="button" onClick={() => scrollByPage(-1)} aria-label={t("scrollLeft")} className={cn(arrow, edges.narrow ? "left-0.5" : "left-2")}>
              <ChevronLeft className="h-5 w-5" />
            </button>
          </>
        )}
        {edges.right && (
          <>
            <button type="button" onClick={() => scrollByPage(1)} aria-label={t("scrollRight")} className={cn(arrow, edges.narrow ? "right-0.5" : "right-2")}>
              <ChevronRight className="h-5 w-5" />
            </button>
          </>
        )}
      </div>
      {/* After the last pill, outside the scrolling row so it never scrolls away (the per-row choice, the stock filter, Add items'
          seat and course), with room between it and the arrow. */}
      {trailing ? <div className="shrink-0 py-3 pe-3 ps-3 sm:pe-5 sm:ps-4">{trailing}</div> : null}
    </div>
  );
}
