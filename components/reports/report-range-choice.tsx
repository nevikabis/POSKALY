"use client";

import { useState } from "react";
import { FilterChip } from "@/components/common/filter-chip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { encodeNumberRange, parseNumberRange } from "@/lib/filters/number-range";

/** A range as the chip reads it: "100 – 500", "≥ 100" or "≤ 500". */
function formatRange(value: string): string | undefined {
  const range = parseNumberRange(value);
  if (!range) return undefined;
  if (range.min !== undefined && range.max !== undefined) return `${range.min} – ${range.max}`;
  return range.min !== undefined ? `≥ ${range.min}` : `≤ ${range.max}`;
}

/**
 * A report option that is two typed numbers (`min_max`, lib/filters/number-range.ts) as a chip in the report toolbar:
 * its popover holds the two boxes and Apply, and an × on a set chip clears it (the value `fallback`, "all").
 */
export function ReportRangeChoice({
  label,
  value,
  fallback,
  minLabel,
  maxLabel,
  applyLabel,
  clearLabel,
  onChange,
}: {
  label: string;
  value: string;
  fallback: string;
  minLabel: string;
  maxLabel: string;
  applyLabel: string;
  clearLabel: string;
  onChange: (value: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const current = parseNumberRange(value);
  const [min, setMin] = useState(current?.min !== undefined ? String(current.min) : "");
  const [max, setMax] = useState(current?.max !== undefined ? String(current.max) : "");
  const apply = () => {
    onChange(encodeNumberRange(min, max));
    setOpen(false);
  };
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        // The boxes start from the value in the URL each time the popover opens.
        if (next) {
          setMin(current?.min !== undefined ? String(current.min) : "");
          setMax(current?.max !== undefined ? String(current.max) : "");
        }
        setOpen(next);
      }}
    >
      <PopoverTrigger asChild>
        <FilterChip label={label} value={formatRange(value)} onClear={() => onChange(fallback)} clearLabel={clearLabel} />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-56 p-3"
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          apply();
        }}
      >
        <div className="grid gap-2">
          <label className="grid gap-1 text-caption text-ink-3">
            {minLabel}
            <Input type="number" inputMode="decimal" min={0} step="any" value={min} onChange={(event) => setMin(event.target.value)} className="h-8 text-small text-foreground" />
          </label>
          <label className="grid gap-1 text-caption text-ink-3">
            {maxLabel}
            <Input type="number" inputMode="decimal" min={0} step="any" value={max} onChange={(event) => setMax(event.target.value)} className="h-8 text-small text-foreground" />
          </label>
          <Button type="button" size="sm" onClick={apply}>
            {applyLabel}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
