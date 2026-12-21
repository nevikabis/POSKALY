"use client";

import * as React from "react";
import Link from "@/components/language/link";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { railItemBucket } from "@/components/layout/rail-steps";

/**
 * One rail item (CW W1-T1): the fields the rail reads. The web's `VisibleModule` (its navigation modules)
 * and the console's modules are both assignable to it.
 */
export interface RailModule {
  key: string;
  href: string;
  /** The icon's name, drawn by `renderIcon`. */
  icon: string;
  /** Drawn at the rail's foot (Settings). */
  foot?: boolean;
  /** The item always goes to its page, even in a folded rail: it opens no flyout, by hover or by click (the web's POS item opens the till). */
  direct?: boolean;
}

/** How long a pointer must rest on a rail item before its flyout opens, and how long it may be away from rail and card before the card closes. */
export const FLYOUT_OPEN_DELAY_MS = 150;
export const FLYOUT_CLOSE_DELAY_MS = 300;

/**
 * The rail's sizes, by step (rail-steps.ts; the heights are in globals.css): the base is the tightest, and each larger step applies from a
 * window height that depends on the rail's item count (`data-rail-count`), so the rail is as roomy as its window allows and every item shows.
 * Written whole (never joined) so Tailwind finds each class.
 */
const STEP = {
  root: "gap-1 py-1 rail-snug:gap-2 rail-snug:py-2",
  top: "gap-0.5 rail-snug:gap-2",
  list: "gap-0 rail-snug:gap-0.5 rail-mid:gap-1 rail-roomy:gap-1.5",
  foot: "gap-0 pt-1 rail-snug:gap-1 rail-snug:pt-2",
  item: "gap-0 py-0 rail-trim:gap-px rail-trim:py-0.5 rail-std:gap-0.5 rail-std:py-1 rail-mid:py-1.5",
  pill: "h-6 rail-snug:h-7 rail-roomy:h-8",
  icon: "size-[18px] rail-trim:size-5 rail-mid:size-[22px] rail-roomy:size-6",
  label: "leading-[14px] rail-trim:leading-tight",
};

/** The pages the card's arrow keys move between: its links, and the buttons of a record's section menu. */
const CARD_STOPS = 'a[href], [data-slot="section-nav"] button';

/** What the flyout gives its content. */
export interface FlyoutControls {
  /** Closes the card without moving focus (a page was picked). */
  close: () => void;
}

/** The flyout's content: the caller's render with its controls, as a component so `close` is a prop, never read in the rail's render. */
function FlyoutContent<M>({ render, module, close }: { render: (module: M, controls: FlyoutControls) => React.ReactNode; module: M; close: () => void }) {
  return <>{render(module, { close })}</>;
}

/**
 * The rail (D-502, docs/web-glow-up/DESIGN.md §5.2; Canva's labelled icon rail): the business's mark,
 * the Create button (not used here: PSY-007 D3), one item per module (an icon with its name under it), and Settings and the
 * account at the foot. The current module is a tinted pill (the accent's soft tone) behind its icon and name, both in
 * the accent and the name semibold, with a short bar at the rail's edge (POS-068); a hovered one is a lighter neutral
 * tint. A module whose pages ask for attention shows a dot. Every link is `prefetch={false}` (the sidebar's rule).
 *
 * Folded (owner, 26 Nov, tmp/ref/NAV.md; Canva's flyout): when the caller passes `folded` and `flyout`, only the rail shows and
 * each item opens its module's pages in a floating card beside it (an item marked `direct` goes to its page instead: POS-095, the till).
 * PSY-010 (Posmic POS-202): the card is the kit's popover anchored to the item (as tall as its pages, level with the item, shifted or flipped to stay in
 * the window, scrolling inside only when it is taller than the window), on the side away from the page's edge. Pointing at an item opens it
 * after 150 ms (at once when another is already open) and so does keyboard focus; a click or Enter pins it open (it stays while the
 * pointer is away, a second click closes it) and moves focus inside. It closes on a page pick, Esc, a click outside, Tab, or, unpinned, the
 * pointer leaving both the rail and the card for 300 ms. Arrow keys, Home and End move between its pages, and focus goes back to
 * the rail item when a key closes it. The focus ring is round the whole item, as its current tint is.
 *
 * Short windows (DC-23, QA round 2: with HR on, HR and Reports were out of the rail at 1280x720 and 1366x768 with no sign of it): every item
 * stays in view down to a window about 700px high, because the rail's size follows its room (POS-068; rail-steps.ts): five sizes by the
 * window's height and the item count, from an 18px icon with the items touching to a 24px icon with 6px between them; the label is always
 * 12px or more and may take a second line, never cut. Under the tightest the main group scrolls inside its own box with a visible thin scrollbar (the cue; the pin's fade mask
 * is a gradient and is left out), and Settings and the account stay pinned at the foot.
 */
export function AppRail<M extends RailModule>({
  modules,
  activeKey,
  label,
  renderIcon,
  brand,
  create,
  account,
  dots,
  apparent = false,
  folded = false,
  flyout,
  navLabel,
  onNavigate,
}: {
  modules: readonly M[];
  activeKey?: string;
  /** The module's name (`glowUp.modules.<key>`). */
  label: (module: M) => string;
  /** Draws a module's icon (the rail is solid, current or not: the kit's icon rule, components/icons); `active` is the current module. */
  renderIcon: (name: string, className: string, active: boolean) => React.ReactNode;
  /** The business's mark (logo, favicon or letter tile), linking to the dashboard. */
  brand: React.ReactNode;
  /** The Create button and its menu (W3-T5); absent, no button. */
  create?: React.ReactNode;
  /** The account's avatar and menu, at the very foot. */
  account?: React.ReactNode;
  /** Modules with something waiting (a count on one of their pages). */
  dots?: ReadonlySet<string>;
  /** Settings → Appearance "Sidebar colour: brand": the rail on the business's colour, its words white. */
  apparent?: boolean;
  /** The sidebar is folded to the rail alone: the items open `flyout` instead of the module panel being docked beside them. */
  folded?: boolean;
  /** A module's pages for the flyout card (a `ModuleNav`: title, sections, items, counts). Absent: no flyout. */
  flyout?: (module: M, controls: FlyoutControls) => React.ReactNode;
  /** The rail's name for a screen reader; the module panel's own navigation is named by its title. */
  navLabel?: string;
  onNavigate?: () => void;
}) {
  const flyoutOn = folded && flyout !== undefined;
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  // The item the card stands beside, and which side of it (away from the window's edge the rail sits at).
  const [anchorEl, setAnchorEl] = React.useState<HTMLAnchorElement | null>(null);
  const [cardSide, setCardSide] = React.useState<"left" | "right">("right");
  const rootRef = React.useRef<HTMLDivElement>(null);
  const panelRef = React.useRef<HTMLDivElement>(null);
  // Radix reads the anchor's element from a ref object: a new one per item moves the card.
  const anchorRef = React.useMemo(() => ({ current: anchorEl }), [anchorEl]);
  const triggers = React.useRef(new Map<string, HTMLAnchorElement>());
  const openTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const focusPanelOnOpen = React.useRef(false);
  // A click or Enter pins the card: the pointer leaving does not close it.
  const pinnedRef = React.useRef(false);
  // Esc hands focus back to the item, which must not open its card again.
  const restoringFocus = React.useRef(false);
  const openRef = React.useRef<string | null>(null);
  // The handlers read the open item through the ref; kept current after each render, never written during it.
  React.useLayoutEffect(() => {
    openRef.current = openKey;
  }, [openKey]);

  const clearTimers = React.useCallback(() => {
    if (openTimer.current) clearTimeout(openTimer.current);
    if (closeTimer.current) clearTimeout(closeTimer.current);
    openTimer.current = null;
    closeTimer.current = null;
  }, []);

  /** Opens `key`'s card beside its item; `pin` is a click or Enter (the card keeps focus and stays), else a hover or focus. */
  const show = React.useCallback(
    (key: string, pin: boolean) => {
      clearTimers();
      const trigger = triggers.current.get(key) ?? null;
      const root = rootRef.current;
      if (root) {
        // The card goes to the side of the rail with room: right of a rail at the window's start, left of one at its end (right to left).
        const rect = root.getBoundingClientRect();
        setCardSide(rect.left + rect.width / 2 > document.documentElement.clientWidth / 2 ? "left" : "right");
      }
      setAnchorEl(trigger);
      pinnedRef.current = pin;
      focusPanelOnOpen.current = pin;
      setOpenKey(key);
    },
    [clearTimers],
  );

  const close = React.useCallback(
    (restoreFocus: boolean) => {
      clearTimers();
      const key = openRef.current;
      pinnedRef.current = false;
      setOpenKey(null);
      if (restoreFocus && key) {
        restoringFocus.current = true;
        try {
          triggers.current.get(key)?.focus();
        } finally {
          restoringFocus.current = false;
        }
      }
    },
    [clearTimers],
  );

  /** What the flyout's content calls to close the card (its links, after a pick). */
  const closeFlyout = React.useCallback(() => close(false), [close]);

  const cancelClose = () => {
    if (closeTimer.current) clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };

  const pointerEnters = (module: M) => (event: React.PointerEvent) => {
    const key = module.key;
    if (!flyoutOn || module.direct || event.pointerType === "touch") return;
    cancelClose();
    // One is open already: moving to another item switches at once.
    if (openRef.current !== null) {
      if (openRef.current !== key) show(key, false);
      return;
    }
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = setTimeout(() => show(key, false), FLYOUT_OPEN_DELAY_MS);
  };

  const pointerLeaves = (event: React.PointerEvent) => {
    if (!flyoutOn || event.pointerType === "touch") return;
    if (openTimer.current) clearTimeout(openTimer.current);
    openTimer.current = null;
    if (openRef.current === null || pinnedRef.current) return;
    cancelClose();
    closeTimer.current = setTimeout(() => close(false), FLYOUT_CLOSE_DELAY_MS);
  };

  /** Keyboard focus on an item opens its card (a mouse press focuses too, but the click that follows is the one that opens it). */
  const focusEnters = (module: M) => (event: React.FocusEvent<HTMLAnchorElement>) => {
    if (!flyoutOn || module.direct || restoringFocus.current) return;
    if (!event.currentTarget.matches(":focus-visible")) return;
    if (openRef.current === module.key) return;
    show(module.key, false);
  };

  // Unfolding (or losing the flyout) closes it; unmounting stops the timers.
  React.useEffect(() => {
    if (!flyoutOn) {
      clearTimers();
      setOpenKey(null);
    }
  }, [flyoutOn, clearTimers]);
  React.useEffect(() => clearTimers, [clearTimers]);

  // Opened by a click or Enter: focus goes into the card, to the current page else the first (the card has drawn by now: Radix asks after mounting it).
  const focusIntoCard = (event: Event) => {
    event.preventDefault();
    if (!focusPanelOnOpen.current) return;
    focusPanelOnOpen.current = false;
    const panel = panelRef.current;
    (panel?.querySelector<HTMLElement>('a[aria-current="page"]') ?? panel?.querySelector<HTMLElement>(CARD_STOPS))?.focus();
  };

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      // The card sits outside the rail's tab order: Tab leaves it for the rail item it came from.
      event.preventDefault();
      close(true);
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    // In a field (the settings menu's search) Home and End move the caret, and the arrows are the field's own.
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select")) return;
    const links = [...event.currentTarget.querySelectorAll<HTMLElement>(CARD_STOPS)];
    if (links.length === 0) return;
    event.preventDefault();
    const at = links.indexOf(document.activeElement as HTMLElement);
    const next =
      event.key === "Home" ? 0 : event.key === "End" ? links.length - 1 : event.key === "ArrowDown" ? (at + 1) % links.length : at <= 0 ? links.length - 1 : at - 1;
    links[next]?.focus();
  };

  const opened = openKey === null ? undefined : modules.find((module) => module.key === openKey);

  const main = modules.filter((module) => !module.foot);
  const foot = modules.filter((module) => module.foot);
  const step = STEP;

  const item = (module: M) => {
    const active = module.key === activeKey;
    // A `direct` item is a plain link whatever the rail's state: no flyout to open, so no expanded state to announce.
    const opensFlyout = flyoutOn && !module.direct;
    return (
      <li key={module.key}>
        <Link
          ref={(node: HTMLAnchorElement | null) => {
            if (node) triggers.current.set(module.key, node);
            else triggers.current.delete(module.key);
          }}
          prefetch={false}
          href={module.href}
          onClick={(event) => {
            // Folded: a plain click or Enter opens the module's pages and pins the card, a second one closes it (a modified click still opens the page, in a new tab).
            if (opensFlyout && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
              event.preventDefault();
              if (openRef.current === module.key && pinnedRef.current) close(false);
              else show(module.key, true);
              return;
            }
            onNavigate?.();
          }}
          onPointerEnter={pointerEnters(module)}
          onPointerLeave={pointerLeaves}
          onFocus={focusEnters(module)}
          data-testid={`rail-${module.key}`}
          aria-current={active ? "page" : undefined}
          {...(opensFlyout ? { "aria-expanded": openKey === module.key } : {})}
          className={cn(
            "group/rail relative flex w-full flex-col items-center rounded-control px-0 text-xs outline-none transition-colors duration-(--motion-fast) focus-visible:ring-[3px] focus-visible:ring-ring-soft",
            step.item,
            // The current item: a tinted pill behind icon and name, both in the accent, the name semibold, and a bar at the edge (in the
            // name's own colour, so it is as clear as the name in both themes). A hovered one is a lighter neutral tint with no bar.
            active
              ? cn("font-semibold", apparent ? "bg-white/25 text-white" : "bg-action-soft text-action-ink office:bg-transparent office:text-foreground")
              : cn(
                  "font-medium",
                  // Folded: the item whose card is open keeps the hover tint while the pointer is away from it.
                  apparent
                    ? "text-white/80 hover:bg-white/15 hover:text-white aria-expanded:bg-white/15 aria-expanded:text-white"
                    : "text-ink-2 hover:bg-sidebar-accent/70 hover:text-foreground aria-expanded:bg-sidebar-accent/70 aria-expanded:text-foreground",
                ),
          )}
        >
          {active ? <span aria-hidden data-rail-marker className="absolute start-0 top-1/2 h-6 w-1 -translate-y-1/2 rounded-e-full bg-current office:hidden" /> : null}
          {/* The back office (POS-106, IN28): the current module is a solid tile in the accent, the name under it in ink. */}
          <span className={cn("relative flex w-10 items-center justify-center rounded-control", step.pill, active && !apparent && "office:bg-action office:text-action-foreground")}>
            {renderIcon(module.icon, cn("shrink-0", step.icon), active)}
            {dots?.has(module.key) ? (
              <span aria-hidden className="absolute end-1.5 top-1 size-2 rounded-full bg-action ring-2 ring-sidebar" />
            ) : null}
          </span>
          {/* A long name takes a second line rather than being cut (DC-23). */}
          <span className={cn("line-clamp-2 w-full break-words text-center leading-tight", step.label)}>{label(module)}</span>
        </Link>
      </li>
    );
  };

  return (
    <div
      ref={rootRef}
      data-slot="app-rail"
      data-rail-count={railItemBucket(modules.length)}
      className={cn("flex h-full w-[4.5rem] shrink-0 flex-col items-center", step.root)}
    >
      <div className={cn("flex w-full flex-col items-center px-1", step.top)}>
        {brand}
        {create}
      </div>
      <nav aria-label={navLabel} className="scrollbar-visible w-full min-h-0 flex-1 overflow-y-auto px-0.5">
        <ul className={cn("flex flex-col", step.list)}>{main.map(item)}</ul>
      </nav>
      <div className={cn("flex w-full flex-col items-center border-t px-1", step.foot, apparent ? "border-white/20" : "border-border")}>
        <ul className={cn("flex w-full flex-col", step.list)}>{foot.map(item)}</ul>
        {account}
      </div>
      {flyoutOn && opened && flyout ? (
        <Popover open modal={false} onOpenChange={(next) => (next ? undefined : close(false))}>
          <PopoverAnchor virtualRef={anchorRef} />
          <PopoverContent
            ref={panelRef}
            data-slot="rail-flyout"
            data-testid="rail-flyout"
            data-module={opened.key}
            side={cardSide}
            align="start"
            sideOffset={4}
            collisionPadding={8}
            onOpenAutoFocus={focusIntoCard}
            onCloseAutoFocus={(event) => event.preventDefault()}
            onEscapeKeyDown={(event) => {
              event.preventDefault();
              close(true);
            }}
            // A press on the rail is the rail's: its items open, pin or close the card themselves.
            onPointerDownOutside={(event) => {
              if (event.target instanceof Node && rootRef.current?.contains(event.target)) event.preventDefault();
            }}
            onFocusOutside={(event) => {
              if (event.target instanceof Node && rootRef.current?.contains(event.target)) event.preventDefault();
            }}
            onKeyDown={onPanelKeyDown}
            // Choosing a page (any link or section button in the card, the settings menu's too) closes it.
            onClick={(event) => {
              if (event.target instanceof Element && event.target.closest(CARD_STOPS)) closeFlyout();
            }}
            onPointerEnter={cancelClose}
            onPointerLeave={pointerLeaves}
            // A floating card: popover surface, e3 shadow, radius 16, 248px wide, as tall as its pages and no taller than the room the window leaves
            // (they scroll inside it). Its rows stand on white, so the current page and the hover are tinted (the docked panel's white pill would vanish here), and a menu's own sidebar-coloured sticky head (the settings search) takes the card's colour.
            className="z-[90] flex max-h-(--radix-popover-content-available-height) w-[15.5rem] flex-col overflow-hidden rounded-[16px] p-0 shadow-e3 duration-150 [&_a:hover:not([aria-current=page])]:bg-muted [&_a[aria-current=page]]:bg-action-soft [&_a[aria-current=page]]:text-action-ink [&_a[aria-current=page]]:shadow-none [&_.bg-sidebar]:bg-popover"
          >
            <FlyoutContent render={flyout} module={opened} close={closeFlyout} />
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}
