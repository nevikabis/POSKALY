"use client";

import type { ComponentType, ReactNode } from "react";
import { Switch } from "@/components/ui/switch";

/**
 * One switch with its icon, name and what it covers; the whole row toggles it.
 * `children` sit under the row, outside the clickable label: a note about an
 * unsaved change, or the settings that only apply while the switch is on.
 */
export function FeatureRow({
  icon: Icon,
  title,
  description,
  checked,
  disabled,
  onCheckedChange,
  children,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  description: ReactNode;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
  children?: ReactNode;
}) {
  const row = (
    <label className="flex cursor-pointer items-start gap-3 p-4 has-[button:disabled]:cursor-default">
      <span className="bg-muted text-muted-foreground flex h-9 w-9 shrink-0 items-center justify-center rounded-md">
        <Icon className="h-4 w-4" />
      </span>
      <span className="min-w-0 flex-1 space-y-0.5">
        <span className="block text-sm font-medium">{title}</span>
        <span className="text-muted-foreground block text-sm">{description}</span>
      </span>
      <Switch
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={title}
      />
    </label>
  );
  return children ? (
    <div>
      {row}
      {children}
    </div>
  ) : (
    row
  );
}
