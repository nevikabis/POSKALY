"use client";

import * as React from "react";
import { useTranslations } from "next-intl";
import { Search } from "@/components/icons/i/search";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useFallbackTranslator } from "@/hooks/use-fallback-translator";
import { cn } from "@/lib/utils";

/** A select standing in the bar itself: 176 wide, half the line each on a phone, on the light edge. */
const SELECTS = "[&>[data-slot=select-trigger]]:border-border-strong sm:[&>[data-slot=select-trigger]]:w-44 max-sm:[&>[data-slot=select-trigger]]:w-[calc(50%-0.25rem)] max-sm:[&>[data-slot=select-trigger]]:self-end";
/** The control of a `FilterField`: a select, or the button a `DateField` opens from. */
const FIELD_CONTROL = "[&_:is([data-slot=select-trigger],[aria-haspopup=dialog])]:border-border-strong sm:[&_:is([data-slot=select-trigger],[aria-haspopup=dialog])]:w-44 max-sm:[&_:is([data-slot=select-trigger],[aria-haspopup=dialog])]:w-full max-sm:[&_:is([data-slot=select-trigger],[aria-haspopup=dialog])]:min-w-0";

/**
 * The one line of filters over a list (POS-107, S5): the search, then selects and dates, then "Clear filters" while one is set
 * (`onClear`), and at the end a sentence of totals or the list's own action. The bar sizes its controls: give them no width.
 *
 * `<FiltersBar onClear={filtered ? clear : undefined} end={total}><SearchField … /><NativeSelect … /></FiltersBar>`
 */
function FiltersBar({ onClear, end, className, children, ...props }: React.ComponentProps<"div"> & { onClear?: () => void; end?: React.ReactNode }) {
  const tSafe = useFallbackTranslator(useTranslations());
  return (
    <div data-slot="filters-bar" className={cn("flex flex-wrap items-center gap-2", SELECTS, className)} {...props}>
      {children}
      {onClear ? <Button variant="ghost" onClick={onClear}>{tSafe("ui.filtersBar.clear", "Clear filters")}</Button> : null}
      {end ? <div className="flex flex-wrap items-center gap-2 text-small text-ink-2 sm:ms-auto">{end}</div> : null}
    </div>
  );
}

/**
 * The bar's search, full width on a phone. `label` names it and is its hint.
 *
 * `<SearchField label="Name, phone or member number" value={q} onChange={setQ} />`
 */
function SearchField({ label, value, onChange, className, ...props }: Omit<React.ComponentProps<typeof Input>, "value" | "onChange" | "type"> & { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className={cn("relative w-full sm:w-80", className)}>
      <Search aria-hidden className="pointer-events-none absolute start-3 top-1/2 z-[1] size-4 -translate-y-1/2 text-ink-3" />
      <Input type="search" className="border-border-strong ps-9" aria-label={label} placeholder={label} value={value} onChange={(event) => onChange(event.target.value)} {...props} />
    </div>
  );
}

/**
 * A filter with its own label: a date always, a select only when its value does not say what it filters. `hideLabel` keeps the
 * label for screen readers alone.
 *
 * `<FilterField id="arriving" label="Arriving on"><DateField id="arriving" clearable value={day} onChange={setDay} /></FilterField>`
 */
function FilterField({ id, label, hideLabel = false, children }: { id: string; label: React.ReactNode; hideLabel?: boolean; children: React.ReactNode }) {
  return (
    <div className={cn("flex items-center gap-2 max-sm:w-[calc(50%-0.25rem)] max-sm:flex-col max-sm:items-stretch max-sm:gap-1", hideLabel && "max-sm:self-end", FIELD_CONTROL)}>
      <Label htmlFor={id} className={hideLabel ? "sr-only" : "shrink-0 text-small text-ink-2"}>{label}</Label>
      {children}
    </div>
  );
}

export { FiltersBar, SearchField, FilterField };
