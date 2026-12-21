"use client";

import { Check } from "@/components/icons/i/check";
import { cn } from "@/lib/utils";
import { StepRail } from "./step-rail";

/**
 * A row of numbered steps for a flow done in order (docs/CRM_UI_POLISH_PLAN.md
 * U6): the campaign wizard's, and the next flow that needs one. The step in
 * hand is filled; one before it shows a tick; one the flow may not reach yet
 * is greyed and cannot be clicked. Read-only (a record's progress, not a choice) it is the status tracker, dots on a line.
 */
export function Stepper<T extends string>({
  steps,
  current,
  label,
  canReach,
  disabled,
  onSelect,
  readOnly = false,
}: {
  steps: readonly { id: T; title: string }[];
  current: T;
  /** What the list is, for a screen reader ("Steps"). */
  label: string;
  /** Whether a step may be opened now; every step when absent. */
  canReach?: (id: T, position: number) => boolean;
  /** Every step locked, e.g. while the flow saves. */
  disabled?: boolean;
  /** Optional when `readOnly`. */
  onSelect?: (id: T) => void;
  /** Web glow-up: a record's progress shown, not chosen (a transfer, a count): the steps are plain items, never buttons. */
  readOnly?: boolean;
}) {
  const index = steps.findIndex((step) => step.id === current);
  if (readOnly) {
    return <StepRail row label={label} steps={steps.map((step, position) => ({ id: step.id, label: step.title, state: position < index ? "done" : step.id === current ? "current" : "later" }))} />;
  }
  return (
    <ol className="flex flex-wrap gap-2" aria-label={label}>
      {steps.map((step, position) => {
        const done = position < index;
        return (
          <li key={step.id}>
            <button
              type="button"
              disabled={disabled || (canReach ? !canReach(step.id, position) : false)}
              aria-current={step.id === current ? "step" : undefined}
              onClick={() => onSelect?.(step.id)}
              className={cn(
                // Web glow-up: the current step in the accent's soft fill, a done step with a green tick.
                "group/step flex items-center gap-2 rounded-full border px-3 py-1 text-small font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft disabled:text-disabled",
                step.id === current ? "border-action bg-action-soft text-action-ink" : "border-border bg-card text-ink-2 hover:bg-subtle",
              )}
            >
              <span
                className={cn(
                  "flex size-5 items-center justify-center rounded-full border text-micro tabular-nums",
                  done ? "border-status-success bg-status-success text-action-foreground" : step.id === current ? "border-action bg-action text-action-foreground" : "border-border-strong",
                )}
              >
                {done ? <Check className="size-3" aria-hidden /> : position + 1}
              </span>
              {step.title}
            </button>
          </li>
        );
      })}
    </ol>
  );
}
