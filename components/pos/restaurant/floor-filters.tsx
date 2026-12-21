"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { UserRound } from "@/components/icons/i/user-round";
import { X } from "@/components/icons/i/x";
import { useTranslations } from "next-intl";
import { TableStatusChip } from "@/components/restaurant/table-status-chip";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TABLE_STATE_ORDER } from "@/lib/status-registry";
import type { RestaurantFloor, TableState } from "@/lib/pos/restaurant/tables-model";
import { cn } from "@/lib/utils";

/** The states in the chips' order: the order's life, as the progress mark reads (TABLES-VIEW-2 §4.1). */
export const FILTER_STATES: readonly TableState[] = TABLE_STATE_ORDER;

/**
 * The order the chips turn compact (icon and count) when the row runs out of room: Needs clearing first, Food ready last.
 * After them "My tables" drops its word. The chips' own order never changes.
 */
export const COMPACT_ORDER: readonly TableState[] = ["clearing", "free", "seated", "served", "ordering", "ready"];

/** How many steps of compaction there are: each chip in `COMPACT_ORDER`, then My tables icon only. */
export const COMPACT_STEPS = COMPACT_ORDER.length + 1;

/** The chips compact at a step: the first `step` of `COMPACT_ORDER`. Pure. */
export function compactAt(step: number): { states: ReadonlySet<TableState>; iconOnlyButtons: boolean } {
  return { states: new Set(COMPACT_ORDER.slice(0, Math.min(step, COMPACT_ORDER.length))), iconOnlyButtons: step > COMPACT_ORDER.length };
}

/**
 * TABLES-VIEW-2 §2: the floors as an overlay on the canvas's top left, only with two floors or more. Up to three floors a
 * segmented control (the kit's tabs, 48 high, each tab `role="tab"` named by its floor); four or more a select reading
 * "Floor: Terrace". Opaque (`bg-popover shadow-e2`), because the shop look makes `bg-card` see-through.
 */
export function FloorPicker({ floors, value, onChange, className }: { floors: readonly RestaurantFloor[]; value: string | null; onChange: (floorId: string) => void; className?: string }) {
  const t = useTranslations("restaurant.till.rt");
  // W6-T1 (E-T-14): the names are written whole; a row wider than its room scrolls.
  if (floors.length < 2) return null;
  if (floors.length <= 3) {
    return (
      <Tabs value={value ?? undefined} onValueChange={onChange} className={cn("min-w-0 gap-0", className)}>
        <TabsList
          aria-label={t("views.floors")}
          className="h-12 justify-start overflow-x-auto rounded-full bg-popover shadow-e2 scrollbar-hide"
        >
          {floors.map((floor) => (
            <TabsTrigger key={floor.id} value={floor.id} className="min-w-12 flex-none rounded-full px-4 text-body" title={floor.name} aria-controls={undefined}>
              {floor.name}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
    );
  }
  const current = floors.find((floor) => floor.id === value) ?? floors[0]!;
  return (
    <Select value={current.id} onValueChange={onChange}>
      <SelectTrigger aria-label={t("views.floors")} className={cn("h-12 max-w-64 rounded-full bg-popover px-4 text-body shadow-e2", className)} data-size="default">
        <SelectValue>{t("views.floorPicker", { name: current.name })}</SelectValue>
      </SelectTrigger>
      <SelectContent>
        {floors.map((floor) => (
          <SelectItem key={floor.id} value={floor.id} className="min-h-12 text-body">
            {floor.name}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const DIVIDER = "h-6 w-px shrink-0 bg-border";

/**
 * TABLES-VIEW-2 §4.1: the filter row, one row that never wraps: All, then the states in the order's life, a divider, My tables,
 * and Clear (✕) once two filters or more are set. It is the legend, the count and the filter in one tap; a state pressed again
 * clears it. The row fits by measuring (not by breakpoint): when it overflows, the chips turn compact one at a time in
 * `COMPACT_ORDER`, then My tables loses its word; only then does it scroll sideways. "My section" waits for the sections' waiters
 * (by service period, v1.2). Hooks as the old floor bar: `data-floor-bar`, `data-floor-legend`, `data-legend-count`,
 * `data-floor-mine`; `data-rt-filter` (the chip's state, or `all`), `data-rt-filter-clear`.
 */
export function FloorFilters({
  counts,
  state,
  onState,
  mine,
  activeCount,
  onClear,
  className,
}: {
  /** This floor's tables by state. */
  counts: Readonly<Record<TableState, number>>;
  state: TableState | null;
  onState: (state: TableState | null) => void;
  mine: { only: boolean; onChange: (only: boolean) => void };
  /** How many filters are set (a state, My tables): Clear shows from two. */
  activeCount: number;
  onClear: () => void;
  className?: string;
}) {
  const t = useTranslations("restaurant.till.rt");
  const tTill = useTranslations("restaurant.till");
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [step, setStep] = useState(0);
  const compact = compactAt(step);
  const key = `${TABLE_STATE_ORDER.map((each) => counts[each]).join(",")}|${state ?? ""}|${mine.only}|${activeCount >= 2}`;

  // Fit by measuring: after every render a row that overflows takes one more step (before the paint); a change to the chips or to
  // the room starts again from the full words.
  const lastKey = useRef(key);
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    if (lastKey.current !== key) {
      lastKey.current = key;
      if (step !== 0) {
        setStep(0);
        return;
      }
    }
    const over = row.scrollWidth > row.clientWidth + 1;
    if (over && step < COMPACT_STEPS) setStep((current) => current + 1);
  });
  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row || typeof ResizeObserver === "undefined") return;
    let width = row.clientWidth;
    const observer = new ResizeObserver(() => {
      if (row.clientWidth !== width) {
        width = row.clientWidth;
        setStep(0);
      }
    });
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  const iconOnly = compact.iconOnlyButtons;
  const mineLabel = t("filters.myTables");
  return (
    <div
      ref={rowRef}
      role="group"
      aria-label={t("filters.label")}
      className={cn(
        // Never wraps. Only when even the icons do not fit does it scroll, under an end fade (flipped in RTL).
        "flex h-12 min-w-0 flex-nowrap items-center gap-2 overflow-x-auto overflow-y-hidden scrollbar-hide",
        className,
      )}
      data-floor-bar=""
    >
      <div role="group" aria-label={t("filters.label")} className="flex shrink-0 items-center gap-2" data-floor-legend="">
        <TableStatusChip state="all" word={t("filters.all")} on={state === null} onClick={() => onState(null)} data-rt-filter="all" />
        {/* W6-T1 (E-T-8): only the states some table is in (and the one filtered on), so the row is never a run of zeros. */}
        {FILTER_STATES.filter((each) => counts[each] > 0 || state === each).map((each) => (
          <TableStatusChip
            key={each}
            state={each}
            word={tTill(`states.${each}`)}
            count={counts[each]}
            on={state === each}
            compact={compact.states.has(each)}
            aria-label={t("filters.chipAria", { state: tTill(`states.${each}`), count: counts[each] })}
            onClick={() => onState(state === each ? null : each)}
            data-rt-filter={each}
          />
        ))}
      </div>
      <span className={DIVIDER} aria-hidden />
      <Button
        type="button"
        size="lg"
        variant={mine.only ? "strong" : "secondary"}
        aria-pressed={mine.only}
        onClick={() => mine.onChange(!mine.only)}
        className={cn("h-12 shrink-0 rounded-full text-body", iconOnly ? "w-12 px-0" : "px-4")}
        title={mineLabel}
        aria-label={iconOnly ? mineLabel : undefined}
        data-floor-mine={mine.only ? "on" : "off"}
      >
        <UserRound />
        {iconOnly ? null : mineLabel}
      </Button>
      {activeCount >= 2 ? (
        <Button type="button" size="icon-lg" variant="quiet" onClick={onClear} className="size-12 shrink-0 rounded-full" aria-label={t("filters.clearAria")} title={t("filters.clear")} data-rt-filter-clear="">
          <X />
        </Button>
      ) : null}
    </div>
  );
}
