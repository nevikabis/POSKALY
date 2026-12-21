"use client";

import type { ReactNode } from "react";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

/**
 * The colour of a hint that says something is blocked or needs attention (a setting that cannot work until another is
 * on, a value that is refused). An OFF switch is not that: off is a normal state, written in Ink 2 (back-office plan B7).
 */
export const SETTING_WARNING = "text-status-warning-ink";

/**
 * The rows settings cards are built from: one bordered list with hairline
 * rows, each a setting's name and why on the left and a narrow control on the
 * right (Security, SMS).
 *
 * The list is a container, and rows lay out by ITS width rather than the
 * viewport's: at 768px the admin sidebar leaves a card about 415px wide, and a
 * viewport `sm:` breakpoint put the control beside a label squeezed to one
 * word per line.
 */
export function SettingList({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("@container divide-y divide-border rounded-card border border-border bg-card", className)}>
      {children}
    </div>
  );
}

/**
 * A setting with its control beside it. With `inputId` the name labels that
 * input; `align="start"` keeps a control that is taller than one line (an
 * input with a checkbox under it) level with the name.
 */
export function SettingRow({
  inputId,
  label,
  hint,
  align = "center",
  className,
  children,
}: {
  inputId?: string;
  label: ReactNode;
  hint?: ReactNode;
  align?: "center" | "start";
  className?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 p-4 @xl:flex-row @xl:gap-6",
        align === "start" ? "@xl:items-start" : "@xl:items-center",
        className,
      )}
    >
      <SettingText inputId={inputId} label={label} hint={hint} />
      <div className="flex shrink-0 flex-wrap items-center gap-2 @xl:w-72">
        {children}
      </div>
    </div>
  );
}

/** A setting whose control needs the row's full width: a list, chips, a textarea. */
export function SettingBlock({
  inputId,
  label,
  hint,
  className,
  children,
}: {
  inputId?: string;
  label: ReactNode;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={cn("space-y-3 p-4", className)}>
      <SettingText inputId={inputId} label={label} hint={hint} />
      {children}
    </div>
  );
}

/** A switch as a list row; the whole row toggles it. */
export function SettingSwitchItem({
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
}: {
  title: string;
  description?: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-4 p-4 has-[button:disabled]:cursor-default">
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block text-body font-medium text-foreground">{title}</span>
        {description ? (
          <span className="block text-small text-ink-2">
            {description}
          </span>
        ) : null}
      </span>
      <Switch
        className="mt-1"
        checked={checked}
        disabled={disabled}
        aria-label={title}
        onCheckedChange={onCheckedChange}
      />
    </label>
  );
}

/** The muted word beside an input: a unit, "days", a currency code. */
export function SettingUnit({ children }: { children: ReactNode }) {
  return <span className="text-small text-ink-2">{children}</span>;
}

function SettingText({
  inputId,
  label,
  hint,
}: {
  inputId?: string;
  label: ReactNode;
  hint?: ReactNode;
}) {
  return (
    <div className="min-w-0 flex-1 space-y-0.5">
      {inputId ? (
        <label htmlFor={inputId} className="block text-body font-medium text-foreground">
          {label}
        </label>
      ) : (
        <p className="text-body font-medium text-foreground">{label}</p>
      )}
      {hint ? <p className="text-small text-ink-2">{hint}</p> : null}
    </div>
  );
}
