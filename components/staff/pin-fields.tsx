"use client";

import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";

/** Digits only, at most eight: what a register PIN may hold (lib/pos/operator.ts). */
export const pinDigits = (value: string) => value.replace(/\D/g, "").slice(0, 8);

/**
 * A PIN box: masked, numeric keypad on a phone, never autofilled. The value
 * stays in this form until it is sent; nothing echoes it back.
 */
export function PinInput({
  id,
  value,
  onChange,
  label,
  autoFocus,
  className,
}: {
  id?: string;
  value: string;
  onChange: (next: string) => void;
  label: string;
  autoFocus?: boolean;
  className?: string;
}) {
  return (
    <Input
      id={id}
      type="password"
      inputMode="numeric"
      autoComplete="off"
      value={value}
      onChange={(event) => onChange(pinDigits(event.target.value))}
      placeholder={label}
      aria-label={label}
      // The dots spread out; the placeholder keeps normal spacing.
      className={cn("text-center tracking-[0.5em] placeholder:text-sm placeholder:tracking-normal", className ?? "h-10 text-lg")}
      autoFocus={autoFocus}
    />
  );
}
