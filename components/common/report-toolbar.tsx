"use client";

import { Fragment, type ReactNode } from "react";
import { FilterChip } from "@/components/common/filter-chip";
import type { LucideIcon } from "@/components/icons/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * The report toolbar (B11): one row above the report, no card around it. Period, branch and "group by" are 32-high
 * chips that apply the moment one is chosen (there is no "Show" button), and Export lives in the page header. Compose
 * it from `PeriodPicker` (its trigger is already a chip), `ReportChoice` and `ReportViewPicker`:
 *
 *   <ReportToolbar label="Sales report filters">
 *     <PeriodPicker … />
 *     <ReportChoice label="Branch" value={branch} options={branches} onChange={setBranch} />
 *     <ReportChoice label="Group by" value={groupBy} options={groups} onChange={setGroupBy} />
 *   </ReportToolbar>
 */
export function ReportToolbar({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <div role="group" aria-label={label} data-slot="report-toolbar" className={cn("flex flex-wrap items-center gap-2", className)}>
      {children}
    </div>
  );
}

export interface ReportChoiceOption {
  value: string;
  label: string;
}

/**
 * One choice of a report as a chip ("Branch: All branches"): its menu lists the options, the pick is applied at once.
 * It always has a value, so the chip is drawn plain, not in the accent fill of a filter that is set.
 */
export function ReportChoice({
  label,
  value,
  options,
  onChange,
  icon,
  disabled = false,
}: {
  label: string;
  value: string;
  options: readonly ReportChoiceOption[];
  onChange: (value: string) => void;
  icon?: LucideIcon;
  disabled?: boolean;
}) {
  const current = options.find((option) => option.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip plain label={label} value={current?.label ?? value} icon={icon} disabled={disabled} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="min-w-44">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {options.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value}>
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A report page keeps at most this many views as tabs; more go behind a `ReportViewPicker`. */
export const MAX_VIEW_TABS = 6;

/** True while a page's views fit as underline tabs. */
export const viewsFitAsTabs = (count: number): boolean => count <= MAX_VIEW_TABS;

export interface ReportViewGroup {
  id: string;
  label: string;
  views: readonly ReportChoiceOption[];
}

/**
 * "Report ▾": the picker for a page with more views than tabs can hold (a sales report with 16 of them), grouped
 * under headings (Sales, Payments, Customers…). It reads the current view and applies the pick at once.
 */
export function ReportViewPicker({
  label,
  value,
  groups,
  onChange,
}: {
  label: string;
  value: string;
  groups: readonly ReportViewGroup[];
  onChange: (value: string) => void;
}) {
  const current = groups.flatMap((group) => group.views).find((view) => view.value === value);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <FilterChip plain label={label} value={current?.label ?? value} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-96 min-w-56 overflow-y-auto">
        <DropdownMenuRadioGroup value={value} onValueChange={onChange}>
          {groups.map((group, index) => (
            <Fragment key={group.id}>
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuLabel className="text-caption text-ink-3">{group.label}</DropdownMenuLabel>
              {group.views.map((view) => (
                <DropdownMenuRadioItem key={view.value} value={view.value}>
                  {view.label}
                </DropdownMenuRadioItem>
              ))}
            </Fragment>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
