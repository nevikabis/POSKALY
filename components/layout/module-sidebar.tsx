"use client";

import * as React from "react";
import { ModuleNav, moduleItemClass, moduleItemIconClass } from "@/components/layout/module-nav";
import type { NavCountKey, NavEntry } from "@/lib/navigation/nav";
import type { VisibleModule } from "@/lib/navigation/modules";

export { moduleItemClass, moduleItemIconClass };

/**
 * The module's own sidebar beside the rail (D-502, docs/web-glow-up/DESIGN.md §5.2): the module's name,
 * then its pages in sections (a parent menu entry is a labelled section; loose pages share an unlabelled
 * one). The current page is a white pill with its icon in the accent. A page with a live count shows it.
 * On a settings page the settings menu takes the list's place (the settings pages render it).
 * Drawn by `ModuleNav`; this file keeps the web's nav types.
 *
 * PSY-007 (D3): the pin at a page's row, the pinned section and the company switcher are left out.
 */
export function ModuleSidebar({
  module,
  title,
  activeHref,
  label,
  renderIcon,
  counts,
  replacement,
  header,
  footer,
  collapsible = true,
  onNavigate,
}: {
  module?: VisibleModule;
  /** The module's name, shown at the top. */
  title: string;
  /** The href of the page the person is on (the longest matching page, lib/navigation/modules.ts). */
  activeHref?: string;
  /** A menu entry's words (`nav.<key>`, or the business type's own: `labelKey`). */
  label: (entry: Pick<NavEntry, "key" | "labelKey">) => string;
  /** Draws a page's icon: outline, current or not (POS-067; only the rail is solid); `active` is the current page. */
  renderIcon: (name: string, className: string, active: boolean) => React.ReactNode;
  counts?: Partial<Record<NavCountKey, number>>;
  /** Shown instead of the module's pages (the settings menu on a settings page). */
  replacement?: React.ReactNode;
  /** Above the pages, under the title (the working branch's card, a tip card). */
  header?: React.ReactNode;
  /** Under the pages. */
  footer?: React.ReactNode;
  /** Labelled sections fold (the docked panel). The folded rail's card is off: it lists every page, and folding there would be remembered for the panel. */
  collapsible?: boolean;
  onNavigate?: () => void;
}) {
  // A module whose pages are one labelled section (Products, Stock, Purchases...) shows it open: folded, the module would open on a
  // single closed row. (The pin leaves it folded until a page of it is current; see docs/port-v1.1/resync/N.md.)
  const labelled = (module?.sections ?? []).filter((section) => section.label !== null).length;
  const sections = (module?.sections ?? []).map((section, index) => ({
    key: section.label ?? `loose-${index}`,
    // A section that is a whole frame reads the frame's own words (a hotel's "Items & extras"); a part of one, its own key's.
    label: section.label ? label(section.parent?.key === section.label ? section.parent : { key: section.label }) : null,
    defaultOpen: section.defaultOpen || (section.label !== null && labelled === 1),
    items: section.entries.map((entry) => ({
      key: entry.key,
      href: entry.href,
      label: label(entry),
      icon: renderIcon(entry.icon, "size-[18px]", entry.href === activeHref),
      count: entry.countKey ? (counts?.[entry.countKey] ?? 0) : 0,
      active: entry.href === activeHref,
    })),
  }));
  return (
    <ModuleNav
      title={title}
      header={header}
      footer={footer}
      // B8: the groups fold; only the one holding the current page opens (and the module's daily ones), and the choice is kept per module.
      collapsible={collapsible}
      storageKey={module ? `posify.nav.${module.key}` : undefined}
      sections={sections}
      replacement={replacement}
      onNavigate={onNavigate}
    />
  );
}
