"use client";

import * as React from "react";

/** A swipe past this share of the row's width removes the line (the phone's Slidable, COUNTER-2 §4.7). */
export const SWIPE_REMOVE_SHARE = 0.4;
/** The finger must travel this far, in px, before it counts as a swipe rather than a tap or a scroll. */
const SWIPE_START_PX = 10;

/** How far toward the row's end a drag has gone, as a share of its width: positive toward the end (left in LTR, right in RTL). */
export function swipeTravel(dx: number, width: number, rtl: boolean): number {
  if (width <= 0) return 0;
  return (rtl ? dx : -dx) / width;
}

/** Whether the swipe went far enough to remove the line. */
export function swipeRemoves(dx: number, width: number, rtl: boolean): boolean {
  return swipeTravel(dx, width, rtl) > SWIPE_REMOVE_SHARE;
}

/**
 * Swipe a cart line toward its end to remove it, on touch and pen (a mouse and the keyboard have the trash at one, the line
 * menu's Remove and Delete, D-37). A vertical start is the list scrolling and is left alone. The row's face follows the
 * finger (`offset`), a red trash showing behind it; let go past 40 % and `onRemove` runs, short of it the face settles back.
 */
export function useSwipeToRemove({ enabled, onRemove }: { enabled: boolean; onRemove: () => void }) {
  const [offset, setOffset] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  const gesture = React.useRef<{ x: number; y: number; width: number; rtl: boolean; id: number; active: boolean } | null>(null);
  const swallowClick = React.useRef(false);
  const latest = React.useRef(onRemove);
  React.useEffect(() => {
    latest.current = onRemove;
  });

  const reset = () => {
    gesture.current = null;
    setDragging(false);
    setOffset(0);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    swallowClick.current = false;
    if (!enabled || (event.pointerType !== "touch" && event.pointerType !== "pen")) return;
    const box = event.currentTarget.getBoundingClientRect();
    gesture.current = { x: event.clientX, y: event.clientY, width: box.width, rtl: getComputedStyle(event.currentTarget).direction === "rtl", id: event.pointerId, active: false };
  };
  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const dx = event.clientX - g.x;
    const dy = event.clientY - g.y;
    if (!g.active) {
      if (Math.abs(dy) > SWIPE_START_PX && Math.abs(dy) > Math.abs(dx)) {
        gesture.current = null;
        return;
      }
      if (Math.abs(dx) < SWIPE_START_PX || Math.abs(dx) < Math.abs(dy)) return;
      g.active = true;
      setDragging(true);
      try {
        event.currentTarget.setPointerCapture?.(event.pointerId);
      } catch {
        // The pointer already ended: the swipe ends with its pointerup.
      }
    }
    // Only toward the end: a drag the other way does not move the face.
    setOffset(Math.max(0, swipeTravel(dx, g.width, g.rtl)) * g.width * (g.rtl ? 1 : -1));
  };
  const onPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    const g = gesture.current;
    if (!g || g.id !== event.pointerId) return;
    const dx = event.clientX - g.x;
    const went = g.active && swipeRemoves(dx, g.width, g.rtl);
    swallowClick.current = g.active;
    reset();
    if (went) latest.current();
  };
  const onClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  return { offset, dragging, handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: reset, onClickCapture } };
}
