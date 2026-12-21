"use client";

import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

/**
 * POS-096 (design-hotel S2): the frame of the front desk's dialogs (a booking, a stay, a bill, a guest): who it is about and
 * their state in a fixed head, sections that scroll, and a fixed foot with the amount that matters and one filled button.
 */
export function DeskDialog({ title, badge, description, children, footStart, foot, loading = false, onClose, testId, size = "lg", full = false }: { title: ReactNode; badge?: ReactNode; description?: ReactNode; children?: ReactNode; footStart?: ReactNode; foot?: ReactNode; loading?: boolean; onClose: () => void; testId?: string; size?: "md" | "lg"; /** The whole screen on a phone, and above a sheet it was opened from. */ full?: boolean }) {
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className={cn("flex max-h-[min(92dvh,56rem)] flex-col gap-0 overflow-hidden p-0", size === "lg" ? "sm:max-w-3xl" : "sm:max-w-xl", full && "z-[100] max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0")} data-testid={testId}>
        <DialogHeader className="shrink-0 gap-1 border-b border-border px-4 py-3 pe-12 text-start sm:px-6">
          <DialogTitle className="flex flex-wrap items-center gap-2">{loading ? <span className="block h-6 w-48 animate-pulse rounded-control bg-subtle motion-reduce:animate-none" /> : title}{badge}</DialogTitle>
          <DialogDescription>{loading ? null : description}</DialogDescription>
        </DialogHeader>
        <div className="min-h-0 flex-1 overflow-y-auto px-4 text-small sm:px-6">
          {loading ? (
            <div className="space-y-3 py-4" aria-busy="true">
              {[0, 1, 2, 3].map((row) => <Skeleton key={row} className="h-10 w-full" />)}
            </div>
          ) : (
            children
          )}
        </div>
        {foot || footStart ? (
          <DialogFooter className="shrink-0 flex-col gap-2 border-t border-border px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
            <div className="min-w-0 text-small sm:me-auto">{footStart}</div>
            <div className="flex flex-wrap items-center gap-2 max-sm:[&>button]:min-h-11 max-sm:[&>button:not([data-size=icon])]:flex-1">{foot}</div>
          </DialogFooter>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

/** A section of a desk dialog: its name, its own small action at the end of the heading line, its rows. */
export function DeskSection({ title, action, children, testId }: { title: ReactNode; action?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="space-y-3 border-b border-border py-4 last:border-b-0" data-testid={testId}>
      <div className="flex min-h-8 items-center justify-between gap-2">
        <h3 className="text-body font-semibold">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

/** A labelled field, its error under it. */
export function DeskField({ id, label, error, children, className }: { id: string; label: ReactNode; error?: string | null; children: ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-1.5 [&>[data-slot=select-trigger]]:w-full", className)}>
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? <p className="text-caption text-status-danger-ink" role="alert">{error}</p> : null}
    </div>
  );
}

/** The surface every hotel list sits on (S9). */
export const DESK_LIST = "divide-y divide-border rounded-card border border-border bg-card shadow-card";
