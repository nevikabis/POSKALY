"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { ChevronRight } from "@/components/icons/i/chevron-right";
import { cn } from "@/lib/utils";
import { IconButton } from "./icon-button";

/**
 * MR-4, MR-7: the frame around a table whose columns scroll sideways. A phone paints no scrollbar (the
 * browser's phone view hides it outright), so a shadow and an arrow mark the physical edge that still has
 * columns past it, and the arrow scrolls by most of the width; a desktop also paints the scrollbar
 * (`scrollbar-visible` on the table's own box). It measures the `Table`'s scroll box (`data-slot=
 * "table-container"`) on scroll and resize, right to left included, so the arrows sit on the physical
 * left or right (an exception in apps/web/tests/language/logical-utilities.test.ts).
 */
export function TableScrollFrame({
  children,
  className,
  labels,
}: {
  children: ReactNode;
  className?: string;
  /** The arrows' names in the reader's language ("Scroll left", "Scroll right"). */
  labels: { left: string; right: string };
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ left: false, right: false });
  // What the arrows show now, kept beside the state so a measure that finds nothing new sets nothing.
  const shown = useRef(more);
  const scrollBox = useCallback(() => frame.current?.querySelector<HTMLElement>('[data-slot="table-container"]') ?? null, []);
  const measure = useCallback(() => {
    const box = scrollBox();
    if (!box) return;
    const max = box.scrollWidth - box.clientWidth;
    // Right to left counts scrollLeft from 0 down to -max: |scrollLeft| is then what lies past the right edge.
    const rtl = getComputedStyle(box).direction === "rtl";
    const pastLeft = rtl ? max - Math.abs(box.scrollLeft) : box.scrollLeft;
    const left = max > 1 && pastLeft > 1;
    const right = max > 1 && max - pastLeft > 1;
    if (shown.current.left === left && shown.current.right === right) return;
    shown.current = { left, right };
    setMore(shown.current);
  }, [scrollBox]);
  useEffect(() => {
    const box = scrollBox();
    if (!box) return;
    measure();
    box.addEventListener("scroll", measure, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(box);
    const table = box.firstElementChild;
    if (table) observer?.observe(table);
    return () => {
      box.removeEventListener("scroll", measure);
      observer?.disconnect();
    };
  }, [scrollBox, measure]);
  const scrollBy = (direction: 1 | -1) => {
    const box = scrollBox();
    box?.scrollBy({ left: direction * box.clientWidth * 0.8, behavior: "smooth" });
  };
  // The kit's round icon button (its name is the aria-label; no tooltip: the arrow says what it does).
  const arrow = "pointer-events-auto absolute top-1/2 -translate-y-1/2 shadow-e1";

  return (
    <div ref={frame} className={cn("relative", className)}>
      {more.left ? (
        <div className="pointer-events-none absolute inset-y-0 left-0 z-10 w-12">
          <IconButton label={labels.left} variant="secondary" size="sm" tooltip={false} onClick={() => scrollBy(-1)} className={cn(arrow, "left-1")} data-testid="table-scroll-left">
            <ChevronLeft className="size-4" aria-hidden />
          </IconButton>
        </div>
      ) : null}
      {more.right ? (
        <div className="pointer-events-none absolute inset-y-0 right-0 z-10 w-12">
          <IconButton label={labels.right} variant="secondary" size="sm" tooltip={false} onClick={() => scrollBy(1)} className={cn(arrow, "right-1")} data-testid="table-scroll-right">
            <ChevronRight className="size-4" aria-hidden />
          </IconButton>
        </div>
      ) : null}
      {children}
    </div>
  );
}

/**
 * MR-7: below sm a list shows every column. A column hidden until a breakpoint (`hidden lg:table-cell`) shows
 * on a phone too, where the table scrolls sideways inside its TableScrollFrame; from sm up the column's own
 * breakpoints hold.
 */
export function phoneShowsColumn(className?: string): string | undefined {
  return className && /(^|\s)hidden(\s|$)/.test(className) ? `${className} max-sm:table-cell` : className;
}
