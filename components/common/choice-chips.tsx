"use client";

import type { ReactNode } from "react";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";

/**
 * Several values picked from a short list, as toggle chips: the segment
 * builder's rules and the campaign wizard's "Who" (docs/CRM_PLAN.md §14
 * U5). `counts`, when given, puts beside each chip how many it stands for
 * ("Gold · 12"); a value missing from it shows no number.
 */
export function ChoiceChips<T extends string | number>({
  label,
  choices,
  value,
  onChange,
  disabled,
  counts,
}: {
  label: string;
  choices: { value: T; label: string }[];
  value: T[] | undefined;
  onChange: (next: T[]) => void;
  disabled?: boolean;
  counts?: Partial<Record<string, string>>;
}) {
  const picked = value ?? [];
  return (
    <div className="flex flex-wrap gap-1.5" role="group" aria-label={label}>
      {choices.map((choice) => {
        const on = picked.includes(choice.value);
        const count = counts?.[String(choice.value)];
        return (
          <button
            key={String(choice.value)}
            type="button"
            aria-pressed={on}
            disabled={disabled}
            onClick={() => onChange(on ? picked.filter((entry) => entry !== choice.value) : [...picked, choice.value])}
            className={cn(
              // Web glow-up (DESIGN §4.5): a chosen chip is accent soft with an accent edge, like a set filter chip.
              "rounded-button border px-3 py-1 text-small font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-ring-soft disabled:text-disabled",
              on ? "border-action bg-action-soft text-action-ink" : "border-border-strong bg-card text-ink-2 hover:bg-subtle hover:text-foreground",
            )}
          >
            {choice.label}
            {/* A real space, so a screen reader says "Gold, 12" and not "Gold·12". */}
            {count !== undefined ? (
              <>
                {" "}
                <span className={cn("tabular-nums", on ? "text-action-ink/80" : "text-ink-3")}>· {count}</span>
              </>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** A labelled field with an optional hint under it, as the chips sit in. */
export function ChoiceField({ label, hint, required, children }: { label: string; hint?: string; required?: boolean; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label required={required}>{label}</Label>
      {children}
      {hint ? <p className="text-caption font-normal text-ink-3">{hint}</p> : null}
    </div>
  );
}
