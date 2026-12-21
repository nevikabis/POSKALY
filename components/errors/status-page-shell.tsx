import * as React from "react";
import { EmptyState } from "@/components/common/empty-state";
import { cn } from "@/lib/utils";

interface StatusPageShellProps {
  code?: string;
  title: string;
  description?: string;
  icon?: React.ReactNode;
  children?: React.ReactNode;
  primaryAction?: React.ReactNode;
  secondaryAction?: React.ReactNode;
  className?: string;
}

/**
 * The page for a status (closed, suspended, not allowed, payment return): DESIGN 4.9 on one `EmptyState` (icon tile
 * on the dot grid, one bold line, one sentence, the actions), the status code under it in Ink 3 and any detail
 * (`children`) below. The title is also the page's one `h1`, read by screen readers once (the visible line is the
 * state's own).
 */
export function StatusPageShell({
  code,
  title,
  description,
  icon,
  children,
  primaryAction,
  secondaryAction,
  className,
}: StatusPageShellProps) {
  return (
    <main
      className={cn(
        "min-h-[70vh] w-full px-4 py-10 sm:py-16",
        "animate-in fade-in duration-200",
        className,
      )}
    >
      <div className="mx-auto flex w-full max-w-2xl flex-col items-center justify-center">
        <h1 className="sr-only">{title}</h1>
        <EmptyState
          kind="empty"
          icon={icon}
          title={<span aria-hidden="true">{title}</span>}
          description={description}
          primary={primaryAction}
          secondary={secondaryAction}
          size="sm"
        />
        {code ? (
          <p className="mt-1 text-caption font-medium tabular-nums text-ink-3">{code}</p>
        ) : null}
        {children ? (
          <div className="mt-6 w-full max-w-md space-y-4 text-small text-ink-2">{children}</div>
        ) : null}
      </div>
    </main>
  );
}
