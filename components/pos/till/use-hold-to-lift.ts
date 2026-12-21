"use client";

import * as React from "react";
import { useHoldDrop, type HoldTarget } from "@/components/pos/till/hold-drop-bar";

/** How long a press must last, in milliseconds, before the card lifts (COUNTER-2 §4.7). */
export const HOLD_MS = 500;
/** Moving further than this, in px, before the hold is up means the finger is scrolling: the hold is off. */
export const HOLD_MOVE_PX = 8;

type HoldPhase = "idle" | "pending" | "lifted";

interface HoldOptions {
  /** False where the gesture is not offered (a mouse has the menu; a card that cannot be held). */
  enabled: boolean;
  /** What the bar offers while the card is held. */
  targets: readonly HoldTarget[];
  /** The card was let go over this target. */
  onDrop: (targetId: string) => void;
  /** The card was let go without moving (or the context-menu key / right-click): open the card menu. */
  onMenu: () => void;
}

/**
 * Hold to lift (COUNTER-2 §4.7), for touch and pen: press a card for 500 ms without moving more than 8 px and it lifts,
 * the drop bar slides up, and:
 *   - drag onto a target and let go: that target's action runs;
 *   - let go elsewhere after moving: the card settles back and nothing happens;
 *   - let go without moving: the card menu opens (touch users who cannot drag).
 * Moving first is scrolling and cancels the hold. A mouse never holds: it right-clicks for the menu. The tap that ends a
 * lift is not a click (it would add the product).
 *
 * Pointer capture keeps the card receiving the moves; the browser's own pan is stopped while lifted (a non-passive
 * touchmove), the grid keeping `touch-action: pan-y` for ordinary scrolling.
 */
export function useHoldToLift({ enabled, targets, onDrop, onMenu }: HoldOptions) {
  const drop = useHoldDrop();
  const [lifted, setLifted] = React.useState(false);
  const phase = React.useRef<HoldPhase>("idle");
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const start = React.useRef({ x: 0, y: 0 });
  const moved = React.useRef(false);
  const over = React.useRef<string | null>(null);
  const suppressClick = React.useRef(false);
  const stopPan = React.useRef<((event: TouchEvent) => void) | null>(null);
  // The latest options, read by the timer and the handlers without remaking them.
  const latest = React.useRef({ targets, onDrop, onMenu, drop });
  React.useEffect(() => {
    latest.current = { targets, onDrop, onMenu, drop };
  });

  const clearTimer = () => {
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
  };
  const release = React.useCallback(() => {
    clearTimer();
    if (stopPan.current) window.removeEventListener("touchmove", stopPan.current);
    stopPan.current = null;
    if (phase.current === "lifted") latest.current.drop?.end();
    phase.current = "idle";
    over.current = null;
    setLifted(false);
  }, []);
  // A card that goes away mid-hold takes the bar with it.
  React.useEffect(() => release, [release]);

  const targetAt = (x: number, y: number): string | null => {
    const hit = typeof document.elementFromPoint === "function" ? document.elementFromPoint(x, y) : null;
    const holder = hit && "closest" in hit ? (hit as Element).closest<HTMLElement>("[data-hold-target]") : null;
    return holder?.dataset.holdTarget ?? null;
  };

  const onPointerDown = (event: React.PointerEvent<HTMLElement>) => {
    // A lift whose tap never came as a click must not eat this press's click.
    suppressClick.current = false;
    if (!enabled || (event.pointerType !== "touch" && event.pointerType !== "pen") || phase.current !== "idle") return;
    start.current = { x: event.clientX, y: event.clientY };
    moved.current = false;
    phase.current = "pending";
    const holder = event.currentTarget;
    const pointerId = event.pointerId;
    timer.current = setTimeout(() => {
      timer.current = null;
      if (phase.current !== "pending") return;
      phase.current = "lifted";
      suppressClick.current = true;
      try {
        holder.setPointerCapture?.(pointerId);
      } catch {
        // A pointer that already ended: the lift ends with its pointerup.
      }
      const handler = (touch: TouchEvent) => {
        if (touch.cancelable) touch.preventDefault();
      };
      stopPan.current = handler;
      window.addEventListener("touchmove", handler, { passive: false });
      latest.current.drop?.begin(latest.current.targets);
      setLifted(true);
    }, HOLD_MS);
  };

  const onPointerMove = (event: React.PointerEvent<HTMLElement>) => {
    if (phase.current === "idle") return;
    const far = Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > HOLD_MOVE_PX;
    if (phase.current === "pending") {
      // Moving before the hold is up is scrolling: no hold.
      if (far) release();
      return;
    }
    if (far) moved.current = true;
    const id = targetAt(event.clientX, event.clientY);
    if (id !== over.current) {
      over.current = id;
      latest.current.drop?.setOver(id);
    }
  };

  const onPointerUp = (event: React.PointerEvent<HTMLElement>) => {
    if (phase.current === "pending") {
      // A plain tap: the click that follows adds the product.
      release();
      return;
    }
    if (phase.current !== "lifted") return;
    const id = targetAt(event.clientX, event.clientY) ?? over.current;
    const didMove = moved.current;
    release();
    if (id) latest.current.onDrop(id);
    else if (!didMove) latest.current.onMenu();
  };

  const onPointerCancel = () => {
    if (phase.current !== "idle") release();
  };

  const onClickCapture = (event: React.MouseEvent<HTMLElement>) => {
    if (!suppressClick.current) return;
    suppressClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  };

  const onContextMenu = (event: React.MouseEvent<HTMLElement>) => {
    event.preventDefault();
    // A touch hold is the gesture's: its own menu opens on release. A mouse's right-click and the keyboard's Context Menu key
    // and Shift+F10 open it here (D-37).
    const pointerType = (event.nativeEvent as PointerEvent).pointerType;
    if (pointerType === "touch" || pointerType === "pen" || phase.current !== "idle") return;
    latest.current.onMenu();
  };

  return {
    lifted,
    handlers: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onClickCapture, onContextMenu },
  };
}
