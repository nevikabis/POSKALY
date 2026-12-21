"use client";

import * as React from "react";
import { ChevronDown } from "@/components/icons/i/chevron-down";
import { X } from "@/components/icons/i/x";
import type { LucideIcon } from "@/components/icons/types";
import { cn } from "@/lib/utils";

/**
 * A list's filter as a chip (web glow-up, DESIGN §4.5 and §6 U4; Timely filters-header.md): its icon and
 * name, and once set, its value in the accent's soft fill with an × that clears it. The chip is the trigger
 * of whatever picks the value (a popover or a menu: pass it through `asChild`-style wrapping, as
 * `<PopoverTrigger asChild><FilterChip …/></PopoverTrigger>`), so the chip forwards its ref and props.
 */
export const FilterChip = React.forwardRef<
  HTMLButtonElement,
  Omit<React.ComponentPropsWithoutRef<"button">, "value"> & {
    label: React.ReactNode;
    /** The chosen value in words; absent or empty, the chip is unset. */
    value?: React.ReactNode;
    icon?: LucideIcon;
    /** Clears the filter (the × of a set chip). Its accessible name. */
    onClear?: () => void;
    clearLabel?: string;
    /**
     * A chip that always has a value (a report's period, branch or grouping): drawn as a plain picker, not in the
     * accent fill that marks a filter someone has set.
     */
    plain?: boolean;
  }
>(function FilterChip({ label, value, icon: Icon, onClear, clearLabel, plain = false, className, ...props }, ref) {
  const set = value !== undefined && value !== null && value !== "" && value !== false;
  return (
    <span
      data-slot="filter-chip"
      data-set={set || undefined}
      className={cn(
        // 32 high; 44 on a coarse pointer, where a finger lands.
        "inline-flex h-8 max-w-full items-center rounded-full border text-small font-medium transition-colors [@media(pointer:coarse)]:h-11",
        set && plain ? "border-border-strong bg-card text-foreground hover:bg-subtle" : set ? "border-action/40 bg-action-soft text-action-ink" : "border-border-strong bg-card text-ink-2 hover:bg-subtle hover:text-foreground",
        className,
      )}
    >
      <button
        ref={ref}
        type="button"
        className="inline-flex h-full min-w-0 items-center gap-1.5 rounded-full ps-3 pe-2.5 outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft"
        {...props}
      >
        {Icon ? <Icon aria-hidden className="size-4 shrink-0" /> : null}
        <span className="truncate">{label}</span>
        {set ? (
          <>
            <span aria-hidden className={cn("-ms-1", plain ? "text-ink-3" : "text-action-ink/60")}>:</span>
            <span className="truncate font-semibold">{value}</span>
            {plain ? <ChevronDown aria-hidden className="size-3.5 shrink-0 opacity-70" /> : null}
          </>
        ) : (
          <ChevronDown aria-hidden className="size-3.5 shrink-0 opacity-70" />
        )}
      </button>
      {set && onClear ? (
        <button
          type="button"
          onClick={onClear}
          aria-label={clearLabel}
          title={clearLabel}
          className="me-1 inline-flex size-6 shrink-0 items-center justify-center rounded-full outline-none hover:bg-action/10 focus-visible:ring-[3px] focus-visible:ring-ring-soft"
        >
          <X aria-hidden className="size-3.5" />
        </button>
      ) : null}
    </span>
  );
});
