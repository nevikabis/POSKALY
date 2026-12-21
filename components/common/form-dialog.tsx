"use client";

import { cloneElement, isValidElement, type ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

const SIZES = { sm: "sm:max-w-xl", lg: "sm:max-w-3xl", xl: "sm:max-w-5xl" } as const;

/**
 * The frame of every dialog that adds, edits or shows a record (design-hotel S2, POS-107 S6): what it is about and its state in a fixed
 * head, sections that scroll, and a fixed foot with what matters at its start and one filled button at its end. `sm` is 576 wide; `lg`
 * (768) holds a list or a whole record; `xl` (1024) a drawing beside its list.
 *
 * `<FormDialog size="sm" title="Add a machine" onClose={close} foot={<><Button variant="secondary" …/><Button …/></>}><FormSection>…</FormSection></FormDialog>`
 */
export function FormDialog({ title, badge, description, children, footStart, foot, loading = false, onClose, testId, size = "lg", full = false }: { title: ReactNode; badge?: ReactNode; description?: ReactNode; children?: ReactNode; footStart?: ReactNode; foot?: ReactNode; loading?: boolean; onClose: () => void; testId?: string; size?: "sm" | "lg" | "xl"; /** The whole screen on a phone, and above a sheet it was opened from. */ full?: boolean }) {
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
      <DialogContent className={cn("flex max-h-[min(92dvh,56rem)] flex-col gap-0 overflow-hidden p-0", SIZES[size], full && "z-[100] max-sm:inset-0 max-sm:h-dvh max-sm:max-h-none max-sm:max-w-none max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none max-sm:border-0")} data-testid={testId}>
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

/**
 * A section of the dialog: its name and its own small action on the heading line (a short form's one section has neither), its rows.
 *
 * `<FormSection title="Payments" action={<Button size="sm" variant="quiet">Add</Button>}>…</FormSection>`
 */
export function FormSection({ title, action, children, testId }: { title?: ReactNode; action?: ReactNode; children: ReactNode; testId?: string }) {
  return (
    <section className="space-y-3 border-b border-border py-4 last:border-b-0" data-testid={testId}>
      {title || action ? (
        <div className="flex min-h-8 items-center justify-between gap-2">
          <h3 className="text-body font-semibold">{title}</h3>
          {action}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/**
 * A labelled field; under it what is wrong with it, or `help` ("Empty means none"). Two across: a `grid gap-4 sm:grid-cols-2` around them.
 *
 * `<FormField id="machine-name" label="Name" error={errors.name}><Input id="machine-name" … /></FormField>`
 */
export function FormField({ id, label, error, help, children, className }: { id: string; label: ReactNode; error?: string | null; help?: ReactNode; children: ReactNode; className?: string }) {
  const messageId = `${id}-message`;
  const hasMessage = Boolean(error || help);
  // The control that carries `id` is tied to the text under it, so a screen reader reads the error or help each time the field is
  // entered. A control that does not carry the id itself (a Select root around its trigger) is left as it is.
  const control =
    isValidElement<ControlAria>(children) && children.props.id === id
      ? cloneElement(children, {
          "aria-invalid": error ? true : children.props["aria-invalid"],
          "aria-describedby": [children.props["aria-describedby"], hasMessage ? messageId : null].filter(Boolean).join(" ") || undefined,
        })
      : children;
  return (
    <div className={cn("space-y-1.5 [&>[data-slot=select-trigger]]:w-full", className)}>
      <Label htmlFor={id}>{label}</Label>
      {control}
      {error ? <p id={messageId} className="text-caption text-status-danger-ink" role="alert">{error}</p> : help ? <p id={messageId} className="text-caption text-ink-3">{help}</p> : null}
    </div>
  );
}

interface ControlAria {
  id?: string;
  "aria-invalid"?: boolean | "true" | "false" | "grammar" | "spelling";
  "aria-describedby"?: string;
}
