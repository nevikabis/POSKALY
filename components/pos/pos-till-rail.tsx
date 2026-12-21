"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { LayoutGrid } from "@/components/icons/i/layout-grid";
import { PanelLeftClose } from "@/components/icons/i/panel-left-close";
import { PanelLeftOpen } from "@/components/icons/i/panel-left-open";
import { Star } from "@/components/icons/i/star";
import { Undo2 } from "@/components/icons/i/undo-2";
import Link from "@/components/language/link";
import { AppImage } from "@/components/ui/app-image";
import { TillCategoryIcon } from "@/components/pos/till/till-category-icon";
import { PosifyMark } from "@/components/layout/posify-mark";
import { useHeaderToolsSlot } from "@/components/layout/header-tools-slot";
import { useHoverPick } from "@/components/pos/use-hover-pick";
import { DEFAULT_STORE_NAME } from "@/config/branding.config";
import { useApplyOnChange } from "@/hooks/use-apply-on-change";
import { useAppSettings } from "@/providers/app-settings-provider";
import { useAppTheme } from "@/providers/theme-provider";
import { isCategoryIcon } from "@/lib/catalog/category-icons";
import { useHydrated } from "@/hooks/use-client-value";
import { cn } from "@/lib/utils";
import { screenImage } from "@/lib/branding/brand-image";
import type { POSCategory } from "@/lib/pos/pos-types";

/** Whether the rail stays open on this device: a touch till has no hover to open it. */
const PINNED_KEY = "pos:aisle-rail-pinned";

/** The folded rail's width in px (`w-14`): the grid keeps its cards' size by what the rail takes beyond it. */
export const POS_RAIL_FOLDED_WIDTH = 56;

function readPinned(): boolean {
  try {
    return window.localStorage.getItem(PINNED_KEY) === "1";
  } catch {
    return false;
  }
}

function writePinned(pinned: boolean): void {
  try {
    window.localStorage.setItem(PINNED_KEY, pinned ? "1" : "0");
  } catch {
    // Storage blocked: the rail stays as set for this session only.
  }
}

/**
 * The till's rail, in every layout on a wide screen (lib/pos/till-layout.ts):
 * a column of category icons on the page's background, left of the toolbar
 * and the till (the workspace's slot), with the way back to the dashboard
 * over them and the header's tools under them. It opens into a card beside
 * them on hover (or keyboard focus) to name them, moving them over rather
 * than covering them, or stays open once pinned (always, with `fixed`). Picking a category is the
 * terminal's to answer: Aisle drops its products down, the others filter.
 */
export function POSTillRail({
  categories,
  categoryCounts,
  selectedCategory,
  onSelect,
  fixed = false,
  favourites,
}: {
  categories: POSCategory[];
  /** Products per category id, descendants included; null when the till has no full catalogue to count. */
  categoryCounts: Map<string, number> | null;
  selectedCategory: string;
  /** A category's id, or "" for all products (the chosen one picked again). */
  onSelect: (categoryId: string) => void;
  /** Always open, with no pin (the Counter layout, which has no category list of its own). */
  fixed?: boolean;
  /** Present only when the till has favourites: the star at the top of the list, before All (COUNTER-2 §4.9). */
  favourites?: { value: string; label: string; count?: number };
}) {
  const tp = useTranslations("pos");
  const tc = useTranslations("common");
  const [pinned, setPinned] = React.useState(false);
  const hydrated = useHydrated();
  useApplyOnChange([hydrated], () => {
    if (hydrated) setPinned(readPinned());
  });
  // The header's tools (language, notifications, settings, account) come down here, under the
  // categories; while they do, the header leaves them and its "Back to dashboard" out.
  const { setSlot: setToolsSlot } = useHeaderToolsSlot();

  // The business's logo for the open rail, chosen as components/layout/dashboard-sidebar.tsx
  // chooses it; folded, the rail always shows Posify's own mark.
  const { storeName, logoUrl, darkModeLogoUrl, logoVectorUrl, darkModeLogoVectorUrl } = useAppSettings();
  const { isDark } = useAppTheme();
  const brandName = storeName?.trim() ? storeName : DEFAULT_STORE_NAME;
  // SVG logos (RC-4): drawn from the vector where there is one.
  const darkLogo = screenImage(darkModeLogoUrl, darkModeLogoVectorUrl) ?? "";
  const brandLogo = isDark && darkLogo ? darkLogo : (screenImage(logoUrl, logoVectorUrl) ?? "");

  // Opened by the pointer, and folded again by a pick, so the products it drops down get the
  // width back while the pointer still rests here. The keyboard opens it with focus-visible
  // only: a click leaves its button focused, which must not hold the rail open.
  const [hovered, setHovered] = React.useState(false);
  // The DOM's own enter and leave, not React's: React reckons them by its tree, where the
  // header's tools (portalled in under the categories) are not the rail's. Moving onto them
  // read as leaving and back into a gap as entering, so the rail shook open and shut.
  const navRef = React.useRef<HTMLElement>(null);
  React.useEffect(() => {
    const nav = navRef.current;
    if (!nav) return;
    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    nav.addEventListener("mouseenter", enter);
    nav.addEventListener("mouseleave", leave);
    return () => {
      nav.removeEventListener("mouseenter", enter);
      nav.removeEventListener("mouseleave", leave);
    };
  }, []);
  // A keyboard user opens it by focus (a click leaves its button focused, which must not hold it open).
  const [keyboardFocus, setKeyboardFocus] = React.useState(false);
  const open = fixed || pinned || hovered;
  const expanded = open || keyboardFocus;
  // Resting the mouse on a category shows its products before any click (useHoverPick).
  const hoverPick = useHoverPick(selectedCategory, onSelect);
  const pick = (value: string) => {
    onSelect(value);
    setHovered(false);
  };
  // Unpinning folds the rail there and then, as a pick does, rather than once the pointer leaves.
  const togglePinned = () => {
    const next = !pinned;
    writePinned(next);
    setPinned(next);
    if (!next) setHovered(false);
  };

  // A picture fills its tile; an icon or a letter sits in it, coloured by the tile. Folded, each item is a 48 px button centred in
  // the column with its label and count `hidden` (they used to be invisible but still took width, which pushed the fill off
  // centre) and the chosen one is a ring round its 40 px tile, concentric and centred; opened, the row is filled.
  const item = (value: string, label: string, mark: React.ReactNode, count: number | undefined, kind: "icon" | "letter" | "picture" = "icon") => {
    const active = selectedCategory === value;
    return (
      <button
        key={value || "all"}
        type="button"
        aria-pressed={active}
        aria-label={label}
        title={label}
        // As the strip's pills: the chosen category again goes back to all products (All itself stays), unless the hover just
        // chose it (useHoverPick.clicked).
        onClick={() => pick(hoverPick.clicked(value))}
        onPointerEnter={(event) => hoverPick.enter(event, value)}
        onPointerLeave={hoverPick.leave}
        className={cn(
          // TOUCH (owner, 26 Nov): 48px rows, 16px names; opened, the chosen one is filled dark.
          "flex items-center rounded-xl text-start text-base transition-colors active:scale-[0.98]",
          expanded ? "min-h-12 w-full gap-3" : "mx-auto size-12 justify-center gap-0",
          expanded && active ? "bg-foreground font-semibold text-background" : "text-foreground/80 hover:bg-muted hover:text-foreground",
        )}
      >
        <span
          className={cn(
            "flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-tile transition-colors",
            // Opened, the chosen one is the row's fill (above); its tile only carries the row's colours.
            kind === "picture"
              ? cn("bg-muted", expanded && active && "ring-2 ring-background")
              : kind === "letter"
                ? cn("ring-1", expanded && active ? "bg-background/15 text-background ring-background/40" : "bg-card text-ink-2 ring-border")
                : expanded && active
                  ? "text-background"
                  : "text-foreground/70",
            // Folded: the chosen one is this ring, last so it wins over a letter tile's own (concentric and centred).
            !expanded && active && "ring-2 ring-foreground ring-offset-2 ring-offset-background",
          )}
        >
          {mark}
        </span>
        <span className={cn("min-w-0 flex-1 truncate", !expanded && "hidden")}>{label}</span>
        {count !== undefined ? <span className={cn("shrink-0 pe-3 text-caption tabular-nums", active ? "text-background/80" : "text-ink-2", !expanded && "hidden")}>{count}</span> : null}
      </button>
    );
  };

  return (
    <div
      // `data-open` lets what is portalled in (the header's tools) show its names with the categories'.
      data-open={expanded}
      className={cn(
        "group/rail relative hidden h-full shrink-0 transition-[width] duration-200 lg:block",
        // Folded: w-14, POS_RAIL_FOLDED_WIDTH (the grid reckons its cards by it).
        expanded ? "w-72" : "w-14",
      )}
    >
      {/* On the page's background while folded. Opened (hover, keyboard focus or pinned) it is a card that takes
          its width from the page, so the toolbar and the till move over for it and nothing lies under it. */}
      <nav
        aria-label={tp("aisle.categories")}
        ref={navRef}
        className={cn(
          "absolute inset-0 flex flex-col overflow-hidden rounded-2xl border transition-[background-color,border-color,box-shadow] duration-200",
          expanded ? "border-border/50 bg-card shadow-sm" : "border-transparent",
        )}
        onFocus={(event) => {
          let visible = false;
          try {
            visible = event.target.matches(":focus-visible");
          } catch {
            // No :focus-visible here: the rail opens on hover and pin alone.
          }
          setKeyboardFocus(visible);
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setKeyboardFocus(false);
        }}
      >
        {/* Posify's "Pfy" folded; open, the business's logo in its place at the same height and
            from the same edge, so the word runs on without growing (or, with no logo, the name).
            Its left edge lines up with the category icons' (the 40px tile's 11px inset); 24px tall,
            so the folded mark still fits the 56px rail from there. It leads to the dashboard, as the row under it does. */}
        <div className="mb-3 flex min-h-12 shrink-0 items-center gap-2 px-2 pt-6">
          <Link href="/dashboard" aria-label={tc("backToDashboard")} title={tc("backToDashboard")} className="flex min-w-0 flex-1 items-center rounded-tile outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {open && brandLogo ? (
              <AppImage src={brandLogo} alt={brandName} width={192} height={24} className="h-6 w-auto max-w-full object-contain object-left" />
            ) : (
              <span className="flex min-w-0 items-center gap-2.5">
                <PosifyMark className="h-6 w-auto text-[#353535] dark:text-white" />
                {brandLogo ? null : <span className={cn("min-w-0 truncate text-base font-bold text-foreground", !expanded && "hidden")}>{brandName}</span>}
              </span>
            )}
          </Link>
          {/* Keep open / fold, right of the mark; only while open, so the folded rail is the mark alone. */}
          {fixed ? null : (
            <button
              type="button"
              onClick={togglePinned}
              aria-pressed={pinned}
              aria-label={pinned ? tp("aisle.unpin") : tp("aisle.pin")}
              title={pinned ? tp("aisle.unpin") : tp("aisle.pin")}
              className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground group-data-[open=true]/rail:flex"
            >
              {pinned ? <PanelLeftClose className="h-5 w-5" /> : <PanelLeftOpen className="h-5 w-5" />}
            </button>
          )}
        </div>
        {/* The way out of the till, under the mark and over the categories. */}
        <div className="shrink-0 border-b border-border/60 px-1 pb-1.5 pt-1">
          <Link
            href="/dashboard"
            title={tc("backToDashboard")}
            className={cn("flex items-center rounded-xl text-base font-medium text-foreground/80 transition-colors hover:bg-muted hover:text-foreground active:scale-[0.98]", expanded ? "min-h-12 w-full gap-3" : "mx-auto size-12 justify-center gap-0")}
          >
            <span className="flex size-10 shrink-0 items-center justify-center rounded-tile text-ink-2">
              <Undo2 aria-hidden className="h-[18px] w-[18px] rtl:-scale-x-100" />
            </span>
            <span className={cn("min-w-0 flex-1 truncate", !expanded && "hidden")}>{tc("backToDashboard")}</span>
          </Link>
        </div>
        {/* The categories, with no heading over them (the rail names itself to screen readers). The star (only with favourites)
            and All come first, a hairline under them (COUNTER-2 §4.9). */}
        {/* Scrolls by wheel or touch with no bar beside it, as the strip over the till does. */}
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div className="space-y-1.5 px-1 pb-3 pt-3">
            {favourites ? item(favourites.value, favourites.label, <Star aria-hidden className="h-[18px] w-[18px]" />, favourites.count) : null}
            {item("", tp("allProducts"), <LayoutGrid aria-hidden className="h-[18px] w-[18px]" />, categoryCounts?.get("") ?? undefined)}
            {categories.length > 0 ? <div aria-hidden className="mx-2 border-t border-border/60" /> : null}
            {categories.map((category) => {
              const count = categoryCounts ? (categoryCounts.get(category._id) ?? 0) : undefined;
              if (isCategoryIcon(category.icon)) return item(category._id, category.name, <TillCategoryIcon icon={category.icon} className="h-[18px] w-[18px]" />, count);
              if (category.image) {
                return item(category._id, category.name, <AppImage src={category.image} alt="" width={80} height={80} className="h-full w-full object-cover" />, count, "picture");
              }
              return item(category._id, category.name, <span className="text-small font-medium">{(Array.from(category.name.trim())[0] ?? "?").toUpperCase()}</span>, count, "letter");
            })}
          </div>
        </div>
        {/* The header's tools, as round buttons in the icons' column (components/layout/header-tools-slot.tsx). */}
        <div
          ref={setToolsSlot}
          // A rule over them, as under "Back to dashboard", closing the categories off.
          className="mt-2 flex shrink-0 flex-col items-start gap-2 border-t border-border/60 px-1 pb-2 pt-5 [&_[data-slot=button]]:size-11 [&_[data-slot=button]]:rounded-full"
        />
      </nav>
    </div>
  );
}
