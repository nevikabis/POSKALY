import * as React from "react";
import { CircleAlert } from "@/components/icons/i/circle-alert";
import { CircleCheck } from "@/components/icons/i/circle-check";
import { Info } from "@/components/icons/i/info";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import type { LucideIcon } from "@/components/icons/types";
import { cn } from "@/lib/utils";

// Status families (DESIGN 3.x, P3): soft fill, line edge, ink words, a leading icon.
const TONES = {
  warning: {
    frame: "border-status-warning-line bg-status-warning-soft",
    text: "text-status-warning-ink",
    icon: TriangleAlert,
  },
  danger: {
    frame: "border-status-danger-line bg-status-danger-soft",
    text: "text-status-danger-ink",
    icon: CircleAlert,
  },
  info: {
    frame: "border-status-info-line bg-status-info-soft",
    text: "text-status-info-ink",
    icon: Info,
  },
  success: {
    frame: "border-status-success-line bg-status-success-soft",
    text: "text-status-success-ink",
    icon: CircleCheck,
  },
  neutral: {
    frame: "border-status-neutral-line bg-status-neutral-soft",
    text: "text-status-neutral-ink",
    icon: Info,
  },
} as const;

/**
 * The one "heads up" box used across the app — store gates, missing
 * settings, held orders, unsaved-change notes.
 *
 * The frame, icon, title and body all carry the status family's soft fill,
 * ink and line (default `warning`). `action` sits on the right on wide
 * screens and wraps under the copy on narrow ones. `tone="danger"` is the same
 * box in red, for a warning that has already run out (a deadline passed)
 * rather than one still being waited on; `info`, `success` and `neutral` are
 * the other families. `icon={null}` hides the icon.
 */
export function WarningBanner({
  icon,
  title,
  children,
  action,
  tone = "warning",
  className,
  ...props
}: Omit<React.HTMLAttributes<HTMLDivElement>, "title"> & {
  icon?: LucideIcon | null;
  title?: React.ReactNode;
  action?: React.ReactNode;
  tone?: keyof typeof TONES;
}) {
  const t = TONES[tone];
  const Icon = icon === null ? null : (icon ?? t.icon);
  return (
    <div
      role="status"
      className={cn(
        "flex flex-wrap items-center gap-x-4 gap-y-3 rounded-control border px-4 py-3",
        t.frame,
        t.text,
        className
      )}
      {...props}
    >
      <div className="flex min-w-0 flex-1 basis-64 items-start gap-3">
        {Icon ? (
          <Icon aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
        ) : null}
        <div className="min-w-0 flex-1 space-y-1">
          {title ? (
            <p className="text-small font-semibold leading-snug">{title}</p>
          ) : null}
          {children ? (
            <div
              className={cn(
                "leading-relaxed",
                title ? "text-caption" : "text-small"
              )}
            >
              {children}
            </div>
          ) : null}
        </div>
      </div>
      {action ? (
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {action}
        </div>
      ) : null}
    </div>
  );
}
