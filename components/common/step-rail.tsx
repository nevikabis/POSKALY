"use client";

import { Check } from "@/components/icons/i/check";
import { cn } from "@/lib/utils";

export interface StepRailStep {
  id: string;
  label: string;
  state: "done" | "current" | "later";
}

/**
 * The status tracker: a record's progress drawn as dots on a line, a tick on a done step, the current one ringed
 * (B11). The one drawing behind `StatusTimeline variant="steps"` and the read-only `Stepper`; it holds no data and
 * no handlers, so the till's first load takes only this file.
 */
export function StepRail({
  steps,
  label,
  row = false,
  className,
}: {
  steps: readonly StepRailStep[];
  label?: string;
  /** Always a row of dots (short labels, a dialog's header); otherwise a column on a phone and a row from `sm`. */
  row?: boolean;
  className?: string;
}) {
  return (
    <ol data-slot="status-timeline" data-variant="steps" aria-label={label} className={cn(row ? "flex flex-row items-start" : "flex flex-col gap-3 sm:flex-row sm:items-start", className)}>
      {steps.map((step, position) => (
        <li key={step.id} aria-current={step.state === "current" ? "step" : undefined} className={cn("relative flex flex-1 items-center", row ? "flex-col gap-2" : "gap-3 sm:flex-col sm:gap-2")}>
          {position > 0 ? <span aria-hidden className={cn(row ? "absolute end-1/2 top-[11px] h-0.5 w-full" : "absolute start-[11px] bottom-1/2 h-full w-0.5 sm:start-auto sm:bottom-auto sm:end-1/2 sm:top-[11px] sm:h-0.5 sm:w-full", step.state === "later" ? "bg-border" : "bg-status-success")} /> : null}
          <span
            className={cn(
              "relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border-2",
              step.state === "done" && "border-status-success bg-status-success text-action-foreground",
              step.state === "current" && "border-action bg-card ring-4 ring-action-soft",
              step.state === "later" && "border-border-strong bg-card",
            )}
          >
            {step.state === "done" ? <Check className="size-3.5" aria-hidden /> : null}
          </span>
          <span className={cn("text-small", step.state === "later" ? "text-ink-3" : "font-medium")}>{step.label}</span>
        </li>
      ))}
    </ol>
  );
}
