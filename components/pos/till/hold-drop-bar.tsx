"use client";

import * as React from "react";
import { cn } from "@/lib/utils";

/**
 * Hold a card or a row (COUNTER-2 §4.7) and a bar slides up at the bottom of the product pane with the places it can be
 * dropped on. The card holds the gesture (`useHoldToLift`); the pane owns this bar, so one bar serves every card.
 */

/** One place to drop on: the action runs when the held card is let go over it. */
export interface HoldTarget {
  id: string;
  label: string;
  icon: React.ReactNode;
  /** Favourite is amber, Remove danger red: the status families, never raw colours. */
  tone: "warning" | "danger";
}

interface HoldDropState {
  targets: readonly HoldTarget[];
  over: string | null;
}

interface HoldDropApi {
  /** The bar shows these targets (a card was lifted). */
  begin: (targets: readonly HoldTarget[]) => void;
  /** The held card is over this target, or over none. */
  setOver: (id: string | null) => void;
  /** The card was let go: the bar slides away. */
  end: () => void;
}

const HoldDropContext = React.createContext<HoldDropApi | null>(null);

/** The pane's hold bar, or null where no pane gave one (a card then offers its menu alone). */
export function useHoldDrop(): HoldDropApi | null {
  return React.useContext(HoldDropContext);
}

const TONE: Record<HoldTarget["tone"], string> = {
  warning: "border-status-warning-line bg-status-warning-soft text-status-warning-ink",
  danger: "border-status-danger-line bg-status-danger-soft text-status-danger-ink",
};

/** The product pane: its children, and over their foot the bar that holds the drop targets while a card is lifted. */
export function HoldDropPane({ children, className }: { children: React.ReactNode; className?: string }) {
  const [state, setState] = React.useState<HoldDropState | null>(null);
  const api = React.useMemo<HoldDropApi>(
    () => ({
      begin: (targets) => setState({ targets, over: null }),
      setOver: (id) => setState((current) => (current && current.over !== id ? { ...current, over: id } : current)),
      end: () => setState(null),
    }),
    [],
  );
  return (
    <HoldDropContext.Provider value={api}>
      <div className={cn("relative flex min-h-0 flex-1 flex-col", className)}>
        {children}
        {state ? (
          // Decorative while it is dragged over: the non-gesture route is the card menu (D-37). Reduced motion: a fade, no slide (D-42).
          <div
            aria-hidden
            data-hold-bar=""
            className="absolute inset-x-5 bottom-5 z-30 flex h-18 gap-3 rounded-panel bg-popover/95 p-1 shadow-e3 motion-safe:animate-in motion-safe:slide-in-from-bottom-4 motion-safe:duration-200 motion-reduce:animate-in motion-reduce:fade-in"
          >
            {state.targets.map((target) => (
              <div
                key={target.id}
                data-hold-target={target.id}
                data-over={state.over === target.id ? "" : undefined}
                className={cn(
                  "flex h-16 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl border px-3 text-body font-semibold transition-shadow duration-150",
                  TONE[target.tone],
                  state.over === target.id && "font-bold ring-3 ring-current",
                )}
              >
                <span className="shrink-0 [&_svg]:size-5">{target.icon}</span>
                <span className="truncate">{target.label}</span>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </HoldDropContext.Provider>
  );
}
