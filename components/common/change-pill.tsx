import * as React from "react";
import { ArrowDownRight } from "@/components/icons/i/arrow-down-right";
import { ArrowUpRight } from "@/components/icons/i/arrow-up-right";
import { Minus } from "@/components/icons/i/minus";
import { cn } from "@/lib/utils";

/**
 * A change against an earlier period (web glow-up, DESIGN §4.2; the phone's DeltaPill): an arrow, the
 * percent and, after it, what it compares with ("vs yesterday"). The pill is told whether up is good, so
 * "returns up" reads red. `value` is a fraction (0.12 is 12%); null (nothing to compare with) shows a dash.
 */
export function ChangePill({
  value,
  upIsGood = true,
  comparison,
  format,
  className,
}: {
  value: number | null | undefined;
  upIsGood?: boolean;
  /** "vs yesterday", already in words. */
  comparison?: React.ReactNode;
  /** How the number reads (a locale's percent); default: a whole percent. */
  format?: (fraction: number) => string;
  className?: string;
}) {
  const known = typeof value === "number" && Number.isFinite(value);
  const direction = !known || Math.abs(value) < 0.0005 ? "none" : value > 0 ? "up" : "down";
  const good = direction === "none" ? null : (direction === "up") === upIsGood;
  const Icon = direction === "up" ? ArrowUpRight : direction === "down" ? ArrowDownRight : Minus;
  const text = known ? (format ? format(Math.abs(value)) : `${Math.round(Math.abs(value) * 100)}%`) : "–";

  return (
    <span data-slot="change-pill" className={cn("inline-flex items-center gap-1.5 text-caption", className)}>
      <span
        className={cn(
          "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-semibold tabular-nums",
          good === true && "bg-change-up-soft text-change-up",
          good === false && "bg-change-down-soft text-change-down",
          good === null && "bg-muted text-change-none",
        )}
      >
        <Icon aria-hidden className="size-3.5" />
        {text}
      </span>
      {comparison ? <span className="font-normal text-ink-3">{comparison}</span> : null}
    </span>
  );
}
