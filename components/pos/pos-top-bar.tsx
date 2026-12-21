"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { MoreHorizontal } from "@/components/icons/i/more-horizontal";
import { Wrench } from "@/components/icons/i/wrench";
import { Badge } from "@/components/restaurant/ui/badge";
import { Button } from "@/components/restaurant/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";

/**
 * RT L1–L3 (owner, 26 Nov): the till's one top row, the same in Tables and Counter: the business's mark over the rail's
 * column, then one 56px card holding the Tables | Counter switch (a restaurant's) and the mode's actions. Under it, `below`
 * (the last scan's chip) when there is one.
 */
export function PosTopBar({
  brand,
  brandWide = false,
  start,
  below,
  className,
  children,
}: {
  /** The mark, in a cell as wide as the rail (56px) from 1024 up, so the card lines up with the panels under it. */
  brand?: React.ReactNode;
  /** TILL (owner, 26 Nov): the cell as wide as the slim rail (72px) under it (the Tables screen's floor, grid and list). */
  brandWide?: boolean;
  /** The Tables | Counter switch. */
  start?: React.ReactNode;
  below?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("shrink-0", className)} data-pos-top-bar="">
      <div className="flex h-16 items-center gap-2">
        {brand ? <div className={cn("hidden h-16 shrink-0 items-center justify-center sm:flex lg:me-1", brandWide ? "lg:w-[72px]" : "lg:w-14")}>{brand}</div> : null}
        <div className="relative flex h-16 min-w-0 flex-1 items-center gap-2 rounded-2xl border border-border/60 bg-card px-2 shadow-card">
          {start}
          {children}
        </div>
      </div>
      {below}
    </div>
  );
}

/** The look of a tool with a word in the bar (the Counter's drawer, sales and quotation chips; the Tables' tools). */
// TOUCH (owner, 26 Nov): 48 high on every width, the word at the body's size.
export const POS_TOOL_CHIP = "inline-flex h-12 shrink-0 touch-manipulation items-center gap-2 rounded-xl border px-3.5 text-small font-semibold [&_svg]:size-4";

/**
 * What a tool may say about itself: `data-pos-tool-priority` (higher stays longer; default 0), `data-pos-tool-keep` (never
 * folds; a menu's trigger always keeps, as a hidden one cannot open its menu), `data-pos-tool-menu="none"` (folds without a
 * row in More: the scan field, which the search then carries), `data-pos-tool-menu="always"` (W6-T1, E-T-2: a tool that lives in the bar's
 * Tools menu at every width and in every layout, never in the row itself), `data-pos-tool-count` on the element that draws the tool's count (the
 * More row says the words, then the count as its own badge).
 */
const OVERFLOW = "data-pos-overflow";
const MENU_ALWAYS = 'data-pos-tool-menu="always"';
/** The More button's width (`size-12`); the gap before it is the bar's own column gap, read where it is measured. */
const MORE_WIDTH = 48;

/** One tool as the bar measures it: its width, whether it never folds and its priority (higher stays longer). */
export interface MeasuredTool {
  width: number;
  keep: boolean;
  priority: number;
}

/**
 * The room the tools have with the More button out of the row: the box they measure now, plus what a shown More button (its width
 * and the gap before it, `moreRoom`) has already taken from it. The same whether More is shown or not, so a pass never counts it twice.
 */
export function roomWithoutMore(boxWidth: number, moreShown: boolean, moreRoom: number): number {
  return boxWidth + (moreShown ? moreRoom : 0);
}

/**
 * Which tools (by index) fold into More: none when all fit `room` less `reserved` (the More button's width and gap when it is in the row
 * whatever folds, because tools live in its menu at every width: the Tools button); else, lowest priority first and then from the end, until
 * the rest fit what is left once the More button and the gap before it (`moreRoom`) are held back. A tool that keeps never folds: if only
 * those are left and they still do not fit, they stay (a fold cannot help them).
 */
export function toolsToFold(tools: readonly MeasuredTool[], gap: number, room: number, moreRoom: number, reserved = 0): Set<number> {
  const total = (shown: readonly number[]) => shown.reduce((sum, index) => sum + tools[index]!.width, 0) + Math.max(0, shown.length - 1) * gap;
  const shown = tools.map((_, index) => index);
  const folded = new Set<number>();
  if (total(shown) <= room - reserved + 0.5) return folded;
  const order = shown.filter((index) => !tools[index]!.keep).sort((a, b) => tools[a]!.priority - tools[b]!.priority || b - a);
  for (const index of order) {
    if (total(shown.filter((each) => !folded.has(each))) <= room - moreRoom) break;
    folded.add(index);
  }
  return folded;
}

/** The tools inside `root`, through `display: contents` wrappers (the slots the terminal and the header portal into). */
function toolsIn(root: Element): HTMLElement[] {
  const out: HTMLElement[] = [];
  for (const child of Array.from(root.children)) {
    if (!(child instanceof HTMLElement) || child.hasAttribute("data-pos-more")) continue;
    const display = window.getComputedStyle(child).display;
    if (display === "contents") out.push(...toolsIn(child));
    else if (display !== "none") out.push(child);
  }
  return out;
}

function keeps(tool: HTMLElement): boolean {
  return tool.hasAttribute("data-pos-tool-keep") || tool.getAttribute("aria-haspopup") === "menu";
}

function priorityOf(tool: HTMLElement): number {
  const value = Number(tool.getAttribute("data-pos-tool-priority"));
  return Number.isFinite(value) ? value : 0;
}

/** A folded tool's row: its name (aria-label, then its words, then its title), its count and its icon, copied from the bar. */
interface FoldedTool {
  element: HTMLElement;
  label: string;
  count: string | null;
  icon: string;
  disabled: boolean;
}

function describe(element: HTMLElement): FoldedTool {
  const counted = element.querySelector<HTMLElement>("[data-pos-tool-count]");
  // The words without the count's badge, so "Deliveries" and "1" are never glued into "Deliveries1".
  const bare = counted ? (element.cloneNode(true) as HTMLElement) : element;
  if (counted) for (const each of Array.from(bare.querySelectorAll("[data-pos-tool-count]"))) each.remove();
  const words = bare.textContent?.replace(/\s+/g, " ").trim() ?? "";
  const label = element.getAttribute("data-pos-tool-label") || element.getAttribute("aria-label") || words || element.getAttribute("title") || "";
  // Our own lucide icon, drawn again in the menu row.
  const icon = element.querySelector("svg")?.outerHTML ?? "";
  return { element, label, count: counted?.textContent?.trim() || null, icon, disabled: element.matches(":disabled") || element.getAttribute("aria-disabled") === "true" };
}

/**
 * RT L1/L3: the bar's tools in one line that never runs off the edge. It measures the room it has (not breakpoints): the
 * tools that do not fit fold into one More (⋯) menu, lowest priority first, then from the end; a folded tool stays in the
 * page (hidden), and its row in More clicks it, so every action keeps its own handler, hook and dialog. `onFold` says which
 * tools folded (the search joins the scan field when it folds).
 */
export function PosOverflowTools({
  className,
  children,
  onFold,
  menuExtra,
}: {
  className?: string;
  children: React.ReactNode;
  onFold?: (folded: ReadonlySet<HTMLElement>) => void;
  /** More rows after the tools' own, drawn by the bar's owner (the layout choice: a menu of its own, not a click on a hidden tool). */
  menuExtra?: React.ReactNode;
}) {
  const tf = useFallbackTranslator(useTranslations());
  const rootRef = React.useRef<HTMLDivElement>(null);
  const moreRef = React.useRef<HTMLButtonElement>(null);
  const [folded, setFolded] = React.useState(0);
  // The tools that always live in the menu (hidden in the row by CSS): with any, the menu is the bar's "Tools", shown at every width.
  const [inMenu, setInMenu] = React.useState(0);
  const [rows, setRows] = React.useState<FoldedTool[]>([]);
  const pending = React.useRef<HTMLElement | null>(null);
  const onFoldRef = React.useRef(onFold);
  React.useEffect(() => {
    onFoldRef.current = onFold;
  });

  React.useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      for (const each of Array.from(root.querySelectorAll(`[${OVERFLOW}]`))) each.removeAttribute(OVERFLOW);
      const tools = toolsIn(root);
      const gap = Number.parseFloat(window.getComputedStyle(root).columnGap) || 0;
      // QA round 2 (the phone bar, Occupied under the ⋯): the room is what the tools have with the More button out of the row, whatever the row
      // shows now (a shown More button has already taken its width and the gap before it from the tools' box), and once anything folds the
      // button's width and that gap are held back before a tool is kept, so tools fold before they can run under it.
      const more = moreRef.current;
      const barGap = Number.parseFloat(window.getComputedStyle(root.parentElement ?? root).columnGap) || 0;
      const moreRoom = (more && !more.classList.contains("hidden") ? more.getBoundingClientRect().width : MORE_WIDTH) + barGap;
      const room = roomWithoutMore(root.clientWidth, Boolean(more && !more.classList.contains("hidden")), moreRoom);
      // The Tools button is in the row at every width once a tool lives in its menu: its room is never the tools', fold or not.
      const reserved = root.querySelector(`[${MENU_ALWAYS}]`) ? moreRoom : 0;
      const folds = toolsToFold(
        tools.map((tool) => ({ width: tool.getBoundingClientRect().width, keep: keeps(tool), priority: priorityOf(tool) })),
        gap,
        room,
        moreRoom,
        reserved,
      );
      const hidden = new Set(tools.filter((_, index) => folds.has(index)));
      for (const tool of hidden) tool.setAttribute(OVERFLOW, "");
      setFolded(Array.from(hidden).filter((tool) => tool.getAttribute("data-pos-tool-menu") !== "none").length);
      setInMenu(root.querySelectorAll(`[${MENU_ALWAYS}]`).length);
      onFoldRef.current?.(hidden);
    };
    const schedule = () => {
      if (!frame) frame = window.requestAnimationFrame(measure);
    };
    measure();
    const resize = new ResizeObserver(schedule);
    resize.observe(root);
    // The bar's own width too: the search takes the room the tools leave, so the tools' box alone may not change.
    if (root.parentElement) resize.observe(root.parentElement);
    // Tools come and go through the portals (a quotation on the cart, a count's badge).
    if (moreRef.current) resize.observe(moreRef.current);
    const mutation = new MutationObserver(schedule);
    mutation.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      resize.disconnect();
      mutation.disconnect();
    };
  }, []);

  const openMore = (open: boolean) => {
    if (!open || !rootRef.current) return;
    setRows(
      Array.from(rootRef.current.querySelectorAll<HTMLElement>(`[${OVERFLOW}], [${MENU_ALWAYS}]`))
        .filter((tool) => tool.getAttribute("data-pos-tool-menu") !== "none")
        .map(describe),
    );
  };

  const named = inMenu > 0;
  const more = named ? tf("restaurant.till.rt.bar.tools", "Tools") : tf("restaurant.till.rt.common.more", "More actions");
  return (
    <>
      <div ref={rootRef} className={cn("flex min-w-0 items-center gap-2 overflow-hidden py-1.5 [&_[data-pos-overflow]]:hidden [&_[data-pos-tool-menu=always]]:hidden", className)} data-pos-tools="">
        {children}
      </div>
      <DropdownMenu onOpenChange={openMore}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={moreRef}
            variant="outline"
            size={named ? "default" : "icon"}
            className={cn("h-12 shrink-0 rounded-xl bg-card shadow-e1", named ? "gap-2 px-3.5 text-small font-semibold max-lg:size-12 max-lg:px-0" : "size-12", folded + inMenu === 0 && "hidden")}
            aria-label={more}
            title={more}
            data-pos-more=""
          >
            {named ? <Wrench /> : <MoreHorizontal />}
            {named ? <span className="max-lg:hidden">{more}</span> : null}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="min-w-56"
          // The chosen tool opens its own dialog: focus goes there, not back to More.
          onCloseAutoFocus={(event) => {
            if (pending.current) event.preventDefault();
          }}
        >
          {rows.map((row, index) => (
            <DropdownMenuItem
              key={index}
              className="h-11 w-full items-center gap-3"
              disabled={row.disabled}
              onSelect={() => {
                pending.current = row.element;
                window.setTimeout(() => {
                  const element = pending.current;
                  pending.current = null;
                  element?.click();
                }, 0);
              }}
              data-pos-more-item=""
            >
              {row.icon ? <span aria-hidden className="flex size-4 shrink-0 items-center justify-center [&_svg]:size-4" dangerouslySetInnerHTML={{ __html: row.icon }} /> : null}
              <span className="truncate">{row.label}</span>
              {row.count ? <Badge variant="warning" className="ms-auto tabular-nums">{row.count}</Badge> : null}
            </DropdownMenuItem>
          ))}
          {menuExtra}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
