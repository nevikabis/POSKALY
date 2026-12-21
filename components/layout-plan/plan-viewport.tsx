"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode, type Ref } from "react";
import { cn } from "@/lib/utils";

/**
 * A plan shown in the room it has (the restaurant till's floor, the hotel's room map; D-820 took it out of till-floor-plan.tsx):
 * scaled to fit its box both ways between `minScale` and `maxScale` and centred; a plan bigger than that scrolls inside the box,
 * each side with more plan beyond it fading out, and the chosen item is scrolled into view. The caller draws the items.
 */

/** How far a fade reaches into the plan from an edge that has more plan beyond it, in px. */
const FADE = 32;
/** Room kept round a chosen item when it is scrolled into view (the fade's reach and a breath): the caller's items wear it. */
export const SCROLL_MARGIN = FADE + 8;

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

/** One axis of the fade: the middle opaque, each overflowing end fading out over `FADE` px (a mask reads only alpha: the ink token is opaque). */
function fadeAxis(direction: "to right" | "to bottom", start: boolean, end: boolean): string {
  return `linear-gradient(${direction}, ${start ? `transparent 0, var(--foreground) ${FADE}px` : "var(--foreground) 0"}, ${end ? `var(--foreground) calc(100% - ${FADE}px), transparent` : "var(--foreground) 100%"})`;
}

/** The mask that fades the canvas at each side that overflows (TABLES-VIEW-2 §5: the plan's cut edges are never silent); none when it fits. */
export function scrollFade(edges: ScrollEdges): CSSProperties | undefined {
  if (!edges.left && !edges.right && !edges.top && !edges.bottom) return undefined;
  const image = [fadeAxis("to right", edges.left, edges.right), fadeAxis("to bottom", edges.top, edges.bottom)].join(", ");
  return { maskImage: image, WebkitMaskImage: image, maskComposite: "intersect", WebkitMaskComposite: "source-in" };
}

export function PlanViewport({
  width,
  height,
  minScale,
  maxScale = 1,
  label,
  rove,
  chosen,
  chosenAttribute,
  endInset,
  className,
  children,
  ...rest
}: {
  /** The plan's size at scale 1, in px. */
  width: number;
  height: number;
  /** Smaller than this the items stop reading: the plan scrolls instead. */
  minScale: number;
  maxScale?: number;
  /** What the group of items is called. */
  label: string;
  /** The items' roving focus (`useRoving`'s container props): one tab stop, arrows move. */
  rove?: HTMLAttributes<HTMLDivElement> & { ref?: Ref<HTMLDivElement> };
  /** The chosen item: the value its element carries in `chosenAttribute`. */
  chosen?: string;
  chosenAttribute: `data-${string}`;
  /** The room kept under the plan for a button floating over the canvas's corner, measured from the button. */
  endInset?: number;
  className?: string;
  /** Draws the items inside the scaled plan's box (`width` × `height` × scale). */
  children: (scale: number) => ReactNode;
} & { [key: `data-${string}`]: string }) {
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
      const nextWidth = entry?.contentRect.width ?? 0;
      const nextHeight = entry?.contentRect.height ?? 0;
      setRoom((current) => (current.width === nextWidth && current.height === nextHeight ? current : { width: nextWidth, height: nextHeight }));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const clamp = (value: number) => Math.max(minScale, Math.min(maxScale, value));
  // The plan fits the canvas both ways, inside its least and greatest scale; before the box is measured it is drawn as it is.
  const widthScale = room.width > 0 && width > 0 ? clamp(room.width / width) : 1;
  const scale = room.width > 0 && room.height > 0 && width > 0 ? clamp(Math.min(room.width / width, room.height / height)) : widthScale;

  // The edges are read again whenever the canvas or the plan changes size (the scale is part of both), and while it scrolls.
  useLayoutEffect(readEdges, [readEdges, room.width, room.height, scale, width, height]);

  // An item chosen at the edge is brought into view (and kept there when the canvas resizes round it: the side column opening).
  useEffect(() => {
    const node = boxRef.current;
    if (!node || chosen === undefined) return;
    const item = Array.from(node.querySelectorAll<HTMLElement>(`[${chosenAttribute}]`)).find((each) => each.getAttribute(chosenAttribute) === chosen);
    const calm = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    item?.scrollIntoView({ block: "nearest", inline: "nearest", behavior: calm ? "auto" : "smooth" });
  }, [chosen, chosenAttribute, scale, room.width, room.height]);

  return (
    <div ref={boxRef} onScroll={readEdges} className={cn("flex h-full min-h-0 w-full overflow-auto", className)} style={{ ...scrollFade(edges), ...(endInset === undefined ? null : { paddingBottom: endInset }) }} dir="ltr" {...rest}>
      <div role="group" aria-label={label} {...rove} className="relative m-auto shrink-0" style={{ width: width * scale, height: height * scale }}>
        {children(scale)}
      </div>
    </div>
  );
}
