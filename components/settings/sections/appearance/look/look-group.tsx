import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A group of the branding page: a card with its name and one line, 24 px inside, 16 between its fields. The anchor
 * strip scrolls to it by `id`.
 */
export function LookGroup({ id, title, description, children }: { id: string; title: string; description?: string; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} className="scroll-mt-32 space-y-4 rounded-card border border-border bg-card p-6 shadow-card">
      <header className="space-y-1">
        <h2 id={`${id}-title`} className="text-title-3 text-ink">
          {title}
        </h2>
        {description ? <p className="text-small text-ink-2">{description}</p> : null}
      </header>
      {children}
    </section>
  );
}

/** A part of a group, under its own small heading; 32 above it, the space between groups of fields. */
export function LookSubgroup({ title, description, children, className }: { title: string; description?: string; children: ReactNode; className?: string }) {
  return (
    <div className={cn("space-y-4 border-t border-border pt-6 first:border-t-0 first:pt-0", className)}>
      <div className="space-y-0.5">
        <h3 className="text-body font-medium text-ink">{title}</h3>
        {description ? <p className="text-small text-ink-2">{description}</p> : null}
      </div>
      {children}
    </div>
  );
}
