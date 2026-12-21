"use client";

import * as React from "react";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import Link from "@/components/language/link";
import { SidebarCountBadge } from "@/components/layout/sidebar-count-badge";
import { PlainButton } from "@/components/ui/button";
import { scrollInMenu } from "@/lib/scroll-in-menu";
import { cn } from "@/lib/utils";

/** One page of the module sidebar: a 36px row, the current one a white pill (shared with the record section menu). */
export function moduleItemClass(active: boolean): string {
  return cn(
    "flex h-9 w-full items-center gap-3 rounded-control px-3 text-start text-small font-medium outline-none transition-colors duration-(--motion-fast) focus-visible:ring-[3px] focus-visible:ring-ring-soft office:gap-2.5 office:px-2.5 office:md:h-8",
    active ? "bg-sidebar-accent text-foreground shadow-e1 office:font-semibold office:ring-1 office:ring-border-strong" : "text-ink-2 hover:bg-sidebar-accent/70 hover:text-foreground",
  );
}

/** The colour of a row's icon: the accent while current. */
export function moduleItemIconClass(active: boolean): string {
  return cn("shrink-0", active ? "text-action-ink" : "text-ink-3 office:text-ink-2");
}

/** One page in a module sidebar section. */
export interface ModuleNavItem {
  key: string;
  href: string;
  label: string;
  /** The page's icon, drawn by the caller at 18px (`size-[18px]`). */
  icon: React.ReactNode;
  /** A live count; shown as the accent badge when above 0. */
  count?: number;
  active: boolean;
}

/** One section of a module sidebar: a labelled group, or loose pages (no label). */
export interface ModuleNavSection {
  key: string;
  label?: string | null;
  /** Open before the person has chosen, though no page of it is current (the daily pages of a module). */
  defaultOpen?: boolean;
  items: readonly ModuleNavItem[];
}

/**
 * Whether a section shows its pages (B8): what the person chose for it, else whether a page of it is the current
 * one (the current page is never hidden by default) or it opens by default. A section without a label is always open.
 */
export function sectionIsOpen(section: Pick<ModuleNavSection, "label" | "defaultOpen" | "items">, choice: boolean | undefined): boolean {
  if (section.label === undefined || section.label === null) return true;
  return choice ?? (section.defaultOpen === true || section.items.some((item) => item.active));
}

/** The choices of a section's open or closed state, by section key, as `localStorage` held them; nothing for a bad value. */
export function parseSectionChoices(raw: string | null): Record<string, boolean> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, boolean] => typeof entry[1] === "boolean"));
  } catch {
    return {};
  }
}

function readChoices(storageKey: string | undefined): Record<string, boolean> {
  if (!storageKey) return {};
  try {
    return parseSectionChoices(window.localStorage.getItem(storageKey));
  } catch {
    return {};
  }
}

function writeChoices(storageKey: string | undefined, choices: Record<string, boolean>): void {
  if (!storageKey) return;
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(choices));
  } catch {
    // A browser that keeps nothing still has the choice for this visit.
  }
}

/**
 * A module's own sidebar beside the rail (CW W1-T1, moved out of the web's `ModuleSidebar`; D-502,
 * docs/web-glow-up/DESIGN.md §5.2, B8): the module's name, then its pages in sections. The current page is a
 * white pill with its icon in the accent, scrolled into view whenever it changes. A page with a live count shows
 * it. With `collapsible` a labelled section is a 32px header with a chevron: only the section holding the current
 * page opens (and those marked `defaultOpen`), and what the person opens or closes is remembered under
 * `storageKey`. Presentational only: the caller decides the sections, the words, the current page and the counts.
 * PSY-007 (D3): the pin at a row's end, the pinned section's controls and the company switcher are left out; see
 * docs/port-v1.1/resync/N.md.
 */
export function ModuleNav({
  title,
  header,
  sections,
  replacement,
  footer,
  collapsible = false,
  storageKey,
  onNavigate,
}: {
  /** The module's name, shown at the top (and the nav's accessible name). */
  title: string;
  /** Above the pages, under the title (the working branch's card, a tip card). */
  header?: React.ReactNode;
  sections: readonly ModuleNavSection[];
  /** Shown instead of the module's pages (the settings menu on a settings page, a record's section menu). */
  replacement?: React.ReactNode;
  /** Under the pages, outside the scroller. */
  footer?: React.ReactNode;
  /** Labelled sections fold (B8). Off, every section shows its pages, as before. */
  collapsible?: boolean;
  /** Where the open and closed choices are remembered in this browser (one key per module). */
  storageKey?: string;
  onNavigate?: () => void;
}) {
  const [choices, setChoices] = React.useState<Record<string, boolean>>({});
  const activeRef = React.useRef<HTMLAnchorElement | null>(null);
  const ids = React.useId();

  // What was chosen is read in the browser before the first paint (the server's render and the first client render agree on
  // the defaults), and the current page is only scrolled to once the groups above it have their final state.
  const [settled, setSettled] = React.useState(!collapsible);
  React.useLayoutEffect(() => {
    if (!collapsible) return;
    setChoices(readChoices(storageKey));
    setSettled(true);
  }, [collapsible, storageKey]);

  const activeKey = sections.find((section) => section.items.some((item) => item.active))?.key;
  const activeHref = sections.flatMap((section) => section.items).find((item) => item.active)?.href;

  // Going to a page of a section the person had closed opens it again: the current page is never hidden.
  React.useEffect(() => {
    if (!collapsible || !activeKey || choices[activeKey] !== false) return;
    const { [activeKey]: _closed, ...rest } = choices;
    setChoices(rest);
    writeChoices(storageKey, rest);
  }, [collapsible, activeKey, activeHref, choices, storageKey]);

  // The current page scrolls into view on mount and on every route change (a long menu hides it below the fold), inside the
  // menu's own list, and after the saved groups have been applied.
  const activeSection = sections.find((section) => section.key === activeKey);
  const activeShown = !collapsible || !activeSection || sectionIsOpen(activeSection, choices[activeSection.key]);
  React.useEffect(() => {
    if (settled && activeShown) scrollInMenu(activeRef.current);
  }, [activeHref, replacement, settled, activeShown]);

  const toggle = (section: ModuleNavSection, open: boolean) => {
    const next = { ...choices, [section.key]: !open };
    setChoices(next);
    writeChoices(storageKey, next);
  };

  return (
    <div data-slot="module-sidebar" className="flex h-full min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex h-14 shrink-0 items-center px-4">
        <p className="truncate text-title-3 text-foreground">{title}</p>
      </div>
      {header ? <div className="px-3 pb-2">{header}</div> : null}
      <div data-slot="sidebar-content-scroller" className="min-h-0 flex-1 overflow-y-auto px-3 pt-0.5 pb-4 scrollbar-visible">
        {replacement ?? (
          <nav aria-label={title}>
            {sections.map((section, index) => {
              const labelled = section.label !== undefined && section.label !== null;
              const folds = collapsible && labelled;
              const open = !folds || sectionIsOpen(section, choices[section.key]);
              const waiting = section.items.reduce((total, item) => total + (item.count ?? 0), 0);
              const listId = `${ids}-${section.key}`;
              return (
                <div key={section.key} className={cn(index > 0 && (folds ? "mt-2" : "mt-4"))} data-section={section.key}>
                  {folds ? (
                    <div className="flex items-center">
                      <PlainButton
                        type="button"
                        aria-expanded={open}
                        aria-controls={open ? listId : undefined}
                        data-testid={`nav-group-${section.key}`}
                        onClick={() => toggle(section, open)}
                        className="flex h-8 min-w-0 flex-1 items-center gap-1 rounded-control px-3 text-start text-caption text-ink-3 outline-none transition-colors duration-(--motion-fast) hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring-soft"
                      >
                        <span className="min-w-0 flex-1 truncate">{section.label}</span>
                        {!open && waiting > 0 ? <SidebarCountBadge count={waiting} isApparent={false} /> : null}
                        <ChevronDown aria-hidden className={cn("size-3.5 shrink-0 transition-transform duration-(--motion-fast)", !open && "-rotate-90 rtl:rotate-90")} />
                      </PlainButton>
                    </div>
                  ) : labelled ? (
                    <div className="flex items-center px-3 pb-1">
                      <p className="truncate text-caption text-ink-3">{section.label}</p>
                    </div>
                  ) : null}
                  {open ? (
                    <ul id={listId} className="flex flex-col gap-0.5">
                      {section.items.map((item) => {
                        const count = item.count ?? 0;
                        return (
                          <li key={item.key}>
                            <Link
                              prefetch={false}
                              href={item.href}
                              ref={item.active ? activeRef : undefined}
                              onClick={onNavigate}
                              data-testid={`nav-${item.key}`}
                              // The kit's name for a page inside a section, which e2e specs find menu pages by.
                              data-sidebar={labelled ? "menu-sub-button" : "menu-button"}
                              data-active={item.active || undefined}
                              aria-current={item.active ? "page" : undefined}
                              className={moduleItemClass(item.active)}
                            >
                              <span className={moduleItemIconClass(item.active)}>{item.icon}</span>
                              <span className="min-w-0 flex-1 truncate">{item.label}</span>
                              {count > 0 ? <SidebarCountBadge count={count} isApparent={false} /> : null}
                            </Link>
                          </li>
                        );
                      })}
                    </ul>
                  ) : null}
                </div>
              );
            })}
          </nav>
        )}
      </div>
      {footer ? <div data-slot="module-nav-footer" className="shrink-0">{footer}</div> : null}
    </div>
  );
}
