"use client";

import * as React from "react";
import { RotateCw } from "@/components/icons/i/rotate-cw";
import { TriangleAlert } from "@/components/icons/i/triangle-alert";
import { Button } from "@/components/ui/button";
import { useRouter } from "@/hooks/use-locale-navigation";
import { cn } from "@/lib/utils";

/**
 * One dashboard widget that failed to read its figures, kept to its own
 * place (dashboard redesign, 2026-10-18): the rest of the page stays, and
 * "Try again" reads the page's figures afresh. Next's own signals — a
 * redirect, not found, forbidden — are not failures and pass on up.
 */

export interface WidgetFailedWords {
  title: string;
  body: string;
  retry: string;
}

function isNextSignal(error: unknown): boolean {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === "string" && (digest.startsWith("NEXT_REDIRECT") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK") || digest === "NEXT_NOT_FOUND");
}

function Failed({ kind, words, retrying, onRetry }: { kind: "card" | "cards" | "panel"; words: WidgetFailedWords; retrying: boolean; onRetry: () => void }) {
  // A single tile has room for the words or the button's, not both: there the button is its icon.
  const retry =
    kind === "card" ? (
      <Button type="button" variant="outline" size="icon-sm" className="bg-background" onClick={onRetry} disabled={retrying} aria-label={words.retry} title={words.retry}>
        <RotateCw className={cn("size-3.5", retrying && "animate-spin")} aria-hidden />
      </Button>
    ) : (
      <Button type="button" variant="outline" size="sm" className="h-8 bg-background" onClick={onRetry} disabled={retrying}>
        <RotateCw className={cn("size-3.5", retrying && "animate-spin")} aria-hidden />
        {words.retry}
      </Button>
    );
  if (kind !== "panel") {
    return (
      <div
        role="alert"
        className={cn(
          "rounded-card border-status-warning-line bg-status-warning-soft flex items-center gap-3 border border-dashed px-4 py-3.5",
          kind === "cards" && "col-span-full",
        )}
        data-testid="dashboard-widget-failed"
      >
        <span className="rounded-tile bg-card text-status-warning-ink flex size-9 shrink-0 items-center justify-center" aria-hidden>
          <TriangleAlert className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-body text-ink truncate font-medium">{words.title}</p>
          {kind === "cards" ? <p className="text-caption text-ink-2 truncate">{words.body}</p> : null}
        </div>
        {retry}
      </div>
    );
  }
  return (
    <section role="alert" className="flex flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-status-warning/40 bg-card px-6 py-10 text-center" data-testid="dashboard-widget-failed">
      <span className="flex size-10 items-center justify-center rounded-full bg-status-warning/15 text-status-warning-ink" aria-hidden>
        <TriangleAlert className="size-5" />
      </span>
      <div>
        <p className="text-sm font-semibold">{words.title}</p>
        <p className="mt-1 max-w-xs text-sm text-muted-foreground">{words.body}</p>
      </div>
      {retry}
    </section>
  );
}

class Boundary extends React.Component<
  { kind: "card" | "cards" | "panel"; words: WidgetFailedWords; retrying: boolean; onRetry: (reset: () => void) => void; children: React.ReactNode },
  { error: unknown }
> {
  state: { error: unknown } = { error: null };

  // React reports a caught error itself; this only swaps in the fallback.
  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (error === null) return this.props.children;
    if (isNextSignal(error)) throw error;
    return <Failed kind={this.props.kind} words={this.props.words} retrying={this.props.retrying} onRetry={() => this.props.onRetry(() => this.setState({ error: null }))} />;
  }
}

/**
 * `kind`: a figure in the row of cards ("card"), a widget that fills the
 * whole row with its figures ("cards"), or a panel.
 */
export function WidgetBoundary({ kind, words, children }: { kind: "card" | "cards" | "panel"; words: WidgetFailedWords; children: React.ReactNode }) {
  const router = useRouter();
  const [retrying, startRetry] = React.useTransition();
  return (
    <Boundary
      kind={kind}
      words={words}
      retrying={retrying}
      onRetry={(reset) =>
        startRetry(() => {
          router.refresh();
          reset();
        })
      }
    >
      {children}
    </Boundary>
  );
}
