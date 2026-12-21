"use client";

import * as React from "react";
import { ChevronLeft } from "@/components/icons/i/chevron-left";
import { Button } from "@/components/ui/button";
import Link from "@/components/language/link";
import { moduleItemClass, moduleItemIconClass } from "@/components/layout/module-nav";
import type { SectionNavRegistration } from "@/components/layout/sidebar-section-nav";
import { scrollInMenu } from "@/lib/scroll-in-menu";
import { cn } from "@/lib/utils";

/**
 * A record page's tabs in the module sidebar's panel (docs/web-glow-up/DESIGN.md §5.2), in the menu's place:
 * a back button to the module page the record belongs to, the record's name, then one button per tab,
 * styled as the module's own pages (the chosen one the white pill, scrolled into view when the menu is longer than
 * its panel: B8). Settings does the same with its menu.
 */
export function SectionNavPanel({
  registration,
  backHref,
  backLabel,
  label,
  onNavigate,
}: {
  registration: SectionNavRegistration;
  /** The module page the record belongs to. */
  backHref: string;
  /** "All customers". */
  backLabel: string;
  /** The panel's accessible name. */
  label: string;
  onNavigate?: () => void;
}) {
  const activeRef = React.useRef<HTMLButtonElement | null>(null);
  const headingId = React.useId();
  React.useEffect(() => {
    scrollInMenu(activeRef.current);
  }, [registration.value]);
  // A run of items under one group name is one group for a screen reader, named by its heading.
  const runs = registration.items.reduce<Array<{ group: string | null; items: Array<SectionNavRegistration["items"][number]> }>>((acc, item) => {
    const last = acc[acc.length - 1];
    if (last && last.group === (item.group ?? null)) last.items.push(item);
    else acc.push({ group: item.group ?? null, items: [item] });
    return acc;
  }, []);
  const entry = (item: SectionNavRegistration["items"][number]) => {
    const active = item.key === registration.value;
    const Icon = item.icon;
    return (
      <li key={item.key}>
        <Button
          ref={active ? activeRef : undefined}
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            registration.onSelect(item.key);
          }}
          data-testid={`section-nav-${item.key}`}
          data-active={active || undefined}
          aria-current={active ? "true" : undefined}
          className={cn(moduleItemClass(active), "h-9 justify-start gap-3 rounded-control! px-3", active && "hover:bg-sidebar-accent")}
        >
          {Icon ? (
            <span className={moduleItemIconClass(active)}>
              <Icon className="size-[18px]" aria-hidden />
            </span>
          ) : null}
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
        </Button>
      </li>
    );
  };
  return (
    <nav aria-label={label} data-slot="section-nav">
      <Link
        prefetch={false}
        href={backHref}
        onClick={onNavigate}
        data-testid="section-nav-back"
        className={moduleItemClass(false)}
      >
        <span className={moduleItemIconClass(false)}>
          <ChevronLeft className="size-[18px] rtl:rotate-180" aria-hidden />
        </span>
        <span className="min-w-0 flex-1 truncate">{backLabel}</span>
      </Link>
      {registration.title ? (
        <p className="truncate px-3 pb-1 pt-3 text-caption text-ink-3" data-slot="section-nav-title">
          {registration.title}
        </p>
      ) : (
        <div className="h-2" />
      )}
      <ul className="flex flex-col gap-0.5">
        {runs.map((run, index) =>
          run.group ? (
            <li key={`group-${index}`} className={index > 0 ? "mt-3" : undefined}>
              <div role="group" aria-labelledby={`${headingId}-${index}`}>
                <p id={`${headingId}-${index}`} className="truncate px-3 pb-1 text-caption font-medium text-ink-3" data-slot="section-nav-group">
                  {run.group}
                </p>
                <ul className="flex flex-col gap-0.5">{run.items.map(entry)}</ul>
              </div>
            </li>
          ) : (
            run.items.map(entry)
          ),
        )}
      </ul>
    </nav>
  );
}
