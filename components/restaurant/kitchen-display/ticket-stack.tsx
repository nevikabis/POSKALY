"use client";

import { Children, isValidElement, useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The stack's row track, and the space between two cards (px). */
const TRACK = 4;
const GAP = 8;

/** One card: it takes as many of the stack's 4 px rows as it is tall, measured again whenever its height changes. */
function StackItem({ children }: { children: ReactNode }) {
  const item = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = item.current;
    if (!element) return;
    const measure = () => {
      element.style.gridRowEnd = `span ${Math.max(1, Math.ceil((element.offsetHeight + GAP) / TRACK))}`;
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const resize = new ResizeObserver(measure);
    resize.observe(element);
    return () => resize.disconnect();
  }, []);
  return (
    <div ref={item} className="min-w-0">
      {children}
    </div>
  );
}

/**
 * POS-143: a column's cards side by side, each under the shortest lane (the grid's own placement, over rows of 4 px), so a
 * ticket of two dishes leaves no hole beside one of ten. The cards stay in the board's order in the page and never change
 * their parent: one that moves over keeps its focus and its open menu. `className` says how many lanes.
 */
export function TicketStack({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cn("grid items-start gap-x-2", className)} style={{ gridAutoRows: TRACK }} data-kitchen-stack="">
      {Children.map(children, (child) => (isValidElement(child) ? <StackItem key={child.key}>{child}</StackItem> : child))}
    </div>
  );
}
