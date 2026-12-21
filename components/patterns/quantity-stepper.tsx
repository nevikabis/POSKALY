"use client";

import * as React from "react";
import { Minus } from "@/components/icons/i/minus";
import { Plus } from "@/components/icons/i/plus";
import { Trash2 } from "@/components/icons/i/trash-2";
import { cn } from "@/lib/utils";
import { IconButton } from "@/components/ui/icon-button";
import { NumberInput } from "@/components/ui/number-input";
import { useKitText } from "./kit-text";

/**
 * K0 QuantityStepper: minus, a number field, plus, as one pill group on the control edge. At the minimum the minus
 * turns into a trash icon when `removable`. Up and down arrows change by `step`; typing replaces. 44px targets on a phone.
 */
export function QuantityStepper({
  value,
  onChange,
  min = 0,
  max,
  step = 1,
  removable = false,
  onRemove,
  label,
  disabled,
  className,
}: {
  value: number;
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  /** At the minimum the minus becomes a trash icon that calls `onRemove`. */
  removable?: boolean;
  onRemove?: () => void;
  /** What the field counts, for a screen reader ("Quantity of Cola"). */
  label?: string;
  disabled?: boolean;
  className?: string;
}) {
  const k = useKitText();
  const atMin = value <= min;
  const atMax = max !== undefined && value >= max;
  const trash = removable && atMin;
  const clamp = (n: number) => Math.min(max ?? Number.POSITIVE_INFINITY, Math.max(min, n));
  // Round away float noise from fractional steps (0.1 + 0.2).
  const move = (direction: 1 | -1) => onChange(clamp(Math.round((value + direction * step) * 1e6) / 1e6));

  return (
    <div
      data-slot="quantity-stepper"
      role="group"
      aria-label={label}
      className={cn("inline-flex items-center rounded-full border border-border-strong bg-card shadow-e1", disabled && "opacity-60", className)}
    >
      <IconButton
        label={trash ? k("stepper.remove") : k("stepper.decrease")}
        size="md"
        disabled={disabled || (atMin && !trash)}
       
        onClick={() => (trash ? onRemove?.() : move(-1))}
      >
        {trash ? <Trash2 aria-hidden /> : <Minus aria-hidden />}
      </IconButton>
      <NumberInput
        aria-label={label ?? k("stepper.quantity")}
        value={value}
        min={min}
        max={max}
        whenEmpty="keep"
        disabled={disabled}
        inputMode="decimal"
        onValueChange={(next) => {
          if (next !== undefined) onChange(next);
        }}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp") {
            event.preventDefault();
            move(1);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            move(-1);
          }
        }}
        className="h-9 w-14 rounded-none border-0 bg-transparent px-1 text-center tabular-nums shadow-none focus-visible:ring-0"
      />
      <IconButton label={k("stepper.increase")} size="md" disabled={disabled || atMax} onClick={() => move(1)}>
        <Plus aria-hidden />
      </IconButton>
    </div>
  );
}
