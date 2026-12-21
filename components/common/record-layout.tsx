import * as React from "react";

import { cn } from "@/lib/utils";

export interface RecordLayoutProps {
  /** The main column: what follows the lead (linked documents, History as a tab). With no `lead`, all of the record's body. */
  children: React.ReactNode;
  /**
   * The record's key card (the lines or items table with its totals). Where the rail drops under the main column (below 1280)
   * it comes after this card and before everything else, so the record's facts are not at the very bottom of a long page.
   */
  lead?: React.ReactNode;
  /** The rail: one "Details" card (`FactList`), then at most the cards that belong beside it. Left out: the main column takes the width. */
  rail?: React.ReactNode;
  /** The rail's accessible name ("Sale details"); it is a landmark. */
  railLabel?: string;
  className?: string;
}

/**
 * The body of a record page (B2, archetype A2): the main column (`1fr`) and a 320px rail of facts that sticks 24px
 * under the top bar while the main column scrolls. Below 1280 the rail drops into the column, after the `lead` card when there is
 * one, else after the body. The header and the stat strip sit above this, full width; the layout has no card of its own.
 */
function RecordLayout({ children, lead, rail, railLabel, className }: RecordLayoutProps) {
  const column = "min-w-0 space-y-4 xl:col-start-1";
  return (
    <div data-slot="record-layout" className={cn("grid min-w-0 items-start gap-4", rail ? "xl:grid-cols-[minmax(0,1fr)_320px]" : null, className)}>
      {lead ? (
        <div data-slot="record-lead" className={cn(column, "xl:row-start-1")}>
          {lead}
        </div>
      ) : null}
      {rail && lead ? <Rail label={railLabel} className="xl:row-span-2">{rail}</Rail> : null}
      <div data-slot="record-main" className={cn(column, lead ? "xl:row-start-2" : "xl:row-start-1")}>
        {children}
      </div>
      {rail && !lead ? <Rail label={railLabel}>{rail}</Rail> : null}
    </div>
  );
}

function Rail({ label, className, children }: { label?: string; className?: string; children: React.ReactNode }) {
  return (
    <aside
      data-slot="record-rail"
      aria-label={label}
      className={cn("min-w-0 space-y-4 xl:sticky xl:top-[calc(var(--dashboard-header-height,3.5rem)+1.5rem)] xl:col-start-2 xl:row-start-1", className)}
    >
      {children}
    </aside>
  );
}

export { RecordLayout };
