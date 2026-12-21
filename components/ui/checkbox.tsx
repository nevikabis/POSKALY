"use client";

import * as React from "react";
import { Check } from "@/components/icons/i/check";
import { Minus } from "@/components/icons/i/minus";
import { cn } from "@/lib/utils";

interface CheckboxProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "onChange"> {
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  indeterminate?: boolean;
  required?: boolean;
}

function Checkbox({
  className,
  indeterminate,
  checked: controlledChecked,
  defaultChecked = false,
  onCheckedChange,
  disabled,
  ...props
}: CheckboxProps) {
  const [internalChecked, setInternalChecked] = React.useState(defaultChecked);
  const isControlled = controlledChecked !== undefined;
  const checked = indeterminate
    ? false
    : isControlled
      ? controlledChecked
      : internalChecked;
  const state = indeterminate ? "indeterminate" : checked ? "checked" : "unchecked";

  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={indeterminate ? "mixed" : checked}
      data-slot="checkbox"
      data-state={state}
      disabled={disabled}
      onClick={() => {
        if (disabled) return;
        const next = !checked;
        if (!isControlled) setInternalChecked(next);
        onCheckedChange?.(next);
      }}
      className={cn(
        "peer border-control bg-card hover:border-ink-3 data-[state=checked]:bg-action data-[state=checked]:text-action-foreground data-[state=checked]:border-action data-[state=indeterminate]:bg-action data-[state=indeterminate]:text-action-foreground data-[state=indeterminate]:border-action focus-visible:ring-ring-soft focus-visible:ring-[3px] focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-invalid:border-status-danger aria-invalid:ring-status-danger/20 flex size-[18px] shrink-0 cursor-pointer items-center justify-center rounded-[5px] border shadow-e1 transition-colors outline-none disabled:cursor-not-allowed disabled:border-border disabled:bg-muted disabled:shadow-none disabled:data-[state=checked]:border-transparent disabled:data-[state=checked]:bg-action/40 disabled:data-[state=indeterminate]:border-transparent disabled:data-[state=indeterminate]:bg-action/40",
        className
      )}
      {...props}
    >
      <span
        data-slot="checkbox-indicator"
        className={cn(
          "flex items-center justify-center text-current transition-none",
          state === "unchecked" && "hidden"
        )}
      >
        {indeterminate ? (
          <Minus className="size-3" strokeWidth={3} />
        ) : (
          <Check className="size-3" strokeWidth={3} />
        )}
      </span>
    </button>
  );
}

export { Checkbox };
