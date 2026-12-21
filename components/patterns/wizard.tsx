"use client";

import * as React from "react";
import { Check } from "@/components/icons/i/check";
import { X } from "@/components/icons/i/x";
import { cn } from "@/lib/utils";
import { Button } from "@/components/port/ui";
import { IconButton } from "@/components/ui/icon-button";
import { Skeleton } from "@/components/ui/skeleton";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Sheet, SheetContent, SheetDescription, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { Stepper } from "@/components/common/stepper";
import { useKitText } from "./kit-text";
import type { PatternState } from "./types";

/** The wizard's own width from which the summary column is drawn (a container query, not the screen's). */
const SUMMARY_COLUMN = {
  app: { column: "@[960px]/wizard:block @[960px]/wizard:w-[280px] @[1280px]/wizard:w-[320px]", bar: "@[960px]/wizard:hidden" },
  public: { column: "@[1024px]/wizard:block @[1024px]/wizard:w-[280px] @[1280px]/wizard:w-[320px]", bar: "@[1024px]/wizard:hidden" },
} as const;

export interface WizardStep {
  id: string;
  title: string;
  /** A second line: "2 documents". */
  description?: string;
  /** A step with errors gets a danger dot. */
  hasError?: boolean;
}

/**
 * K3 Wizard (the "Stepper with a side summary"; `Stepper` is the existing step row, reused here): a flow of 3 to 7 steps that
 * builds one record. Top bar, step list, the step body (`children`), a sticky summary and a footer with Back and Continue.
 * The `public` variant has no top bar of its own (K16 `mode="flow"` draws the header) and the summary is a bottom bar.
 * The summary column needs room beside the step: it shows only while the wizard itself is 960 px wide (1024 for the
 * public flow); narrower, whatever the screen (a settings page is 760 or 1024 inside a wide screen), the summary is the
 * bar above the footer that opens it as a sheet (S-C-3).
 */
export function Wizard({
  title,
  steps,
  current,
  canReach,
  onStep,
  summary,
  summaryHeadline,
  primaryLabel,
  onContinue,
  onBack,
  onSaveDraft,
  draftSavedAt,
  variant = "app",
  busy = false,
  dirty = false,
  onClose,
  state = "ready",
  empty,
  error,
  children,
}: {
  title: string;
  steps: readonly WizardStep[];
  current: string;
  canReach?: (id: string, position: number) => boolean;
  onStep: (id: string) => void;
  summary?: React.ReactNode;
  /** The figure on the phone's summary bar: "Br 1,250.00 a month". */
  summaryHeadline?: string;
  /** The last step uses the commit verb ("Create contract"); other steps say Continue. */
  primaryLabel?: string;
  onContinue: () => void;
  onBack?: () => void;
  onSaveDraft?: () => void;
  /** "8 seconds ago": the page words the time. */
  draftSavedAt?: string;
  variant?: "app" | "public";
  busy?: boolean;
  /** Closing with unsaved changes asks "Discard this draft?". */
  dirty?: boolean;
  onClose?: () => void;
  state?: PatternState;
  /** What replaces the wizard when `state="forbidden"`. */
  empty?: React.ReactNode;
  /** A submit error: a danger banner at the top of the body, data kept. */
  error?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const k = useKitText();
  const [confirmClose, setConfirmClose] = React.useState(false);
  const bodyTitleRef = React.useRef<HTMLHeadingElement>(null);
  const index = Math.max(0, steps.findIndex((step) => step.id === current));
  const step = steps[index];
  const total = steps.length;
  const last = index === total - 1;
  const stepWord = k("wizard.stepOf", { n: index + 1, total });

  // On a step change focus goes to the step title; the live region below says where we are.
  React.useEffect(() => {
    bodyTitleRef.current?.focus();
  }, [current]);

  if (state === "forbidden") return <div data-slot="wizard" data-state="forbidden">{empty}</div>;

  const requestClose = () => {
    if (dirty) setConfirmClose(true);
    else onClose?.();
  };

  const keys = (event: React.KeyboardEvent) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !busy) {
      event.preventDefault();
      onContinue();
    } else if (event.key === "Escape" && !event.defaultPrevented && onClose) {
      requestClose();
    }
  };

  return (
    <div data-slot="wizard" data-variant={variant} data-state={state} className="@container/wizard flex min-h-full flex-col bg-background" onKeyDown={keys}>
      {variant === "app" ? (
        <header className="sticky top-0 z-30 flex h-14 items-center gap-3 border-b border-border bg-card px-4 sm:px-6">
          <IconButton label={k("wizard.close")} onClick={requestClose} disabled={busy}>
            <X aria-hidden />
          </IconButton>
          <h1 className="min-w-0 flex-1 truncate text-title-2">{title}</h1>
          {draftSavedAt ? <p className="hidden text-caption text-ink-3 sm:block">{k("wizard.draftSaved", { time: draftSavedAt })}</p> : null}
        </header>
      ) : null}

      {/* Phone: "Step 2 of 6 · Documents" and a 4px bar. */}
      <div className="md:hidden">
        <p className="px-4 pt-3 text-small text-ink-2">
          {stepWord} · {step?.title}
        </p>
        <div className="mx-4 mt-2 h-1 overflow-hidden rounded-full bg-subtle" role="progressbar" aria-valuemin={1} aria-valuemax={total} aria-valuenow={index + 1}>
          <div className="h-full bg-action" style={{ width: `${((index + 1) / total) * 100}%` }} />
        </div>
      </div>

      <div className="mx-auto flex w-full max-w-[1280px] flex-1 gap-8 px-4 py-6 sm:px-6 sm:py-8">
        {/* 1280 and up: the vertical step list. */}
        <nav aria-label={k("wizard.steps")} className="hidden w-[200px] shrink-0 xl:block">
          <ol className="sticky top-[72px] space-y-1">
            {steps.map((item, position) => {
              const done = position < index;
              const reachable = canReach ? canReach(item.id, position) : true;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    disabled={busy || !reachable}
                    aria-current={item.id === current ? "step" : undefined}
                    onClick={() => onStep(item.id)}
                    className="flex w-full items-start gap-3 rounded-lg px-2 py-2 text-start outline-none focus-visible:ring-[3px] focus-visible:ring-ring-soft disabled:text-disabled"
                  >
                    <span
                      className={cn(
                        "mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full border text-caption tabular-nums",
                        done ? "border-status-success bg-status-success text-action-foreground" : item.id === current ? "border-action bg-action text-action-foreground" : "border-border-strong",
                      )}
                    >
                      {done ? <Check className="size-3.5" aria-hidden /> : position + 1}
                    </span>
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 text-small font-medium">
                        {item.title}
                        {item.hasError ? <span role="img" aria-label={k("wizard.hasErrors")} className="size-1.5 rounded-full bg-status-danger" /> : null}
                      </span>
                      {item.description ? <span className="block text-caption text-ink-3">{item.description}</span> : null}
                    </span>
                  </button>
                </li>
              );
            })}
          </ol>
        </nav>

        <div className="min-w-0 flex-1">
          {/* 768 to 1279: the existing step row. */}
          <div className="mb-6 hidden md:block xl:hidden">
            <Stepper steps={steps} current={current} label={k("wizard.steps")} canReach={canReach ? (id, position) => canReach(id, position) : undefined} disabled={busy} onSelect={(id) => onStep(id)} />
          </div>

          {state === "loading" ? (
            <div className="space-y-4" aria-busy>
              <Skeleton className="h-7 w-1/3" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-10 w-2/3" />
            </div>
          ) : (
            <div className={cn("mx-auto w-full", variant === "public" ? "max-w-[560px]" : "max-w-[640px]")}>
              {error ? (
                <div role="alert" className="mb-4 rounded-card border border-status-danger-line bg-status-danger-soft p-3 text-small text-status-danger-ink">
                  {error}
                </div>
              ) : null}
              <h2 ref={bodyTitleRef} tabIndex={-1} className="mb-4 text-title-2 outline-none">
                {step?.title}
              </h2>
              {children}
            </div>
          )}
        </div>

        {summary ? (
          <aside aria-label={k("wizard.summary")} data-slot="wizard-summary" className={cn("hidden shrink-0", SUMMARY_COLUMN[variant].column)}>
            <div className="sticky top-[72px] rounded-card border border-border bg-card p-4 shadow-card">
              <h3 className="mb-3 text-title-3">{k("wizard.summary")}</h3>
              {summary}
            </div>
          </aside>
        ) : null}
      </div>

      <p className="sr-only" role="status" aria-live="polite">
        {k("wizard.stepAnnounce", { n: index + 1, total, title: step?.title ?? "" })}
      </p>

      <footer className="sticky bottom-0 z-30 border-t border-border bg-card">
        {summary ? (
          <Sheet>
            <SheetTrigger asChild>
              <button type="button" data-slot="wizard-summary-bar" className={cn("flex w-full items-center justify-between gap-3 border-b border-border px-4 py-2 text-start text-small", SUMMARY_COLUMN[variant].bar)}>
                <span className="text-ink-2">{k("wizard.summary")}</span>
                <span className="font-semibold tabular-nums">{summaryHeadline}</span>
              </button>
            </SheetTrigger>
            <SheetContent side="bottom" className="max-h-[80vh] overflow-y-auto rounded-t-sheet p-4">
              <SheetTitle>{k("wizard.summary")}</SheetTitle>
              <SheetDescription className="sr-only">{summaryHeadline}</SheetDescription>
              {summary}
            </SheetContent>
          </Sheet>
        ) : null}
        <div className="mx-auto flex h-16 w-full max-w-[1280px] items-center gap-3 px-4 sm:px-6">
          {index > 0 ? (
            <Button variant="secondary" disabled={busy} onClick={onBack ?? (() => onStep(steps[index - 1]!.id))}>
              {k("wizard.back")}
            </Button>
          ) : null}
          <div className="ms-auto flex items-center gap-2">
            {onSaveDraft ? (
              <Button variant="ghost" disabled={busy} onClick={onSaveDraft}>
                {k("wizard.saveDraft")}
              </Button>
            ) : null}
            <Button loading={busy} onClick={onContinue}>
              {last && primaryLabel ? primaryLabel : k("wizard.continue")}
            </Button>
          </div>
        </div>
      </footer>

      <Dialog open={confirmClose} onOpenChange={setConfirmClose}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{k("wizard.discardTitle")}</DialogTitle>
            <DialogDescription>{k("wizard.discardBody")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" onClick={() => setConfirmClose(false)}>
              {k("wizard.keepEditing")}
            </Button>
            <Button
              variant="destructive"
              onClick={() => {
                setConfirmClose(false);
                onClose?.();
              }}
            >
              {k("wizard.discard")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
