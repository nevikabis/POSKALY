import * as React from "react";

import { cn } from "@/lib/utils";
import { AlertTriangle } from "@/components/icons/i/alert-triangle";
import { IconTile, type IconTileTone } from "@/components/common/icon-tile";
import { Button } from "@/components/ui/button";
import { FailureSentence } from "@/components/common/failure-sentence";
import { failureKindOf } from "@/lib/api/failure-kind";

export type EmptyStateKind = "empty" | "filtered" | "forbidden" | "error";

/**
 * `page`: the empty body of a page or a table card (tile 48, title 16/600, one line, one Primary).
 * `inline`: inside a card among other content (title 14/600, one line, a text or outline action, 24 above and below).
 */
export type EmptyStateVariant = "page" | "inline";

export interface EmptyStateProps {
  /**
   * `empty`: nothing yet (Primary and at most one Secondary) · `filtered`: nothing found (one "clear filters" action,
   * pass it as `primary`) · `forbidden`: not allowed (say who can give access; the icon tile is always neutral) ·
   * `error`: it did not load (a danger tile, the title says what failed, one sentence, an outline Retry).
   */
  kind: EmptyStateKind;
  /** Default `page`. */
  variant?: EmptyStateVariant;
  /** A lucide icon element for the tile. `page` only. */
  icon?: React.ReactNode;
  /** The object's category colour (or a status family). Ignored for `forbidden`, which is neutral. */
  tone?: IconTileTone;
  /** One bold line saying what will appear here, or what was not found. */
  title: React.ReactNode;
  /** One sentence in Ink 2. */
  description?: React.ReactNode;
  /**
   * The next action. Leave it out where the page header already holds the Primary, and give a help link as
   * `secondary` instead (two blue buttons for one job read as a mistake).
   */
  primary?: React.ReactNode;
  /** `empty` only; the other kinds show at most the primary. */
  secondary?: React.ReactNode;
  /**
   * `error` only: what the read threw. When the server broke (500 or more, no message of its own) or gave no answer, the
   * sentence under the title is the plain one for that ("Something went wrong on our side…", "Check the connection…") and
   * `description` is not shown; a message the server wrote for people stays in `description`.
   */
  failure?: unknown;
  /** `error` only: runs the load again. Shown with `retryLabel`, as an outline button, so no second blue button appears. */
  onRetry?: () => void;
  /** `error` only: "Retry", in the page's words. */
  retryLabel?: React.ReactNode;
  /** `page` only: the vertical padding. */
  size?: "sm" | "md" | "lg";
  className?: string;
}

const PAD = {
  sm: "py-8",
  md: "py-12",
  lg: "py-20",
} as const;

/**
 * Empty, nothing-found and not-allowed states (DESIGN 4.9; back-office plan B7): the only way a page says "nothing
 * here", in two variants. `page`: an icon tile 48 on a small dot-grid square, one 16/600 line, one sentence of at
 * most 420 wide, then the actions. `inline`: no tile, a 14/600 line, one sentence, one text or outline action.
 * "Nothing found" uses its own copy with a "Clear filters" action. Every word comes from props.
 */
function EmptyState({
  kind,
  variant = "page",
  icon,
  tone = "neutral",
  title,
  description,
  primary,
  secondary,
  onRetry,
  retryLabel,
  failure,
  size = "md",
  className,
}: EmptyStateProps) {
  const inline = variant === "inline";
  const failed = kind === "error";
  const resolvedTone: IconTileTone = kind === "forbidden" ? "neutral" : failed ? "danger" : tone;
  const showSecondary = kind === "empty" && secondary;
  const tile = icon ?? (failed ? <AlertTriangle /> : null);
  const fault = failed && failure !== undefined ? failureKindOf(failure) : "message";
  const sentence = fault === "message" ? description : <FailureSentence kind={fault} />;
  const retry =
    failed && onRetry && retryLabel ? (
      <Button type="button" variant="outline" onClick={onRetry}>
        {retryLabel}
      </Button>
    ) : null;
  return (
    <div
      data-slot="empty-state"
      role={failed ? "alert" : undefined}
      data-kind={kind}
      data-variant={variant}
      className={cn("flex w-full flex-col items-center px-4 text-center", inline ? "py-6" : PAD[size], className)}
    >
      {tile && !inline ? (
        <div
          aria-hidden="true"
          className="flex size-24 items-center justify-center rounded-card bg-dot-grid"
        >
          <IconTile icon={tile} tone={resolvedTone} size="lg" className="shadow-card" />
        </div>
      ) : null}
      <div className={cn("max-w-[420px]", tile && !inline && "mt-4")}>
        <p className={cn("text-ink", inline ? "text-body font-semibold" : "text-base font-semibold")}>{title}</p>
        {sentence ? <p className="mt-1 text-small text-ink-2">{sentence}</p> : null}
      </div>
      {primary || retry || showSecondary ? (
        <div className={cn("flex flex-wrap items-center justify-center gap-2", inline ? "mt-3" : "mt-5")}>
          {primary}
          {retry}
          {showSecondary ? secondary : null}
        </div>
      ) : null}
    </div>
  );
}

export interface LoadErrorProps {
  /** "Couldn't load products": says what failed, in the page's words. */
  title: React.ReactNode;
  /** One line on what to do or what happened. */
  description?: React.ReactNode;
  /** "Retry". */
  retryLabel: React.ReactNode;
  onRetry: () => void;
  /** What the read threw (see `EmptyState failure`). */
  failure?: unknown;
  variant?: EmptyStateVariant;
  className?: string;
}

/**
 * The error state of a list or a record (back-office plan B7): "Couldn't load {thing}" with Retry, shown when the
 * request fails or loading runs past 10 s, never a skeleton that spins for ever. It is `EmptyState kind="error"`: a
 * danger tile and an outline Retry, so no second blue button appears beside the header's Primary.
 */
function LoadErrorState({ title, description, retryLabel, onRetry, failure, variant = "page", className }: LoadErrorProps) {
  return <EmptyState kind="error" variant={variant} title={title} description={description} failure={failure} retryLabel={retryLabel} onRetry={onRetry} className={className} />;
}

export { EmptyState, LoadErrorState };
