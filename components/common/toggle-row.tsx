"use client";

import * as React from "react";

import { cn } from "@/lib/utils";
import { IconTile } from "@/components/common/icon-tile";
import { Switch } from "@/components/ui/switch";

export interface ToggleRowProps {
  /** The setting's name. */
  title: React.ReactNode;
  /** One line under the name. */
  description?: React.ReactNode;
  /** An icon for the tile at the start (the phone's settings row). */
  icon?: React.ReactNode;
  /** Extra classes for the icon tile, which is the kit's grey one. */
  iconClassName?: string;
  /** What happens when it is on; it appears under the row only while on. */
  consequence?: React.ReactNode;
  checked?: boolean;
  defaultChecked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  className?: string;
}

/**
 * A setting as a row (DESIGN §4.3, the phone's settings row): optional icon tile, title and one line, the switch at
 * the end. The whole row is the label, so a click anywhere on it flips the switch.
 *
 * It draws no border or card of its own (back-office plan B6): rows go together in a `SettingsCard` (common/form-layout),
 * which puts a hairline between them. Never one card per switch.
 */
function ToggleRow({
  title,
  description,
  icon,
  iconClassName,
  consequence,
  checked,
  defaultChecked = false,
  onCheckedChange,
  disabled,
  id,
  className,
}: ToggleRowProps) {
  const own = React.useId();
  const switchId = id ?? `toggle-${own}`;
  const [inner, setInner] = React.useState(defaultChecked);
  const on = checked ?? inner;
  return (
    <div data-slot="toggle-row" className={cn("min-h-11 min-w-0 py-3", className)}>
      <label
        htmlFor={switchId}
        className={cn(
          "flex items-center gap-3",
          disabled ? "cursor-not-allowed" : "cursor-pointer",
        )}
      >
        {icon ? (
          <IconTile icon={icon} size="sm" className={cn("size-9 [&_svg:not([class*='size-'])]:size-5", disabled && "text-disabled", iconClassName)} />
        ) : null}
        <span className="min-w-0 flex-1">
          <span
            className={cn(
              "block text-body font-medium text-foreground",
              disabled && "text-disabled",
            )}
          >
            {title}
          </span>
          {description ? (
            <span
              id={`${switchId}-description`}
              className={cn("mt-0.5 block text-small text-ink-2", disabled && "text-disabled")}
            >
              {description}
            </span>
          ) : null}
        </span>
        <Switch
          id={switchId}
          checked={on}
          disabled={disabled}
          aria-describedby={description ? `${switchId}-description` : undefined}
          onCheckedChange={(next) => {
            if (checked === undefined) setInner(next);
            onCheckedChange?.(next);
          }}
          className="shrink-0"
        />
      </label>
      {on && consequence ? (
        <p className="mt-2 rounded-control bg-subtle px-3 py-2 text-small text-ink-2">
          {consequence}
        </p>
      ) : null}
    </div>
  );
}

export { ToggleRow };
