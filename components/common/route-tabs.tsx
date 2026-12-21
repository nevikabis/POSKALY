"use client";

import { useRef } from "react";

import Link from "@/components/language/link";
import { useChosenTabInView } from "@/hooks/use-chosen-tab-in-view";
import { cn } from "@/lib/utils";

export interface RouteTab {
  key: string;
  href: string;
  label: string;
  current: boolean;
}

/**
 * Sibling pages as underline tabs under a page header (back-office plan B1, S-B-5): Budgets | By cost centre | Budget vs
 * actual are three views of one subject, so they are tabs, not three buttons in the header. Each tab is a link to its own
 * page (the same look as a report page's tabs). Put it as the header's children.
 */
export function RouteTabs({ label, tabs }: { label: string; tabs: readonly RouteTab[] }) {
  const row = useRef<HTMLElement>(null);
  useChosenTabInView(row);
  return (
    // POS-107: on a phone one line that scrolls sideways (the chosen tab kept in sight); from 640 up the tabs wrap.
    <nav ref={row} className="-mx-1 flex flex-wrap border-b border-border px-1 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:pb-px max-sm:scrollbar-hide" aria-label={label} data-slot="route-tabs">
      {tabs.map((tab) => (
        <Link
          key={tab.key}
          href={tab.href}
          aria-current={tab.current ? "page" : undefined}
          className={cn(
            "-mb-px max-w-full border-b-2 px-3 py-2.5 max-sm:flex-none max-sm:whitespace-nowrap text-body font-medium transition-colors",
            tab.current ? "border-action text-foreground" : "border-transparent text-ink-2 hover:text-foreground",
          )}
        >
          {tab.label}
        </Link>
      ))}
    </nav>
  );
}
