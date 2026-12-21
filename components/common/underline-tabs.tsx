"use client";

import { useRef, type ComponentProps } from "react";
import type { LucideIcon } from "@/components/icons/types";
import { TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useChosenTabInView } from "@/hooks/use-chosen-tab-in-view";
import { cn } from "@/lib/utils";

/**
 * The admin's underline tab bar, shared:
 * a bottom-bordered row of icon + label triggers where the active tab turns
 * primary and carries the underline, with an optional count badge. Use these
 * inside a regular <Tabs>; page-level admin screens should prefer this over
 * the boxed TabsList look. A page keeps at most six views as tabs (B11, `MAX_VIEW_TABS` in report-toolbar); beyond that
 * they sit behind a `ReportViewPicker`.
 */
export function UnderlineTabsList({
  className,
  children,
  ...props
}: ComponentProps<typeof TabsList>) {
  const row = useRef<HTMLDivElement>(null);
  useChosenTabInView(row);
  return (
    // POS-107 (the owner's choice, after MR-2): on a phone the tabs stay on one line that scrolls sideways, the chosen one kept
    // in sight and a tab cut by the edge showing there is more; from 640 up they wrap as before.
    <div ref={row} className="-mx-1 border-b border-border max-sm:overflow-x-auto max-sm:overflow-y-hidden max-sm:pb-px max-sm:scrollbar-hide">
      <TabsList
        className={cn(
          "h-auto w-full flex-wrap justify-start gap-1 rounded-none bg-transparent p-0 px-1 max-sm:w-max max-sm:min-w-full max-sm:flex-nowrap",
          className,
        )}
        {...props}
      >
        {children}
      </TabsList>
    </div>
  );
}

export function UnderlineTabsTrigger({
  icon: Icon,
  count,
  countProps,
  className,
  children,
  ...props
}: ComponentProps<typeof TabsTrigger> & {
  icon?: LucideIcon;
  /** Optional counter chip after the label (hidden while 0). */
  count?: number;
  /** Attributes for the count chip (a screen's test hook, e.g. `data-…-count`). */
  countProps?: Record<`data-${string}`, string>;
}) {
  return (
    <TabsTrigger
      className={cn(
        // Web glow-up (DESIGN §4.5): the underline look for page views and record sections: ink words, the
        // accent underline under the chosen one, its count beside the label.
        "group/underline-tab -mb-px h-auto flex-none gap-2 rounded-none border-0 border-b-2 border-transparent bg-transparent px-3 py-2.5 text-body font-medium shadow-none transition-colors",
        "text-ink-2 hover:text-foreground",
        "data-[state=active]:border-action data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none",
        className,
      )}
      {...props}
    >
      {Icon ? (
        <Icon className="size-4 text-ink-3 transition-colors group-data-[state=active]/underline-tab:text-action-ink" />
      ) : null}
      {children}
      {count && count > 0 ? (
        <span {...countProps} className="inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-muted px-1.5 text-micro tabular-nums text-ink-2 group-data-[state=active]/underline-tab:bg-action-soft group-data-[state=active]/underline-tab:text-action-ink">
          {count}
        </span>
      ) : null}
    </TabsTrigger>
  );
}
